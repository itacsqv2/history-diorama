"""Design 3.5 step 7 for events: from the event stage to `app/public/data/` (issue #53, PRs 1 and 2).

`run` reads the stage's events, places, people and relationships and the Cliopatria rows, keeps a
relevance-ranked subset of events that fits the events cap (`select`, `budget`), and writes into the
build's temporary output folder:

| File | Kind |
|---|---|
| `events/<key>.json` | `HistoricalEvent`, one chunk (`chunks`) |
| `events/index.json` | `EventChunkIndex` |
| `events/density.json` | `DensityHistogram` (`histogram`) |
| `details/<00..ff>.json` | `DetailShard` (`shards`, `entities`) |

The events cap counts `events/**` and `details/**`. When the files of every staged event are over it,
every detail description is first cut to `it`, `en` and `mul` (decision 1); only then are events dropped.
The search for K, the number of events to drop, assumes that the published size shrinks as K grows:
a larger K drops a superset of events, but chunk boundaries move with it, so this is an assumption,
not a proof. `run` therefore also builds K − 1 and reports whether it fits (`kMinusOneFits`); on a
correct search it never does. The report also gives what the place-to-entity relationships of decision
3 add to `details/**` (`located.bytes`).

`build.py` then runs `guard` on the whole temporary folder: the B6 byte scan, the event and detail file
checks and the B6 allowlist, then the total cap. Only then does the folder replace the previous output.
Places and redirects come in PR 3.
"""

import json
from pathlib import Path

from pipeline.events.records import id_key

from . import budget, chunks, entities, guard, report, select, shards


def read_records(path: Path) -> list[dict]:
    return json.loads(path.read_text(encoding="utf-8"))["records"]


def read_optional(path: Path) -> list[dict]:
    """The records of a stage file, or none when the stage has no such file (synthetic test stages)."""
    return read_records(path) if path.is_file() else []


def run(stage: Path, out: Path, manifest: dict | None = None, events_cap: int | None = None,
        rows: list | tuple = (), italian: dict[str, str] | None = None) -> dict:
    """Publishes the staged records of `stage` into `out`. `rows` are the Cliopatria rows (`era.read_rows`)
    and `italian` their QIDs' Italian labels, for the entity details. Returns the report."""
    events_cap = budget.EVENTS_CAP if events_cap is None else events_cap
    staged = read_records(stage / "events.json")
    kept, early = select.split_early(staged)
    guard.check_labels(kept, "events.json")
    places, people = read_optional(stage / "places.json"), read_optional(stage / "people.json")
    guard.check_labels(places, "places.json")
    guard.check_labels(people, "people.json")
    protected = select.protected_ids(kept, manifest)
    floor = protected - select.protected_ids(kept)  # floor items that are not AC items
    enc = chunks.Encoded(kept)
    ents = entities.records(list(rows), italian or {})
    located = entities.containment(places, list(rows))
    details = shards.Details(kept, places, people, ents.records, read_optional(stage / "relationships.json"), located)

    def publishable(dropped: set[str], trim: bool) -> tuple[chunks.Chunks, dict[str, bytes]]:
        result = chunks.build([e for e in kept if e["id"] not in dropped], protected, enc)
        return result, {**result.files, **details.files(result.ids, result.members, trim)}

    def fits(dropped: set[str], trim: bool) -> bool:
        return budget.events_bytes(publishable(dropped, trim)[1]) <= events_cap

    groups = select.ranked_groups(kept, protected)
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
                              k, k_minus_one_fits, before, budget.events_bytes(files), result)
    pub_places, pub_people, _ = details.published(result.ids)
    details_bytes = sum(len(d) for p, d in files.items() if p.startswith(shards.FOLDER + "/"))
    without_located = sum(len(d) for d in details.files(result.ids, result.members, trim, with_located=False).values())
    published_ids = {p["id"] for p in pub_places} | {e["id"] for e in ents.records}
    rep.update({
        "descriptionsTrimmed": trim,
        "chunkBytes": rep["eventsBytes"] - details_bytes,
        "detailsBytes": details_bytes,
        "located": {"relationships": sum(r["fromId"] in published_ids and r["toId"] in published_ids for r in located),
                    "bytes": details_bytes - without_located},
        "published": {"events": len(published), "places": len(pub_places), "people": len(pub_people),
                      "entities": len(ents.records)},
        "unresolvedEntityNames": ents.unresolved,
    })
    return rep
