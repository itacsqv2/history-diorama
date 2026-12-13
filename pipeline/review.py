"""The review file `data/review/reviewed.json` (#152, design 3.3, PRD-TRU-04).

A person's review of an event, as data. Each entry is a `ReviewEntry` (`packages/schema`): the staged
event `id`, the review `date`, the `basis` URL the reviewer checked against, the reviewer's `role`, and the
`digest` of the event's `interval`, `precisionYears` and `geometry` when it was reviewed. No name and no
free text. The file is a build input, never published; the only published effect is
`verification: "reviewed"` on the event's chunk record and detail.

Only the owner adds entries, with this module's command line, never by hand and never an agent:

    python -m pipeline.review add <event id> --basis <https URL> --role <role> [--date YYYY-MM-DD]
    python -m pipeline.review remove <event id>

`add` reads the staged events (`data/stage/wikidata/events.json` by default, from the last full build),
refuses an ID that is not a staged event or that is `disputed`, and refuses a basis URL holding a QID other
than the event's own, which keeps a barred value (decision B6) out of git history. It computes the
digest, replaces an entry with the same ID, and writes the file in its canonical form.

The event stage (`pipeline.events.stage`) reads the file with `read` and applies it with `apply`. Failures
raise `ReviewError` with counts and list positions, never an ID:

- the file is missing (an empty `records` list is fine), not JSON, invalid against the schema, holds a
  date that is not a calendar day, is not in ID order, or is not byte-for-byte its canonical form;
- the file's bytes hold a barred value (count only);
- an entry names no staged event, or a `disputed` one.

An entry whose digest differs from the staged event is stale: the event keeps its pipeline status
(`unreviewed` or `cross-checked`) and the count goes to the stage report and the build line. It never
fails the build, so a snapshot refresh that moves a date or a point is not blocked on review work.
"""

import argparse
import datetime
import hashlib
import json
import re
import sys
from pathlib import Path

from pipeline import atomic, canonical
from pipeline.events.records import id_key
from pipeline.fetch.sources import FIXTURES, ROOT
from pipeline.schema import validate_document
from pipeline.schema.validate import HTTPS_URL

PATH = ROOT / "data" / "review" / "reviewed.json"
FIXTURES_PATH = FIXTURES.parent / "review" / "reviewed.json"
STAGE_EVENTS = ROOT / "data" / "stage" / "wikidata" / "events.json"
KIND = "ReviewEntry"
REVIEWED, DISPUTED = "reviewed", "disputed"
DIGEST_KEYS = ("interval", "precisionYears", "geometry")
QID_TEXT = re.compile(r"Q[1-9][0-9]*")
POSITIONS_SHOWN = 5


class ReviewError(Exception):
    pass


def positions(found: list[int]) -> str:
    """The first `POSITIONS_SHOWN` list positions, for an error message: indexes, never IDs."""
    shown = ", ".join(str(i) for i in found[:POSITIONS_SHOWN])
    return f"positions {shown}" + (", ..." if len(found) > POSITIONS_SHOWN else "")


def digest(event: dict) -> str:
    """The first 16 hex characters of SHA-256 over the canonical JSON of the reviewed fields."""
    fields = {k: event[k] for k in DIGEST_KEYS if k in event}
    return hashlib.sha256(canonical.dumps(fields).encode("utf-8")).hexdigest()[:16]


def document(records: list[dict]) -> dict:
    return {"schemaVersion": 1, "kind": KIND, "records": records}


def canonical_bytes(records: list[dict]) -> bytes:
    """The file's one accepted form: canonical JSON with one record per line, so a review is one diff line."""
    if not records:
        return (canonical.dumps(document([])) + "\n").encode("utf-8")
    body = ",\n".join(canonical.dumps(r) for r in records)
    return ('{"kind":' + canonical.dumps(KIND) + ',"records":[\n' + body + '\n],"schemaVersion":1}\n').encode("utf-8")


def is_calendar_date(value) -> bool:
    try:
        return isinstance(value, str) and datetime.date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False


def check(data: bytes, barred: set[str] = frozenset()) -> list[dict]:
    """The records of a review file's bytes, or `ReviewError` (counts and positions only)."""
    found = {m.group() for m in QID_TEXT.finditer(data.decode("utf-8", errors="replace"))} & barred
    if found:  # the count only: naming the QID, or where it sits, would point at it
        raise ReviewError(f"the review file holds {len(found)} link values without a linked-humans row (decision B6)")
    try:
        doc = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise ReviewError(f"the review file is not UTF-8 JSON (line {getattr(e, 'lineno', '?')})") from None
    if not isinstance(doc, dict) or doc.get("kind") != KIND:
        raise ReviewError(f"the review file is not a {KIND} envelope")
    errors = validate_document(doc)
    if errors:
        at = sorted({int(m.group(1)) for e in errors if (m := re.match(r"/records/(\d+)", e["path"]))})
        kinds = ", ".join(sorted({e["kind"] for e in errors}))
        raise ReviewError(f"the review file has {len(errors)} errors of kinds {kinds}" + (f" at {positions(at)}" if at else ""))
    records = doc["records"]
    bad_dates = [i for i, r in enumerate(records) if not is_calendar_date(r["date"])]
    if bad_dates:
        raise ReviewError(f"{len(bad_dates)} review entries carry a date that is not a calendar day ({positions(bad_dates)})")
    unsorted = [i for i in range(1, len(records)) if id_key(records[i]["id"]) <= id_key(records[i - 1]["id"])]
    if unsorted:
        raise ReviewError(f"{len(unsorted)} review entries are out of ID order ({positions(unsorted)})")
    if data != canonical_bytes(records):
        raise ReviewError("the review file is not in its canonical form; write it with `python -m pipeline.review`")
    return records


def read(path: Path, barred: set[str] = frozenset()) -> list[dict]:
    """The checked records of the review file at `path`. A missing file fails: it would undo every review."""
    if not path.is_file():
        raise ReviewError(f"the review file {path.name} is missing; an empty one holds `records: []`")
    return check(path.read_bytes(), barred)


def apply(events: list[dict], entries: list[dict]) -> tuple[list[dict], dict]:
    """The events with `verification: "reviewed"` on each reviewed one whose digest still matches, and the
    counts `{entries, applied, stale}`. Fails on an entry that names no event or a `disputed` one."""
    by_id = {e["id"]: e for e in events}
    unknown = [i for i, r in enumerate(entries) if r["id"] not in by_id]
    if unknown:
        raise ReviewError(f"{len(unknown)} review entries name no staged event ({positions(unknown)})")
    disputed = [i for i, r in enumerate(entries) if by_id[r["id"]]["verification"] == DISPUTED]
    if disputed:
        raise ReviewError(f"{len(disputed)} review entries name a disputed event, which a review cannot overwrite "
                          f"({positions(disputed)})")
    current = {r["id"] for r in entries if digest(by_id[r["id"]]) == r["digest"]}
    out = [{**e, "verification": REVIEWED} if e["id"] in current else e for e in events]
    return out, {"entries": len(entries), "applied": len(current), "stale": len(entries) - len(current)}


def report_line(counts: dict) -> str:
    return (f"review: {counts['entries']:,} entries, {counts['applied']:,} applied, "
            f"{counts['stale']:,} stale (the event's date or point changed since the review)")


def own_qid(event_id: str) -> str | None:
    m = re.match(r"wd:(Q[1-9][0-9]*)", event_id)
    return m.group(1) if m else None


def write(path: Path, records: list[dict]) -> None:
    data = canonical_bytes(records)
    check(data)  # never write a file the build would refuse
    tmp = path.with_name(f".{path.name}.tmp")
    tmp.write_bytes(data)
    atomic.replace(tmp, path)


def add(path: Path, events_path: Path, event_id: str, basis: str, role: str, date: str) -> list[dict]:
    """The review file with the entry for `event_id` added or replaced. Raises `ReviewError`."""
    events = {e["id"]: e for e in json.loads(events_path.read_text(encoding="utf-8"))["records"]}
    event = events.get(event_id)
    if event is None:
        raise ReviewError("the ID is not a staged event; run the full build first, or check the ID")
    if event["verification"] == DISPUTED:
        raise ReviewError("the event is disputed; a review cannot overwrite a dispute")
    if not HTTPS_URL.search(basis):
        raise ReviewError("the basis must be an https:// URL with a host")
    foreign = {m.group() for m in QID_TEXT.finditer(basis)} - {own_qid(event_id)}
    if foreign:
        raise ReviewError(f"the basis holds {len(foreign)} QIDs other than the event's own; cite the source, not Wikidata items")
    if not is_calendar_date(date):
        raise ReviewError("the date must be a calendar day, YYYY-MM-DD")
    entry = {"id": event_id, "date": date, "basis": basis, "role": role, "digest": digest(event)}
    records = sorted([r for r in read(path) if r["id"] != event_id] + [entry], key=lambda r: id_key(r["id"]))
    write(path, records)
    return records


def remove(path: Path, event_id: str) -> list[dict]:
    records = read(path)
    kept = [r for r in records if r["id"] != event_id]
    if len(kept) == len(records):
        raise ReviewError("the review file has no entry for that ID")
    write(path, kept)
    return kept


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="pipeline.review", description=__doc__.split("\n\n")[0])
    parser.add_argument("--file", type=Path, default=PATH, help="review file (default: data/review/reviewed.json)")
    sub = parser.add_subparsers(dest="command", required=True)
    a = sub.add_parser("add", help="add or replace the review of one staged event")
    a.add_argument("id")
    a.add_argument("--basis", required=True, help="the https URL the review checked against")
    a.add_argument("--role", required=True, help="the reviewer's role, never a name")
    a.add_argument("--date", default=datetime.date.today().isoformat(), help="the review day (default: today)")
    a.add_argument("--events", type=Path, default=STAGE_EVENTS, help="staged events (default: data/stage/wikidata/events.json)")
    r = sub.add_parser("remove", help="remove the review of one event")
    r.add_argument("id")
    args = parser.parse_args(argv)
    try:
        if args.command == "add":
            records = add(args.file, args.events, args.id, args.basis, args.role, args.date)
            print(f"review: added; the file holds {len(records):,} entries. Basis: {args.basis}")
        else:
            records = remove(args.file, args.id)
            print(f"review: removed; the file holds {len(records):,} entries")
    except (ReviewError, OSError, ValueError) as e:
        print(f"review FAILED: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
