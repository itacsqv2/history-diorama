"""The Wikidata event stage, `pipeline/events/` (issue #50; design 3.2, 3.5).

Every stage, from `read` to `stage`, on four inputs:

- the committed fixtures (`fixtures/raw/wikidata/events/`), real snapshot rows of the AC items;
- `data/wdqs-rows.json`, real repeated query-service rows of three items (#49), read as a snapshot store;
- `data/events-dates.json`, synthetic rows with unassigned QIDs (Q900000001 and up) for the rules the
  fixtures do not exercise: deprecated and preferred ranks, ties, and the −3399 flag;
- `data/events-b6.json`, synthetic rows with unassigned QIDs for decision B6 (plan section 3).

Everything runs offline.
"""

import dataclasses
import json
import re
from pathlib import Path

import pytest

from pipeline.calendar import from_calendar
from pipeline.events import classify, dates, labels, links, read, records, relevance, report, stage, validate
from pipeline.fetch import events, sparql
from pipeline.fetch.sources import CLIOPATRIA_FILE, FIXTURES, read_geojson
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


def test_a_snapshot_read_takes_only_allowed_values_and_the_fallback_labels(tmp_path):
    """B6 on the way in: people and entities are read only for link values with a linked-humans row; an
    entity with no chain label takes the fallback store's labels and sitelink URLs (design 3.10)."""
    recorded = json.loads((DATA / "wdqs-rows.json").read_text(encoding="utf-8"))
    write_snapshot(tmp_path, recorded["bodies"], kept=len(recorded["expect"]))
    q = sparql.sorted_qids(recorded["expect"])[0]  # any kept item will do

    def body(rows):
        return json.dumps({"head": {"vars": []}, "results": {"bindings": [
            {k: {"type": "literal", "value": v} for k, v in r.items()} for r in rows]}}).encode()

    def store(name, payload):
        BodyStore(tmp_path, events.EVENTS_DIR, name).load().add(f"{name}:0", "https://example.invalid", payload)

    e = sparql.ENTITY
    store(events.LINKS_STORE, body([{"item": e + q, "prop": e + "P710", "rank": dates.PREFERRED, "value": e + v}
                                    for v in ("Q900000002", "Q900000004")]))
    store(events.HUMANS_STORE, body([{"value": e + "Q900000002", "deadHuman": "true"}]))
    store(events.PEOPLE_STORE, body([{"person": e + p, "prop": e + "P570", "rank": dates.PREFERRED,
                                      "time": "1500-01-01T00:00:00Z"} for p in ("Q900000002", "Q900000003")]))
    store(events.ENTITIES_STORE, json.dumps({"entities": {
        q: {"id": q, "labels": {}, "sitelinks": {"kowiki": {"site": "kowiki"}}},
        "Q900000002": {"id": "Q900000002", "labels": {"en": {"language": "en", "value": "p"}}}}}).encode())
    store(events.FALLBACK_STORE, json.dumps({"entities": {q: {"id": q, "labels": {"ko": {"language": "ko", "value": "k"}},
        "sitelinks": {"kowiki": {"site": "kowiki", "url": "https://ko.wikipedia.org/wiki/K"}}}}}).encode())
    manifest = json.loads((tmp_path / events.MANIFEST_FILE).read_text(encoding="utf-8"))
    stores = read.read_snapshot(tmp_path)
    assert manifest["linksStore"] == events.LINKS_STORE
    assert stores.humans == {"Q900000002": True}
    assert list(stores.people) == ["Q900000002"]  # Q900000003 has no deadHuman row
    assert set(stores.entities) == {q, "Q900000002"}
    assert stores.entities[q]["labels"] == {"ko": {"language": "ko", "value": "k"}}
    assert stores.entities[q]["sitelinks"]["kowiki"]["url"] == "https://ko.wikipedia.org/wiki/K"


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
    `records` drops the event once it knows whether the item is a place (tests below)."""
    item = unit.items["Q900000003"]
    assert item.time("P571").start == -3999 and item.before_first_year == {"P571"}
    assert drops_of(unit, "Q900000003") == []


def test_only_the_date_before_the_first_year_is_flagged(unit):
    item = unit.items["Q900000004"]
    assert set(item.dates) == {"P580", "P585"} and item.before_first_year == {"P580"}
    assert item.time("P585").start == -3300


def test_a_flagged_p585_never_falls_back_to_a_valid_p571(unit):
    """A non-place item's event stays on P585 even when only P585 is before −3399; `records` drops that event."""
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


# Stage 4: the label cut (plan section 4, amendment 2).

def entity(labels_: dict, descriptions: dict | None = None, sitelinks: dict | None = None) -> dict:
    return {"labels": {k: {"language": k, "value": v} for k, v in labels_.items()},
            "descriptions": {k: {"language": k, "value": v} for k, v in (descriptions or {}).items()},
            **({"sitelinks": sitelinks} if sitelinks else {})}


@pytest.fixture(scope="module")
def fixture_stores() -> read.Stores:
    return read.read_fixtures()


def test_ac32_smaradahana_keeps_its_only_chain_label(fixture_stores):
    """AC-32: Smaradahana (`wd:Q4187393`) has of the chain languages only English."""
    title = labels.cut_labels(fixture_stores.entities["Q4187393"], fixture_stores.revisions.get("Q4187393"))
    assert set(title.texts) == {"en"} and title.rule == labels.RULE_PRIMARY


def test_ac32_catanauan_ships_without_italian_or_english(fixture_stores):
    """AC-32: Catanauan (`wd:Q103872`) keeps `mul` and the first chain label, Chinese; its description keeps
    `it`, `en` and the first chain language, French."""
    e = fixture_stores.entities["Q103872"]
    assert list(labels.cut_labels(e).texts) == ["mul", "zh"]
    assert list(labels.cut_descriptions(e).texts) == ["it", "en", "fr"]


def test_ac25_the_english_title_keeps_its_raw_apostrophe(fixture_stores):
    """AC-25: St. Peter's Basilica keeps `'`; nothing is escaped."""
    assert "'" in labels.cut_labels(fixture_stores.entities["Q12512"]).texts["en"]


def test_every_cut_text_is_the_entitys_own_text(fixture_stores):
    """AC-32: every string of every cut map equals the entity's label or description in that language."""
    for q, e in fixture_stores.entities.items():
        for cut, field in ((labels.cut_labels(e, fixture_stores.revisions.get(q)), "labels"),
                           (labels.cut_descriptions(e), "descriptions")):
            assert set(cut.texts) <= set(labels.LANGUAGES), q
            for lang, text in cut.texts.items():
                assert text == e[field][lang]["value"], (q, lang)


def test_the_first_chain_language_present_is_added():
    cut = labels.cut_texts({"en": "a", "de": "b", "fr": "c", "ko": "d"})
    assert cut.texts == {"en": "a", "fr": "c"} and cut.rule == labels.RULE_PRIMARY
    cut = labels.cut_texts({"ja": "x", "ar": "y"})
    assert cut.texts == {"ja": "x"} and cut.rule == labels.RULE_CHAIN


def test_without_a_chain_label_the_earliest_edition_with_a_label_is_kept():
    """The earliest edition (`zh_yuewiki`) has no `zh-yue` label, so the next earliest, Korean, supplies it."""
    e = entity({"ko": "k", "vi": "v"}, sitelinks={"zh_yuewiki": {"site": "zh_yuewiki"}, "kowiki": {"site": "kowiki"},
                                                  "viwiki": {"site": "viwiki"}})
    revisions = {"viwiki": "2005-01-01T00:00:00Z", "zh_yuewiki": "2003-01-01T00:00:00Z", "kowiki": "2004-01-01T00:00:00Z"}
    cut = labels.cut_labels(e, revisions)
    assert cut.texts == {"ko": "k"} and cut.rule == labels.RULE_EDITION
    assert labels.editions(revisions, e["sitelinks"]) == ["zh-yue", "ko", "vi"]


def test_the_edition_code_is_the_host_subdomain_when_the_url_is_known():
    sitelinks = {"be_x_oldwiki": {"url": "https://be-tarask.wikipedia.org/wiki/X"}}
    assert labels.edition_code("be_x_oldwiki", sitelinks) == "be-tarask"
    assert labels.edition_code("zh_min_nanwiki", {}) == "zh-min-nan"


def test_descriptions_get_no_earliest_edition_fallback_and_an_empty_map_stays_empty():
    e = entity({"ko": "k"}, {"ko": "d"}, sitelinks={"kowiki": {"site": "kowiki"}})
    assert labels.cut_descriptions(e) == labels.Cut({}, None)
    assert labels.cut_labels(entity({"ko": "k"})) == labels.Cut({}, None)  # no revisions, no edition


def test_cut_texts_are_normalised_and_a_text_left_empty_is_absent():
    """AC-25: a bidi control is removed; an `it` label of only controls counts as missing, so `en` and `fr` stay."""
    cut = labels.cut_labels(entity({"it": "\u202e\u202c", "en": "Rome\u202e", "fr": "Rome"}))
    assert cut.texts == {"en": "Rome", "fr": "Rome"}


# Stage 5: links, people and decision B6 (plan section 3, amendment 3).

B6_DOC = json.loads((DATA / "events-b6.json").read_text(encoding="utf-8"))


def b6_stores() -> read.Stores:
    return read.Stores(items={e["id"]: e["rows"] for e in B6_DOC["items"]},
                       links={e["id"]: e["rows"] for e in B6_DOC["links"]},
                       humans={e["id"]: e["rows"][0]["deadHuman"] == "true" for e in B6_DOC["linkedHumans"]},
                       people={e["id"]: e["rows"] for e in B6_DOC["people"]},
                       entities={e["id"]: e for e in B6_DOC["entities"]})


def context(stores: read.Stores, clio=None, **kw) -> links.LinkContext:
    return links.LinkContext(stores.humans, stores.people, stores.entities, stores.revisions, clio or {}, **kw)


def run_b6(clio=None, **kw) -> tuple[links.Linked, str]:
    stores = b6_stores()
    item = dates.normalize(stores).items["Q900000001"]
    planned = [("Q900000001", "wd:Q900000001", item.time(item.event_property()).fields()["interval"])]
    linked = links.link_events(planned, stores.links, context(stores, clio, **kw))
    serialized = json.dumps({"events": {k: dataclasses.asdict(v) for k, v in linked.events.items()},
                             "people": linked.people, "report": {"droppedLinks": linked.dropped}})
    return linked, serialized


def test_b6_only_a_dead_human_with_a_people_record_is_linked():
    """Amendment 3: of the P710 values only Q900000002 (deadHuman true, people record) appears, as a person,
    a `personIds` entry and a `participant` relationship. The others are counted, never listed: Q900000003
    has no people record, Q900000020 has people rows whose only P570 is deprecated, and Q900000004 has no
    linked-humans row."""
    linked, serialized = run_b6()
    event = linked.events["wd:Q900000001"]
    assert event.person_ids == ["wd:Q900000002"]
    assert event.relationships == [{"fromId": "wd:Q900000001", "toId": "wd:Q900000002", "type": "participant"}]
    assert [p["id"] for p in linked.people] == ["wd:Q900000002"]
    for barred in ("Q900000003", "Q900000004", "Q900000020"):
        assert barred not in serialized
    assert linked.dropped == {"no-linked-humans-row": 1, "dead-human-without-people-record": 2,
                              "person-without-name": 0, "not-an-entity-place-or-event": 2, "deprecated": 1,
                              "entity-outside-event": 0}


def test_a_person_record_holds_names_dates_and_only_known_places():
    linked, _ = run_b6()
    assert linked.people == [{"id": "wd:Q900000002", "names": {"en": "Synthetic person"},
                              "birth": {"value": 1450, "precisionYears": 1},
                              "death": {"value": from_calendar(1510, 3, 2), "precisionYears": PRECISION["day"]}}]
    linked, _ = run_b6(place_qids=frozenset({"Q900000009"}))
    assert linked.people[0]["birthPlaceId"] == "wd:Q900000009" and "deathPlaceId" not in linked.people[0]


def _date_row(prop: str, time: str, precision: int, calendar_iri: str) -> dict:
    return {"prop": sparql.ENTITY + prop, "rank": "http://wikiba.se/ontology#NormalRank",
            "time": time, "precision": str(precision), "calendar": calendar_iri}


JULIAN_IRI, GREGORIAN_IRI = "http://www.wikidata.org/entity/Q1985786", "http://www.wikidata.org/entity/Q1985727"


def test_a_person_date_carries_a_julian_note_only_at_day_precision():
    """#164: a day-precision Julian date was converted, so it names its calendar; a year or month one was
    kept as written and a Gregorian one needs no note. Each date is judged alone."""
    day = links._person_date([_date_row("P569", "1452-04-24T00:00:00Z", 11, JULIAN_IRI)], "P569")
    assert day == {"value": from_calendar(1452, 4, 24), "precisionYears": PRECISION["day"], "calendarNote": "julian"}
    year = links._person_date([_date_row("P569", "1452-01-01T00:00:00Z", 9, JULIAN_IRI)], "P569")
    month = links._person_date([_date_row("P569", "1452-04-01T00:00:00Z", 10, JULIAN_IRI)], "P569")
    gregorian = links._person_date([_date_row("P569", "1452-04-24T00:00:00Z", 11, GREGORIAN_IRI)], "P569")
    assert "calendarNote" not in year and "calendarNote" not in month and "calendarNote" not in gregorian
    rows = [_date_row("P569", "1452-01-01T00:00:00Z", 9, JULIAN_IRI), _date_row("P570", "1519-05-12T00:00:00Z", 11, JULIAN_IRI)]
    assert "calendarNote" not in links._person_date(rows, "P569") and links._person_date(rows, "P570")["calendarNote"] == "julian"
    assert json.dumps(day) == json.dumps(links._person_date([_date_row("P569", "1452-04-24T00:00:00Z", 11, JULIAN_IRI)], "P569"))


def test_leonardos_birth_and_death_say_julian_and_show_the_gregorian_day(fixture_links):
    """#164: Wikidata holds Leonardo's birth as 15 April 1452 Julian; the query service gives 24 April 1452
    Gregorian, which is what the record stores, with the note. His death is 2 May 1519 Julian, 12 May Gregorian."""
    linked, _ = fixture_links
    leonardo = next(p for p in linked.people if p["id"] == "wd:Q762")
    assert leonardo["birth"] == {"value": from_calendar(1452, 4, 24), "precisionYears": PRECISION["day"], "calendarNote": "julian"}
    assert leonardo["death"] == {"value": from_calendar(1519, 5, 12), "precisionYears": PRECISION["day"], "calendarNote": "julian"}


def test_an_entity_is_kept_only_when_its_validity_meets_the_event():
    """Open question 6: the P17 entity is kept for an event in 1495 only when one of its rows covers it."""
    linked, _ = run_b6({"Q900000005": ((1400, 1450), (1490, 1500))})
    assert linked.events["wd:Q900000001"].entity_ids == ["wd:Q900000005"]
    assert linked.dropped["not-an-entity-place-or-event"] == 1  # only Q900000006 now
    linked, _ = run_b6({"Q900000005": ((1400, 1495),)})
    assert linked.events["wd:Q900000001"].entity_ids == [] and linked.dropped["entity-outside-event"] == 1


def test_a_participant_entity_gets_a_relationship_and_a_place_value_is_kept_for_stage_3():
    stores = b6_stores()
    ctx = context(stores, {"Q900000005": ((1400, 1600),)}, place_qids=frozenset({"Q900000006"}))
    rows = [*stores.links["Q900000001"], {"item": sparql.ENTITY + "Q900000001", "prop": sparql.ENTITY + "P710",
                                          "rank": "http://wikiba.se/ontology#NormalRank", "value": sparql.ENTITY + "Q900000005"}]
    values = links.sort_values(rows, ctx)
    assert values.others == [("P1343", "Q900000006")]
    event = links.event_links("wd:Q900000001", {"start": 1495, "end": 1496}, values, ctx)
    assert {(r["type"], r["toId"]) for r in event.relationships} == {("participant", "wd:Q900000002"),
                                                                       ("participant", "wd:Q900000005")}


def test_nothing_is_read_of_a_value_without_a_dead_human_row():
    stores = b6_stores()
    with pytest.raises(ValueError, match="B6"):
        context(stores).person("Q900000004")


def test_a_dead_human_without_a_people_record_who_is_a_cliopatria_entity_is_linked_as_the_entity():
    """The entity wins over a person even without a people record: Q900000003's QID is already a
    published entity ID. It becomes an `entityIds` entry and no person; nothing of the human is read."""
    linked, serialized = run_b6({"Q900000003": ((1400, 1600),)})
    event = linked.events["wd:Q900000001"]
    assert event.entity_ids == ["wd:Q900000003"] and event.person_ids == ["wd:Q900000002"]
    assert [p["id"] for p in linked.people] == ["wd:Q900000002"]
    assert linked.dropped["dead-human-without-people-record"] == 1  # only Q900000020 now
    assert "Q900000004" not in serialized and "Q900000020" not in serialized


def test_a_person_without_a_name_is_dropped_and_counted():
    stores = b6_stores()
    stores.entities.pop("Q900000002")
    linked = links.link_events([("Q900000001", "wd:Q900000001", {"start": 1495, "end": 1496})], stores.links,
                               context(stores))
    assert linked.people == [] and linked.events["wd:Q900000001"].person_ids == []
    assert linked.dropped["person-without-name"] == 1


def test_cliopatria_validity_reads_the_wikidata_field():
    features = [{"properties": {"Wikidata": "Q29", "FromYear": 1479, "ToYear": 1516}},
                {"properties": {"Wikidata": "Q29", "FromYear": -100, "ToYear": 1478}},
                {"properties": {"Wikidata": None, "FromYear": 1400, "ToYear": 1500}}]
    assert links.cliopatria_validity(features) == {"Q29": ((-99, 1479), (1479, 1517))}


@pytest.fixture(scope="module")
def fixture_links(fixture_stores, fixture_items) -> tuple[links.Linked, str]:
    """Stage 5 on every fixture item as a single event (`wd:<QID>`), before stage 3 decides places."""
    clio = links.cliopatria_validity(read_geojson(FIXTURES / CLIOPATRIA_FILE)["features"])
    planned = [(q, f"wd:{q}", i.time(i.event_property()).fields()["interval"]) for q, i in fixture_items.items.items()]
    linked = links.link_events(planned, fixture_stores.links, context(fixture_stores, clio))
    serialized = json.dumps({"events": {k: dataclasses.asdict(v) for k, v in linked.events.items()},
                             "people": linked.people, "report": {"droppedLinks": linked.dropped}})
    return linked, serialized


def test_b6_on_the_whole_fixture_sample(fixture_stores, fixture_links):
    """Plan section 3: no human-link value without a linked-humans row appears in any stage output, and every
    person record has a `deadHuman: true` row and a people record with a P570 that counts."""
    linked, serialized = fixture_links
    barred = {v for rows in fixture_stores.links.values() for r in rows
              if r["prop"].removeprefix(sparql.ENTITY) in sparql.HUMAN_LINK_PROPERTIES
              and (v := sparql.qid(r.get("value", ""))) and v not in fixture_stores.humans}
    assert barred and linked.dropped["no-linked-humans-row"] > 0
    found = set(re.findall(r"Q[1-9][0-9]*", serialized))
    assert not barred & found
    assert linked.people
    for person in linked.people:
        q = person["id"].removeprefix("wd:")
        assert fixture_stores.humans[q] is True and events.has_death_date(fixture_stores.people[q]), q


def test_fixture_people_and_entities_are_linked(fixture_links):
    """The Last Supper is created by Leonardo (`wd:Q762`); every person ID has a record and every entity ID
    is a Cliopatria entity."""
    linked, _ = fixture_links
    supper = linked.events["wd:Q128910"]
    assert "wd:Q762" in supper.person_ids
    assert {"fromId": "wd:Q128910", "toId": "wd:Q762", "type": "created-by"} in supper.relationships
    ids = {p["id"] for p in linked.people}
    assert {i for e in linked.events.values() for i in e.person_ids} == ids
    assert any(e.entity_ids for e in linked.events.values())


def test_stage_five_is_deterministic(fixture_links, fixture_stores, fixture_items):
    _, first = fixture_links
    clio = links.cliopatria_validity(read_geojson(FIXTURES / CLIOPATRIA_FILE)["features"])
    planned = [(q, f"wd:{q}", i.time(i.event_property()).fields()["interval"]) for q, i in fixture_items.items.items()]
    again = links.link_events(planned, fixture_stores.links, context(fixture_stores, clio))
    assert json.dumps({"events": {k: dataclasses.asdict(v) for k, v in again.events.items()},
                       "people": again.people, "report": {"droppedLinks": again.dropped}}) == first


# Stages 3, 6, 7 and 8: rules, records, validation and the report (plan sections 2, 6, 7, 9).

E = sparql.ENTITY
NORMAL = "http://wikiba.se/ontology#NormalRank"
SETTLEMENT_CLASS, BATTLE_CLASS = "Q900000901", "Q900000902"  # unassigned; their P279 rows lead to rule classes


def test_the_rule_files_are_the_accepted_drafts():
    """Plan section 9, accepted as version 1: 83 domain rules; 17 place rules and 12 exclusions."""
    domain, place = classify.load_domain_rules(), classify.load_place_rules()
    assert (domain.version, domain.max_depth, len(domain.rules)) == (1, 4, 83)
    assert (place.version, place.max_depth, len(place.rules), len(place.exclude)) == (1, 4, 17, 12)
    assert {d for _, d in domain.rules} <= set(classify.domains())
    # Every place rule class has a domain rule, so a place always has a domain.
    assert {c for c, _ in place.rules} <= {c for c, _ in domain.rules}
    # Order sets priority: settlements come before the catch-all administrative territorial entity.
    order = [c for c, _ in domain.rules]
    assert order.index("Q486972") < order.index("Q56061") == len(order) - 1


def test_a_rule_file_with_an_unknown_domain_fails(tmp_path):
    path = tmp_path / "rules.json"
    path.write_text(json.dumps({"version": 1, "maxDepth": 4, "rules": [{"class": "Q7944", "domain": "geology"}]}),
                    encoding="utf-8")
    with pytest.raises(classify.RuleError, match="Q7944"):
        classify.load_domain_rules(path)


def p31(qid: str, *classes: str, rank: str = NORMAL) -> list[dict]:
    return [{"item": E + qid, "prop": E + "P31", "rank": rank, "value": E + c} for c in classes]


@pytest.fixture(scope="module")
def fixture_classifier(fixture_stores) -> classify.Classifier:
    clio = links.cliopatria_validity(read_geojson(FIXTURES / CLIOPATRIA_FILE)["features"])
    return classify.classifier(fixture_stores.classes, clio)


def test_a_direct_class_and_an_ancestor_class_match(fixture_stores, fixture_classifier):
    """Section 8: The Last Supper matches `work of art` directly; the Meiō earthquake's class reaches
    `earthquake` (Q7944) through its P279 ancestors."""
    supper = fixture_classifier.classify("Q128910", fixture_stores.links["Q128910"])
    assert (supper.domain, supper.domain_rule, supper.is_place) == ("art", "Q838948", False)
    meio = fixture_classifier.classify("Q4549898", fixture_stores.links["Q4549898"])
    assert "Q7944" not in meio.classes and (meio.domain, meio.domain_rule) == ("environment", "Q7944")


def test_an_excluded_class_keeps_an_item_from_being_a_place():
    supers = {SETTLEMENT_CLASS: frozenset({"Q486972"})}
    c = classify.Classifier(classify.load_domain_rules(), classify.load_place_rules(), supers, frozenset())
    assert c.classify("Q900000001", p31("Q900000001", SETTLEMENT_CLASS)).place_type == "settlement"
    excluded = c.classify("Q900000001", p31("Q900000001", SETTLEMENT_CLASS, "Q6256"))
    # `country` is both an exclusion and a domain rule that precedes `human settlement`.
    assert excluded.place_type is None and (excluded.domain, excluded.domain_rule) == ("politics", "Q6256")
    # A deprecated P31 statement does not count.
    assert c.classify("Q900000001", p31("Q900000001", SETTLEMENT_CLASS, rank=dates.DEPRECATED)).domain is None


def test_ancestors_beyond_the_rule_depth_do_not_match():
    chain = {f"Q90000090{i}": frozenset({f"Q90000090{i + 1}"}) for i in range(1, 5)} | {"Q900000905": frozenset({"Q7944"})}
    assert "Q7944" not in classify.closure(frozenset({"Q900000901"}), chain, 4)
    assert "Q7944" in classify.closure(frozenset({"Q900000901"}), chain, 5)


UNIT_DOC = json.loads((DATA / "events-dates.json").read_text(encoding="utf-8"))


def unit_stores(classes: dict[str, str], extra_links: dict[str, list[dict]] | None = None) -> read.Stores:
    """The synthetic date rows of `events-dates.json`, each item given the P31 class in `classes` and an
    English title. `SETTLEMENT_CLASS` leads to `human settlement`, `BATTLE_CLASS` to `battle`."""
    link_rows = {e["id"]: e["rows"] for e in UNIT_DOC["links"]}
    for q, c in classes.items():
        link_rows[q] = [*link_rows.get(q, []), *p31(q, c)]
    for q, rows in (extra_links or {}).items():
        link_rows[q] = [*link_rows.get(q, []), *rows]
    return read.Stores(
        items={e["id"]: e["rows"] for e in UNIT_DOC["items"]}, links=link_rows,
        humans={q: False for rows in (extra_links or {}).values() for r in rows if (q := sparql.qid(r["value"]))},
        entities={e["id"]: entity({"en": f"Synthetic {e['id']}"}) for e in UNIT_DOC["items"]},
        classes={SETTLEMENT_CLASS: [{"class": E + SETTLEMENT_CLASS, "superclass": E + "Q486972"}],
                 BATTLE_CLASS: [{"class": E + BATTLE_CLASS, "superclass": E + "Q178561"}]})


def assemble(stores: read.Stores, clio=None) -> records.Assembled:
    clio = clio or {}
    return records.assemble(stores, dates.normalize(stores), classify.classifier(stores.classes, clio), clio)


def ids_of(records_: list[dict]) -> list[str]:
    return [r["id"] for r in records_]


def test_events_before_the_first_year_are_dropped_and_counted():
    """Section 6 and the lead's rule: a non-place item loses its single event when its selected property is
    flagged, with no fallback (Q900000012 keeps no P571 event); a place loses only its flagged
    `#<property>` events and keeps its record (Q900000004 keeps `#P585`)."""
    a = assemble(unit_stores({"Q900000003": BATTLE_CLASS, "Q900000012": BATTLE_CLASS, "Q900000004": SETTLEMENT_CLASS}))
    drops = [d for d in a.dropped if d["reason"] == records.BEFORE_FIRST_YEAR]
    assert drops == [{"id": "wd:Q900000003", "reason": "before-first-year"},
                     {"id": "wd:Q900000004#P580", "reason": "before-first-year"},
                     {"id": "wd:Q900000012", "reason": "before-first-year"}]
    events = ids_of(a.events)
    assert "wd:Q900000003" not in events and "wd:Q900000012" not in events
    assert "wd:Q900000004#P585" in events and "wd:Q900000004#P580" not in events
    assert "wd:Q900000004" in ids_of(a.places)


def test_a_place_with_only_flagged_dates_keeps_its_record_and_interval():
    a = assemble(unit_stores({"Q900000003": SETTLEMENT_CLASS}))
    place = next(p for p in a.places if p["id"] == "wd:Q900000003")
    assert place["interval"] == {"start": -3999} and place["eventIds"] == []
    assert {"id": "wd:Q900000003#P571", "reason": "before-first-year"} in a.dropped


def test_the_dropped_records_are_listed_by_reason_then_id():
    """No-date, then no-coordinate, then before-first-year, then no-domain, then no-title."""
    stores = unit_stores({"Q900000003": BATTLE_CLASS, "Q900000001": SETTLEMENT_CLASS})
    stores.entities.pop("Q900000001")  # no title
    a = assemble(stores)
    reasons = [d["reason"] for d in a.dropped]
    assert reasons == sorted(reasons, key=records.DROP_REASONS.index)
    assert reasons[:3] == ["no-date", "no-coordinate", "before-first-year"]
    assert {"id": "wd:Q900000001", "reason": "no-title"} in a.dropped
    # Every other item has no P31 here, so it is dropped for no domain and counted as without a class.
    assert {"id": "wd:Q900000002", "reason": "no-domain"} in a.dropped and a.items_without_class > 0


def test_a_place_yields_one_event_per_date_property_and_a_non_place_one_event():
    a = assemble(unit_stores({"Q900000009": SETTLEMENT_CLASS, "Q900000002": BATTLE_CLASS}))
    assert [i for i in ids_of(a.events) if i.startswith("wd:Q900000009")] == [
        "wd:Q900000009#P571", "wd:Q900000009#P580", "wd:Q900000009#P585"]
    assert "wd:Q900000002" in ids_of(a.events)
    place = next(p for p in a.places if p["id"] == "wd:Q900000009")
    assert place["placeType"] == "settlement" and place["eventIds"] == [
        "wd:Q900000009#P571", "wd:Q900000009#P580", "wd:Q900000009#P585"]
    assert {"fromId": "wd:Q900000009#P571", "toId": "wd:Q900000009", "type": "located-at"} in a.relationships


def test_the_entity_wins_over_a_place():
    """Amendment 5: a Cliopatria entity that the place rules match yields `#P571` events, no place, and is
    listed in `entityWins`."""
    a = assemble(unit_stores({"Q900000001": SETTLEMENT_CLASS}), clio={"Q900000001": ((1400, 1500),)})
    assert "wd:Q900000001#P571" in ids_of(a.events) and "wd:Q900000001" not in ids_of(a.places)
    assert a.entity_wins == ["wd:Q900000001"]


def test_an_event_takes_its_p276_place_and_relates_to_other_kept_events():
    """`placeId` from a P276 value that is a place of the stage, with `located-at`; P155 adds a related
    event and makes the event its successor."""
    rows = {"Q900000002": [{"item": E + "Q900000002", "prop": E + "P276", "rank": NORMAL, "value": E + "Q900000009"},
                           {"item": E + "Q900000002", "prop": E + "P155", "rank": NORMAL, "value": E + "Q900000010"}]}
    a = assemble(unit_stores({"Q900000009": SETTLEMENT_CLASS, "Q900000002": BATTLE_CLASS,
                              "Q900000010": BATTLE_CLASS}, rows))
    event = next(e for e in a.events if e["id"] == "wd:Q900000002")
    assert event["placeId"] == "wd:Q900000009" and event["relatedIds"] == ["wd:Q900000010"]
    assert {"fromId": "wd:Q900000002", "toId": "wd:Q900000009", "type": "located-at"} in a.relationships
    assert {"fromId": "wd:Q900000002", "toId": "wd:Q900000010", "type": "successor-of"} in a.relationships
    assert "wd:Q900000002" in next(p for p in a.places if p["id"] == "wd:Q900000009")["eventIds"]


def link(qid: str, prop: str, value: str) -> dict:
    return {"item": E + qid, "prop": E + prop, "rank": NORMAL, "value": E + value}


def test_the_place_the_coordinate_came_through_wins_over_a_lower_qid():
    """Q900000013's coordinate came through its P276 place Q900000010, so that is its `placeId`, though
    Q900000009, also a P276 place, has the lower QID."""
    stores = unit_stores({"Q900000009": SETTLEMENT_CLASS, "Q900000010": SETTLEMENT_CLASS, "Q900000013": BATTLE_CLASS},
                         {"Q900000013": [link("Q900000013", "P276", "Q900000009"),
                                         link("Q900000013", "P276", "Q900000010")]})
    stores.items["Q900000013"] = [{**r, "via": E + "Q900000010"} for r in stores.items["Q900000013"]]
    a = assemble(stores)
    assert next(e for e in a.events if e["id"] == "wd:Q900000013")["placeId"] == "wd:Q900000010"
    stores.items["Q900000013"] = [{k: v for k, v in r.items() if k != "via"} for r in stores.items["Q900000013"]]
    assert next(e for e in assemble(stores).events if e["id"] == "wd:Q900000013")["placeId"] == "wd:Q900000009"


def test_followed_by_and_replaced_by_make_the_other_event_the_successor_and_part_of_points_up():
    stores = unit_stores({q: BATTLE_CLASS for q in ("Q900000002", "Q900000010", "Q900000011", "Q900000015")},
                         {"Q900000002": [link("Q900000002", "P156", "Q900000010"),
                                         link("Q900000002", "P1366", "Q900000011"),
                                         link("Q900000002", "P361", "Q900000015")]})
    a = assemble(stores)
    mine = [r for r in a.relationships if "wd:Q900000002" in (r["fromId"], r["toId"])]
    assert mine == [{"fromId": "wd:Q900000002", "toId": "wd:Q900000015", "type": "part-of"},
                    {"fromId": "wd:Q900000010", "toId": "wd:Q900000002", "type": "successor-of"},
                    {"fromId": "wd:Q900000011", "toId": "wd:Q900000002", "type": "successor-of"}]
    event = next(e for e in a.events if e["id"] == "wd:Q900000002")
    assert event["relatedIds"] == ["wd:Q900000010", "wd:Q900000011", "wd:Q900000015"]


def test_an_item_never_relates_to_itself():
    a = assemble(unit_stores({"Q900000002": BATTLE_CLASS}, {"Q900000002": [link("Q900000002", "P361", "Q900000002")]}))
    event = next(e for e in a.events if e["id"] == "wd:Q900000002")
    assert event["relatedIds"] == [] and not [r for r in a.relationships if r["fromId"] == r["toId"]]


def test_an_item_whose_only_event_is_before_the_first_year_is_gone_and_counted_once():
    """Q900000003's only event starts before −3399: no event of it remains for Q900000002's P155 to reach,
    and the item is counted once, as before-first-year, never also as no-domain or no-title."""
    stores = unit_stores({"Q900000003": BATTLE_CLASS, "Q900000002": BATTLE_CLASS},
                         {"Q900000002": [link("Q900000002", "P155", "Q900000003")]})
    stores.entities.pop("Q900000003")  # would be no-title if it reached that rule
    a = assemble(stores)
    assert [d for d in a.dropped if "Q900000003" in d["id"]] == [{"id": "wd:Q900000003", "reason": "before-first-year"}]
    event = next(e for e in a.events if e["id"] == "wd:Q900000002")
    assert event["relatedIds"] == [] and not [r for r in a.relationships if r["toId"] == "wd:Q900000003"]
    assert a.dropped_links["not-an-entity-place-or-event"] >= 1


def end_time(qid: str, time: str) -> dict:
    return {"item": E + qid, "prop": E + "P582", "rank": NORMAL, "time": time, "value": time, "precision": "9",
            "calendar": "http://www.wikidata.org/entity/Q1985727"}


def test_an_inverted_interval_drops_the_event_and_lists_it_unless_the_item_is_a_human():
    """The lead's rule for `wd:Q714820`-like data: a P580 whose P582 ends before it starts drops that event,
    counted as `inverted-interval`. A non-place item loses its event, a place only its `#P580` event. An
    item with P31 Q5 is counted and not listed."""
    rows = {"Q900000013": [end_time("Q900000013", "1400-01-01T00:00:00Z")],
            "Q900000009": [end_time("Q900000009", "1300-01-01T00:00:00Z")]}
    a = assemble(unit_stores({"Q900000013": BATTLE_CLASS, "Q900000009": SETTLEMENT_CLASS}, rows))
    inverted = [d for d in a.dropped if d["reason"] == records.INVERTED]
    assert inverted == [{"id": "wd:Q900000009#P580", "reason": "inverted-interval"},
                        {"id": "wd:Q900000013", "reason": "inverted-interval"}]
    assert "wd:Q900000013" not in ids_of(a.events) and "wd:Q900000009#P580" not in ids_of(a.events)
    assert {"wd:Q900000009#P571", "wd:Q900000009#P585"} <= set(ids_of(a.events))
    human = unit_stores({"Q900000013": BATTLE_CLASS}, {"Q900000013": [*rows["Q900000013"], *p31("Q900000013", "Q5")]})
    human.humans.pop("Q5", None)
    a = assemble(human)
    assert not [d for d in a.dropped if "Q900000013" in d["id"]] and a.dropped_unlisted == {"inverted-interval": 1}
    rep = report.build_report(a, 1, classify.classifier(human.classes, {}), {}, relevance.Stats())
    assert rep["dropped"]["counts"]["inverted-interval"] == 1
    assert "Q900000013" not in json.dumps(rep)


def test_an_empty_interval_is_dropped_as_inverted():
    """The boundary: P580 1500 and P582 1499 at year precision give `[1500, 1500)`, which is dropped as
    `inverted-interval` instead of failing the schema's interval order."""
    a = assemble(unit_stores({"Q900000013": BATTLE_CLASS},
                             {"Q900000013": [end_time("Q900000013", "1499-01-01T00:00:00Z")]}))
    assert {"id": "wd:Q900000013", "reason": "inverted-interval"} in a.dropped
    assert "wd:Q900000013" not in ids_of(a.events)
    a = assemble(unit_stores({"Q900000013": BATTLE_CLASS},
                             {"Q900000013": [end_time("Q900000013", "1500-01-01T00:00:00Z")]}))
    assert next(e for e in a.events if e["id"] == "wd:Q900000013")["interval"] == {"start": 1500, "end": 1501}


def test_is_snapshot_reads_the_event_manifest(tmp_path):
    assert not stage.is_snapshot(tmp_path) and not stage.is_snapshot(FIXTURES)
    (tmp_path / events.MANIFEST_FILE).parent.mkdir(parents=True)
    (tmp_path / events.MANIFEST_FILE).write_text("{}", encoding="utf-8")
    assert stage.is_snapshot(tmp_path)


def test_the_tripwire_stops_a_snapshot_run_and_keeps_the_previous_output(tmp_path, monkeypatch):
    """On a snapshot a domain above the tripwire fails the run before anything is written. The fixtures
    stand in for a snapshot here: social history is 59.4% of their events with the NOAA rows (#52)."""
    out = tmp_path / "wikidata"
    out.mkdir()
    (out / "events.json").write_text("previous", encoding="utf-8")
    monkeypatch.setattr(stage, "is_snapshot", lambda raw: True)
    monkeypatch.setattr(stage, "read_stores", lambda raw: read.read_fixtures(raw))
    monkeypatch.setattr(stage, "MAX_DOMAIN_SHARE", 0.5)
    with pytest.raises(stage.StageError, match="social-history 59.4%"):
        stage.run(FIXTURES, out)
    assert (out / "events.json").read_text(encoding="utf-8") == "previous"
    assert sorted(p.name for p in tmp_path.iterdir()) == ["wikidata"]


def test_the_domain_tripwire_fails_a_snapshot_above_55_percent_only():
    stage.check_domain_shares({"domains": {"social-history": {"events": 55, "share": 0.55}}})
    with pytest.raises(stage.StageError, match="social-history 55.1%"):
        stage.check_domain_shares({"domains": {"social-history": {"events": 551, "share": 0.551}}})
    assert stage.MAX_DOMAIN_SHARE == 0.55 and not stage.is_snapshot(FIXTURES)


# The stage on the fixtures.

@pytest.fixture(scope="module")
def fixture_stage(tmp_path_factory) -> tuple[Path, dict]:
    out = tmp_path_factory.mktemp("stage") / "wikidata"
    return out, stage.run(FIXTURES, out)[0]


def stage_records(out: Path, name: str) -> dict[str, dict]:
    doc = json.loads((out / f"{name}.json").read_text(encoding="utf-8"))
    return {r["id"]: r for r in doc["records"]}


def test_santa_maria_delle_grazie_is_a_place_and_an_event_and_the_last_supper_is_there(fixture_stage):
    """Section 8: place `wd:Q244952` with its P571 bucket start, event `wd:Q244952#P571`, and The Last
    Supper `wd:Q128910` with `placeId` `wd:Q244952`."""
    out, _ = fixture_stage
    events, places = stage_records(out, "events"), stage_records(out, "places")
    place = places["wd:Q244952"]
    assert place["placeType"] == "religious-building" and place["interval"] == {"start": 1401}
    assert {"wd:Q244952#P571", "wd:Q128910"} <= set(place["eventIds"])
    church = events["wd:Q244952#P571"]
    assert church["interval"] == {"start": 1401, "end": 1501} and church["precisionYears"] == 100
    assert church["domain"] == "religion" and church["placeId"] == "wd:Q244952"
    supper = events["wd:Q128910"]
    assert supper["placeId"] == "wd:Q244952" and supper["domain"] == "art" and "wd:Q128910" not in places
    assert supper["sources"] == [{"sourceId": "src:wikidata", "locator": "Q128910"}]
    assert supper["mediaIds"] == [] and supper["verification"] == "unreviewed"


def test_spain_as_a_cliopatria_entity_yields_an_inception_event_and_no_place(fixture_stage):
    """Amendment 5 on the fixtures: Q29 is a Cliopatria entity, so its inception is `wd:Q29#P571` and it
    has no place record. Its classes (country, sovereign state) match no place rule, so it is no place
    candidate and `entityWins` does not list it; the unit test above proves the listing."""
    out, rep = fixture_stage
    events = stage_records(out, "events")
    assert "wd:Q29#P571" in events and "wd:Q29" not in events and "wd:Q29" not in stage_records(out, "places")
    assert events["wd:Q29#P571"]["interval"]["start"] == from_calendar(1516, 3, 24)
    assert "wd:Q29" not in rep["entityWins"]


def test_ac32_and_ac25_titles_in_the_stage(fixture_stage):
    out, _ = fixture_stage
    events, places = stage_records(out, "events"), stage_records(out, "places")
    assert events["wd:Q4187393"]["title"] == {"en": "Smaradahana"}
    assert set(places["wd:Q103872"]["names"]) == set(events["wd:Q103872#P571"]["title"]) == {"mul", "zh"}
    assert set(events["wd:Q103872#P571"]["description"]) == {"it", "en", "fr"}
    # AC-25: the apostrophe is stored raw, never escaped.
    assert events["wd:Q12512#P571"]["title"]["en"] == "St. Peter's Basilica"
    assert '"en":"St. Peter\'s Basilica"' in (out / "events.json").read_text(encoding="utf-8")


def test_every_stage_text_is_the_entitys_own_text(fixture_stage, fixture_stores):
    """AC-32: every title, description and name equals the entity's label or description in that language.
    NOAA events have no entity; `test_noaa.py` checks their titles against the rows."""
    out, _ = fixture_stage
    for name, fields in (("events", ("title", "description")), ("places", ("names",)), ("people", ("names",))):
        for rid, r in stage_records(out, name).items():
            if not rid.startswith("wd:"):
                continue
            e = fixture_stores.entities[sparql.qid(E + rid.removeprefix("wd:").split("#")[0])]
            for f in fields:
                source = "descriptions" if f == "description" else "labels"
                for lang, text in r.get(f, {}).items():
                    assert text == e[source][lang]["value"], (rid, f, lang)


def test_the_meio_earthquake_and_the_italian_wars_in_the_stage(fixture_stage):
    out, _ = fixture_stage
    events = stage_records(out, "events")
    assert events["wd:Q4549898"]["domain"] == "environment" and events["wd:Q4549898"]["calendarNote"] == "julian"
    assert events["wd:Q273348"]["domain"] == "war" and events["wd:Q273348"]["interval"] == {"start": 1494, "end": 1560}


def test_the_dead_human_who_is_a_cliopatria_entity_is_an_entity(fixture_stage):
    """AC-21: Charles V (`wd:Q32500`) is a dead human with a people record and the Cliopatria entity of his
    empire; the entity wins, so he has no person record and the report lists him."""
    out, rep = fixture_stage
    assert "wd:Q32500" not in stage_records(out, "people")
    assert rep["entityWinsOverPeople"] == ["wd:Q32500"]
    events_ = stage_records(out, "events")
    assert any("wd:Q32500" in e["entityIds"] for e in events_.values())
    # No dangling person ID: every link to him is an entity link, with the entity-time rule.
    assert not any("wd:Q32500" in e["personIds"] for e in events_.values())
    relationships = json.loads((out / "relationships.json").read_text(encoding="utf-8"))["records"]
    for r in relationships:
        if r["toId"] == "wd:Q32500":
            assert "wd:Q32500" in events_[r["fromId"]]["entityIds"], r


def test_b6_holds_in_every_stage_file(fixture_stage, fixture_stores):
    """Plan section 3 on the written files: no human-link value without a linked-humans row appears in any
    file, the report included, and neither does a `deadHuman: true` value without a people record that
    counts, unless it is a Cliopatria entity (`links`, "The entity wins over a person"); every person has
    a `deadHuman: true` row and a P570 that counts."""
    out, rep = fixture_stage
    clio = links.cliopatria_validity(read_geojson(FIXTURES / CLIOPATRIA_FILE)["features"])
    without_record = {q for q, dead in fixture_stores.humans.items() if dead and q not in clio
                      and not events.has_death_date(fixture_stores.people.get(q, []))}
    barred = stage.barred_values(fixture_stores) | without_record
    assert stage.barred_values(fixture_stores) and rep["droppedLinks"]["no-linked-humans-row"] > 0
    for path in out.iterdir():
        assert not set(re.findall(r"Q[1-9][0-9]*", path.read_text(encoding="utf-8"))) & barred, path.name
    for q in (i.removeprefix("wd:") for i in stage_records(out, "people")):
        assert fixture_stores.humans[q] is True and events.has_death_date(fixture_stores.people[q]), q


def test_a_barred_value_in_a_written_file_fails_the_stage_without_naming_it(tmp_path):
    (tmp_path / "events.json").write_text('{"x":"Q900000004"}', encoding="utf-8")
    with pytest.raises(stage.StageError) as e:
        stage.check_barred(tmp_path, {"Q900000004"})
    assert "Q900000004" not in str(e.value) and "1 link values" in str(e.value)


def test_the_fixture_report(fixture_stage, fixture_stores):
    """Section 7: counts, drops in reason order, the six link drop reasons, and `unmatchedClasses` matching the
    items with no domain."""
    out, rep = fixture_stage
    assert json.loads((out / "report.json").read_text(encoding="utf-8")) == rep
    events_ = stage_records(out, "events")
    assert rep["events"]["total"] == len(events_) == sum(rep["events"]["byForm"].values())
    assert rep["places"]["total"] == len(stage_records(out, "places"))
    assert list(rep["dropped"]["counts"]) == list(records.DROP_REASONS)
    assert list(rep["droppedLinks"]) == list(links.DROP_REASONS)
    no_domain = [d["id"].removeprefix("wd:") for d in rep["dropped"]["records"] if d["reason"] == "no-domain"]
    assert no_domain and len(no_domain) == rep["dropped"]["counts"]["no-domain"]
    counted = {}
    for q in no_domain:
        for c in classify.item_classes(fixture_stores.links.get(q, [])):
            counted[c] = counted.get(c, 0) + 1
    assert {u["class"]: u["items"] for u in rep["unmatchedClasses"]} == counted
    assert sum(v["events"] for v in rep["domains"].values()) == len(events_)
    assert rep["italianTitles"]["events"] == len(events_)
    wikidata = [i for i in events_ if i.startswith("wd:")]
    assert len(events_) - len(wikidata) == rep["events"]["byForm"]["noaa-eq"] == rep["noaa"]["events"]
    assert sum(rep["titlesByRule"].values()) == len(wikidata)  # the label cut and domain rules are Wikidata's
    assert sum(r["events"] for r in rep["eventsByRule"]) == len(wikidata)
    assert {r["label"] for r in rep["eventsByRule"][:2]} == {"municipality", "human settlement"}
    alt = [a for a in rep["alternatives"] if a["id"] == "wd:Q29" and a["property"] == "P571"]
    assert len(alt) == 1 and len(alt[0]["dropped"]) == 4


def test_the_fixture_report_counts_precision_and_italian_titles_per_century(fixture_stage):
    """Section 7: events by precision, and the share with an `it` title per century of `interval.start`,
    with the exact fixture values, each recounted from the written events."""
    out, rep = fixture_stage
    assert rep["precision"] == {"day": 634, "month": 33, "year": 2209, "decade": 56, "century": 120}  # with NOAA
    assert [(c["century"], c["events"], c["withIt"], c["share"]) for c in rep["italianTitles"]["byCentury"]] == [
        (700, 1, 1, 1.0), (800, 2, 2, 1.0), (1000, 3, 3, 1.0), (1100, 4, 3, 0.75), (1200, 8, 8, 1.0),
        (1300, 29, 28, 0.9655), (1400, 1136, 1021, 0.8988), (1500, 1784, 1565, 0.8772), (1600, 58, 52, 0.8966),
        (1700, 4, 4, 1.0), (1800, 4, 4, 1.0), (1900, 18, 17, 0.9444), (2000, 1, 1, 1.0)]
    events_ = stage_records(out, "events").values()
    names = {v: k for k, v in PRECISION.items()}
    assert sum(rep["precision"].values()) == len(events_)
    for name, n in rep["precision"].items():
        assert sum(names[e["precisionYears"]] == name for e in events_) == n, name
    for c in rep["italianTitles"]["byCentury"]:
        in_century = [e for e in events_ if c["century"] <= e["interval"]["start"] < c["century"] + 100]
        assert (len(in_century), sum("it" in e["title"] for e in in_century)) == (c["events"], c["withIt"])


def test_ac21_no_two_records_share_an_id(fixture_stage):
    out, _ = fixture_stage
    _, entity_ids = stage.cliopatria(FIXTURES)
    groups = {n: list(stage_records(out, n)) for n in ("events", "places", "people")}
    assert validate.duplicate_ids({**groups, "cliopatria entities": entity_ids}) == []
    assert validate.duplicate_ids({"places": ["wd:Q29"], "cliopatria entities": ["wd:Q29"]}) == [
        "wd:Q29 is both places and cliopatria entities"]


def valid_event() -> dict:
    return {"id": "wd:Q900000001", "title": {"en": "x"}, "interval": {"start": 1500, "end": 1501},
            "precisionYears": 1, "geometry": {"type": "Point", "coordinates": [10.0, 45.0]}, "entityIds": [],
            "personIds": [], "domain": "war", "region": "europe",
            "relevance": {"score": 0.5, "signals": {"language-breadth": 0.5}}, "minZoom": 6, "relatedIds": [],
            "sources": [{"sourceId": "src:wikidata", "locator": "Q1"}], "mediaIds": [], "verification": "unreviewed"}


def test_a_valid_event_passes_and_a_bad_one_fails():
    """Since #51 an event needs `region`, `relevance` and `minZoom` like any other schema field. AC-25: an
    `http:` URL fails."""
    envelope = {"schemaVersion": 1, "kind": "HistoricalEvent", "records": [valid_event()]}
    assert validate.validate_envelope(envelope) == []
    validate.check({"events": envelope}, [])
    for field in ("domain", "region", "relevance", "minZoom"):
        missing = {k: v for k, v in valid_event().items() if k != field}
        assert validate.validate_envelope({**envelope, "records": [missing]}), field
    with_url = {**valid_event(), "sources": [{"sourceId": "src:wikidata", "locator": "Q1", "url": "http://example.org"}]}
    with pytest.raises(validate.StageValidationError):
        validate.check({"events": {**envelope, "records": [with_url]}}, [])
    place = {"schemaVersion": 1, "kind": "HistoricalPlace", "records": [
        {"id": "wd:Q1", "names": {"en": "x"}, "point": {"type": "Point", "coordinates": [0, 0]}, "placeType": "settlement",
         "eventIds": [], "sourcePage": "http://example.org"}]}
    assert {e["kind"] for e in validate.validate_envelope(place)} >= {"url-not-https"}


def test_two_stage_runs_are_byte_identical(fixture_stage, tmp_path):
    out, _ = fixture_stage
    again = tmp_path / "wikidata"
    stage.run(FIXTURES, again)
    names = sorted(p.name for p in out.iterdir())
    assert names == ["events.json", "people.json", "places.json", "relationships.json", "report.json", "selection.json"]
    for name in names:
        assert (again / name).read_bytes() == (out / name).read_bytes(), name


def test_a_failed_stage_keeps_the_previous_output(tmp_path, monkeypatch):
    out = tmp_path / "wikidata"
    out.mkdir()
    (out / "events.json").write_text("previous", encoding="utf-8")
    monkeypatch.setattr(stage, "barred_values", lambda stores: {"Q244952"})
    with pytest.raises(stage.StageError):
        stage.run(FIXTURES, out)
    assert (out / "events.json").read_text(encoding="utf-8") == "previous"
    assert sorted(p.name for p in tmp_path.iterdir()) == ["wikidata"]


def test_the_report_summary_prints_the_domain_shares(fixture_stage):
    _, rep = fixture_stage
    lines = report.summary_lines(rep)
    assert lines[0].startswith(f"events stage: {rep['itemsRead']} items read")
    assert "social-history" in next(line for line in lines if "domains:" in line)
