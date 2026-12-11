"""The Wikidata event stage, `pipeline/events/` (issue #50; design 3.2, 3.5).

Stage 1 (`read`) and stage 2 (`dates`) on three inputs:

- the committed fixtures (`fixtures/raw/wikidata/events/`), real snapshot rows of the AC items;
- `data/wdqs-rows.json`, real repeated query-service rows of three items (#49), read as a snapshot store;
- `data/events-dates.json`, synthetic rows with unassigned QIDs (Q900000001 and up) for the rules the
  fixtures do not exercise: deprecated and preferred ranks, ties, and the −3399 flag.

Everything runs offline.
"""

import dataclasses
import json
from pathlib import Path

import pytest

from pipeline.calendar import from_calendar
from pipeline.events import dates, read
from pipeline.fetch import events, sparql
from pipeline.fetch.bodies import BodyStore
from pipeline.time_model import PRECISION

DATA = Path(__file__).parent / "data"


@pytest.fixture(scope="module")
def fixture_items() -> dates.Normalized:
    return dates.normalize(read.read_fixtures())


@pytest.fixture(scope="module")
def unit() -> dates.Normalized:
    doc = json.loads((DATA / "events-dates.json").read_text(encoding="utf-8"))
    stores = read.Stores(items={e["id"]: e["rows"] for e in doc["items"]},
                         links={e["id"]: e["rows"] for e in doc["links"]})
    return dates.normalize(stores)


def alternatives_of(normalized: dates.Normalized, qid: str) -> dict[str, dict]:
    return {a["property"]: a for a in normalized.alternatives if a["id"] == f"wd:{qid}"}


def drops_of(normalized: dates.Normalized, qid: str) -> list[dict]:
    return [d for d in normalized.dropped if d["id"] == f"wd:{qid}"]


# Real repeated rows: one record per item.

def write_snapshot(raw: Path, bodies: list[dict], kept: int) -> None:
    store = BodyStore(raw, events.EVENTS_DIR, read.ITEMS_STORE).load()
    for copy in ("", ":again"):  # every body twice, as a second slice or kind would return it
        for body in bodies:
            store.add(body["key"] + copy, "https://query.wikidata.org/sparql", json.dumps(body).encode())
    events.write_manifest(raw, kept, [])


def test_repeated_query_rows_merge_to_one_record_per_item(tmp_path):
    """Issue #50, section 8: the real rows of `wdqs-rows.json` give one dated item per QID."""
    recorded = json.loads((DATA / "wdqs-rows.json").read_text(encoding="utf-8"))
    write_snapshot(tmp_path, recorded["bodies"], kept=len(recorded["expect"]))
    stores = read.read_snapshot(tmp_path)
    assert {q: len(rows) for q, rows in stores.items.items()} == recorded["expect"]
    normalized = dates.normalize(stores)
    assert list(normalized.items) == sparql.sorted_qids(recorded["expect"]) and normalized.dropped == []
    # Q1192043 has a P580 (-65) and a P585 (226): one item, both dates, and its single event uses P585.
    item = normalized.items["Q1192043"]
    assert set(item.dates) == {"P580", "P585"} and item.event_property() == "P585"
    # Q202763: the Preferred P580 (476, year) wins over the Normal ones, though they are earlier.
    assert normalized.items["Q202763"].dates["P580"].time == "0476-01-01T00:00:00Z"


def test_a_snapshot_read_fails_when_the_kept_count_differs_from_the_manifest(tmp_path):
    recorded = json.loads((DATA / "wdqs-rows.json").read_text(encoding="utf-8"))
    write_snapshot(tmp_path, recorded["bodies"], kept=4)
    with pytest.raises(read.ReadError, match="keeps 3 items, but the manifest records 4"):
        read.read_snapshot(tmp_path)


def test_a_snapshot_without_a_manifest_fails(tmp_path):
    with pytest.raises(read.ReadError, match="no event manifest"):
        read.read_snapshot(tmp_path)


def test_the_fixtures_read_one_entry_per_item_in_qid_order():
    stores = read.read_fixtures()
    assert list(stores.items) == sparql.sorted_qids(stores.items)
    assert set(stores.links) <= set(stores.items)
    assert set(events.AC_QIDS) <= set(stores.items)


# The AC items on the fixtures.

def test_meio_is_julian_and_keeps_the_query_service_date(fixture_items):
    """AC-26: the query service already converted Meiō (`wd:Q4549898`); the flag gives the note."""
    item = fixture_items.items["Q4549898"]
    assert item.dates["P585"].time == "1498-09-29T00:00:00Z"
    assert item.time("P585").fields() == {
        "interval": {"start": from_calendar(1498, 9, 29), "end": from_calendar(1498, 9, 30)},
        "precisionYears": PRECISION["day"], "calendarNote": "julian"}


def test_santa_maria_delle_grazie_covers_its_century(fixture_items):
    """AC-8, AC-18: P571 1401 at century precision is [1401, 1501), 100 years; the deprecated point is dropped."""
    item = fixture_items.items["Q244952"]
    assert item.time("P571").fields() == {"interval": {"start": 1401, "end": 1501}, "precisionYears": 100}
    assert (item.coordinate.lon, item.coordinate.lat) == (9.1711111111111, 45.465833333333)
    coordinate = alternatives_of(fixture_items, "Q244952")["P625"]
    assert coordinate["dropped"] == [{"lon": 9.170408, "lat": 45.466008, "rank": "DeprecatedRank"}]


def test_the_italian_wars_close_with_their_end_time(fixture_items):
    """AC-23: P580 1494 and P582 1559 give [1494, 1560)."""
    item = fixture_items.items["Q273348"]
    assert item.event_property() == "P580"
    fields = item.time("P580").fields()
    assert fields["interval"] == {"start": 1494, "end": 1560} and fields["precisionYears"] == 1


def test_spain_keeps_its_earliest_finest_inception_and_lists_the_others(fixture_items):
    """Amendment 4: Q29's five Normal P571 values keep 1516-03-24; the report lists the other four."""
    item = fixture_items.items["Q29"]
    assert item.dates["P571"].time == "1516-03-24T00:00:00Z"
    dropped = alternatives_of(fixture_items, "Q29")["P571"]["dropped"]
    assert sorted(d["time"][:10] for d in dropped) == ["1715-01-01", "1812-03-19", "1931-12-09", "1978-12-29"]


def test_every_kept_fixture_item_has_a_valid_interval(fixture_items):
    for qid, item in fixture_items.items.items():
        for prop in item.dates:
            t = item.time(prop)
            assert dates.FIRST_YEAR <= t.start < t.end, (qid, prop)


def test_the_fixtures_hold_no_date_before_the_first_year(fixture_items):
    """Section 6: the fixtures have no such row; the unit rows below prove the flag."""
    assert not [q for q, item in fixture_items.items.items() if item.before_first_year]


def test_the_finest_precision_decides_on_real_rows(fixture_items):
    """Amendment 4 on the fixtures: Q5933's year 1540 beats its earlier century value 901."""
    assert fixture_items.items["Q5933"].dates["P571"].time == "1540-01-01T00:00:00Z"
    assert [d["time"] for d in alternatives_of(fixture_items, "Q5933")["P571"]["dropped"]] == ["0901-01-01T00:00:00Z"]


def test_stage_two_is_deterministic():
    a, b = dates.normalize(read.read_fixtures()), dates.normalize(read.read_fixtures())
    assert a.alternatives == b.alternatives and a.dropped == b.dropped
    assert {q: i.time(i.event_property()) for q, i in a.items.items()} == \
           {q: i.time(i.event_property()) for q, i in b.items.items()}


# The rules on synthetic rows.

def test_a_deprecated_date_and_coordinate_are_dropped_and_listed(unit):
    item = unit.items["Q900000001"]
    assert item.dates["P571"].time == "1460-01-01T00:00:00Z"
    assert (item.coordinate.lon, item.coordinate.lat) == (11.0, 45.0)
    alt = alternatives_of(unit, "Q900000001")
    assert alt["P571"]["dropped"] == [{"time": "1450-05-02T00:00:00Z", "precision": 11, "calendar": "Q1985727",
                                       "rank": "DeprecatedRank"}]
    assert alt["P625"]["dropped"] == [{"lon": 10.0, "lat": 45.0, "rank": "DeprecatedRank"}]


def test_a_preferred_date_wins_over_a_finer_earlier_normal_one(unit):
    item = unit.items["Q900000002"]
    assert item.dates["P585"].time == "1505-01-01T00:00:00Z"
    assert item.time("P585").fields()["interval"] == {"start": 1505, "end": 1506}
    assert [d["time"] for d in alternatives_of(unit, "Q900000002")["P585"]["dropped"]] == ["1500-01-10T00:00:00Z"]


def test_the_items_own_preferred_coordinate_wins(unit):
    """Own P625 before P276, then Preferred rank, then the smallest (lon, lat)."""
    item = unit.items["Q900000002"]
    assert (item.coordinate.lon, item.coordinate.lat, item.coordinate.via) == (30.0, 41.0, None)
    dropped = alternatives_of(unit, "Q900000002")["P625"]["dropped"]
    assert dropped == [{"lon": 20.0, "lat": 40.0, "rank": "NormalRank"},
                       {"lon": 5.0, "lat": 5.0, "rank": "PreferredRank", "via": "Q900000101"}]


def test_a_millennium_before_the_first_year_is_flagged(unit):
    """Section 6: −3000 at millennium precision starts at −3999, below −3399. Stage 2 keeps and flags it;
    PR 3 drops the event once it knows whether the item is a place."""
    item = unit.items["Q900000003"]
    assert item.time("P571").start == -3999 and item.before_first_year == {"P571"}
    assert drops_of(unit, "Q900000003") == []


def test_only_the_date_before_the_first_year_is_flagged(unit):
    item = unit.items["Q900000004"]
    assert set(item.dates) == {"P580", "P585"} and item.before_first_year == {"P580"}
    assert item.time("P585").start == -3300


def test_a_flagged_p585_never_falls_back_to_a_valid_p571(unit):
    """A non-place item's event stays on P585 even when only P585 is before −3399; PR 3 drops that event."""
    item = unit.items["Q900000012"]
    assert item.before_first_year == {"P585"} and item.event_property() == "P585"
    assert item.time("P571").start == 1450


def test_an_item_with_only_deprecated_dates_or_coordinates_is_dropped(unit):
    assert drops_of(unit, "Q900000005") == [{"id": "wd:Q900000005", "reason": "no-date"}]
    assert drops_of(unit, "Q900000006") == [{"id": "wd:Q900000006", "reason": "no-coordinate"}]
    assert "Q900000005" not in unit.items and "Q900000006" not in unit.items
    # Their dropped values are still listed, with no kept value.
    assert alternatives_of(unit, "Q900000005")["P585"]["kept"] is None
    assert alternatives_of(unit, "Q900000006")["P625"]["kept"] is None


def test_a_property_with_only_deprecated_values_lists_them_with_no_kept_value(unit):
    item = unit.items["Q900000016"]
    assert set(item.dates) == {"P571"}
    alt = alternatives_of(unit, "Q900000016")["P585"]
    assert alt["kept"] is None and [d["rank"] for d in alt["dropped"]] == ["DeprecatedRank"]


def test_a_finer_later_value_beats_an_earlier_coarse_one(unit):
    """Amendment 4: century 1401 against day 1450-05-02 keeps 1450-05-02."""
    assert unit.items["Q900000010"].dates["P571"].time == "1450-05-02T00:00:00Z"


def test_the_smallest_lon_then_lat_wins_among_own_normal_coordinates(unit):
    item = unit.items["Q900000011"]
    assert (item.coordinate.lon, item.coordinate.lat) == (11.5, 46.5)


def test_equal_year_values_break_ties_on_their_text(unit):
    """1500-01-01 and 1500-06-01 at year precision are both 1500; the smaller text wins."""
    assert unit.items["Q900000015"].dates["P585"].time == "1500-01-01T00:00:00Z"


def test_a_start_time_without_an_end_is_its_own_bucket(unit):
    assert unit.items["Q900000013"].time("P580").fields() == {"interval": {"start": 1500, "end": 1501},
                                                               "precisionYears": 1}


def test_a_julian_end_time_alone_sets_the_note(unit):
    fields = unit.items["Q900000014"].time("P580").fields()
    assert fields["interval"] == {"start": 1500, "end": 1511} and fields["calendarNote"] == "julian"


def test_equal_values_break_ties_on_the_calendar_iri(unit):
    item = unit.items["Q900000007"]
    assert item.dates["P571"].calendar == "http://www.wikidata.org/entity/Q1985727"
    assert "calendarNote" not in item.time("P571").fields()
    dropped = alternatives_of(unit, "Q900000007")["P571"]["dropped"]
    assert [(d["time"][:4], d["calendar"]) for d in dropped] == [("1600", "Q1985786"), ("1601", "Q1985727")]


def test_the_end_time_follows_the_date_rule(unit):
    """P582 drops its deprecated value: [1494, 1560), and the dropped 1600 is listed."""
    item = unit.items["Q900000008"]
    assert item.time("P580").fields()["interval"] == {"start": 1494, "end": 1560}
    assert [d["time"][:4] for d in alternatives_of(unit, "Q900000008")["P582"]["dropped"]] == ["1600"]


def test_a_non_place_item_takes_p585_then_p580_then_p571(unit):
    item = unit.items["Q900000009"]
    assert set(item.dates) == {"P571", "P580", "P585"} and item.event_property() == "P585"
    without_p585 = dataclasses.replace(item, dates={p: v for p, v in item.dates.items() if p != "P585"})
    assert without_p585.event_property() == "P580"


def test_the_drop_list_is_in_qid_order(unit):
    assert unit.dropped == [{"id": "wd:Q900000005", "reason": "no-date"},
                            {"id": "wd:Q900000006", "reason": "no-coordinate"}]
