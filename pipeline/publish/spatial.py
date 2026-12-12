"""A polity's events by space and time: `spatialEvents` on entity details (issue #125, design 3.5).

An entity's `relatedEvents` hold only the events that list it in `entityIds`. Many polities have none: the
Duchy of Milan has no such link on the full build. This module adds the events that took place inside the
polity's borders while it held them.

**The rule.** Take an entity P, one of its POLITY rows B (never a RELATION row, which is not the polity), and
an event e with a `Point` geometry. e matches B over the years `e.interval ∩ B.validity` when B's shape
covers the point (a point on the edge counts) and those years are not empty. An event with no `end` is
ongoing, so its years end with the row's. An `Area` event matches nothing.

**The result.** `{entity ID: {event ID: years}}`, where `years` are the matching ranges of all of P's rows
merged into disjoint, sorted half-open `[start, end)` ranges. Ranges, not row IDs: Cliopatria rows of one
entity overlap in time and share start years, so the panel tests a range against the selected row's
years instead. The shapes are the exact repaired ones (`era.polygonal`), not the simplified tiles.

`shards.Details` writes the entries of published events only, and leaves out the events the entity already
lists in `relatedEvents`, so a link the data states never shows twice.
"""

import numpy as np
import shapely

from pipeline.events.records import id_key
from pipeline.polities.era import Row


def merged(ranges: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """`ranges` sorted, with each overlapping or touching pair joined."""
    out: list[tuple[float, float]] = []
    for start, end in sorted(ranges):
        if out and start <= out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1], end))
        else:
            out.append((start, end))
    return out


def matches(rows: list[Row], events: list[dict]) -> dict[str, dict[str, list[tuple[float, float]]]]:
    """`{entity: {event ID: merged years}}` for every POLITY row of `rows` and every `Point` event of
    `events` that matches it. Entities and events in `id_key` order."""
    points = [e for e in events if e["geometry"]["type"] == "Point"]
    polities = [r for r in rows if not r.relation]
    if not points or not polities:
        return {}
    tree = shapely.STRtree(shapely.points(np.array([e["geometry"]["coordinates"] for e in points], dtype=float)))
    row_idx, point_idx = tree.query(np.array([r.geometry for r in polities], dtype=object), predicate="covers")
    found: dict[str, dict[str, list[tuple[float, float]]]] = {}
    for ri, pi in zip(row_idx.tolist(), point_idx.tolist()):
        row, e = polities[ri], points[pi]
        start = max(e["interval"]["start"], row.f)
        end = row.t if e["interval"].get("end") is None else min(e["interval"]["end"], row.t)
        if start < end:
            found.setdefault(row.entity, {}).setdefault(e["id"], []).append((start, end))
    return {entity: {i: merged(found[entity][i]) for i in sorted(found[entity], key=id_key)}
            for entity in sorted(found, key=id_key)}
