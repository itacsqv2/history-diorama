"""Stage 1 of the event build: read the Wikidata item and link rows (issue #50, design 3.5).

Both readers return the same shape, `Stores`: each item's distinct query-service rows, grouped per QID
with `sparql.group_rows`, so an item repeated across slices, kinds or coordinates becomes one entry.

- `read_snapshot` reads the stored bodies of an extracted snapshot (`data/raw/<id>/`). It keeps only the
  items `events.scan_items` keeps (threshold, AC items and, with a region index, the region floor), so
  the build reads the same set as the refresh (#49), and checks that count against the manifest.
- `read_fixtures` reads the committed fixture zips (`fixtures/raw/wikidata/events/`), which the fixture
  cut already grouped per item.
"""

import json
import re
from dataclasses import dataclass
from pathlib import Path

from pipeline.fetch import events, sparql
from pipeline.fetch.event_sample import grouped, iter_zip_lines
from pipeline.fetch.sources import FIXTURES

ITEMS_STORE = "items"


class ReadError(Exception):
    pass


@dataclass(frozen=True)
class Stores:
    """`{QID: rows}` of the items stage and of the item-links stage, in QID order."""
    items: dict[str, list[dict]]
    links: dict[str, list[dict]]


def store_paths(raw: Path, name: str) -> list[Path]:
    """The files of one body store, `<name>-NNNN.jsonl`, in order. `items-0001.jsonl` is not `items-v2`."""
    folder = raw / events.EVENTS_DIR
    pattern = re.compile(rf"{re.escape(name)}-\d{{4}}\.jsonl")
    return sorted(p for p in folder.glob(f"{name}-*.jsonl") if pattern.fullmatch(p.name))


def read_manifest(raw: Path) -> dict:
    path = raw / events.MANIFEST_FILE
    if not path.is_file():
        raise ReadError(f"{path} is missing: the snapshot has no event manifest")
    return json.loads(path.read_text(encoding="utf-8"))


def read_snapshot(raw: Path, index=None) -> Stores:
    """The kept items' rows from an extracted snapshot. `index` is the region index of the floor."""
    manifest = read_manifest(raw)
    item_paths = store_paths(raw, ITEMS_STORE)
    if not item_paths:
        raise ReadError(f"{raw / events.EVENTS_DIR} holds no {ITEMS_STORE} store")
    kept, _ = events.scan_items(item_paths, index)
    expected = manifest["threshold"]["keptItems"]
    if len(kept) != expected:
        raise ReadError(f"the items stage keeps {len(kept)} items, but the manifest records {expected}; "
                        "read it with the region index the refresh used")
    return Stores(items=grouped(item_paths, "item", kept.__contains__),
                  links=grouped(store_paths(raw, manifest["linksStore"]), "item", kept.__contains__))


def _fixture_file(root: Path, name: str) -> dict[str, list[dict]]:
    path = root / events.EVENTS_DIR / f"{name}.jsonl.zip"
    if not path.is_file():
        raise ReadError(f"{path} is missing")
    records = {line["id"]: line["rows"] for line in iter_zip_lines(path)}
    return {q: records[q] for q in sparql.sorted_qids(records)}


def read_fixtures(root: Path = FIXTURES) -> Stores:
    """The fixture sample's rows (`event_sample.cut`): every item in it, already grouped."""
    return Stores(items=_fixture_file(root, "items"), links=_fixture_file(root, "links"))
