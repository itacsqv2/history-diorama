"""NOAA NCEI earthquake rows to events (issue #52, PR B; design 3.2, 3.5 stage 1, 3.7).

`read_rows` reads the rows of the build's raw folder: the fixture zip `noaa/earthquakes.jsonl.zip`, or
the snapshot's pages `noaa/earthquakes-pNNN.json`, which must form one edition (`fetch.noaa.check_pages`).
A NOAA `id` that appears twice fails the build.

`normalize` turns each kept row into one `HistoricalEvent` without `region`, `relevance` and `minZoom`,
which `relevance.assign` adds (#51):

- `id` `noaa-eq:<id>` (`local_id`); `title` `{"en": display_title(locationName)}` (issue #117): the
  raw text with only its letter case and whitespace changed, never a letter added, removed or replaced
  (decision 5); `geometry` a Point `[longitude, latitude]`; `domain` `environment`, `subdomain`
  `earthquake`; `sources` `[{sourceId: "src:noaa-ncei-earthquakes", locator: "<id>"}]`; `verification`
  `unreviewed`; `entityIds`, `personIds`, `relatedIds` and `mediaIds` empty.
- The date goes through `calendar.from_noaa`, kept as given: `calendarNote` `unstated`, and before 1923
  `uncertainty`, that year's Julian-Gregorian gap in years. A day gives day precision, a month alone month
  precision, a year alone the 1-year interval `[Y, Y+1)` (`time_model.bucket_of`). `hour` is not read.

A row is dropped, never repaired, for the first reason that applies (`DROP_REASONS`):

1. `noaa-unpublished`: `publish` is `false`.
2. `noaa-no-year`: no integer `year`.
3. `noaa-year-zero`: a year of 0, which NOAA's numbering does not have (-1 is 1 BCE, #119).
4. `noaa-day-without-month`.
5. `noaa-impossible-date`: a month or day the calendar does not have.
6. `noaa-no-coordinate`: a missing, non-numeric or out-of-range latitude or longitude. Nothing is
   geocoded from `locationName`.
7. `noaa-misplaced`: a row of `MISPLACED`, whose point NOAA puts in another country than its
   `locationName`. The entry holds the wrong point, so a row that NOAA corrects ships again.
8. `noaa-no-title`: `locationName` is empty after `normalize_text`; the schema needs a title.

`display_title` (issue #117, design 3.5 stage 1) runs `normalize_text`, turns every run of whitespace into
one space, trims both ends, then re-cases each word, a maximal run of letters:

- a word right after an apostrophe is lower case (`GEORGE'S` gives `George's`), unless the word before the
  apostrophe is a lone `L` or `D` (`L'AQUILA` gives `L'Aquila`);
- a compass abbreviation (`COMPASS`) or a country acronym (`ACRONYMS`: USA, UK, USSR) stays upper case
  unless a hyphen touches it;
- a small word (`SMALL_WORDS`), or a particle (`PARTICLES`) right after a space, is lower case unless it
  starts a segment: the title's start, or after `:` `;` `,` `(` `[`;
- a particle between two hyphens (`HYPHEN_PARTICLES`) is lower case (`PORT-AU-PRINCE`);
- any other word gets an upper-case first letter and lower-case rest.

So `title.lower()` equals the collapsed raw text's `lower()`, as the tests prove on the fixtures and the
full `data-2026-12-11` build. Punctuation, spelling and a
missing space after a comma stay as the source has them. `CHANGES` credits the step in `sources.json`.

Magnitude (`eqMagnitude`) and deaths (`deathsTotal`, else `deaths`) feed the relevance score (`Signals`).
Since #120 the record also carries them as `earthquake: {magnitude?, deaths?}` (`earthquake_field`), from the
same `Signals`, so the panel shows the values the score reads, with one exception. `deaths` is written as an
integer: a value with a fraction drops `deaths`, never rounds it, while the score still reads it, and
`Normalized.fractional_deaths` lists the event. The `data-2026-12-11` build has no such count. A missing value
leaves its key out, never 0. `dedupe.merge` carries the field onto a merged Wikidata record, and the chunks
omit it (`pipeline.publish.chunks`).
"""

import json
import math
import re
from dataclasses import dataclass, field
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

UNPUBLISHED, NO_YEAR, YEAR_ZERO = "noaa-unpublished", "noaa-no-year", "noaa-year-zero"
DAY_WITHOUT_MONTH, IMPOSSIBLE_DATE = "noaa-day-without-month", "noaa-impossible-date"
NO_COORDINATE, MISPLACED_POINT, NO_TITLE = "noaa-no-coordinate", "noaa-misplaced", "noaa-no-title"
DROP_REASONS = (UNPUBLISHED, NO_YEAR, YEAR_ZERO, DAY_WITHOUT_MONTH, IMPOSSIBLE_DATE, NO_COORDINATE, MISPLACED_POINT,
                NO_TITLE)
# Rows NOAA places at Crete though they name a place in Italy (review of #359): id to that wrong point.
MISPLACED = {11: (25.5, 35.5), 21: (25.0, 35.0)}  # Lacus Cimini, Rome


# What this module does to NOAA's text, as `Source.changes` codes (design 3.4, issue #117).
CHANGES = ("titles_recased",)
# The step only a row before 1 CE goes through: NOAA's -31 is 31 BCE, the astronomical year -30 (`calendar.from_noaa`, #119).
BCE_CHANGE = "bce_to_astronomical"

COMPASS = frozenset("N S E W NE NW SE SW NNE NNW ENE ESE SSE SSW WNW WSW".split())
# Country acronyms NOAA uses that stay upper case, like a compass abbreviation (review of #133).
ACRONYMS = frozenset("USA UK USSR".split())
SMALL_WORDS = frozenset("of off and the to in".split())
PARTICLES = frozenset("de del la las los el da do di du le en des".split())
HYPHEN_PARTICLES = frozenset("a au de du e i la le en des".split())
SEGMENT_STARTS = frozenset(":;,([")
APOSTROPHES = frozenset("'\u2019")
WORD = re.compile(r"[^\W\d_]+")
SPACES = re.compile(r"\s+")


class NoaaError(Exception):
    pass


def event_id(row_id: int) -> str:
    return local_id(SOURCE_KEY, str(row_id))


def changes(events: list[dict]) -> list[str]:
    """The codes to credit NOAA with for the staged `events`: `BCE_CHANGE` only when one of NOAA's own is before 1 CE."""
    early = any(e["id"].startswith(f"{SOURCE_KEY}:") and e["interval"]["start"] < 1 for e in events)
    return [*([BCE_CHANGE] if early else []), *CHANGES]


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
    if year == 0:
        return None, YEAR_ZERO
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
    None when the row has no usable value: a missing value is absent, never zero.
    `severe` is for a row with neither: whether NOAA's classes call the earthquake severe (`is_severe`)."""
    deaths: float | None
    magnitude: float | None
    severe: bool = False


# NOAA's classes of deaths and damage run from 1 to 4; 3 is 101 to 1,000 deaths, and "severe" damage. The
# intensity is on the Modified Mercalli scale; from 9, heavy damage to solid buildings.
SEVERE_ORDER, SEVERE_INTENSITY = 3, 9


def is_severe(row: dict) -> bool:
    orders = [_number(row.get(k)) or 0 for k in ("deathsAmountOrder", "damageAmountOrder")]
    return max(orders) >= SEVERE_ORDER or (_number(row.get("intensity")) or 0) >= SEVERE_INTENSITY


def signals(row: dict) -> Signals:
    deaths = _number(row.get("deathsTotal"))
    if deaths is None:
        deaths = _number(row.get("deaths"))
    magnitude = _number(row.get("eqMagnitude"))
    return Signals(deaths if deaths is not None and deaths >= 0 else None, magnitude, is_severe(row))


def earthquake_field(found: Signals) -> tuple[dict, bool]:
    """The record's `earthquake` from its signals, and True when a death count with a fraction was left out."""
    out = {} if found.magnitude is None else {"magnitude": found.magnitude}
    if found.deaths is None:
        return out, False
    if not found.deaths.is_integer():
        return out, True
    return {**out, "deaths": int(found.deaths)}, False


@dataclass
class Normalized:
    """`normalize`'s output: events in NOAA id order, their dates, their signals and the dropped rows."""
    events: list[dict]
    dates: dict[str, calendar.SourceDate]
    signals: dict[str, Signals]
    dropped: list[dict]  # {id, reason}, in DROP_REASONS order, then NOAA id order
    rows: int
    fractional_deaths: list[str] = field(default_factory=list)  # event ids whose death count had a fraction


def _cased(ch: str, upper: bool) -> str:
    """`ch` in the asked case, or `ch` itself when that case is not one letter of the same lower form
    (`ß` would become `SS`): the rule never adds or changes a letter."""
    mapped = ch.upper() if upper else ch.lower()
    return mapped if len(mapped) == 1 and mapped.lower() == ch.lower() else ch


def _word_case(word: str, text: str, start: int, end: int, prev_end: int, prev_word: str | None) -> str:
    before = text[start - 1] if start else ""
    after = text[end] if end < len(text) else ""
    key = word.lower()
    if before in APOSTROPHES:
        if prev_word is not None and prev_end == start - 1 and prev_word.lower() in ("l", "d"):
            return _title(word)
        return "".join(_cased(c, False) for c in word)
    if word.upper() in COMPASS | ACRONYMS and before != "-" and after != "-":
        return "".join(_cased(c, True) for c in word)
    segment_start = prev_word is None or any(c in SEGMENT_STARTS for c in text[prev_end:start])
    if not segment_start and (key in SMALL_WORDS or (key in PARTICLES and before == " ")):
        return "".join(_cased(c, False) for c in word)
    if before == "-" and after == "-" and key in HYPHEN_PARTICLES:
        return "".join(_cased(c, False) for c in word)
    return _title(word)


def _title(word: str) -> str:
    return _cased(word[0], True) + "".join(_cased(c, False) for c in word[1:])


def display_title(location_name: str) -> str:
    """NOAA's `locationName` as a readable title (module docstring, issue #117): whitespace runs become one
    space, both ends are trimmed and each word is re-cased. Only case and whitespace change."""
    text = SPACES.sub(" ", normalize_text(location_name)).strip()
    out, last, prev_end, prev_word = [], 0, 0, None
    for m in WORD.finditer(text):
        out.append(text[last:m.start()])
        out.append(_word_case(m.group(), text, m.start(), m.end(), prev_end, prev_word))
        last, prev_end, prev_word = m.end(), m.end(), m.group()
    out.append(text[last:])
    return "".join(out)


def drop_reason(row: dict) -> str | None:
    if row.get("publish") is False:
        return UNPUBLISHED
    _, reason = source_date(row)
    if reason:
        return reason
    if coordinate(row) is None:
        return NO_COORDINATE
    if MISPLACED.get(row["id"]) == coordinate(row):
        return MISPLACED_POINT
    if not normalize_text(str(row.get("locationName") or "")).strip():
        return NO_TITLE
    return None


def event_record(row: dict, date: calendar.SourceDate, quake: dict) -> dict:
    lon, lat = coordinate(row)
    return {
        "id": event_id(row["id"]),
        "title": {"en": display_title(row["locationName"])},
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
        "earthquake": quake,
    }


def normalize(rows: list[dict]) -> Normalized:
    """One event per kept row, in NOAA id order (module docstring). Fails on a repeated id."""
    check_unique(rows)
    events, found_dates, found_signals, dropped, fractional = [], {}, {}, [], []
    for row in sorted(rows, key=lambda r: r["id"]):
        reason = drop_reason(row)
        if reason:
            dropped.append({"id": event_id(row["id"]), "reason": reason})
            continue
        date, _ = source_date(row)
        found = signals(row)
        quake, fraction = earthquake_field(found)
        record = event_record(row, date, quake)
        events.append(record)
        found_dates[record["id"]] = date
        found_signals[record["id"]] = found
        if fraction:
            fractional.append(record["id"])
    order = {r: i for i, r in enumerate(DROP_REASONS)}
    dropped.sort(key=lambda d: (order[d["reason"]], id_number(d["id"])))
    return Normalized(events, found_dates, found_signals, dropped, len(rows), fractional)
