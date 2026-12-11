"""NOAA NCEI earthquake rows to events (issue #52, PR B; design 3.2, 3.5 stage 1, 3.7).

`read_rows` reads the rows of the build's raw folder: the fixture zip `noaa/earthquakes.jsonl.zip`, or
the snapshot's pages `noaa/earthquakes-pNNN.json`, which must form one edition (`fetch.noaa.check_pages`).
A NOAA `id` that appears twice fails the build.

`normalize` turns each kept row into one `HistoricalEvent` without `region`, `relevance` and `minZoom`,
which `relevance.assign` adds (#51):

- `id` `noaa-eq:<id>` (`local_id`); `title` `{"en": locationName}`, stored raw after `normalize_text`
  (decision 5); `geometry` a Point `[longitude, latitude]`; `domain` `environment`, `subdomain`
  `earthquake`; `sources` `[{sourceId: "src:noaa-ncei-earthquakes", locator: "<id>"}]`; `verification`
  `unreviewed`; `entityIds`, `personIds`, `relatedIds` and `mediaIds` empty.
- The date goes through `calendar.from_noaa`, kept as given: `calendarNote` `unstated`, and before 1923
  `uncertainty`, that year's Julian-Gregorian gap in years. A day gives day precision, a month alone month
  precision, a year alone the 1-year interval `[Y, Y+1)` (`time_model.bucket_of`). `hour` is not read.

A row is dropped, never repaired, for the first reason that applies (`DROP_REASONS`):

1. `noaa-unpublished`: `publish` is `false`.
2. `noaa-no-year`: no integer `year`.
3. `noaa-bce-unverified`: a year of 0 or less; NOAA's BCE convention is unchecked (decision 7).
4. `noaa-day-without-month`.
5. `noaa-impossible-date`: a month or day the calendar does not have.
6. `noaa-no-coordinate`: a missing, non-numeric or out-of-range latitude or longitude. Nothing is
   geocoded from `locationName`.
7. `noaa-no-title`: `locationName` is empty after `normalize_text`; the schema needs a title.

Magnitude (`eqMagnitude`) and deaths (`deathsTotal`, else `deaths`) feed only the relevance score
(`Signals`); the record has no field for them (decision 4).
"""

import json
import math
import re
from dataclasses import dataclass
from pathlib import Path

from pipeline import calendar
from pipeline.fetch import noaa as fetch_noaa
from pipeline.fetch.event_sample import iter_zip_lines
from pipeline.fetch.sources import NOAA_ID
from pipeline.schema import local_id, normalize_text
from pipeline.time_model import bucket_of, precision_from_wikidata

SOURCE_KEY = "noaa-eq"
FIXTURE_FILE = Path("noaa") / "earthquakes.jsonl.zip"
PAGE = re.compile(r"earthquakes-p(\d{3})\.json")
DOMAIN, SUBDOMAIN = "environment", "earthquake"

UNPUBLISHED, NO_YEAR, BCE = "noaa-unpublished", "noaa-no-year", "noaa-bce-unverified"
DAY_WITHOUT_MONTH, IMPOSSIBLE_DATE = "noaa-day-without-month", "noaa-impossible-date"
NO_COORDINATE, NO_TITLE = "noaa-no-coordinate", "noaa-no-title"
DROP_REASONS = (UNPUBLISHED, NO_YEAR, BCE, DAY_WITHOUT_MONTH, IMPOSSIBLE_DATE, NO_COORDINATE, NO_TITLE)


class NoaaError(Exception):
    pass


def event_id(row_id: int) -> str:
    return local_id(SOURCE_KEY, str(row_id))


def id_number(record_id: str) -> int:
    """`noaa-eq:653` gives 653."""
    return int(record_id.removeprefix(f"{SOURCE_KEY}:"))


def check_unique(rows: list[dict]) -> None:
    seen = set()
    for row in rows:
        rid = row.get("id")
        if type(rid) is not int:
            raise NoaaError(f"NOAA: a row has no integer id: {str(row)[:200]}")
        if rid in seen:
            raise NoaaError(f"NOAA: id {rid} appears twice")
        seen.add(rid)


def read_rows(raw: Path) -> list[dict]:
    """Every NOAA row of `raw`: the fixture zip when it is there, else the snapshot's pages in page order.
    Fails when there are none, when the pages do not form one edition, or when an id repeats."""
    if (raw / FIXTURE_FILE).is_file():
        rows = list(iter_zip_lines(raw / FIXTURE_FILE))
    else:
        folder = raw / fetch_noaa.DIR
        pages = sorted((int(m.group(1)), p) for p in folder.glob("earthquakes-p*.json") if (m := PAGE.fullmatch(p.name)))
        if not pages:
            raise NoaaError(f"{folder} holds no NOAA rows: neither {FIXTURE_FILE.as_posix()} nor earthquakes-pNNN.json")
        if [n for n, _ in pages] != list(range(1, len(pages) + 1)):
            raise NoaaError(f"{folder}: the NOAA pages are not numbered 1 to {len(pages)}")
        bodies = [json.loads(p.read_bytes()) for _, p in pages]
        try:
            fetch_noaa.check_pages(bodies)
        except fetch_noaa.Inconsistent as e:
            raise NoaaError(str(e)) from e
        rows = [row for body in bodies for row in body["items"]]
    check_unique(rows)
    return rows


def _int_or_none(value) -> int | None:
    return value if type(value) is int else None


def _number(value) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return float(value)


def coordinate(row: dict) -> tuple[float, float] | None:
    lon, lat = _number(row.get("longitude")), _number(row.get("latitude"))
    if lon is None or lat is None or not (-180 <= lon <= 180 and -90 <= lat <= 90):
        return None
    return lon, lat


def source_date(row: dict) -> tuple[calendar.SourceDate | None, str | None]:
    """`(date, None)` or `(None, drop reason)` for the date checks of the module docstring."""
    year, month, day = row.get("year"), row.get("month"), row.get("day")
    if type(year) is not int:
        return None, NO_YEAR
    if year <= 0:
        return None, BCE
    if month is not None and type(month) is not int or day is not None and type(day) is not int:
        return None, IMPOSSIBLE_DATE
    if day is not None and month is None:
        return None, DAY_WITHOUT_MONTH
    try:
        return calendar.from_noaa(year, month, day), None
    except ValueError:
        return None, IMPOSSIBLE_DATE


def time_fields(date: calendar.SourceDate) -> dict:
    precision = precision_from_wikidata(date.precision)
    start, end = bucket_of(date.value, precision)
    out = {"interval": {"start": start, "end": end}, "precisionYears": precision, "calendarNote": date.calendar_note}
    return out | ({"uncertainty": date.uncertainty} if date.uncertainty is not None else {})


@dataclass(frozen=True)
class Signals:
    """The raw NOAA values the relevance score reads: deaths (`deathsTotal`, else `deaths`) and magnitude.
    None when the row has no usable value: a missing value is absent, never zero."""
    deaths: float | None
    magnitude: float | None


def signals(row: dict) -> Signals:
    deaths = _number(row.get("deathsTotal"))
    if deaths is None:
        deaths = _number(row.get("deaths"))
    magnitude = _number(row.get("eqMagnitude"))
    return Signals(deaths if deaths is not None and deaths >= 0 else None, magnitude)


@dataclass
class Normalized:
    """`normalize`'s output: events in NOAA id order, their dates, their signals and the dropped rows."""
    events: list[dict]
    dates: dict[str, calendar.SourceDate]
    signals: dict[str, Signals]
    dropped: list[dict]  # {id, reason}, in DROP_REASONS order, then NOAA id order
    rows: int


def drop_reason(row: dict) -> str | None:
    if row.get("publish") is False:
        return UNPUBLISHED
    _, reason = source_date(row)
    if reason:
        return reason
    if coordinate(row) is None:
        return NO_COORDINATE
    if not normalize_text(str(row.get("locationName") or "")).strip():
        return NO_TITLE
    return None


def event_record(row: dict, date: calendar.SourceDate) -> dict:
    lon, lat = coordinate(row)
    return {
        "id": event_id(row["id"]),
        "title": {"en": normalize_text(row["locationName"])},
        **time_fields(date),
        "geometry": {"type": "Point", "coordinates": [lon, lat]},
        "entityIds": [],
        "personIds": [],
        "domain": DOMAIN,
        "subdomain": SUBDOMAIN,
        "relatedIds": [],
        "sources": [{"sourceId": NOAA_ID, "locator": str(row["id"])}],
        "mediaIds": [],
        "verification": "unreviewed",
    }


def normalize(rows: list[dict]) -> Normalized:
    """One event per kept row, in NOAA id order (module docstring). Fails on a repeated id."""
    check_unique(rows)
    events, found_dates, found_signals, dropped = [], {}, {}, []
    for row in sorted(rows, key=lambda r: r["id"]):
        reason = drop_reason(row)
        if reason:
            dropped.append({"id": event_id(row["id"]), "reason": reason})
            continue
        date, _ = source_date(row)
        record = event_record(row, date)
        events.append(record)
        found_dates[record["id"]] = date
        found_signals[record["id"]] = signals(row)
    order = {r: i for i, r in enumerate(DROP_REASONS)}
    dropped.sort(key=lambda d: (order[d["reason"]], id_number(d["id"])))
    return Normalized(events, found_dates, found_signals, dropped, len(rows))
