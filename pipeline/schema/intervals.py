"""Record intervals, matching `packages/schema/src/intervals.ts` (design 3.3).

A missing `end` means "ongoing as of the snapshot" and counts as +inf; it is never a sentinel year.
"""

import math
from collections.abc import Mapping


def interval_end(interval: Mapping) -> float:
    end = interval.get("end")
    return math.inf if end is None else end


def intervals_intersect(a: Mapping, b: Mapping) -> bool:
    """Half-open intersection, as `intersects` in `packages/time`, with a missing end as +inf."""
    return a["start"] < interval_end(b) and b["start"] < interval_end(a)
