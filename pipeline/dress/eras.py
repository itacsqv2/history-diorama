"""The five eras a clothing cell is binned into (DIORAMA's polity eras, `pipeline.polities.era.BOUNDARIES`).

An object's year is the mid-point of its own begin and end year, in the museum's numbering (negative is BCE, no year
0). A range wider than `MAX_RANGE_YEARS` (200, the design's limit) says too little to place the object in an era, so it is dropped.
"""

ERAS = (
    ("before-0", None, 0),
    ("0-1000", 0, 1000),
    ("1000-1500", 1000, 1500),
    ("1500-1800", 1500, 1800),
    ("1800-on", 1800, None),
)
ERA_IDS = tuple(e[0] for e in ERAS)
MAX_RANGE_YEARS = 200
# Years outside this are a data error (a typo for a century, or a placeholder), not an object.
YEAR_MIN, YEAR_MAX = -9000, 2030


def era_of(begin: int | None, end: int | None) -> tuple[str | None, str | None]:
    """`(era id, None)` for an object's year range, else `(None, reason)` with reason `no_date`, `bad_date` or `date_too_wide`."""
    if begin is None or end is None:
        return None, "no_date"
    if end < begin:
        begin, end = end, begin
    if not (YEAR_MIN <= begin and end <= YEAR_MAX):
        return None, "bad_date"
    if end - begin > MAX_RANGE_YEARS:
        return None, "date_too_wide"
    mid = (begin + end) / 2
    for era_id, start, stop in ERAS:
        if (start is None or mid >= start) and (stop is None or mid < stop):
            return era_id, None
    return None, "bad_date"
