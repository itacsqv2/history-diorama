"""Precision and buckets of the time model, ported from `packages/time/src/precision.ts` (design 3.2).

The TypeScript module owns these rules. This port reads the same shared fixtures
(`packages/time/fixtures/precision.json`, `precisions.json`, `buckets.json`) in
`pipeline/tests/test_time_model.py`, so the two cannot drift.

An interval is a `(start, end)` pair of astronomical decimal years, half-open `[start, end)`.
"""

import math

from pipeline.calendar import days_in_month, from_calendar, to_calendar

# `precisionYears` values. Sub-day precisions all store as one day. Same floats as `PRECISION`.
PRECISION = {
    "day": 1 / 365.2425,
    "month": 1 / 12,
    "year": 1,
    "decade": 10,
    "century": 100,
    "millennium": 1e3,
    "tenThousandYears": 1e4,
    "hundredThousandYears": 1e5,
    "millionYears": 1e6,
    "tenMillionYears": 1e7,
    "hundredMillionYears": 1e8,
    "billionYears": 1e9,
}


def precision_from_wikidata(p: int) -> float:
    """Wikidata `timePrecision` 0..14 to `precisionYears`."""
    if not isinstance(p, int) or isinstance(p, bool) or not 0 <= p <= 14:
        raise ValueError(f"Wikidata precision out of range: {p!r}")
    if p >= 11:
        return PRECISION["day"]
    if p == 10:
        return PRECISION["month"]
    return 10 ** (9 - p)


def bucket_of(value: float, precision_years: float) -> tuple[float, float]:
    """The interval a value of a given precision covers, as `bucketOf` in `packages/time`.

    Day and month: that calendar day or month. Year: `[Y, Y+1)`. Decade: `[10k, 10k+10)`. Century and
    millennium: ordinal buckets, so 1401 and 1500 at century precision both give `[1401, 1501)` and
    -99 (100 BCE) gives `[-99, 1)`. Ten thousand years and coarser: centred on the value.
    """
    if precision_years <= PRECISION["day"]:
        year, month, day = to_calendar(value)
        return from_calendar(year, month, day), _next_day(year, month, day)
    if precision_years <= PRECISION["month"]:
        year, month, _ = to_calendar(value)
        end = year + 1 if month == 12 else from_calendar(year, month + 1, 1)
        return from_calendar(year, month, 1), end
    y = math.floor(value)
    if precision_years == PRECISION["year"]:
        return y, y + 1
    if precision_years == PRECISION["decade"]:
        start = (y // 10) * 10
        return start, start + 10
    if precision_years in (PRECISION["century"], PRECISION["millennium"]):
        size = int(precision_years)
        if y >= 1:
            n = -(-y // size)  # ceil(y / size)
            return size * (n - 1) + 1, size * n + 1
        bce = 1 - y  # 0 -> 1 BCE, -99 -> 100 BCE
        n = -(-bce // size)
        return -size * n + 1, -size * (n - 1) + 1
    return value - precision_years / 2, value + precision_years / 2


def _next_day(year: int, month: int, day: int) -> float:
    if day < days_in_month(year, month):
        return from_calendar(year, month, day + 1)
    if month < 12:
        return from_calendar(year, month + 1, 1)
    return year + 1
