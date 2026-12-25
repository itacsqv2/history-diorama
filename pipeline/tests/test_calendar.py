"""Calendar rules per source and fetch path, proven on real responses (design 3.2, AC-26, PRD-TRU-02).

Fixtures: `fixtures/raw/calendar/`, raw bodies fetched on 2026-12-09 and locked by `calendar.lock.json`.
The offline guard of `conftest.py` is active, so nothing here reaches the network.
"""

import json
from pathlib import Path

import pytest

from pipeline import calendar as cal

ROOT = Path(__file__).resolve().parents[2]
FIX = ROOT / "fixtures" / "raw" / "calendar"
TIME_FIXTURES = ROOT / "packages" / "time" / "fixtures"


def load(rel: str):
    return json.loads((FIX / rel).read_text(encoding="utf-8"))


def sparql_rows() -> dict[str, dict]:
    """Query service rows keyed by statement ID in JSON form (`Q1048$...`), case-folded."""
    rows = {}
    for b in load("wikidata/sparql.json")["results"]["bindings"]:
        sid = b["statement"]["value"].rsplit("/", 1)[1]
        qid, rest = sid.split("-", 1)
        rows[f"{qid}${rest}".casefold()] = {k: v["value"] for k, v in b.items()}
    return rows


def json_statements(qid: str, prop: str) -> list[dict]:
    return load(f"wikidata/wbgetclaims-{qid}-{prop}.json")["claims"][prop]


def via_query(row: dict) -> cal.SourceDate:
    return cal.from_query_service(row["time"], int(row["precision"]), row["calendar"])


def via_json(statement: dict) -> cal.SourceDate:
    return cal.from_entity_json(statement["mainsnak"]["datavalue"]["value"])


def noaa_event(year: int, event_id: int) -> dict:
    return next(e for e in load(f"noaa/earthquakes-{year}.json")["items"] if e["id"] == event_id)


def via_noaa(event: dict) -> cal.SourceDate:
    return cal.from_noaa(event["year"], event.get("month"), event.get("day"))


# The time axis agrees with packages/time (INV-2).

def test_from_calendar_matches_the_shared_time_fixtures():
    cases = json.loads((TIME_FIXTURES / "calendar.json").read_text(encoding="utf-8"))
    assert cases
    for c in cases:
        y, m, d = c["date"]
        assert cal.from_calendar(y, m, d) == y + (c["dayOfYear"] - 1) / c["daysInYear"]
        assert cal.to_calendar(cal.from_calendar(y, m, d)) == (y, m, d)


# Julian to Gregorian, proleptic, astronomical years.

@pytest.mark.parametrize("julian, gregorian", [
    ((1582, 10, 4), (1582, 10, 14)),   # the day before the papal reform: Thursday 4 Oct = Thursday 14 Oct
    ((1582, 10, 5), (1582, 10, 15)),
    ((1752, 9, 2), (1752, 9, 13)),     # British switch: Wednesday 2 Sep was followed by Thursday 14 Sep
    ((1700, 2, 29), (1700, 3, 11)),    # a Julian leap day that the Gregorian calendar lacks
    ((1900, 1, 1), (1900, 1, 13)),
    ((200, 3, 1), (200, 3, 1)),        # the calendars agree from 1 March 200 to 28 February 300
    ((-99, 7, 13), (-99, 7, 11)),      # 100 BCE: Gregorian is two days behind
])
def test_julian_to_gregorian(julian, gregorian):
    assert cal.julian_to_gregorian(*julian) == gregorian


@pytest.mark.parametrize("year, gap", [(1498, 9), (1582, 10), (1700, 11), (1752, 11), (1800, 12), (1900, 13), (1922, 13), (-99, 2)])
def test_year_gap_days(year, gap):
    assert cal.year_gap_days(year) == gap


def test_gregorian_day_round_trips():
    for date in [(1498, 9, 29), (-99, 7, 11), (0, 2, 29), (2000, 12, 31)]:
        assert cal.from_gregorian_day(cal.gregorian_day(*date)) == date


# Wikidata: both fetch paths give the same date for every statement (AC-26).

ITEMS = [("Q4549898", "P585"), ("Q193515", "P585"), ("Q1048", "P569")]


def test_every_statement_reads_the_same_through_both_paths():
    rows = sparql_rows()
    seen = 0
    for qid, prop in ITEMS:
        for st in json_statements(qid, prop):
            row = rows[st["id"].casefold()]
            value = st["mainsnak"]["datavalue"]["value"]
            assert row["calendar"] == value["calendarmodel"]
            assert int(row["precision"]) == value["precision"]
            assert via_json(st) == via_query(row), st["id"]
            seen += 1
    assert seen == len(rows) == 7


def test_meio_query_service_value_is_already_gregorian():
    """The query service returns 29 Sep 1498 for a statement stored as Julian 20 Sep: converted, flag kept."""
    (st,) = json_statements("Q4549898", "P585")
    assert st["mainsnak"]["datavalue"]["value"]["time"] == "+1498-09-20T00:00:00Z"
    assert st["mainsnak"]["datavalue"]["value"]["calendarmodel"] == cal.JULIAN
    row = sparql_rows()[st["id"].casefold()]
    assert row["time"] == "1498-09-29T00:00:00Z" and row["calendar"] == cal.JULIAN
    date = via_query(row)
    assert (date.year, date.month, date.day, date.calendar_note) == (1498, 9, 29, "julian")
    assert date.value == cal.from_calendar(1498, 9, 29)


def test_british_date_1707_converts_correctly():
    """Acts of Union 1707 came into force on 1 May 1707 (Julian), 12 May (Gregorian). Wikidata holds both."""
    statements = json_statements("Q193515", "P585")
    by_flag = {s["mainsnak"]["datavalue"]["value"]["calendarmodel"]: s for s in statements}
    julian, gregorian = by_flag[cal.JULIAN], by_flag[cal.GREGORIAN]
    assert julian["mainsnak"]["datavalue"]["value"]["time"] == "+1707-05-01T00:00:00Z"
    assert gregorian["mainsnak"]["datavalue"]["value"]["time"] == "+1707-05-12T00:00:00Z"
    j, g = via_json(julian), via_json(gregorian)
    assert (j.year, j.month, j.day, j.calendar_note) == (1707, 5, 12, "julian")
    assert (g.year, g.month, g.day, g.calendar_note) == (1707, 5, 12, None)
    rows = sparql_rows()
    assert {rows[s["id"].casefold()]["time"] for s in statements} == {"1707-05-12T00:00:00Z"}


def test_100_bce_is_astronomical_minus_99_through_both_paths():
    rows = sparql_rows()
    for st in json_statements("Q1048", "P569"):
        written = st["mainsnak"]["datavalue"]["value"]["time"]
        if not written.startswith("-0100-"):
            continue
        assert rows[st["id"].casefold()]["time"].startswith("-0099-")
        assert via_json(st).year == via_query(rows[st["id"].casefold()]).year == -99


def test_coarse_julian_json_values_are_kept_as_written_with_the_note():
    (st,) = [s for s in json_statements("Q1048", "P569") if s["rank"] == "preferred"]
    assert st["mainsnak"]["datavalue"]["value"]["precision"] == cal.MONTH_PRECISION
    date = via_json(st)
    assert (date.year, date.month, date.day, date.calendar_note) == (-99, 7, None, "julian")


def test_query_service_values_are_never_converted():
    # Same text, Julian flag: only the note changes.
    a = cal.from_query_service("1498-09-29T00:00:00Z", 11, cal.JULIAN)
    b = cal.from_query_service("1498-09-29T00:00:00Z", 11, cal.GREGORIAN)
    assert (a.year, a.month, a.day) == (b.year, b.month, b.day) == (1498, 9, 29)
    assert (a.calendar_note, b.calendar_note) == ("julian", None)


@pytest.mark.parametrize("bad", [
    {"time": "+1500-01-01T00:00:00Z", "precision": 11, "calendarmodel": "http://www.wikidata.org/entity/Q12138"},
    {"time": "+0000-01-01T00:00:00Z", "precision": 9, "calendarmodel": cal.GREGORIAN},
    {"time": "+1500-02-30T00:00:00Z", "precision": 11, "calendarmodel": cal.GREGORIAN},
    {"time": "1500", "precision": 9, "calendarmodel": cal.GREGORIAN},
])
def test_json_values_that_cannot_be_read_fail(bad):
    with pytest.raises(ValueError):
        cal.from_entity_json(bad)


@pytest.mark.parametrize("time", ["+1500-00-00T00:00:00Z", "+1500-13-01T00:00:00Z"])
@pytest.mark.parametrize("flag", [cal.GREGORIAN, cal.JULIAN])
def test_an_impossible_month_fails_when_month_precision_keeps_it(time, flag):
    with pytest.raises(ValueError):
        cal.from_entity_json({"time": time, "precision": cal.MONTH_PRECISION, "calendarmodel": flag})
    with pytest.raises(ValueError):
        cal.from_query_service(time.lstrip("+"), cal.MONTH_PRECISION, flag)
    # At year precision Wikidata writes month 00, and the month is ignored.
    assert cal.from_entity_json({"time": "+1500-00-00T00:00:00Z", "precision": 9, "calendarmodel": flag}).month is None


# NOAA: dates as in the source record, calendar unstated.

NOAA_EVENTS = [
    # (year, id, NOAA date, the same day in the Gregorian calendar)
    (1498, 653, (1498, 9, 20), (1498, 9, 29)),    # Meiō, Japan
    (1580, 771, (1580, 4, 6), (1580, 4, 16)),     # Dover Straits, England
    (1692, 1126, (1692, 6, 7), (1692, 6, 17)),    # Port Royal, Jamaica (English colony, Julian until 1752)
]


@pytest.mark.parametrize("year, event_id, given, gregorian", NOAA_EVENTS)
def test_noaa_dates_are_the_record_dates_and_are_kept(year, event_id, given, gregorian):
    """All three are Julian record dates; Port Royal is after 1582, so NOAA uses no cut-off year."""
    date = via_noaa(noaa_event(year, event_id))
    assert (date.year, date.month, date.day) == given
    assert cal.julian_to_gregorian(*given) == gregorian != given
    assert date.calendar_note == "unstated"
    assert date.uncertainty == cal.year_gap_days(year) / cal.days_in_year(year)


def test_noaa_uncertainty_stops_after_1922():
    assert cal.from_noaa(1922, 6, 1).uncertainty == 13 / 365
    assert cal.from_noaa(1923, 6, 1).uncertainty is None
    assert cal.from_noaa(1923, 6, 1).calendar_note == "unstated"


def test_noaa_month_and_year_only_dates():
    month = via_noaa({"year": 1692, "month": 9})
    year = via_noaa(noaa_event(1692, 1124))
    assert (month.month, month.day, month.precision) == (9, None, cal.MONTH_PRECISION)
    assert (year.month, year.day, year.precision) == (None, None, 9)


@pytest.mark.parametrize("args, astronomical", [
    ((-1,), 0),            # 1 BCE
    ((-31, 9, 2), -30),    # Judea, 31 BCE (row 35)
    ((-480, 9, 29), -479), # Saronic Gulf, 480 BCE (row 9713)
    ((-2150,), -2149),     # Bab adh-Dhra, the database's first row: "2150 BC to Present"
])
def test_noaa_bce_years_are_historical_and_become_astronomical(args, astronomical):
    """NOAA has no year 0 (#119): -N is N BCE, which is -N + 1 on the axis. Month and day are kept."""
    date = cal.from_noaa(*args)
    assert (date.year, date.month, date.day) == (astronomical, *args[1:], *[None] * (3 - len(args)))
    assert date.uncertainty == cal.year_gap_days(astronomical) / cal.days_in_year(astronomical)
    assert date.calendar_note == "unstated"


@pytest.mark.parametrize("args", [(0,), (-31, 2, 30), (1500, None, 3), (1500, 2, 30)])
def test_unreadable_noaa_dates_fail(args):
    with pytest.raises(ValueError):
        cal.from_noaa(*args)


# Cross-source matching (AC-26).

def test_meio_matches_across_wikidata_and_noaa_and_wikidata_wins():
    (st,) = json_statements("Q4549898", "P585")
    wikidata = via_query(sparql_rows()[st["id"].casefold()])
    noaa = via_noaa(noaa_event(1498, 653))
    assert cal.match_tolerance_days(1498) == 10
    assert cal.dates_match(wikidata, noaa)
    assert cal.resolve_noaa(wikidata, noaa) is wikidata


def test_tolerance_is_the_gap_plus_one_day_and_no_more():
    wikidata = cal.from_query_service("1498-09-29T00:00:00Z", 11, cal.JULIAN)
    assert cal.dates_match(wikidata, cal.from_noaa(1498, 9, 19))       # 10 days apart
    assert not cal.dates_match(wikidata, cal.from_noaa(1498, 9, 18))   # 11 days apart
    assert cal.resolve_noaa(wikidata, cal.from_noaa(1498, 9, 18)) is None
    assert cal.match_tolerance_days(1582) == 11
    assert cal.match_tolerance_days(1700) == 12
    assert cal.match_tolerance_days(1800) == 13
    assert cal.match_tolerance_days(1900) == 14


def test_matching_needs_day_precision():
    with pytest.raises(ValueError):
        cal.dates_match(cal.from_noaa(1692, 6), cal.from_noaa(1692, 6, 7))
