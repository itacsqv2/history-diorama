"""Design 3.5 step 7 for events: from the event stage to `app/public/data/events/` (issue #53, PR 1).

`run` reads the stage's `events.json`, keeps a relevance-ranked subset that fits the events cap
(`select`, `budget`), and writes into the build's temporary output folder:

| File | Kind |
|---|---|
| `events/<key>.json` | `HistoricalEvent`, one chunk (`chunks`) |
| `events/index.json` | `EventChunkIndex` |
| `events/density.json` | `DensityHistogram` (`histogram`) |

The search for K, the number of events to drop, assumes that the published size shrinks as K grows:
a larger K drops a superset of events, but chunk boundaries move with it, so this is an assumption,
not a proof. `run` therefore also builds K − 1 and reports whether it fits (`kMinusOneFits`); on a
correct search it never does.

`build.py` then runs `guard` on the whole temporary folder: the B6 byte scan, the event-file checks
and the B6 allowlist, then the total cap. Only then does the folder replace the previous output.
Detail shards, places and redirects come in PRs 2 and 3; `budget` already counts `details/**`.
"""

import json
from pathlib import Path

from pipeline.events.records import id_key

from . import budget, chunks, guard, report, select


def read_records(path: Path) -> list[dict]:
    return json.loads(path.read_text(encoding="utf-8"))["records"]


def run(stage: Path, out: Path, manifest: dict | None = None, events_cap: int | None = None) -> dict:
    """Publishes the staged events of `stage` into `out`. Returns the report."""
    events_cap = budget.EVENTS_CAP if events_cap is None else events_cap
    staged = read_records(stage / "events.json")
    kept, early = select.split_early(staged)
    guard.check_labels(kept, "events.json")
    protected = select.protected_ids(kept, manifest)
    floor = protected - select.protected_ids(kept)  # floor items that are not AC items
    enc = chunks.Encoded(kept)

    def publishable(dropped: set[str]) -> chunks.Chunks:
        return chunks.build([e for e in kept if e["id"] not in dropped], protected, enc)

    def fits(dropped: set[str]) -> bool:
        return budget.events_bytes(publishable(dropped).files) <= events_cap

    groups = select.ranked_groups(kept, protected)
    before = budget.events_bytes(publishable(set()).files)
    k = select.smallest_k(groups, fits)
    if k is None:
        files = publishable(select.drop_ids(groups, sum(map(len, groups.values())))).files
        sizes = {p: len(d) for p, d in files.items() if p.startswith(budget.EVENT_PREFIXES)}
        raise budget.BudgetError(f"events are {sum(sizes.values()):,} B, over the {events_cap:,} B cap, with only the "
                                 f"{len(protected):,} protected events left; largest: {budget.largest(sizes)}")
    k_minus_one_fits = k > 0 and fits(select.drop_ids(groups, k - 1))
    dropped_ids = select.drop_ids(groups, k)
    result = publishable(dropped_ids)
    for path, data in sorted(result.files.items()):
        target = out / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    published = [e for e in kept if e["id"] in result.ids]
    dropped = sorted((e for e in kept if e["id"] in dropped_ids), key=lambda e: id_key(e["id"]))
    return report.build_report(len(staged), early, published, dropped,
                               {"ac": len(protected) - len(floor), "floor": len(floor)},
                               k, k_minus_one_fits, before, budget.events_bytes(result.files), result)
