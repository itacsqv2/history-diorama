"""The year grid of the event files and the density histogram (issue #53, design 3.5 and 3.7).

One grid serves both. Its cells are 25 years before 1000, 5 years from 1000 to 1800, then 1 year,
aligned to multiples of their width. The era boundaries of `pipeline.polities.era` also cut it, so no
cell spans two eras. The first cell starts at −3399, the first era year: the 25-year cell that would
hold it is cut to `[-3399, -3375)`. Events that start earlier never reach the grid (`select`).

`events/density.json` (`DensityHistogram`) has one bucket per cell, contiguous from the cell of the
earliest start to the cell of the latest. Each event counts once, in the cell of its start year, in one
of three score bands: below 0.33, below 0.66, and from 0.66.
"""

import bisect
import math

from pipeline.polities import era

FIRST_YEAR = era.BOUNDARIES[0]  # -3399
BAND_CUTS = (0.33, 0.66)


def cell_end(start: int) -> int:
    """The end of the grid cell that starts at `start`."""
    if start < 1000:
        nxt = (start // 25 + 1) * 25
    elif start < 1800:
        nxt = (start // 5 + 1) * 5
    else:
        nxt = start + 1
    for b in era.BOUNDARIES:
        if start < b < nxt:
            return b
    return nxt


def boundaries(until: float) -> list[int]:
    """Cell boundaries from `FIRST_YEAR` up to the first boundary at or after `until`."""
    out = [FIRST_YEAR]
    while out[-1] < until:
        out.append(cell_end(out[-1]))
    return out


def cell_of(year: float, bounds: list[int]) -> int:
    """The index of the cell holding `year` in `bounds`."""
    return bisect.bisect_right(bounds, math.floor(year)) - 1


def band(score: float) -> int:
    return 0 if score < BAND_CUTS[0] else 1 if score < BAND_CUTS[1] else 2


def density(events: list[dict]) -> dict:
    """The `DensityHistogram` envelope of `events`; no records when there are none."""
    if not events:
        return {"schemaVersion": 1, "kind": "DensityHistogram", "records": []}
    starts = [e["interval"]["start"] for e in events]
    bounds = boundaries(math.floor(max(starts)) + 1)
    first, last = cell_of(min(starts), bounds), cell_of(max(starts), bounds)
    counts = [[0, 0, 0] for _ in range(first, last + 1)]
    for e in events:
        counts[cell_of(e["interval"]["start"], bounds) - first][band(e["relevance"]["score"])] += 1
    records = [{"start": bounds[i], "years": bounds[i + 1] - bounds[i], "counts": counts[i - first]}
               for i in range(first, last + 1)]
    return {"schemaVersion": 1, "kind": "DensityHistogram", "records": records}
