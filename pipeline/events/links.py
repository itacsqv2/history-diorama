"""Stage 5 of the event build: link values, people and decision B6 (issue #50, design 3.5, amendment 3).

The stage reads the item-links rows of the human-link properties (`sparql.HUMAN_LINK_PROPERTIES`) and
sorts every QID value by the linked-humans answer (`read.Stores.humans`, QID -> `deadHuman`):

1. A value with no linked-humans row is dropped from everything: it becomes no person, entity, place,
   relationship or `relatedIds` entry. Such a value may be a human whose P570 does not count, so the
   stage only counts it (`no-linked-humans-row`) and never lists it: no barred QID leaves item-links.
2. A value with `deadHuman: true` becomes a `personIds` entry and a person record only when the people
   store has rows for it that `events.has_death_date` accepts and its entity has a name after the label
   cut. Otherwise it is dropped and counted (`dead-human-without-people-record`, `person-without-name`).
3. A value with `deadHuman: false` becomes an `entityIds` entry when it is a Cliopatria entity, and a
   place or related-event link when stage 3 made it a place or an event (`ItemValues.others`, read by
   `records` for `placeId` and `relatedIds`). Otherwise it is dropped and counted
   (`not-an-entity-place-or-event`).

A value with a linked-humans row whose every statement on the item is deprecated is dropped and
counted (`deprecated`) before rules 2 and 3: Wikidata marks such a statement as wrong.

**The entity wins over a person** (AC-21, amendment 5). Cliopatria names some polities by a ruler's
QID: the fixtures' Charles V (`wd:Q32500`) is both a dead human with a people record and the Cliopatria
entity of his empire. Two records cannot share that ID, so a value that is a Cliopatria entity is an
`entityIds` entry under rule 3 even when it has `deadHuman: true`, and gets no person record. This
holds with or without a people record: a `deadHuman: true` value with no people record that is a
Cliopatria entity is still linked as that entity, because its QID is already a published entity ID
(the polity build). It still never becomes a person, and nothing of the human is read.

Each reason counts distinct `(item, property, value)` links. The report holds these counts only.

**Entities and time** (open question 6). An `entityIds` entry is kept only when the Cliopatria
entity's validity, one of its rows' `[f, t)`, intersects the event's interval: P17 often names a modern
country. The rest are counted per event (`entity-outside-event`).

**Relationships.** From the event to a person or a kept entity: P710 gives `participant`; P170, P50 and
P84 give `created-by`; P361 gives `part-of`. Other properties add only the ID.

**People.** A person record holds `id`, `names` (the label cut of `labels.py`), `death` and `birth` as
`{value, precisionYears}` by the date rule of `dates.select_date`, and `birthPlaceId` or `deathPlaceId`
only when the P19 or P20 value is a place of this stage (`place_qids`, from stage 3): a
non-deprecated statement, Preferred rank first, then the lowest QID.
"""

from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass, field

from pipeline import calendar
from pipeline.fetch import events, sparql
from pipeline.polities.years import validity
from pipeline.schema import intervals_intersect, wd_id
from pipeline.time_model import precision_from_wikidata

from . import dates, labels

HUMAN_LINK_PROPERTIES = sparql.HUMAN_LINK_PROPERTIES
RELATIONSHIP_TYPES = {"P710": "participant", "P170": "created-by", "P50": "created-by", "P84": "created-by",
                      "P361": "part-of"}
BIRTH, DEATH, BIRTH_PLACE, DEATH_PLACE = "P569", "P570", "P19", "P20"

NO_ROW = "no-linked-humans-row"
NO_PEOPLE_RECORD = "dead-human-without-people-record"
NO_NAME = "person-without-name"
NOT_LINKED = "not-an-entity-place-or-event"
DEPRECATED = "deprecated"
OUTSIDE = "entity-outside-event"
DROP_REASONS = (NO_ROW, NO_PEOPLE_RECORD, NO_NAME, NOT_LINKED, DEPRECATED, OUTSIDE)


def _prop(row: dict) -> str:
    return row["prop"].removeprefix(sparql.ENTITY)


def cliopatria_validity(features: Iterable[dict]) -> dict[str, tuple[tuple[int, int], ...]]:
    """`{QID: ([f, t), ...)}` of the Cliopatria rows with a `Wikidata` field, read as `era.read_rows` reads them."""
    found: dict[str, set[tuple[int, int]]] = {}
    for feature in features:
        p = feature["properties"]
        if qid := p.get("Wikidata") or None:
            found.setdefault(qid, set()).add(validity(p["FromYear"], p["ToYear"]))
    return {q: tuple(sorted(found[q])) for q in sparql.sorted_qids(found)}


def _person_date(rows: list[dict], prop: str) -> dict | None:
    kept, _ = dates.select_date(dates.date_values(rows, prop))
    if kept is None:
        return None
    d = kept.date
    out = {"value": d.value, "precisionYears": precision_from_wikidata(d.precision)}
    if d.calendar_note == calendar.NOTE_JULIAN and d.precision == calendar.DAY_PRECISION:
        out["calendarNote"] = d.calendar_note  # a year or month Julian date was never converted: no note
    return out


def _person_place(rows: list[dict], prop: str, place_qids: frozenset[str]) -> str | None:
    candidates = [(events.RANKS.get(r["rank"], 3), sparql.qid_key(q), q) for r in rows
                  if _prop(r) == prop and r["rank"] != dates.DEPRECATED
                  and (q := sparql.qid(r.get("value", ""))) and q in place_qids]
    return min(candidates)[2] if candidates else None


def person_record(qid: str, rows: list[dict], entity: dict | None, revisions: dict | None,
                  place_qids: frozenset[str] = frozenset()) -> tuple[dict | None, str | None]:
    """`(record, None)`, or `(None, reason)` when the rows hold no P570 that counts or the person has no name."""
    if not events.has_death_date(rows):
        return None, NO_PEOPLE_RECORD
    names = labels.cut_labels(entity or {}, revisions).texts
    if not names:
        return None, NO_NAME
    record = {"id": wd_id(qid), "names": names}
    for key, prop in (("birth", BIRTH), ("death", DEATH)):
        if (value := _person_date(rows, prop)) is not None:
            record[key] = value
    for key, prop in (("birthPlaceId", BIRTH_PLACE), ("deathPlaceId", DEATH_PLACE)):
        if (place := _person_place(rows, prop, place_qids)) is not None:
            record[key] = wd_id(place)
    return record, None


@dataclass
class LinkContext:
    """What stage 5 sorts link values by.

    `humans`, `people`, `entities` and `revisions` come from `read.Stores`; `clio` from
    `cliopatria_validity`. `place_qids` and `event_qids` are the QIDs stage 3 made places or events
    (`records`); a birth or death place must be one of `place_qids`.
    """
    humans: dict[str, bool]
    people: dict[str, list[dict]]
    entities: dict[str, dict]
    revisions: dict[str, dict[str, str]]
    clio: dict[str, tuple[tuple[int, int], ...]]
    place_qids: frozenset[str] = frozenset()
    event_qids: frozenset[str] = frozenset()
    _persons: dict[str, tuple[dict | None, str | None]] = field(default_factory=dict, repr=False)

    def person(self, qid: str) -> tuple[dict | None, str | None]:
        """The person record of a `deadHuman: true` value, built once; `(None, reason)` when there is none."""
        if self.humans.get(qid) is not True:
            raise ValueError("a link value has no deadHuman row: decision B6 forbids reading anything of it")
        if qid not in self._persons:
            rows = self.people.get(qid)
            self._persons[qid] = (person_record(qid, rows, self.entities.get(qid), self.revisions.get(qid), self.place_qids)
                                  if rows else (None, NO_PEOPLE_RECORD))
        return self._persons[qid]

    def person_records(self, person_ids: Iterable[str]) -> list[dict]:
        """The person records of the given IDs (the kept events' `personIds`), in QID order."""
        qids = sparql.sorted_qids(i.removeprefix("wd:") for i in person_ids)
        return [self._persons[q][0] for q in qids]


@dataclass
class ItemValues:
    """One item's link values after B6, as `(property, QID)` pairs, and the counts of what was dropped."""
    people: list[tuple[str, str]]
    entities: list[tuple[str, str]]
    others: list[tuple[str, str]]
    dropped: Counter


def sort_values(link_rows: list[dict], ctx: LinkContext) -> ItemValues:
    """Rules 1 to 3 of the module docstring on one item's link rows."""
    statements: dict[tuple[str, str], bool] = {}  # (property, QID) -> has a statement that is not deprecated
    for r in link_rows:
        prop = _prop(r)
        if prop in HUMAN_LINK_PROPERTIES and (v := sparql.qid(r.get("value", ""))):
            statements[(prop, v)] = statements.get((prop, v), False) or r.get("rank") != dates.DEPRECATED
    out = ItemValues([], [], [], Counter())
    for (prop, v), current in sorted(statements.items(), key=lambda kv: (kv[0][0], sparql.qid_key(kv[0][1]))):
        if v not in ctx.humans:
            out.dropped[NO_ROW] += 1
            continue
        if not current:
            out.dropped[DEPRECATED] += 1
            continue
        if v in ctx.clio:
            target = out.entities
        elif ctx.humans[v]:
            record, reason = ctx.person(v)
            if record is None:
                out.dropped[reason] += 1
                continue
            target = out.people
        elif v in ctx.place_qids or v in ctx.event_qids:
            target = out.others
        else:
            out.dropped[NOT_LINKED] += 1
            continue
        target.append((prop, v))
    return out


@dataclass(frozen=True)
class EventLinks:
    """One event's `personIds`, `entityIds`, relationships, and how many entities lay outside its interval."""
    person_ids: list[str]
    entity_ids: list[str]
    relationships: list[dict]
    outside: int


def _ids(qids: Iterable[str]) -> list[str]:
    return [wd_id(q) for q in sparql.sorted_qids(qids)]


def event_links(event_id: str, interval: dict, values: ItemValues, ctx: LinkContext) -> EventLinks:
    """The links of one event of the item, with the entity-time rule (open question 6)."""
    kept_entities = {v for _, v in values.entities
                     if any(intervals_intersect(interval, {"start": f, "end": t}) for f, t in ctx.clio[v])}
    relationships = {(RELATIONSHIP_TYPES[prop], v) for prop, v in values.people if prop in RELATIONSHIP_TYPES}
    relationships |= {(RELATIONSHIP_TYPES[prop], v) for prop, v in values.entities
                      if prop in RELATIONSHIP_TYPES and v in kept_entities}
    return EventLinks(
        person_ids=_ids(v for _, v in values.people),
        entity_ids=_ids(kept_entities),
        relationships=[{"fromId": event_id, "toId": wd_id(v), "type": t}
                       for t, v in sorted(relationships, key=lambda tv: (tv[0], sparql.qid_key(tv[1])))],
        outside=len({v for _, v in values.entities} - kept_entities),
    )


@dataclass
class Linked:
    """Stage 5's output: each event's links, the person records they name, the dropped counts by reason, and
    each item's sorted values, whose `others` give `placeId` and `relatedIds` (`records`)."""
    events: dict[str, EventLinks]
    people: list[dict]
    dropped: dict[str, int]
    values: dict[str, ItemValues] = field(default_factory=dict)


def link_events(planned: Iterable[tuple[str, str, dict]], links: dict[str, list[dict]], ctx: LinkContext) -> Linked:
    """Stage 5 over `(item QID, event ID, interval)` triples. An item's values are sorted and counted once,
    however many events it yields; the entity-time rule runs per event."""
    values: dict[str, ItemValues] = {}
    out: dict[str, EventLinks] = {}
    outside = 0
    for qid, event_id, interval in planned:
        if qid not in values:
            values[qid] = sort_values(links.get(qid, []), ctx)
        out[event_id] = event_links(event_id, interval, values[qid], ctx)
        outside += out[event_id].outside
    dropped = sum((v.dropped for v in values.values()), Counter())
    dropped[OUTSIDE] += outside
    person_ids = {i for e in out.values() for i in e.person_ids}
    return Linked(out, ctx.person_records(person_ids), {r: dropped[r] for r in DROP_REASONS}, values)
