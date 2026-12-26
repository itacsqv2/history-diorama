"""Which staged events the publish step keeps (issue #53, approved amendments of 2026-12-10).

1. An event that starts before −3399, the first era year, is dropped and counted: it lies outside the
   M2 snapshot range (decision B3, lead's decision on #55).
2. Protected events are always kept: every event of an acceptance-criteria item (`events.AC_ITEMS`) and,
   on a snapshot, of a region-floor item (`manifest.floor.groups`). The fixtures have no manifest, so
   only the AC items are protected there.
3. The other events form groups by macro-region and century (`year // 100` of the start, astronomical
   years). The score is the stage's selection score (`selection.json`, `events.relevance`), not the
   published `relevance.score` (#360). Dropping K events takes from each group `round(K × n / N)` of its
   lowest-scored events, where n is the group's unprotected events and N all unprotected events. Ties go
   by score, then ID.
   `smallest_k` finds the smallest K whose kept set fits, by binary search. The search assumes the
   published size shrinks as K grows; a larger K drops a superset, but chunk boundaries move with it, so
   `pipeline.publish.run` also checks that K − 1 does not fit and reports it.
"""

import math

from pipeline.events.records import id_key
from pipeline.fetch import events as fetch_events
from pipeline.polities import era

FIRST_YEAR = era.BOUNDARIES[0]  # -3399, the first era year


def qid_of(event_id: str) -> str:
    """`wd:Q29#P571` gives `Q29`."""
    return event_id.removeprefix("wd:").partition("#")[0]


def century(event: dict) -> int:
    return math.floor(event["interval"]["start"]) // 100


def group_of(event: dict) -> tuple[str, int]:
    return event["region"], century(event)


def split_early(events: list[dict]) -> tuple[list[dict], list[dict]]:
    """`(events from −3399 on, events before it)`."""
    keep = [e for e in events if e["interval"]["start"] >= FIRST_YEAR]
    early = [e for e in events if e["interval"]["start"] < FIRST_YEAR]
    return keep, early


def floor_qids(manifest: dict | None) -> set[str]:
    """The QIDs of the snapshot's region floor; none without a manifest or a floor."""
    floor = (manifest or {}).get("floor") or {}
    return {q for qids in (floor.get("groups") or {}).values() for q in qids}


def protected_ids(events: list[dict], manifest: dict | None = None) -> set[str]:
    qids = set(fetch_events.AC_QIDS) | floor_qids(manifest)
    return {e["id"] for e in events if qid_of(e["id"]) in qids}


def ranked_groups(events: list[dict], protected: set[str], scores: dict[str, float]) -> dict[tuple[str, int], list[dict]]:
    """Unprotected events per group, lowest selection score first, ties by ID."""
    groups: dict[tuple[str, int], list[dict]] = {}
    for e in events:
        if e["id"] not in protected:
            groups.setdefault(group_of(e), []).append(e)
    for members in groups.values():
        members.sort(key=lambda e: (scores[e["id"]], id_key(e["id"])))
    return dict(sorted(groups.items()))


def drop_ids(groups: dict[tuple[str, int], list[dict]], k: int) -> set[str]:
    """The IDs dropped when K events are dropped in proportion to each group's share."""
    total = sum(len(m) for m in groups.values())
    if k <= 0 or total == 0:
        return set()
    out = set()
    for members in groups.values():
        n = math.floor(k * len(members) / total + 0.5)
        out.update(e["id"] for e in members[:n])
    return out


def smallest_k(groups: dict[tuple[str, int], list[dict]], fits) -> int | None:
    """The smallest K in 0..N for which `fits(drop_ids(groups, K))` holds, or None when even N does not.
    Binary search, which assumes the kept size shrinks as K grows (see the module docstring)."""
    total = sum(len(m) for m in groups.values())
    if fits(drop_ids(groups, 0)):
        return 0
    if not fits(drop_ids(groups, total)):
        return None
    lo, hi = 0, total  # fits(hi) holds, fits(lo) does not
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if fits(drop_ids(groups, mid)):
            hi = mid
        else:
            lo = mid
    return hi
