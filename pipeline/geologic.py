"""The geologic time scale snapshot: Macrostrat intervals plus the Hadean from the ICS chart (issue #197, design 3.4).

    python -m pipeline.geologic --raw fixtures/raw/geologic --out data/stage/geologic

Reads the files of a geologic lock (`geologic.lock.json`, written by `pipeline.fetch.geologic`), checks each against
its sha256 and size, and writes `geologic-scale.json`: every interval with its rank, boundary ages in Ma, colour and
origin, and the two sources with their licence and version.

The build fails, and writes nothing, when
- a Macrostrat answer does not say `CC-BY 4.0`, or the lock's licence or attribution for either source is missing;
- an interval lacks a name, ages that satisfy `bAge > tAge`, or a `#RRGGBB` colour;
- a timescale is not one unbroken run of boundaries, or the eons do not end at the ICS Hadean's top (4031 Ma);
- two intervals share an ID, or one interval has two different rows across timescales.

Nothing is invented: a colour or age the source lacks is never filled in. The colours are Macrostrat's own, as served.
They equal the ICS chart's for most Phanerozoic intervals and differ for the Precambrian ones; the Hadean's is the
chart's (`pipeline.fetch.geologic.HADEAN`). The build publishes it as `geologic-scale.json` from the committed fixture
in every mode (`publish`, issue #199); the sources join the locked snapshot with the next release.
"""

import argparse
import json
import re
import sys
from pathlib import Path

from pipeline import canonical
from pipeline.fetch.geologic import (
    HADEAN, ICS_ID, ICS_VERSION, LOCK_FILE, MACROSTRAT_ID, TIMESCALES, timescale_file,
)
from pipeline.fetch.sources import FIXTURES, LockError, verify_files
from pipeline.schema import validate_document

OUTPUT = "geologic-scale.json"
RAW = FIXTURES / "geologic"
MACROSTRAT_LICENCE = "CC-BY 4.0"
HEX_COLOUR = re.compile(r"#[0-9A-Fa-f]{6}")
ROWS = ("int_id", "name", "abbrev", "int_type", "b_age", "t_age", "color")
RANKS = tuple(TIMESCALES)  # coarse to fine


class GeologicError(Exception):
    pass


def slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def read_lock(raw: Path) -> dict:
    path = raw / LOCK_FILE
    if not path.is_file():
        raise GeologicError(f"{path} is missing: cut it with `python -m pipeline.fetch.geologic --out {raw}`")
    lock = json.loads(path.read_text(encoding="utf-8"))
    entries = {e.get("id"): e for e in lock.get("sources") or []}
    if sorted(entries) != sorted((MACROSTRAT_ID, ICS_ID)):
        raise GeologicError(f"{path}: sources are {sorted(entries)}, expected {[ICS_ID, MACROSTRAT_ID]}")
    for e in entries.values():
        for field in ("title", "url", "license", "attribution", "retrieved", "version"):
            if not (isinstance(e.get(field), str) and e[field].strip()):
                raise GeologicError(f"{path}: {e['id']} has no {field}")
    doc = {"schemaVersion": 1, "kind": "Source", "records": [
        {k: e[k] for k in ("id", "title", "url", "license", "attribution", "citation", "retrieved", "version") if k in e}
        for e in entries.values()]}
    errors = validate_document(doc)
    if errors:
        raise GeologicError(f"{path}: invalid Source records: " + "; ".join(f"{e['path']} {e['message']}" for e in errors))
    if entries[MACROSTRAT_ID]["license"] != "CC-BY-4.0":
        raise GeologicError(f"{path}: {MACROSTRAT_ID} is licensed {entries[MACROSTRAT_ID]['license']!r}, expected CC-BY-4.0")
    try:
        verify_files(raw, [entries[MACROSTRAT_ID]])
    except LockError as e:
        raise GeologicError(str(e)) from e
    files = {f["path"] for f in entries[MACROSTRAT_ID]["files"]}
    if files != {timescale_file(rank) for rank in RANKS}:
        raise GeologicError(f"{path}: Macrostrat files are {sorted(files)}, expected one per rank")
    return lock


def read_rows(raw: Path, rank: str) -> list[dict]:
    """The checked rows of one timescale: licence stated, fields present, boundaries unbroken."""
    where = timescale_file(rank)
    body = json.loads((raw / where).read_text(encoding="utf-8"))
    success = body.get("success") if isinstance(body, dict) else None
    if not isinstance(success, dict) or not isinstance(success.get("data"), list):
        raise GeologicError(f"{where}: no success.data list")
    if success.get("license") != MACROSTRAT_LICENCE:
        raise GeologicError(f"{where}: licence is {success.get('license')!r}, expected {MACROSTRAT_LICENCE!r}")
    rows = success["data"]
    if not rows:
        raise GeologicError(f"{where}: no intervals")
    for r in rows:
        label = f"{where}: {r.get('name')!r}"
        if not (isinstance(r.get("name"), str) and r["name"].strip()):
            raise GeologicError(f"{where}: an interval has no name: {r}")
        if type(r.get("int_id")) is not int:
            raise GeologicError(f"{label} has no integer int_id")
        if not (number(r.get("b_age")) and number(r.get("t_age")) and r["b_age"] > r["t_age"] >= 0):
            raise GeologicError(f"{label} has no boundary ages with b_age > t_age >= 0: {r.get('b_age')!r}, {r.get('t_age')!r}")
        if not (isinstance(r.get("color"), str) and HEX_COLOUR.fullmatch(r["color"])):
            raise GeologicError(f"{label} has no #RRGGBB colour: {r.get('color')!r}")
        if r.get("int_type") not in TIMESCALES:
            raise GeologicError(f"{label} has an unknown rank {r.get('int_type')!r}")
    ordered = sorted(rows, key=lambda r: r["t_age"])
    for lower, upper in zip(ordered, ordered[1:]):
        if lower["b_age"] != upper["t_age"]:
            raise GeologicError(f"{where}: {lower['name']} ends at {lower['b_age']} Ma and {upper['name']} starts "
                                f"at {upper['t_age']} Ma")
    return rows


def interval(row: dict) -> dict:
    return {"id": f"gts:{row['int_type']}:{slug(row['name'])}", "name": row["name"], "rank": row["int_type"],
            "bAge": float(row["b_age"]), "tAge": float(row["t_age"]), "color": row["color"].upper(),
            "origin": MACROSTRAT_ID, **({"abbrev": row["abbrev"]} if isinstance(row.get("abbrev"), str) and row["abbrev"] else {}),
            "macrostratId": row["int_id"]}


def build(raw: Path) -> dict:
    """The snapshot document for the geologic lock in `raw`. Raises `GeologicError`."""
    lock = read_lock(raw)
    by_id: dict[int, dict] = {}
    for rank in RANKS:
        for r in read_rows(raw, rank):
            kept = {k: r.get(k) for k in ROWS}
            if by_id.setdefault(r["int_id"], kept) != kept:
                raise GeologicError(f"int_id {r['int_id']} ({r['name']}) has two different rows across timescales")
    intervals = [interval(r) for r in by_id.values()]
    ids = [i["id"] for i in intervals]
    if len(set(ids)) != len(ids):
        dup = sorted({i for i in ids if ids.count(i) > 1})
        raise GeologicError(f"two intervals share an ID: {dup}")
    eons = [i for i in intervals if i["rank"] == "eon"]
    if any(i["name"] == HADEAN["name"] for i in eons):
        raise GeologicError("Macrostrat now lists the Hadean: drop the ICS row in pipeline.fetch.geologic and compare")
    oldest = max(eons, key=lambda i: i["bAge"])
    if oldest["bAge"] != HADEAN["tAge"]:
        raise GeologicError(f"the oldest Macrostrat eon, {oldest['name']}, starts at {oldest['bAge']} Ma; the ICS "
                            f"Hadean ends at {HADEAN['tAge']} Ma")
    intervals.append({"id": f"gts:eon:{slug(HADEAN['name'])}", "name": HADEAN["name"], "rank": HADEAN["rank"],
                      "bAge": HADEAN["bAge"], "tAge": HADEAN["tAge"], "color": HADEAN["color"], "origin": ICS_ID})
    intervals.sort(key=lambda i: (-i["bAge"], RANKS.index(i["rank"]), i["id"]))
    sources = sorted(({k: e[k] for k in ("id", "title", "url", "license", "retrieved", "version", "attribution", "citation")
                       if k in e} for e in lock["sources"]), key=lambda s: s["id"])
    return {"schemaVersion": 1, "kind": "GeologicScale", "unit": "Ma", "icsVersion": ICS_VERSION,
            "sources": sources, "intervals": intervals}


def source_entries(raw: Path = RAW) -> list[dict]:
    """The geologic lock's two source entries, for `sources.json` (the credits view reads it)."""
    return read_lock(raw)["sources"]


def publish(out: Path, raw: Path = RAW) -> Path:
    """Writes `out/geologic-scale.json` from the committed fixture. The build reads the fixture in every mode until a
    snapshot release carries the two sources in `data/sources.lock.json` (issue #199)."""
    return write(raw, out)


def write(raw: Path, out: Path) -> Path:
    """Builds the snapshot and writes `out/geologic-scale.json`; a failure writes nothing."""
    doc = build(raw)
    canonical.write(out / OUTPUT, doc)
    return out / OUTPUT


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="pipeline.geologic", description=__doc__.split("\n\n")[0])
    parser.add_argument("--raw", type=Path, required=True, help="folder with macrostrat/ and geologic.lock.json")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        path = write(args.raw, args.out)
    except (GeologicError, OSError, json.JSONDecodeError) as e:
        print(f"geologic FAILED: {e}", file=sys.stderr)
        return 1
    doc = json.loads(path.read_text(encoding="utf-8"))
    counts = {r: sum(1 for i in doc["intervals"] if i["rank"] == r) for r in RANKS}
    print(f"geologic: {len(doc['intervals'])} intervals {counts} in {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
