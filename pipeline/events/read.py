"""Stage 1 of the event build: read the Wikidata item and link rows (issue #50, design 3.5).

Both readers return the same shape, `Stores`: each item's distinct query-service rows, grouped per QID
with `sparql.group_rows`, so an item repeated across slices, kinds or coordinates becomes one entry.
With them come the stores the label and link stages need: the linked-humans answer (QID ->
`deadHuman`), the people rows, the entities of the items and of their allowed link values, and the
first-revision timestamps of the earliest-edition label fallback (design 3.10), and the P279
superclass rows the domain and place rules walk (stage 3), with the English labels of the items' P31
classes for the report.

Decision B6 holds on the way in: a link value without a linked-humans row has no row in any of these
stores, so it can reach no later stage except as the bare QID in its item's link rows.

- `read_snapshot` reads the stored bodies of an extracted snapshot (`data/raw/<id>/`). It keeps only the
  items `events.scan_items` keeps (threshold, AC items and, with a region index, the region floor), so
  the build reads the same set as the refresh (#49), and checks that count against the manifest.
- `read_fixtures` reads the committed fixture zips (`fixtures/raw/wikidata/events/`), which the fixture
  cut already grouped per item.
"""

import json
import re
from dataclasses import dataclass, field
from pathlib import Path

from pipeline.fetch import event_sample, events, sparql
from pipeline.fetch.event_sample import grouped, iter_zip_lines
from pipeline.fetch.sources import FIXTURES
from pipeline.fetch.wikidata import LABEL_LANGUAGES as LANGUAGES

ITEMS_STORE = "items"
CLASSES_STORE = "classes"


class ReadError(Exception):
    pass


@dataclass(frozen=True)
class Stores:
    """`{QID: rows}` of the items stage and of the item-links stage, in QID order, and the stores of stages 4 and 5.

    - `humans`: the linked-humans answer, link value QID -> `deadHuman` (`events.read_allowed`).
    - `people`: `{QID: rows}` of the people stage.
    - `entities`: `{QID: entity}`, `wbgetentities` form, labels already holding the fallback labels when the
      entity has no chain label.
    - `revisions`: `{QID: {site: first-revision timestamp}}` of the Wikipedia sitelinks of those entities.
    - `classes`: `{class QID: superclass rows}`, the P279 rows of the classes store.
    - `class_labels`: `{class QID: English label}` of the items' P31 classes the entities store labels.
    """
    items: dict[str, list[dict]]
    links: dict[str, list[dict]]
    humans: dict[str, bool] = field(default_factory=dict)
    people: dict[str, list[dict]] = field(default_factory=dict)
    entities: dict[str, dict] = field(default_factory=dict)
    revisions: dict[str, dict[str, str]] = field(default_factory=dict)
    classes: dict[str, list[dict]] = field(default_factory=dict)
    class_labels: dict[str, str] = field(default_factory=dict)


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
    items = grouped(item_paths, "item", kept.__contains__)
    links = grouped(store_paths(raw, manifest["linksStore"]), "item", kept.__contains__)
    humans = events.read_allowed(store_paths(raw, events.HUMANS_STORE))
    wanted = set(items) | linked_values(links, humans)
    classes = p31_values(links)
    fallback = {q: e for q, e in events.iter_entities(store_paths(raw, events.FALLBACK_STORE)) if q in wanted}
    entities, class_labels = {}, {}
    for q, e in events.iter_entities(store_paths(raw, events.ENTITIES_STORE)):
        if q in wanted:
            entities[q] = with_fallback(e, fallback.get(q))
        if q in classes and (label := english_label(e)):
            class_labels[q] = label
    revisions_path = raw / events.REVISIONS_FILE
    revisions = json.loads(revisions_path.read_text(encoding="utf-8")) if revisions_path.is_file() else {}
    return Stores(items=items, links=links, humans=humans,
                  people=grouped(store_paths(raw, events.PEOPLE_STORE), "person", humans.get),
                  entities=entities, revisions={q: revisions[q] for q in sparql.sorted_qids(revisions) if q in entities},
                  classes=grouped(store_paths(raw, CLASSES_STORE), "class", lambda q: True), class_labels=class_labels)


def linked_values(links: dict[str, list[dict]], humans: dict[str, bool]) -> set[str]:
    """The QID link values that have a linked-humans row: the only link values any later stage may read (B6)."""
    return {v for rows in links.values() for r in rows if (v := sparql.qid(r.get("value", ""))) in humans}


def p31_values(links: dict[str, list[dict]]) -> set[str]:
    """The P31 class QIDs of the items' link rows. P31 is not a human-link property: its values are classes."""
    return {v for rows in links.values() for r in rows
            if r["prop"].removeprefix(sparql.ENTITY) == "P31" and (v := sparql.qid(r.get("value", "")))}


def english_label(entity: dict) -> str | None:
    entry = (entity.get("labels") or {}).get("en")
    return (entry.get("value") if isinstance(entry, dict) else entry) or None


def with_fallback(entity: dict, fallback: dict | None) -> dict:
    """The entity's labels, descriptions and sitelinks; with no chain label, the fallback store's labels and
    sitelink URLs instead (design 3.10), as `event_sample.cut_entity` writes the fixtures."""
    out = {k: entity[k] for k in ("id", "missing", "labels", "descriptions", "sitelinks") if k in entity}
    if fallback is not None and "missing" not in entity and not set(entity.get("labels") or {}) & set(LANGUAGES):
        out["labels"] = fallback.get("labels") or {}
        out["sitelinks"] = fallback.get("sitelinks") or {}
    return out


def _fixture_file(root: Path, name: str) -> dict[str, list[dict]]:
    path = root / events.EVENTS_DIR / f"{name}.jsonl.zip"
    if not path.is_file():
        raise ReadError(f"{path} is missing")
    records = {line["id"]: line["rows"] for line in iter_zip_lines(path)}
    return {q: records[q] for q in sparql.sorted_qids(records)}


def read_fixtures(root: Path = FIXTURES) -> Stores:
    """The fixture sample's rows (`event_sample.cut`): every item in it, already grouped."""
    humans = {q: any(r.get("deadHuman") == "true" for r in rows)
              for q, rows in _fixture_file(root, event_sample.HUMANS_FILE).items()}
    entities_path = root / events.EVENTS_DIR / "entities.jsonl.zip"
    if not entities_path.is_file():
        raise ReadError(f"{entities_path} is missing")
    revisions_path = root / events.REVISIONS_FILE
    links = _fixture_file(root, "links")
    entities = {e["id"]: e for e in iter_zip_lines(entities_path)}
    class_labels = {q: label for q in p31_values(links) if q in entities and (label := english_label(entities[q]))}
    return Stores(items=_fixture_file(root, "items"), links=links, humans=humans,
                  people=_fixture_file(root, "people"), entities=entities,
                  revisions=json.loads(revisions_path.read_text(encoding="utf-8")) if revisions_path.is_file() else {},
                  classes=_fixture_file(root, CLASSES_STORE), class_labels=class_labels)
