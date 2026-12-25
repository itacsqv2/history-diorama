"""Calendar rules per source and fetch path (design 3.2, AC-26, PRD-TRU-02).

The DIORAMA axis is proleptic Gregorian in astronomical years (1 BCE = 0, 100 BCE = -99). Each source
and fetch path gets one rule, chosen by the source's own data and its calendar-model flag, never by a
cut-off year. The evidence is in `fixtures/raw/calendar/` and design 3.2.

- Wikidata query service (`from_query_service`): values are already proleptic Gregorian with XSD 1.1
  years (100 BCE is `-0099`). Never converted. The flag names the calendar of the original entry and
  only sets `calendar_note`.
- Wikidata JSON (`from_entity_json`; wbgetentities, wbgetclaims, Special:EntityData, the dump):
  values are in the flagged calendar and have no year 0 (100 BCE is `-0100`). A negative year Y
  becomes Y + 1. A Julian value with day precision is converted to Gregorian. A coarser Julian value
  is kept as written, because the query service's handling of coarse values is unverified.
- NOAA NCEI significant earthquakes (`from_noaa`): each date is in its source record's calendar,
  which NOAA does not state. Never converted; `calendar_note` is `unstated`, and a date before 1923
  carries that year's Julian-Gregorian gap as `uncertainty`. The year bounds the uncertainty only.
  The years are historical, with no year 0 (31 BCE is -31): a negative year Y becomes Y + 1 (#119).

`calendar_note` is a stable key (`julian`, `unstated`) for `HistoricalEvent.calendarNote`; the app
translates it ("Julian in the source").
"""

import re
from dataclasses import dataclass

GREGORIAN = "http://www.wikidata.org/entity/Q1985727"
JULIAN = "http://www.wikidata.org/entity/Q1985786"
DAY_PRECISION = 11
MONTH_PRECISION = 10

NOTE_JULIAN = "julian"
NOTE_UNSTATED = "unstated"
# Greece, the last country to leave the Julian calendar, switched in 1923. From then on an
# unstated civil date is Gregorian, so NOAA dates gain no calendar uncertainty.
LAST_JULIAN_YEAR = 1922

_TIME = re.compile(r"([+-]?)([0-9]+)-([0-9]{2})-([0-9]{2})T")
_MONTH_DAYS = (31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)


# Proleptic Gregorian, as `packages/time/src/calendar.ts`.

def is_leap_year(year: int) -> bool:
    return year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)


def days_in_year(year: int) -> int:
    return 366 if is_leap_year(year) else 365


def days_in_month(year: int, month: int, *, julian: bool = False) -> int:
    leap = year % 4 == 0 if julian else is_leap_year(year)
    return 29 if month == 2 and leap else _MONTH_DAYS[month - 1]


def _check(year: int, month: int, day: int, julian: bool = False) -> None:
    if not (isinstance(year, int) and isinstance(month, int) and isinstance(day, int)
            and 1 <= month <= 12 and 1 <= day <= days_in_month(year, month, julian=julian)):
        raise ValueError(f"invalid {'Julian' if julian else 'Gregorian'} date {year}-{month}-{day}")


def from_calendar(year: int, month: int = 1, day: int = 1) -> float:
    """Gregorian date to decimal year: `year + (dayOfYear - 1) / daysInYear` (design 3.2)."""
    _check(year, month, day)
    day_of_year = day + sum(days_in_month(year, m) for m in range(1, month))
    return year + (day_of_year - 1) / days_in_year(year)


def to_calendar(value: float) -> tuple[int, int, int]:
    """Inverse of `from_calendar`, with the same float epsilon as `toCalendar` in `packages/time`."""
    year = int(value // 1)
    days = days_in_year(year)
    day_of_year = min(days, int(((value - year) * days + 1e-6) // 1) + 1)
    month = 1
    while day_of_year > days_in_month(year, month):
        day_of_year -= days_in_month(year, month)
        month += 1
    return year, month, day_of_year


# Day numbers. Both use astronomical years; the Julian one is valid for any year.

def gregorian_day(year: int, month: int, day: int) -> int:
    """Julian Day Number of a proleptic Gregorian date."""
    _check(year, month, day)
    a = (14 - month) // 12
    y, m = year + 4800 - a, month + 12 * a - 3
    return day + (153 * m + 2) // 5 + 365 * y + y // 4 - y // 100 + y // 400 - 32045


def julian_day(year: int, month: int, day: int) -> int:
    """Julian Day Number of a proleptic Julian date."""
    _check(year, month, day, julian=True)
    a = (14 - month) // 12
    y, m = year + 4800 - a, month + 12 * a - 3
    return day + (153 * m + 2) // 5 + 365 * y + y // 4 - 32083


def from_gregorian_day(jdn: int) -> tuple[int, int, int]:
    a = jdn + 32044
    b = (4 * a + 3) // 146097
    c = a - 146097 * b // 4
    d = (4 * c + 3) // 1461
    e = c - 1461 * d // 4
    m = (5 * e + 2) // 153
    return 100 * b + d - 4800 + m // 10, m + 3 - 12 * (m // 10), e - (153 * m + 2) // 5 + 1


def julian_to_gregorian(year: int, month: int, day: int) -> tuple[int, int, int]:
    return from_gregorian_day(julian_day(year, month, day))


def gap_days(year: int, month: int, day: int) -> int:
    """Days between reading this date as Julian and as Gregorian: 10 in 1582, 13 in 1900 to 2099."""
    return julian_day(year, month, day) - gregorian_day(year, month, day)


def year_gap_days(year: int) -> int:
    """The largest Julian-Gregorian gap, in whole days, of any date in `year`.

    The gap changes at most once a year, at the end of February, so the year's ends bound it.
    """
    return max(abs(gap_days(year, 1, 1)), abs(gap_days(year, 12, 31)))


@dataclass(frozen=True)
class SourceDate:
    """A date read from a source, on DIORAMA's axis.

    `month` and `day` are None when the precision is coarser. `uncertainty` is in years.
    """
    year: int
    month: int | None
    day: int | None
    precision: int
    calendar_note: str | None = None
    uncertainty: float | None = None

    @property
    def value(self) -> float:
        return from_calendar(self.year, self.month or 1, self.day or 1)


def _cut(year: int, month: int, day: int, precision: int) -> tuple[int | None, int | None]:
    return (month if precision >= MONTH_PRECISION else None), (day if precision >= DAY_PRECISION else None)


def _check_kept(year: int, month: int | None, day: int | None) -> None:
    """Rejects an impossible month or day among the parts the precision keeps (month 00 or 13, day 30 Feb)."""
    if day is not None:
        _check(year, month, day)
    elif month is not None:
        _check(year, month, 1)


def _parse_time(time: str) -> tuple[int, int, int]:
    m = _TIME.match(time)
    if not m:
        raise ValueError(f"not a Wikidata time value: {time!r}")
    sign, year, month, day = m.groups()
    return (-int(year) if sign == "-" else int(year)), int(month), int(day)


def _note(calendar_model: str) -> str | None:
    if calendar_model == JULIAN:
        return NOTE_JULIAN
    if calendar_model == GREGORIAN:
        return None
    raise ValueError(f"unknown calendar model {calendar_model!r}")


def from_query_service(time_value: str, precision: int, calendar_model: str) -> SourceDate:
    """A Wikidata query service `timeValue`: already proleptic Gregorian, XSD 1.1 years. Never converted."""
    note = _note(calendar_model)
    year, month, day = _parse_time(time_value)
    month, day = _cut(year, month, day, precision)
    _check_kept(year, month, day)
    return SourceDate(year, month, day, precision, note)


def from_entity_json(value: dict) -> SourceDate:
    """A Wikidata JSON time value (`datavalue.value`): flagged calendar, no year 0."""
    calendar_model, precision = value["calendarmodel"], value["precision"]
    note = _note(calendar_model)
    year, month, day = _parse_time(value["time"])
    if year == 0:
        raise ValueError(f"year 0 in Wikidata JSON, which has none: {value['time']!r}")
    if year < 0:
        year += 1
    month, day = _cut(year, month, day, precision)
    if calendar_model == JULIAN and day is not None:
        year, month, day = julian_to_gregorian(year, month, day)
    else:
        _check_kept(year, month, day)
    return SourceDate(year, month, day, precision, note)


def from_noaa(year: int, month: int | None = None, day: int | None = None) -> SourceDate:
    """A NOAA NCEI earthquake date (`year`, `month`, `day` of the HazEL API), kept as given.

    NOAA writes historical years: -31 is 31 BCE and there is no year 0 (evidence in design 3.2, #119). A
    negative year Y becomes the astronomical year Y + 1; a year 0 is refused."""
    if not isinstance(year, int) or year == 0:
        raise ValueError(f"NOAA year {year!r} is not a year: the source has no year 0")
    if year < 0:
        year += 1
    if day is not None and month is None:
        raise ValueError(f"NOAA date {year}-?-{day} has a day without a month")
    _check_kept(year, month, day)
    precision = DAY_PRECISION if day is not None else MONTH_PRECISION if month is not None else 9
    uncertainty = year_gap_days(year) / days_in_year(year) if year <= LAST_JULIAN_YEAR else None
    return SourceDate(year, month, day, precision, NOTE_UNSTATED, uncertainty)


def match_tolerance_days(year: int) -> int:
    """Cross-source tolerance: that year's Julian-Gregorian gap plus one day (design 3.2, AC-26)."""
    return year_gap_days(year) + 1


def dates_match(a: SourceDate, b: SourceDate) -> bool:
    """True when two day-precision dates lie within the calendar tolerance of the earlier year."""
    if a.day is None or b.day is None:
        raise ValueError("dates_match compares day-precision dates; coarser ones match by precision bucket")
    apart = abs(gregorian_day(a.year, a.month, a.day) - gregorian_day(b.year, b.month, b.day))
    return apart <= match_tolerance_days(min(a.year, b.year))


def resolve_noaa(wikidata: SourceDate, noaa: SourceDate) -> SourceDate | None:
    """The date to keep when a NOAA event matches a Wikidata event: Wikidata's. None when they do not match."""
    return wikidata if dates_match(wikidata, noaa) else None
