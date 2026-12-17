"""The review file `data/review/reviewed.json` (#152, design 3.3, PRD-TRU-04).

A person's review of an event, as data. Each entry is a `ReviewEntry` (`packages/schema`): the staged
event `id`, the review `date`, the `basis` URL the reviewer checked against, the reviewer's `role`, and the
`digest` of the event's `interval`, `precisionYears` and `geometry` when it was reviewed. No name and no
free text. The file is a build input, never published; the only published effect is
`verification: "reviewed"` on the event's chunk record and detail.

Only the owner adds entries, with this module's command line, never by hand and never an agent:

    python -m pipeline.review add <event id> --basis <https URL> --role <role> [--date YYYY-MM-DD]
    python -m pipeline.review remove <event id>

`add` reads the staged events: by default `data/stage/wikidata/events.json`, and only when that stage's
`report.json` says it came from a snapshot (`"snapshot": true`), because a verify leaves the fixture stage
there; `--events` names another file explicitly. It refuses an ID that is not a staged event or that is
`disputed`, a basis on a Wikidata host, and a basis holding a QID other than the event's own in any
spelling (`q1`, `%511`), which keeps a barred value (decision B6) out of git history. It computes the
digest, replaces an entry with the same ID, and writes the file in its canonical form.

The event stage (`pipeline.events.stage`) reads the file with `read` and applies it with `apply`. Failures
raise `ReviewError` with counts and list positions, never an ID:

- the file is missing (an empty `records` list is fine), not JSON, invalid against the schema, holds a
  date that is not a calendar day, is not in ID order, or is not byte-for-byte its canonical form;
- the file's bytes hold a barred value, in any case or percent-encoding (count only);
- a basis is on a Wikidata host: the host rule keeps a review's source independent of the event's own;
  barred QIDs are caught by the QID check on every basis, whatever its host;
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
from urllib.parse import unquote, urlsplit

from pipeline import atomic, canonical
from pipeline.events.records import id_key
from pipeline.fetch.sources import FIXTURES, ROOT
from pipeline.schema import validate_document
from pipeline.schema.validate import HTTPS_URL
from pipeline.schema.validate import SCHEMA_DIR

PATH = ROOT / "data" / "review" / "reviewed.json"
FIXTURES_PATH = FIXTURES.parent / "review" / "reviewed.json"
STAGE_EVENTS = ROOT / "data" / "stage" / "wikidata" / "events.json"
KIND = "ReviewEntry"
REVIEWED, DISPUTED = "reviewed", "disputed"
DIGEST_KEYS = ("interval", "precisionYears", "geometry")
QID_TEXT = re.compile(r"[Qq][1-9][0-9]*")
POSITIONS_SHOWN = 5
DECODE_ROUNDS = 20
REVIEW_ROLES = tuple(json.loads((SCHEMA_DIR / "ReviewEntry.schema.json").read_text(encoding="utf-8"))
                     ["properties"]["role"]["enum"])


class ReviewError(Exception):
    pass


def positions(found: list[int]) -> str:
    """The first `POSITIONS_SHOWN` list positions, for an error message: indexes, never IDs."""
    shown = ", ".join(str(i) for i in found[:POSITIONS_SHOWN])
    return f"positions {shown}" + (", ..." if len(found) > POSITIONS_SHOWN else "")


def qids(text: str) -> set[str]:
    """Every QID in `text`, upper-cased, after undoing percent-encoding until the text stops changing: `q1`,
    `%511` and `%25511` all give `Q1`. Text that still changes after `DECODE_ROUNDS` rounds, or still holds
    `%25`, is refused with a count and never echoed."""
    for _ in range(DECODE_ROUNDS):
        decoded = unquote(text)
        if decoded == text:
            break
        text = decoded
    else:
        if unquote(text) != text:
            raise ReviewError(f"1 value is percent-encoded more than {DECODE_ROUNDS} levels deep; it cannot be checked for QIDs")
    if "%25" in text:
        raise ReviewError("1 value still holds an encoded percent sign after decoding; it cannot be checked for QIDs")
    return {m.group().upper() for m in QID_TEXT.finditer(text)}


def on_wikidata(url: str) -> bool:
    """True for a URL whose parsed host is `wikidata.org` or ends in `.wikidata.org`, in any case; a lookalike
    such as `notwikidata.org` or `wikidata.org.example.com` is another site, and its QIDs are checked as usual."""
    host = (urlsplit(url).hostname or "").lower().rstrip(".")  # `www.wikidata.org.` is the same host
    return host == "wikidata.org" or host.endswith(".wikidata.org")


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
    found = qids(data.decode("utf-8", errors="replace")) & barred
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
    wikidata = [i for i, r in enumerate(records) if on_wikidata(r["basis"])]
    if wikidata:
        raise ReviewError(f"{len(wikidata)} review entries cite a Wikidata page as their basis ({positions(wikidata)})")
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
    try:
        tmp.write_bytes(data)
        atomic.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def snapshot_events(events_path: Path) -> Path:
    """`events_path` when its stage's report says it came from a snapshot, else `ReviewError`."""
    from pipeline.events.stage import REPORT_FILE  # here: the stage imports this module
    report = events_path.with_name(REPORT_FILE)
    try:
        from_snapshot = json.loads(report.read_text(encoding="utf-8")).get("snapshot") is True
    except (OSError, json.JSONDecodeError):
        from_snapshot = False
    if not from_snapshot:
        raise ReviewError("the default stage is not from a snapshot (a verify leaves the fixture stage there); "
                          "run the full build first, or name the staged events with --events")
    return events_path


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
    if on_wikidata(basis):
        raise ReviewError("the basis is a Wikidata page; cite the source the review checked against")
    foreign = qids(basis) - {own_qid(event_id)}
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
    a.add_argument("--basis", required=True,
                   help="the https URL the review checked against. It must be a source independent of the event's "
                        "own: a wikidata.org or *.wikidata.org host is refused. The host rule keeps a review's source "
                        "independent; barred QIDs are caught by the QID check on every basis")
    a.add_argument("--role", required=True, choices=REVIEW_ROLES, help="the reviewer's role, never a name")
    a.add_argument("--date", default=datetime.date.today().isoformat(), help="the review day (default: today)")
    a.add_argument("--events", type=Path, default=None,
                   help="staged events (default: data/stage/wikidata/events.json, only when that stage is from a snapshot)")
    r = sub.add_parser("remove", help="remove the review of one event")
    r.add_argument("id")
    args = parser.parse_args(argv)
    try:
        if args.command == "add":
            events = args.events if args.events is not None else snapshot_events(STAGE_EVENTS)
            records = add(args.file, events, args.id, args.basis, args.role, args.date)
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
