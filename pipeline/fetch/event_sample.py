"""The event fixtures: a real sample of the snapshot's Wikidata events (issue #49, design 3.5).

The sample holds every acceptance-criteria item in `AC_ITEMS`, then items dated 1400 to 1600 taken
round-robin across the ten macro-regions (design 3.7), each region's items ranked by sitelinks, until
the sample holds `events` items. An item is dated 1400 to 1600 when one of its date rows has a year
in that range; its region is the region of its best coordinate (`best_coordinate`).

For the sampled items the cut keeps their item rows, their link rows, the linked-humans rows of their
link values, the people rows of linked people (the snapshot holds only people with a recorded death
date, decision B6), the superclass rows of their classes, and the `wbgetentities` entities of the items
and of every entity their place, participant, creator and related-event links name. Labels are cut to
the chain languages of design 3.10 unless an entity has none of them, in which case its fallback
labels stay.

Every file is a zip with one member and one JSON object per line, sorted by QID: `{"id", "rows"}`
for query-service rows grouped per subject (`sparql.group_rows`), and the entity itself for
entities. Nothing is invented: every value is a snapshot value, and only whole rows, labels and
entities are left out.

The linked-humans file (`linked-humans.jsonl.zip`, issue #50) holds, per link value of the sampled items'
human-link properties (`sparql.HUMAN_LINK_PROPERTIES`), the rows the archive's linked-humans store holds
for it. A human whose P570 does not count has no row there (decision B6), so the file adds no QID: such
a value stays what the archive keeps of it, a bare QID in its item's link rows.
"""

import io
import json
import re
import zipfile
from pathlib import Path

from pipeline import canonical

from . import events, regions, sparql, wikidata
from .http import FetchError
from .sources import natural_earth_file, read_geojson

FROM_YEAR, TO_YEAR = 1400, 1600
DEFAULT_EVENTS = 3000
DIR = events.EVENTS_DIR

# Items an acceptance criterion names (design section 4). Each must be in the snapshot; the cut fails
# otherwise. The AC-23, AC-25 and AC-32 items were chosen from the snapshot by the properties
# `check_ac_items` tests (`AC_CHECKS`), which the cut checks again on every run.
# AC-26's Acts of Union 1707 (Q193515) is not here: it has no P625 or P276, so decision B3 keeps it out
# of the snapshot. Its calendar evidence is `fixtures/raw/calendar/` (design 3.5 names the files).
AC_ITEMS = events.AC_ITEMS
# The property each chosen AC item was picked for (`check_ac_items`), checked again on every cut.
# With `mul` in the chain no kept item falls back to Chinese any more, so the second AC-32 item is one
# with no Italian or English label at all (AC-32: "an item with no Italian or English label is still shipped").
AC_CHECKS = {"Q273348": "AC-23", "Q12512": "AC-25", "Q4187393": "AC-32-en", "Q103872": "AC-32-no-it-en"}

# Links whose target entities the fixtures keep: places, people and agents, related events.
ENTITY_LINKS = ("P276", "P17", "P710", "P170", "P50", "P84", "P361", "P155", "P156", "P1366")
# The fixture file of the linked-humans rows, `{"id": <value QID>, "rows": [{"deadHuman", "value"}]}` per line.
HUMANS_FILE = "linked-humans"


year_of = events.year_of


def best_coordinate(rows: list[dict]) -> tuple[float, float]:
    """`(lon, lat)`: the item's own coordinate before one through a P276 place, better rank first."""
    _, _, lon, lat = min(events.coordinate_key(r) for r in rows)
    return lon, lat


def files_of(lock: dict, raw: Path, name: str) -> list[Path]:
    entry = next(e for e in lock["sources"] if e["id"] == "src:wikidata")
    # Exactly `<name>-NNNN.jsonl`: `item-links-0001.jsonl` must not match a store named `item-links-v2`.
    pattern = re.compile(rf"{re.escape(DIR)}/{re.escape(name)}-\d{{4}}\.jsonl")
    return [raw / f["path"] for f in sorted(entry["files"], key=lambda f: f["path"]) if pattern.fullmatch(f["path"])]


def grouped(paths: list[Path], subject: str, keep) -> dict[str, list[dict]]:
    """Rows of the stored bodies grouped per subject, for subjects `keep(qid)` accepts."""
    return sparql.group_rows((r for r in events.store_rows(paths, subject)
                              if (q := sparql.qid(r[subject])) and keep(q)), subject)


def select(items: dict[str, list[dict]], index: regions.RegionIndex, n: int, ac: list[str]) -> tuple[list[str], dict]:
    """The AC items, then round-robin across the regions by sitelinks, to `n` items in all."""
    queues: dict[str, list[tuple[int, tuple, str]]] = {r: [] for r in regions.REGIONS}
    region_of = {}
    for q, rows in items.items():
        region_of[q] = index.region_of(*best_coordinate(rows))
        if q not in ac:
            sitelinks = max(int(r["sitelinks"]) for r in rows)
            queues[region_of[q]].append((-sitelinks, sparql.qid_key(q), q))
    for queue in queues.values():
        queue.sort()
    chosen = list(ac)
    depth = 0
    while len(chosen) < n and any(depth < len(q) for q in queues.values()):
        for region in regions.REGIONS:
            if len(chosen) < n and depth < len(queues[region]):
                chosen.append(queues[region][depth][2])
        depth += 1
    counts = {r: sum(1 for q in chosen if region_of[q] == r) for r in regions.REGIONS}
    return sparql.sorted_qids(chosen), counts


def chain_labels(entity: dict) -> set[str]:
    return set(entity.get("labels") or {}) & set(wikidata.LABEL_LANGUAGES)


def cut_entity(entity: dict, fallback: dict | None) -> dict:
    """Labels and descriptions in the chain languages; an entity with no chain label keeps its fallback labels."""
    if "missing" in entity:
        return entity
    out = dict(entity)
    if not chain_labels(entity) and fallback is not None:
        out["labels"] = fallback.get("labels") or {}
    else:
        out["labels"] = {k: v for k, v in (entity.get("labels") or {}).items() if k in wikidata.LABEL_LANGUAGES}
    out["descriptions"] = {k: v for k, v in (entity.get("descriptions") or {}).items() if k in wikidata.LABEL_LANGUAGES}
    return out


def check_ac_items(chosen: dict, items: dict, links: dict, entities: dict) -> None:
    """Fails unless every chosen AC item still has the property it was chosen for."""
    def years(rows, prop, var="time"):
        return {year_of(r[var]) for r in rows if r.get("prop") in (prop, f"{sparql.ENTITY}{prop}") and var in r}

    for q, ac in chosen.items():
        labels = {k: v["value"] for k, v in (entities.get(q, {}).get("labels") or {}).items()}
        if ac == "AC-23":
            ok = 1494 in years(items.get(q, []), "P580") and 1559 in years(links.get(q, []), "P582")
        elif ac == "AC-25":
            ok = any("'" in labels.get(lang, "") for lang in ("en", "it"))
        elif ac == "AC-32-en":
            ok = set(labels) & set(wikidata.LABEL_LANGUAGES) == {"en"}
        elif ac == "AC-32-no-it-en":
            ok = bool(set(labels) & set(wikidata.LABEL_LANGUAGES)) and not {"it", "en"} & set(labels)
        else:
            raise FetchError(f"{q}: unknown AC check {ac}")
        if not ok:
            raise FetchError(f"{q} no longer has the property {ac} chose it for")


def lines(records: dict[str, object], wrap: bool) -> bytes:
    keys = sparql.sorted_qids(records)
    return "".join(canonical.dumps({"id": q, "rows": records[q]} if wrap else records[q]) + "\n"
                   for q in keys).encode("utf-8")


def iter_zip_lines(path: Path):
    """The JSON objects of a one-member fixture zip, one per line."""
    with zipfile.ZipFile(path) as z:
        (name,) = z.namelist()
        with z.open(name) as fh:
            for line in io.TextIOWrapper(fh, encoding="utf-8"):
                yield json.loads(line)


def cut(lock: dict, raw: Path, tmp: Path, n_events: int, record) -> dict:
    """Writes the event fixtures into `tmp/wikidata/events/` and returns the cut summary for the lock."""
    ac_qids = sparql.sorted_qids(AC_ITEMS)
    item_files = files_of(lock, raw, "items")
    index = regions.RegionIndex(read_geojson(raw / natural_earth_file(regions.ADMIN0_LAYER))["features"])
    kept, _ = events.scan_items(item_files, index)  # threshold, AC items and region floor, read as the refresh does
    in_window = set(ac_qids)
    for r in events.store_rows(item_files, "item"):
        if FROM_YEAR <= year_of(r["time"]) <= TO_YEAR and (q := sparql.qid(r["item"])) in kept:
            in_window.add(q)
    items = grouped(item_files, "item", in_window.__contains__)
    absent = [q for q in ac_qids if q not in items]
    if absent:
        raise FetchError(f"the snapshot has no item rows for the AC items {', '.join(absent)}")
    chosen, per_region = select(items, index, max(n_events, len(ac_qids)), ac_qids)
    keep = set(chosen)
    items = {q: items[q] for q in chosen}
    links = grouped(files_of(lock, raw, events.LINKS_STORE), "item", keep.__contains__)

    people_all = grouped(files_of(lock, raw, events.PEOPLE_STORE), "person", lambda q: True)
    # B6: only link values the linked-humans query allowed; a human among them only with a person record.
    allowed = events.read_allowed(files_of(lock, raw, events.HUMANS_STORE))
    targets, classes, values = set(), set(), set()
    for rows in links.values():
        for r in rows:
            v = sparql.qid(r.get("value", ""))
            if v is None:
                continue
            prop = r["prop"].removeprefix(sparql.ENTITY)
            if prop == "P31":
                classes.add(v)
            elif prop in sparql.HUMAN_LINK_PROPERTIES:
                values.add(v)
            if prop in ENTITY_LINKS and v in allowed and (not allowed[v] or v in people_all):
                targets.add(v)
    humans = grouped(files_of(lock, raw, events.HUMANS_STORE), "value", values.__contains__)
    people = {q: rows for q, rows in people_all.items() if q in targets}

    supers = grouped(files_of(lock, raw, "classes"), "class", lambda q: True)
    class_rows, frontier = {}, set(classes)
    for _ in range(4):
        found = set()
        for c in frontier:
            if c in supers and c not in class_rows:
                class_rows[c] = supers[c]
                found |= {sparql.qid(r["superclass"]) for r in supers[c]} - {None}
        frontier = found - set(class_rows)

    wanted = keep | targets
    fallback = {q: e for q, e in events.iter_entities(files_of(lock, raw, events.FALLBACK_STORE)) if q in wanted}
    entities = {q: cut_entity(e, fallback.get(q)) for q, e in events.iter_entities(files_of(lock, raw, events.ENTITIES_STORE))
                if q in wanted}
    missing = sorted(wanted - set(entities), key=sparql.qid_key)
    if missing:
        raise FetchError(f"the snapshot has no entity for {', '.join(missing[:20])}")
    check_ac_items(AC_CHECKS, items, links, entities)

    revisions_path = raw / events.REVISIONS_FILE
    revisions = json.loads(revisions_path.read_text(encoding="utf-8")) if revisions_path.is_file() else {}

    out = tmp / DIR
    for name, records, wrap in (("items", items, True), ("links", links, True), ("people", people, True),
                                ("classes", class_rows, True), ("entities", entities, False),
                                (HUMANS_FILE, humans, True)):
        rel = f"{DIR}/{name}.jsonl.zip"
        canonical.write_zip(tmp / rel, f"{name}.jsonl", lines(records, wrap))
        record("src:wikidata", rel)
    canonical.write(out / "first-revisions.json", {q: revisions[q] for q in sparql.sorted_qids(revisions) if q in wanted})
    record("src:wikidata", events.REVISIONS_FILE)
    return {"years": [FROM_YEAR, TO_YEAR], "events": n_events, "items": len(items), "regions": per_region,
            "acItems": {q: AC_ITEMS[q] for q in ac_qids},
            "entities": len(entities), "people": len(people), "classes": len(class_rows), "linkedHumans": len(humans)}
