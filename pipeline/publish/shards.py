"""Detail shards: `details/00.json` to `details/ff.json` (issue #53, PR 2; design 3.5; #48 `DetailShard`).

**What is published** (decision 5). Every event written to at least one chunk; every place with at least
one of those events; every person a published event lists in `personIds`; and every Cliopatria polity
entity (relation-only entities excluded).

**One detail per published record**, in the shard named by `shard_key(id)`. All 256 files are written; a
shard with no detail holds `records: []`. A detail holds:

- `record`: the full record. An event keeps its `description`, which the chunks omit (decision 1), and
  lists only published records in `relatedIds`. A place lists only its published events in `eventIds`.
  Nothing else changes.
- `relationships`: every relationship of the stage from or to the record whose two ends are both
  published. Places get none to the entities that contain them: the place view (#58) computes that.
- `relatedEvents`: an event's `relatedIds`, a place's `eventIds`, or the events that list a person in
  `personIds` or an entity in `entityIds`. Only published events, each once, in ID order, with the
  keys of the chunks that hold it, sorted.
- `spatialEvents` (entities only, #125): the published events that took place inside the polity's borders
  while it held them (`spatial.matches`), with their chunk keys and the merged `years` of the match as
  `{start, end}` ranges. An event already in `relatedEvents` is left out. In ID order; the field is
  omitted when empty.

**Description trim** (decision 1). With `trim`, every event description keeps only `it`, `en` and `mul`
when present; a description left empty is not written. Text is never cut short.

Records in a shard are in `id_key` order and relationships in from, to and type order. The detail
text is assembled from canonical pieces, so it equals `canonical.dumps` of the same detail (a test checks
this), and each record is encoded once per publish.
"""

import json

from pipeline import canonical
from pipeline.events import labels
from pipeline.events.records import id_key
from pipeline.schema import shard_key

SHARD_KEYS = tuple(f"{i:02x}" for i in range(256))
FOLDER = "details"
HEAD = b'{"kind":"DetailShard","records":['
TAIL = b'],"schemaVersion":1}\n'


def path_of(key: str) -> str:
    return f"{FOLDER}/{key}.json"


def trimmed(event: dict) -> dict:
    """The event with its description cut to `it`, `en` and `mul` (decision 1), whole texts only."""
    if "description" not in event:
        return event
    kept = {lang: text for lang, text in event["description"].items() if lang in labels.PRIMARY}
    out = {k: v for k, v in event.items() if k != "description"}
    return {**out, "description": kept} if kept else out


def spatial_counts(files: dict[str, bytes]) -> dict:
    """What the detail shards of `files` hold in `spatialEvents` (#125): the entities with the field, the entries,
    the year ranges, and the bytes of the field's text."""
    entities = entries = ranges = size = 0
    for path, data in files.items():
        if not path.startswith(FOLDER + "/"):
            continue
        for d in json.loads(data)["records"]:
            if "spatialEvents" in d:
                entities += 1
                entries += len(d["spatialEvents"])
                ranges += sum(len(s["years"]) for s in d["spatialEvents"])
                size += len(f',"spatialEvents":{canonical.dumps(d["spatialEvents"])}'.encode("utf-8"))
    return {"entities": entities, "entries": entries, "ranges": ranges, "bytes": size}


def relationship_order(r: dict) -> tuple:
    return (id_key(r["fromId"]), id_key(r["toId"]), r["type"])


class Details:
    """The inputs of the detail shards, encoded once; `files` builds the shards for one published set."""

    def __init__(self, events: list[dict], places: list[dict], people: list[dict], entities: list[dict],
                 relationships: list[dict], spatial: dict[str, dict[str, list[tuple[float, float]]]] | None = None,
                 photos: dict[str, dict] | None = None):
        self.spatial = spatial or {}
        self.photos = photos or {}  # the `photo` (and `photos`) fields by event, place, entity or person ID (#130, #279, #291), detail records only
        self.events = {e["id"]: e for e in events}
        self.places = places
        self.people = {p["id"]: p for p in people}
        self.entities = entities
        self.relationships = sorted(relationships, key=relationship_order)
        self.entity_ids = {e["id"] for e in entities}
        self._event_text: dict[tuple, str] = {}
        self._static = {e["id"]: canonical.dumps({**e, **self.photos[e["id"]]} if e["id"] in self.photos else e)
                        for e in entities}

    def event_text(self, event_id: str, trim: bool, ids: set[str]) -> str:
        """The event's canonical record, its description trimmed with `trim` and its `relatedIds` cut to the
        published `ids`. Cached per kept `relatedIds`, so most events are encoded once."""
        e = self.events[event_id]
        related = tuple(i for i in e["relatedIds"] if i in ids)
        key = (event_id, trim, related)
        if key not in self._event_text:
            record = trimmed(e) if trim else e
            if event_id in self.photos:
                record = {**record, **self.photos[event_id]}
            if len(related) != len(e["relatedIds"]):
                record = {**record, "relatedIds": list(related)}
            self._event_text[key] = canonical.dumps(record)
        return self._event_text[key]

    def published(self, event_ids: set[str]) -> tuple[list[dict], list[str], set[str]]:
        """`(places with their published eventIds, people IDs, every published ID)` for these events."""
        places = []
        for p in self.places:
            kept = [i for i in p["eventIds"] if i in event_ids]
            if kept:
                places.append({**p, "eventIds": kept})
        people = sorted({i for e in event_ids for i in self.events[e]["personIds"] if i in self.people}, key=id_key)
        ids = set(event_ids) | {p["id"] for p in places} | set(people) | self.entity_ids
        return places, people, ids

    def files(self, event_ids: set[str], members: dict[str, list[str]], trim: bool = False) -> dict[str, bytes]:
        """`{details/<key>.json: bytes}` for all 256 shards, given the published events and the chunk
        membership `{chunk key: IDs}`."""
        chunks_of: dict[str, list[str]] = {}
        for key in sorted(members):
            for i in members[key]:
                chunks_of.setdefault(i, []).append(key)
        places, people, ids = self.published(event_ids)
        rels: dict[str, list[dict]] = {}
        for r in self.relationships:
            if r["fromId"] in ids and r["toId"] in ids:
                rels.setdefault(r["fromId"], []).append(r)
                if r["toId"] != r["fromId"]:
                    rels.setdefault(r["toId"], []).append(r)
        citing: dict[str, set[str]] = {}
        for e in event_ids:
            for i in (*self.events[e]["personIds"], *self.events[e]["entityIds"]):
                citing.setdefault(i, set()).add(e)

        def related(candidates) -> list[dict]:
            return [{"id": i, "chunks": chunks_of[i]} for i in sorted(set(candidates) & event_ids, key=id_key)]

        details: list[tuple[str, str]] = []  # (id, canonical detail text)

        def spatial(entity: str, linked: list[dict]) -> list[dict]:
            """The entity's published spatial matches that `linked` does not already list, in ID order."""
            listed = {r["id"] for r in linked}
            return [{"id": i, "chunks": chunks_of[i], "years": [{"start": a, "end": b} for a, b in years]}
                    for i, years in self.spatial.get(entity, {}).items() if i in event_ids and i not in listed]

        def add(record_id: str, kind: str, record_text: str, related_events: list[dict],
                spatial_events: list[dict] = ()) -> None:
            own = sorted(rels.get(record_id, []), key=relationship_order)
            extra = f',"spatialEvents":{canonical.dumps(list(spatial_events))}' if spatial_events else ""
            text = (f'{{"id":{canonical.dumps(record_id)},"kind":"{kind}","record":{record_text},'
                    f'"relatedEvents":{canonical.dumps(related_events)},"relationships":{canonical.dumps(own)}{extra}}}')
            details.append((record_id, text))

        for e in event_ids:
            add(e, "event", self.event_text(e, trim, ids), related(self.events[e]["relatedIds"]))
        for p in places:
            add(p["id"], "place", canonical.dumps({**p, **self.photos[p["id"]]} if p["id"] in self.photos else p),
                related(p["eventIds"]))
        for i in people:
            add(i, "person", canonical.dumps({**self.people[i], **self.photos[i]} if i in self.photos else self.people[i]),
                related(citing.get(i, ())))
        for ent in self.entities:
            linked = related(citing.get(ent["id"], ()))
            add(ent["id"], "entity", self._static[ent["id"]], linked, spatial(ent["id"], linked))
        by_shard: dict[str, list[tuple[str, str]]] = {k: [] for k in SHARD_KEYS}
        for record_id, text in details:
            by_shard[shard_key(record_id)].append((record_id, text))
        out = {}
        for key in SHARD_KEYS:
            texts = [t for _, t in sorted(by_shard[key], key=lambda d: id_key(d[0]))]
            out[path_of(key)] = HEAD + ",".join(texts).encode("utf-8") + TAIL
        return out
