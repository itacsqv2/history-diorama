"""The guided journeys, `journeys/<id>.json` and `journeys/index.json` (issue #271; design section 1).

A journey is one JSON file in the repository, written by a curator and reviewed like data: `journeys/<id>.json`
(`Journey` in `packages/schema`). The build reads the folder, checks every file against the data it has just
published, and writes the files as canonical JSON to `journeys/<id>.json`, plus `journeys/index.json`
(`JourneyIndex`: id, title, step count, first and last year), which the app reads when the reader opens the list.

**The check.** Nothing is invented, so a file that breaks any of these fails the build, with the file, the step and the rule:

- it is a valid `Journey` (`validate_file`): at most `MAX_STEPS` steps, a note of at most `NOTE_MAX` characters in each
  language, at most 3 polities and 6 cites a step, no unknown key, and a note always has a cite;
- the file name is the journey `id`;
- every `select` is a published event, and every `polities` and `cites` entry is a published record (a detail of the
  shards or a polity of the era labels) or a published source;
- `t` of a step falls inside the selected event's interval, widened by the event's `precisionYears` on both sides
  (an event with no end is still running, so it has no upper bound);
- the published file is at most `MAX_BYTES` bytes.

**When it runs.** After the events, details and sources are written, like the search index: the check reads the published
folder, so "exists in the published data" is literal. A fixtures build reads `fixtures/journeys/` (empty), a snapshot build reads
`journeys/` at the repository root (`journeys_dir`); an empty folder writes an index with no journeys. The folder has a size cap
of its own, `budget.JOURNEYS_CAP`, and no reserve in the events cap, like `media/` (#130): the total cap holds the files.

    python -m pipeline.publish.journeys [public/data folder]

checks the journeys of the repository against a finished build (default `app/public/data`) and prints one line each.
"""

import json
import sys
from pathlib import Path

from pipeline import canonical
from pipeline.fetch.sources import ROOT
from pipeline.schema import validate_file

from . import guard, shards

FOLDER = "journeys"
INDEX_PATH = f"{FOLDER}/index.json"
SOURCE_DIR = ROOT / "journeys"
FIXTURES_DIR = ROOT / "fixtures" / "journeys"
MAX_STEPS = 12  # JOURNEY_MAX_STEPS
NOTE_MAX = 140  # JOURNEY_NOTE_MAX
MAX_BYTES = 8192  # JOURNEY_MAX_BYTES
ERRORS_SHOWN = 5


class JourneyError(Exception):
    pass


class Known:
    """What a journey may name: the published events with their interval, the other published records, the sources."""

    def __init__(self, events: dict[str, tuple[float, float | None, float]], ids: set[str]):
        self.events = events
        self.ids = ids


def journeys_dir(snapshot: bool) -> Path:
    """The folder of journey files: the repository's for a snapshot build, the fixtures' own otherwise."""
    return SOURCE_DIR if snapshot else FIXTURES_DIR


def known_data(folder: Path) -> Known:
    """The events, records and sources of a finished build folder (or its temporary folder)."""
    events: dict[str, tuple[float, float | None, float]] = {}
    for path in sorted((folder / "events").glob("*.json")):
        doc = json.loads(path.read_text(encoding="utf-8"))
        if doc.get("kind") != "HistoricalEvent":
            continue
        for r in doc["records"]:
            interval = r["interval"]
            events[r["id"]] = (interval["start"], interval.get("end"), r["precisionYears"])
    ids = guard.published_ids(folder) | set(events)
    for path in sorted((folder / "polities").glob("*.labels.json")):
        ids |= {f["properties"]["e"] for f in json.loads(path.read_text(encoding="utf-8"))["features"]}
    ids |= {r["id"] for r in json.loads((folder / "sources.json").read_text(encoding="utf-8"))["records"]}
    return Known(events, ids)


def check_journey(doc, name: str, known: Known) -> list[str]:
    """The problems of one journey `doc` read from the file `name` (`<id>.json`), as short sentences. Empty when it passes."""
    errors = validate_file("Journey", doc)
    if errors:
        return [f"{e['kind']} at {e['path'] or '/'}: {e['message']}" for e in errors]
    problems: list[str] = []
    if name != f"{doc['id']}.json":
        problems.append(f"the file is named {name}, but its id is {doc['id']}")
    for i, step in enumerate(doc["steps"], start=1):
        where = f"step {i}"
        event = known.events.get(step["select"])
        if event is None:
            problems.append(f"{where}: select {step['select']} is not a published event")
        else:
            start, end, precision = event
            if step["t"] < start - precision or (end is not None and step["t"] > end + precision):
                until = "now" if end is None else f"{end}"
                problems.append(f"{where}: t {step['t']} is outside {step['select']}, {start} to {until} with precision {precision}")
        for key in ("polities", "cites"):
            for ref in step.get(key, []):
                if ref not in known.ids:
                    problems.append(f"{where}: {key} entry {ref} is not a published record or source")
    size = len((canonical.dumps(doc) + "\n").encode("utf-8"))
    if size > MAX_BYTES:
        problems.append(f"the published file is {size:,} B, over the {MAX_BYTES:,} B cap")
    return problems


def index_row(doc: dict) -> dict:
    years = [s["t"] for s in doc["steps"]]
    return {"id": doc["id"], "title": doc["title"], "steps": len(doc["steps"]), "firstYear": min(years), "lastYear": max(years)}


def read_folder(folder: Path) -> list[tuple[str, object]]:
    """`(file name, document)` of every `*.json` in `folder`, sorted by name. A missing folder holds none."""
    out = []
    for path in sorted(folder.glob("*.json")) if folder.is_dir() else []:
        try:
            out.append((path.name, json.loads(path.read_text(encoding="utf-8"))))
        except (UnicodeDecodeError, json.JSONDecodeError) as e:
            raise JourneyError(f"{path.name} is not UTF-8 JSON ({e})") from None
    return out


def publish(out: Path, folder: Path) -> dict:
    """Checks the journeys of `folder` against the build in `out`, then writes them and the index into `out`.
    Raises `JourneyError` with every problem found. Returns `{"journeys": n, "steps": n, "bytes": n}`."""
    files = read_folder(folder)
    known = known_data(out)
    problems = [f"{name}: {p}" for name, doc in files for p in check_journey(doc, name, known)]
    if problems:
        shown = "; ".join(problems[:ERRORS_SHOWN]) + (f"; and {len(problems) - ERRORS_SHOWN} more" if len(problems) > ERRORS_SHOWN else "")
        raise JourneyError(f"{len(problems)} journey problems: {shown}")
    docs = sorted((doc for _, doc in files), key=lambda d: d["id"])
    ids = [d["id"] for d in docs]
    if len(set(ids)) != len(ids):
        raise JourneyError("two journey files share one id")
    for doc in docs:
        canonical.write(out / FOLDER / f"{doc['id']}.json", doc)
    index = {"schemaVersion": 1, "kind": "JourneyIndex", "journeys": [index_row(d) for d in docs]}
    errors = validate_file("JourneyIndex", index)
    if errors:
        raise JourneyError(f"{INDEX_PATH} is invalid: {errors[:ERRORS_SHOWN]}")
    canonical.write(out / INDEX_PATH, index)
    written = sum(f.stat().st_size for f in (out / FOLDER).glob("*.json"))
    return {"journeys": len(docs), "steps": sum(len(d["steps"]) for d in docs), "bytes": written}


def report_line(counts: dict) -> str:
    return f"journeys: {counts['journeys']} files, {counts['steps']} steps, {counts['bytes']:,} B"


def main(argv: list[str] | None = None) -> int:
    """Checks the repository's journeys against a finished build folder, without writing anything."""
    args = sys.argv[1:] if argv is None else argv
    folder = Path(args[0]) if args else ROOT / "app" / "public" / "data"
    try:
        known, files = known_data(folder), read_folder(SOURCE_DIR)
    except (OSError, JourneyError) as e:
        print(f"journeys FAILED: {e}", file=sys.stderr)
        return 1
    failed = 0
    for name, doc in files:
        problems = check_journey(doc, name, known)
        failed += bool(problems)
        print(f"{name}: " + ("ok" if not problems else "; ".join(problems)))
    print(f"journeys: {len(files)} files, {failed} failing against {folder}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
