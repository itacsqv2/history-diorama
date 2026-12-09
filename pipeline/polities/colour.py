"""Colour slots for polities (design 3.6 "Colours", INV-6, AC-17, AC-29).

Every polity (entity) gets one of `SLOTS` colour slots, and every geometry row of that polity carries
it, in every era archive copy. So a polity never changes colour while the reader moves through time.

Two polities are neighbours when any of their rows touch (their polygons intersect, after a
tolerance of `TOUCH_DEGREES` for hand-drawn gaps) and their validity intervals overlap. Neighbours
must get different slots. The graph is coloured greedily, each polity taking the smallest slot none
of its coloured neighbours holds, in order of first appearance: the polity's first row by `(f, id)`,
the order `era.read_rows` returns. The result depends only on the rows: no randomness, no hash, no
set iteration order.

Aggregate rows (`agg`, such as "(Holy Roman Empire)") are drawn as a dashed outline without fill and
overlap their members, so they never join the graph. An aggregate row still carries its entity's slot.

When a polity finds all slots taken, the colouring cannot separate it. `assign` still gives it the
slot its neighbours use least, and records each neighbour pair that shares the slot as a conflict.
`check` turns any conflict into a `ColourError` that lists the rows, so the build fails loudly
(AC-29); the fix is a larger palette, never a silent collision.
"""

from collections import defaultdict
from dataclasses import dataclass

import numpy as np
import shapely

SLOTS = 12
# Cliopatria polygons are hand-drawn: neighbours often leave slivers of a few hundredths of a degree
# between them. Rows closer than this count as touching. 0.01° is the fixtures' simplification.
TOUCH_DEGREES = 0.01


class ColourError(ValueError):
    """A `ValueError`, so `pipeline.build` reports it and exits 1."""


@dataclass(frozen=True)
class Conflict:
    a: str       # row ID
    b: str       # row ID
    slot: int


@dataclass(frozen=True)
class Colouring:
    slots: dict[str, int]          # entity ID -> slot
    conflicts: list[Conflict]      # touching rows that share a slot, sorted; empty when the graph fits
    edges: int                     # neighbouring polity pairs
    used: int                      # distinct slots used


def touching_rows(rows, tolerance: float = TOUCH_DEGREES) -> list[tuple[int, int]]:
    """Index pairs `(i, j)`, `i < j`, of non-aggregate rows of different polities that touch and overlap in time.

    The tree gives the pairs whose boxes, grown by `tolerance`, meet. Pairs that never coexist or
    belong to one polity are dropped before the costly geometry test, which runs only on the rest.
    """
    fill = np.array([i for i, r in enumerate(rows) if not r.agg], dtype=np.int64)
    if not len(fill):
        return []
    geometries = np.array([rows[i].geometry for i in fill], dtype=object)
    f = np.array([rows[i].f for i in fill])
    t = np.array([rows[i].t for i in fill])
    entity = np.unique([rows[i].entity for i in fill], return_inverse=True)[1]
    tree = shapely.STRtree(geometries)
    a, b = tree.query(shapely.buffer(shapely.envelope(geometries), tolerance, cap_style="square", join_style="mitre"))
    keep = (a < b) & (entity[a] != entity[b]) & (f[a] < t[b]) & (f[b] < t[a])
    a, b = a[keep], b[keep]
    shapely.prepare(geometries)
    touch = shapely.dwithin(geometries[a], geometries[b], tolerance) if tolerance > 0 else \
        shapely.intersects(geometries[a], geometries[b])
    return sorted(zip(fill[a[touch]].tolist(), fill[b[touch]].tolist()))


def assign(rows, pairs: list[tuple[int, int]] | None = None) -> Colouring:
    """Greedy colouring of the polity graph in the order `rows` come (`era.read_rows`: by `(f, id)`).
    Never raises; see `check`."""
    if pairs is None:
        pairs = touching_rows(rows)
    order = list(dict.fromkeys(r.entity for r in rows))
    neighbours: dict[str, set[str]] = defaultdict(set)
    for i, j in pairs:
        neighbours[rows[i].entity].add(rows[j].entity)
        neighbours[rows[j].entity].add(rows[i].entity)
    slot: dict[str, int] = {}
    for entity in order:
        taken = [0] * SLOTS
        for other in neighbours[entity]:
            if other in slot:
                taken[slot[other]] += 1
        free = [s for s in range(SLOTS) if not taken[s]]
        # No free slot: the one neighbours use least, lowest first. Recorded below as conflicts.
        slot[entity] = free[0] if free else min(range(SLOTS), key=lambda s: (taken[s], s))
    conflicts = sorted({Conflict(*sorted((rows[i].id, rows[j].id)), slot[rows[i].entity])
                        for i, j in pairs if slot[rows[i].entity] == slot[rows[j].entity]},
                       key=lambda c: (c.a, c.b))
    edges = sum(len(v) for v in neighbours.values()) // 2
    return Colouring(slot, conflicts, edges, len(set(slot.values())))


def check(colouring: Colouring, rows) -> None:
    """Fails the build, listing the rows, when touching polities had to share a slot (AC-29)."""
    if not colouring.conflicts:
        return
    keys = {r.id: r.row_key for r in rows}
    lines = [f"{keys[c.a]} and {keys[c.b]} share slot {c.slot}" for c in colouring.conflicts]
    raise ColourError(f"{len(lines)} pairs of touching rows need more than {SLOTS} colour slots "
                      f"(enlarge the palette):\n  " + "\n  ".join(lines))
