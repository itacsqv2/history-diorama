"""The roads file: the Roman road network on the map, `roads/roads.json` (issue #270 PR 3, design 3.4 and 3.5).

The build reads the committed snapshot `data/roads/` (`pipeline.fetch.roads` writes it from Itiner-e, CC BY 4.0), checks it
against its lock, and writes one file. Nothing is fetched here.

Roads are not voyages. A voyage is one movement with a start and a destination; a road is one section of a network that stood
for centuries. So the roads have their own file, their own schema (`Roads`), their own legend line and their own size cap
(`budget.ROADS_CAP`, 5 MB: the data lives on R2, this is the page budget).

**Certainty is the source's own grade of the course.** Itiner-e grades each section `Certain` (digitised to 50 m in the
mountains and 200 m in the plains), `Conjectured` (a lower accuracy) or `Hypothetical` (identified but not located, or
speculated). They become `certain`, `estimate` and `reconstruction`, which the screen draws as solid, long-dashed and
short-dashed lines. 90 % of the network is conjectured and 2.7 % certain: the picture says so.

**Dating is honest about what the source does not know.** Itiner-e dates few sections: of 14,769, `Lower_Date` (start) is
known for 477 and `Upper_Date` (end) for 198 (the source writes 9999 for none). The rule, with `dating` saying which case a
road is:

- no date at all: `dating` is `span`, and the road carries the dataset's whole span, `SPAN_START` to `SPAN_END` (c. 300 BCE to
  300 CE, the scope the dataset states). The road is not known to be off the map in those years; it is not claimed to
  have been built at the start of them. The legend and the panel say so;
- a start date: `source`; `t0` is the start year, `t1` the end of the span (the road is not known to have ended before it), or
  one year after `t0` when the start is after the span (the source gives no end, so nothing more is claimed);
- an end date: `source`; `t1` is the year after it (the end year is drawn), `t0` the start of the span;
- both: `source`; `t0` and `t1` as above. A start and an end in the same year (a desert road attested at one date) are
  drawn for that year.

Dates are the source's: negative values are years BCE (`-200` is 200 BCE), converted to the project's astronomical years
(200 BCE is -199; there is no year 0 in the source). Itiner-e's error margins (`Low_Date_E`, `Up_Date_E`) are not used.

The file is one array per road in the order of `columns`, `ROAD_COLUMNS` in the schema.
"""

import json
from pathlib import Path

from pipeline import canonical
from pipeline.fetch import roads as source
from pipeline.fetch.sources import LockError, source_record, verify_files
from pipeline.schema import validate_document, validate_file

SOURCE_DIR = source.DIR
LOCK_FILE = source.LOCK_FILE
FOLDER = "roads"
OUTPUT = f"{FOLDER}/roads.json"
SOURCE_ID = source.SOURCE_ID
CHANGES = tuple(source.SOURCE["changes"])
NO_DATE = source.NO_DATE
#: 300 BCE is the astronomical year -299; the span ends with the last year of 300 CE, so `t1` is the year after it.
SPAN_START = -299
SPAN_END = 301
COLUMNS = ["id", "name", "class", "certainty", "dating", "t0", "t1", "lines"]
GRADES = {"certain": "certain", "conjectured": "estimate", "hypothetical": "reconstruction"}


class RoadsError(Exception):
    pass


def read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        raise RoadsError(f"{path}: {e}") from e


def read_lock(src: Path = SOURCE_DIR) -> dict:
    """The checked lock of `src`: one CC BY 4.0 source with its one file, the hash of it and a retrieval date, and the origin
    it was reduced from (the pinned Zenodo version and its licence)."""
    path = src / LOCK_FILE
    if not path.is_file():
        raise RoadsError(f"{path} is missing: run `python -m pipeline.fetch.roads`")
    lock = read_json(path)
    entries = lock.get("sources")
    if lock.get("lockVersion") != 1 or not isinstance(entries, list) or len(entries) != 1 or entries[0].get("id") != SOURCE_ID:
        raise RoadsError(f"{path}: not a roads lock for {SOURCE_ID}")
    entry = entries[0]
    if entry.get("license") != "CC-BY-4.0" or (lock.get("origin") or {}).get("rights") != source.RIGHTS_URI:
        raise RoadsError(f"{path}: {SOURCE_ID} has licence {entry.get('license')!r}, the build takes CC-BY-4.0 only")
    if not isinstance(entry.get("retrieved"), str) or len(entry["retrieved"]) != 10:
        raise RoadsError(f"{path}: {SOURCE_ID} has no retrieved date")
    if [f.get("path") for f in entry.get("files", [])] != [source.SECTIONS_FILE]:
        raise RoadsError(f"{path}: {SOURCE_ID} must list {source.SECTIONS_FILE}")
    errors = validate_document({"schemaVersion": 1, "kind": "Source", "records": [source_record(entry)]})
    if errors:
        raise RoadsError(f"{path}: invalid Source record: " + "; ".join(f"{e['path']} {e['message']}" for e in errors))
    try:
        verify_files(src, entries)
    except LockError as e:
        raise RoadsError(str(e)) from e
    return lock


def source_records(lock: dict) -> list[dict]:
    """The `Source` records for `sources.json`."""
    return [source_record(e) for e in lock["sources"]]


def astronomical(year: int) -> int:
    """The astronomical year of a source year: BCE is negative and has no year 0 (-1 is 1 BCE, astronomical 0)."""
    return year + 1 if year < 0 else year


def known(date: int) -> bool:
    return date not in (NO_DATE, 0)  # the source writes 9999 for none; 0 would be "uncertain" in its field guide


def dates(lower: int, upper: int) -> tuple[int, int, str]:
    """`(t0, t1, dating)` of a road section from its two source dates, by the rule in the module docstring."""
    if not known(lower) and not known(upper):
        return SPAN_START, SPAN_END, "span"
    t0 = astronomical(lower) if known(lower) else SPAN_START
    t1 = astronomical(upper) + 1 if known(upper) else max(SPAN_END, t0 + 1)
    return t0, max(t1, t0 + 1), "source"


def row(r: list) -> list:
    fid, name, kind, grade, lower, upper, lines = r
    if grade not in GRADES:
        raise RoadsError(f"road section {fid} has certainty {grade!r}")
    t0, t1, dating = dates(lower, upper)
    return [fid, name, kind, GRADES[grade], dating, t0, t1, lines]


def document(lock: dict, sections: dict) -> dict:
    """`roads/roads.json`. Pure: the same snapshot gives the same bytes."""
    if sections.get("columns") != source.COLUMNS:
        raise RoadsError(f"{source.SECTIONS_FILE} has columns {sections.get('columns')}, expected {source.COLUMNS}")
    entry = lock["sources"][0]
    sources = [{"id": entry["id"], "licence": "CC-BY-4.0", "attribution": entry["attribution"], "url": entry["url"],
                "retrieved": entry["retrieved"]}]
    roads = [row(r) for r in sections["rows"]]
    doc = {"schemaVersion": 1, "kind": "Roads", "sources": sources, "span": {"t0": SPAN_START, "t1": SPAN_END},
           "columns": COLUMNS, "roads": roads}
    errors = validate_file("Roads", doc)
    if errors:
        raise RoadsError("roads/roads.json breaks its Roads schema: " + "; ".join(f"{e['path']} {e['message']}" for e in errors[:3]))
    return doc


def publish(out: Path, src: Path = SOURCE_DIR) -> dict:
    """Writes `roads/roads.json` under `out`. Returns the counts for the report."""
    lock = read_lock(src)
    doc = document(lock, read_json(src / source.SECTIONS_FILE))
    canonical.write(out / OUTPUT, doc)
    roads = doc["roads"]
    return {"roads": len(roads), "dated": sum(1 for r in roads if r[4] == "source"), "span": sum(1 for r in roads if r[4] == "span"),
            "certain": sum(1 for r in roads if r[3] == "certain"), "bytes": (out / OUTPUT).stat().st_size,
            "leftOut": lock["origin"]["leftOut"]}


def report_line(counts: dict) -> str:
    return (f"{OUTPUT}: {counts['roads']} road sections ({counts['dated']} dated by the source, {counts['span']} by the span; "
            f"{counts['certain']} certain; {counts['leftOut']} stubs left out), {counts['bytes']:,} B")
