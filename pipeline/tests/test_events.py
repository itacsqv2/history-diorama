"""The Wikidata event stage, `pipeline/events/` (issue #50; design 3.2, 3.5).

Stage 1 (`read`), stage 2 (`dates`), stage 4 (`labels`) and stage 5 (`links`) on four inputs:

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
from pipeline.events import dates, labels, links, read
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
    """Stage 5 on every fixture item as a single event (`wd:<QID>`); places arrive with PR 3."""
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
