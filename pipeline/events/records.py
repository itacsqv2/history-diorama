"""Stage 6 of the event build: the records and their IDs (issue #50, plan section 2).

The stage takes each item stage 2 kept, classifies it (stage 3) and decides which records it yields:

- A **non-place item** yields one event, `wd:<QID>`, from its first date property of P585, P580, P571
  (`ItemDates.event_property`).
- A **place** yields the place, `wd:<QID>`, and one event per date property it has,
  `wd:<QID>#<property>` (P585, P580, P571). The place's `interval` is `{start}` of its P571 bucket, with
  no `end`; a place with no P571 has no interval.
- A **Cliopatria entity** yields one event per date property, `wd:<QID>#<property>`, and no place, even
  when the place rules match it (amendment 5). Its entity record comes from the polity build.

**Dropped records.** Stage 2 already dropped items with no date (`no-date`) or no coordinate
(`no-coordinate`). This stage then drops, for the first of these that applies:

1. `before-first-year`, one entry per event ID: a non-place item's single event when its selected
   property is flagged in `ItemDates.before_first_year`, with no fallback to another property; a place's
   or entity's `#<property>` event for each flagged property. A place keeps its record.
2. `inverted-interval`, one entry per event ID, the same way: a P580 event whose P582 end bucket ends
   at or before the start of its P580 bucket (the 2026-12-10 snapshot's `wd:Q714820` has P580 2005 and
   P582 1877). The lead's rule: drop the event and count it; list its ID only when the item is not a
   human (P31 Q5), otherwise count it only. The items stage excludes P31 Q5 (`sparql.EXCLUDED_CLASSES`;
   0 such items on 2026-12-10), so this check is defensive. If humans ever enter the items store, every
   other list of item IDs (the other drop reasons, `entityWins`, `alternatives`) needs the same rule.
3. `no-domain`, the item: no domain rule matches its classes. Its P31 classes are counted for the report.
4. `no-title`, the item: its label cut leaves no title.

An item left with no event and no place is gone.

**Links.** Stage 5 (`links.link_events`) runs on the kept events, with the QIDs of the kept places and of
the kept non-place items (their `wd:<QID>` event) as `place_qids` and `event_qids`. From the values it
keeps:

- `placeId`: a place's own events take the place. Another event takes a P276 value that is a place of
  this stage: the place its coordinate came through when that is one of them, else the lowest QID. The
  event gets a `located-at` relationship to it, and the place lists the event in `eventIds`.
- `entityIds` and `personIds` follow `links`; a dead human who is also a Cliopatria entity is an entity
  (`links`, "The entity wins over a person"), listed in the report's `entityWinsOverPeople`.
- `relatedIds`: the `wd:<QID>` events of its other link values that are kept non-place items. P361 adds
  `part-of` to that event; P155 (follows) makes the event `successor-of` it; P156 (followed by) and
  P1366 (replaced by) make it `successor-of` the event.

Every event has `sources` `[{sourceId: "src:wikidata", locator: <QID>}]`, `mediaIds` `[]` and
`verification` `unreviewed`. `region`, `relevance` and `minZoom` belong to #51.
"""

from collections import Counter
from dataclasses import dataclass, field

from pipeline.fetch import sparql
from pipeline.schema import wd_id, wd_property_id

from . import classify, dates, labels, links
from .read import Stores

BEFORE_FIRST_YEAR, INVERTED, NO_DOMAIN, NO_TITLE = "before-first-year", "inverted-interval", "no-domain", "no-title"
# The order the report lists dropped records in, and the order the reasons are tested in.
DROP_REASONS = (dates.NO_DATE, dates.NO_COORDINATE, BEFORE_FIRST_YEAR, INVERTED, NO_DOMAIN, NO_TITLE)
HUMAN = "Q5"
SOURCE_ID = "src:wikidata"
LOCATION = "P276"
PART_OF, FOLLOWS, FOLLOWED_BY, REPLACED_BY = "P361", "P155", "P156", "P1366"


def id_key(record_id: str) -> tuple:
    """Sort key of a `wd:` ID: QID number, then the ID text, so `wd:Q9` sorts before `wd:Q10`."""
    qid, _, rest = record_id.removeprefix("wd:").partition("#")
    return (int(qid[1:]), rest) if qid[1:].isdigit() else (float("inf"), record_id)


def relationship_key(r: dict) -> tuple:
    return (id_key(r["fromId"]), id_key(r["toId"]), r["type"])


@dataclass
class Item:
    """One kept item: its dates, classification, cut title and description, and the events it yields."""
    qid: str
    dates: dates.ItemDates
    classification: classify.Classification
    title: labels.Cut
    description: labels.Cut
    events: list[tuple[str, str]]  # (event ID, date property)

    @property
    def is_place(self) -> bool:
        return self.classification.is_place


@dataclass
class Assembled:
    """Stage 6's output. Records are sorted by ID; `dropped` is in `DROP_REASONS` order, then ID order."""
    events: list[dict]
    places: list[dict]
    people: list[dict]
    relationships: list[dict]
    dropped: list[dict]
    entity_wins: list[str]
    unmatched_classes: Counter
    items_without_class: int
    domain_rules_used: set[str]
    place_rules_used: set[str]
    title_rules: dict[str, str | None]  # event ID -> the label-cut step that supplied its title
    dropped_links: dict[str, int]
    dropped_unlisted: Counter = field(default_factory=Counter)  # drops counted without their ID (humans)
    events_by_rule: Counter = field(default_factory=Counter)  # domain rule class -> kept events it decided
    entity_wins_over_people: list[str] = field(default_factory=list)
    alternatives: list[dict] = field(default_factory=list)


def planned_events(qid: str, item: dates.ItemDates, c: classify.Classification) -> list[tuple[str, str]]:
    if c.is_place or c.entity:
        return [(wd_property_id(qid, p), p) for p in dates.DATE_PROPERTIES if p in item.dates]
    return [(wd_id(qid), item.event_property())]


def keep_items(stores: Stores, normalized: dates.Normalized, classifier: classify.Classifier):
    """Stage 3 and the drops of this stage. Returns the kept items and what the report needs of the rest."""
    kept: dict[str, Item] = {}
    dropped = list(normalized.dropped)
    unlisted = Counter()
    unmatched, without_class, entity_wins = Counter(), 0, []
    domain_used, place_used = set(), set()
    for qid, item in normalized.items.items():
        c = classifier.classify(qid, stores.links.get(qid, []))
        if c.entity_wins:
            entity_wins.append(wd_id(qid))
        events = planned_events(qid, item, c)
        for event_id, prop in events:
            if prop in item.before_first_year:
                dropped.append({"id": event_id, "reason": BEFORE_FIRST_YEAR})
        events = [(e, p) for e, p in events if p not in item.before_first_year]
        inverted = [(e, p) for e, p in events if not item.time(p).start < item.time(p).end]
        for event_id, _ in inverted:
            if HUMAN in c.classes:
                unlisted[INVERTED] += 1
            else:
                dropped.append({"id": event_id, "reason": INVERTED})
        events = [x for x in events if x not in inverted]
        if not events and not c.is_place:
            continue
        if c.domain is None:
            dropped.append({"id": wd_id(qid), "reason": NO_DOMAIN})
            unmatched.update(c.classes)
            without_class += not c.classes
            continue
        entity = stores.entities.get(qid) or {}
        title = labels.cut_labels(entity, stores.revisions.get(qid))
        if not title.texts:
            dropped.append({"id": wd_id(qid), "reason": NO_TITLE})
            continue
        domain_used.add(c.domain_rule)
        if c.is_place:
            place_used.add(c.place_rule)
        kept[qid] = Item(qid, item, c, title, labels.cut_descriptions(entity), events)
    order = {r: i for i, r in enumerate(DROP_REASONS)}
    dropped.sort(key=lambda d: (order[d["reason"]], id_key(d["id"])))
    return kept, dropped, unlisted, unmatched, without_class, sorted(entity_wins, key=id_key), domain_used, place_used


def place_of(item: Item, values: links.ItemValues | None, place_qids: frozenset[str]) -> str | None:
    """The QID of the event's place (module docstring, `placeId`)."""
    if item.is_place:
        return item.qid
    candidates = {v for p, v in (values.others if values else []) if p == LOCATION and v in place_qids}
    via = item.dates.coordinate.via if item.dates.coordinate else None
    if via in candidates:
        return via
    return sparql.sorted_qids(candidates)[0] if candidates else None


def related(event_id: str, item: Item, values: links.ItemValues | None, event_qids: frozenset[str]):
    """`(relatedIds, relationships)` of one event to the kept non-place events among its link values."""
    ids, out = set(), []
    for prop, v in (values.others if values else []):
        if v not in event_qids or v == item.qid:
            continue
        other = wd_id(v)
        ids.add(other)
        if prop == PART_OF:
            out.append({"fromId": event_id, "toId": other, "type": "part-of"})
        elif prop == FOLLOWS:
            out.append({"fromId": event_id, "toId": other, "type": "successor-of"})
        elif prop in (FOLLOWED_BY, REPLACED_BY):
            out.append({"fromId": other, "toId": event_id, "type": "successor-of"})
    return sorted(ids, key=id_key), out


def event_record(event_id: str, prop: str, item: Item, link: links.EventLinks, place: str | None,
                 related_ids: list[str]) -> dict:
    c = item.dates.coordinate
    record = {
        "id": event_id,
        "title": item.title.texts,
        **({"description": item.description.texts} if item.description.texts else {}),
        **item.dates.time(prop).fields(),
        "geometry": {"type": "Point", "coordinates": [c.lon, c.lat]},
        **({"placeId": wd_id(place)} if place else {}),
        "entityIds": link.entity_ids,
        "personIds": link.person_ids,
        "domain": item.classification.domain,
        "relatedIds": related_ids,
        "sources": [{"sourceId": SOURCE_ID, "locator": item.qid}],
        "mediaIds": [],
        "verification": "unreviewed",
    }
    return record


def place_record(item: Item, event_ids: list[str]) -> dict:
    c = item.dates.coordinate
    record = {"id": wd_id(item.qid), "names": item.title.texts,
              "point": {"type": "Point", "coordinates": [c.lon, c.lat]},
              "placeType": item.classification.place_type, "eventIds": sorted(event_ids, key=id_key)}
    if "P571" in item.dates.dates:
        record["interval"] = {"start": item.dates.time("P571").start}
    return record


def assemble(stores: Stores, normalized: dates.Normalized, classifier: classify.Classifier,
             clio: dict[str, tuple[tuple[int, int], ...]]) -> Assembled:
    """Stages 3, 5 and 6 over stage 2's output."""
    kept, dropped, unlisted, unmatched, without_class, entity_wins, domain_used, place_used = keep_items(
        stores, normalized, classifier)
    place_qids = frozenset(q for q, i in kept.items() if i.is_place)
    event_qids = frozenset(q for q, i in kept.items() if not i.is_place and not i.classification.entity)
    ctx = links.LinkContext(stores.humans, stores.people, stores.entities, stores.revisions, clio,
                            place_qids=place_qids, event_qids=event_qids)
    planned = [(q, e, i.dates.time(p).fields()["interval"]) for q, i in kept.items() for e, p in i.events]
    linked = links.link_events(planned, stores.links, ctx)

    events, relationships, at_place, title_rules = [], {}, {}, {}

    def add(r: dict) -> None:
        relationships[(r["fromId"], r["toId"], r["type"])] = r

    for qid, item in kept.items():
        values = linked.values.get(qid)
        place = place_of(item, values, place_qids)
        for event_id, prop in item.events:
            link = linked.events[event_id]
            related_ids, extra = related(event_id, item, values, event_qids)
            events.append(event_record(event_id, prop, item, link, place, related_ids))
            title_rules[event_id] = item.title.rule
            for r in [*link.relationships, *extra]:
                add(r)
            if place:
                add({"fromId": event_id, "toId": wd_id(place), "type": "located-at"})
                at_place.setdefault(place, []).append(event_id)
    places = [place_record(i, at_place.get(q, [])) for q, i in kept.items() if i.is_place]
    return Assembled(
        events=sorted(events, key=lambda r: id_key(r["id"])),
        places=sorted(places, key=lambda r: id_key(r["id"])),
        people=sorted(linked.people, key=lambda r: id_key(r["id"])),
        relationships=sorted(relationships.values(), key=relationship_key),
        dropped=dropped, entity_wins=entity_wins, unmatched_classes=unmatched, items_without_class=without_class,
        domain_rules_used=domain_used, place_rules_used=place_used, title_rules=title_rules,
        dropped_links=linked.dropped, alternatives=normalized.alternatives, dropped_unlisted=unlisted,
        events_by_rule=Counter(i.classification.domain_rule for i in kept.values() for _ in i.events),
        entity_wins_over_people=[wd_id(q) for q in sparql.sorted_qids(
            v for values in linked.values.values() for _, v in values.entities if stores.humans.get(v) is True)],
    )
