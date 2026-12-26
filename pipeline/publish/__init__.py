"""Design 3.5 step 7 for events: from the event stage to `app/public/data/` (issue #53, PRs 1 to 3).

`run` reads the stage's events, places, people and relationships and the Cliopatria rows, keeps a
relevance-ranked subset of events that fits the events cap (`select`, `budget`), and writes into the
build's temporary output folder:

| File | Kind |
|---|---|
| `events/<key>.json` | `HistoricalEvent`, one chunk (`chunks`) |
| `events/index.json` | `EventChunkIndex` |
| `events/density.json` | `DensityHistogram` (`histogram`) |
| `details/<00..ff>.json` | `DetailShard` (`shards`, `entities`) |
| `places.pmtiles` | `PlaceTileProperties` features of the published places (`places`) |

The events cap counts `events/**` and `details/**`; `build.py` computes it from the room the total cap
leaves (`budget.events_cap`). When the files of every staged event are over it,
every detail description is first cut to `it`, `en` and `mul` (decision 1); only then are events dropped.
The search for K, the number of events to drop, assumes that the published size shrinks as K grows:
a larger K drops a superset of events, but chunk boundaries move with it, so this is an assumption,
not a proof. `run` therefore also builds K − 1 and reports whether it fits (`kMinusOneFits`); on a
correct search it never does.

`build.py` then runs `guard` on the whole temporary folder: the B6 byte scan, the event and detail file
checks, the places archive and the B6 allowlist, then the caps. Only then does the folder replace the
previous output. `build.py` writes the redirect map (`redirects`), which reads the snapshot, not the stage.
"""

import json
import time
from pathlib import Path

from pipeline.events.records import id_key

from . import budget, chunks, entities, guard, photos, places as place_tiles, report, select, shards, spatial


def read_records(path: Path) -> list[dict]:
    return json.loads(path.read_text(encoding="utf-8"))["records"]


def without_entities(events: list[dict], gone: frozenset) -> tuple[list[dict], int]:
    """The events with the entity IDs in `gone` removed from `entityIds`, and how many events lost one."""
    out, changed = [], 0
    for e in events:
        if any(i in gone for i in e["entityIds"]):
            e = {**e, "entityIds": [i for i in e["entityIds"] if i not in gone]}
            changed += 1
        out.append(e)
    return out, changed


def read_scores(stage: Path) -> dict[str, float]:
    """`{event ID: selection score}` of the stage (`events.relevance`, #360)."""
    return json.loads((stage / "selection.json").read_text(encoding="utf-8"))["scores"]


def run(stage: Path, out: Path, manifest: dict | None = None, events_cap: int | None = None,
        rows: list | tuple = (), italian: dict[str, str] | None = None, photo_pool: dict[str, dict] | None = None) -> dict:
    """Publishes the staged records of `stage` into `out`. `rows` are the Cliopatria rows (`era.read_rows`)
    and `italian` their QIDs' Italian labels, for the entity details. `photo_pool` is the snapshot's photos
    (`photos.read_pool`), none when the snapshot has no `src:commons` (#130). Returns the report."""
    events_cap = budget.EVENTS_CAP if events_cap is None else events_cap
    staged = read_records(stage / "events.json")
    scores = read_scores(stage)
    kept, early = select.split_early(staged)
    guard.check_labels(kept, "events.json")
    ents = entities.records(list(rows), italian or {})
    # A relation-only entity has no record: its events drop it, and its relationships go with it (shards).
    kept, relation_only_events = without_entities(kept, ents.relation_only)
    places, people = read_records(stage / "places.json"), read_records(stage / "people.json")
    guard.check_labels(places, "places.json")
    guard.check_labels(people, "people.json")
    protected = select.protected_ids(kept, manifest)
    floor = protected - select.protected_ids(kept)  # floor items that are not AC items
    enc = chunks.Encoded(kept)
    started = time.perf_counter()
    matches = spatial.matches(list(rows), kept)  # once: each detail build keeps its published events (#125)
    spatial_seconds = time.perf_counter() - started
    picked = photos.choose(photo_pool or {}, kept, places, scores, entities=ents.records, people=people)
    details = shards.Details(kept, places, people, ents.records, read_records(stage / "relationships.json"), matches,
                             photos.attach(picked["chosen"]))

    def publishable(dropped: set[str], trim: bool) -> tuple[chunks.Chunks, dict[str, bytes]]:
        result = chunks.build([e for e in kept if e["id"] not in dropped], protected, scores, enc)
        return result, {**result.files, **details.files(result.ids, result.members, trim)}

    def fits(dropped: set[str], trim: bool) -> bool:
        return budget.events_bytes(publishable(dropped, trim)[1]) <= events_cap

    groups = select.ranked_groups(kept, protected, scores)
    before = budget.events_bytes(publishable(set(), False)[1])
    trim = before > events_cap  # decision 1: shorter descriptions before any event is dropped
    k = select.smallest_k(groups, lambda dropped: fits(dropped, trim))
    if k is None:
        files = publishable(select.drop_ids(groups, sum(map(len, groups.values()))), trim)[1]
        sizes = {p: len(d) for p, d in files.items() if p.startswith(budget.EVENT_PREFIXES)}
        raise budget.BudgetError(f"events are {sum(sizes.values()):,} B, over the {events_cap:,} B cap, with only the "
                                 f"{len(protected):,} protected events left; largest: {budget.largest(sizes)}")
    k_minus_one_fits = k > 0 and fits(select.drop_ids(groups, k - 1), trim)
    dropped_ids = select.drop_ids(groups, k)
    result, files = publishable(dropped_ids, trim)
    for path, data in sorted(files.items()):
        target = out / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    published = [e for e in kept if e["id"] in result.ids]
    dropped = sorted((e for e in kept if e["id"] in dropped_ids), key=lambda e: id_key(e["id"]))
    rep = report.build_report(len(staged), early, published, dropped,
                              {"ac": len(protected) - len(floor), "floor": len(floor)},
                              k, k_minus_one_fits, before, budget.events_bytes(files), result, scores)
    pub_places, pub_people, _ = details.published(result.ids)
    place_report = place_tiles.publish(out, pub_places)
    photo_report = {**picked["report"], "written": photos.write(out, picked["chosen"], result.ids | {p["id"] for p in pub_places} | {e["id"] for e in ents.records} | set(pub_people))}
    details_bytes = sum(len(d) for p, d in files.items() if p.startswith(shards.FOLDER + "/"))
    rep.update({
        "descriptionsTrimmed": trim,
        "chunkBytes": rep["eventsBytes"] - details_bytes,
        "detailsBytes": details_bytes,
        "eventsCap": events_cap,
        "published": {"events": len(published), "places": len(pub_places), "people": len(pub_people),
                      "entities": len(ents.records)},
        "unresolvedEntityNames": ents.unresolved,
        "relationRows": ents.relation_rows,
        "mixedEntities": ents.mixed,
        "relationOnlyEntities": len(ents.relation_only),
        "relationOnlyEvents": relation_only_events,
        "spatial": shards.spatial_counts(files),
        "spatialSeconds": round(spatial_seconds, 1),
        "placeTiles": place_report,
        "photos": photo_report,
    })
    return rep
