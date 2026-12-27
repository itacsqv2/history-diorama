"""The flows file (issue #270): selection, certainty and basis rules, the arc, the snapshot lock, the cap.

Rules are tested on small synthetic rows. The last tests read the committed snapshot `data/flows/`, and pin the counts
the PR states; refreshing the snapshot (`python -m pipeline.fetch.flows`) means updating those numbers.
"""

import copy
import json
import shutil
from pathlib import Path

import pytest

from pipeline import canonical, flows
from pipeline.fetch import flows as source
from pipeline.fetch import sparql
from pipeline.fetch.http import FetchError
from pipeline.publish import budget
from pipeline.schema import validate_file

PREFERRED, NORMAL, DEPRECATED = "Preferred", "Normal", "Deprecated"
GREGORIAN, JULIAN = "Q1985727", "Q1985786"


def row(item="Q1", *, start="1500-03-04T00:00:00Z", start_precision=11, start_rank=NORMAL, end="1502-06-01T00:00:00Z",
        end_precision=10, end_rank=NORMAL, frm="Q10", from_rank=NORMAL, from_coord=(10.0, 40.0), from_coord_rank=NORMAL,
        to="Q20", to_rank=NORMAL, to_coord=(20.0, 45.0), to_coord_rank=NORMAL, start_calendar=GREGORIAN):
    """One row as `data/flows/expeditions.json` stores it (IRIs shortened); `end=None` leaves the end columns out."""
    r = {"item": item, "start": start, "startPrecision": str(start_precision), "startCalendar": start_calendar,
         "startRank": start_rank, "from": frm, "fromRank": from_rank, "to": to, "toRank": to_rank}
    if from_coord is not None:  # a place without a coordinate has no coordinate columns (the query's OPTIONAL)
        r |= {"fromCoordRank": from_coord_rank, "fromLon": str(from_coord[0]), "fromLat": str(from_coord[1])}
    if to_coord is not None:
        r |= {"toCoordRank": to_coord_rank, "toLon": str(to_coord[0]), "toLat": str(to_coord[1])}
    if end is not None:
        r |= {"end": end, "endPrecision": str(end_precision), "endCalendar": GREGORIAN, "endRank": end_rank}
    return r


LABELS = {q: {"en": f"{q} label"} for q in ("Q1", "Q2", "Q10", "Q11", "Q20", "Q21")} | {"Q1": {"en": "Voyage", "it": "Viaggio"}}


def outcome(rows: list[dict], labels: dict | None = None, areas: dict | None = None, excluded: dict | None = None):
    """`(flow, None)` or `(None, reason)` for the item `Q1` of `rows`."""
    return flows.voyage("Q1", [flows.expand(r) for r in rows], LABELS if labels is None else labels, areas, excluded)


# --- Selection -----------------------------------------------------------------------------------------

def test_a_voyage_with_both_points_and_dates_becomes_one_reconstruction_on_endpoints():
    flow, why = outcome([row()])
    assert why is None
    assert flow["id"] == "flow:wd:Q1" and flow["kind"] == "voyage" and flow["names"] == {"en": "Voyage", "it": "Viaggio"}
    (segment,) = flow["segments"]
    assert (segment["certainty"], segment["basis"]) == ("reconstruction", "endpoints")
    assert segment["sourceId"] == flows.SOURCE_ID and segment["ref"] == "Q1" and segment["id"] == "flow:wd:Q1#1"
    assert segment["line"][0] == [10.0, 40.0] and segment["line"][-1] == [20.0, 45.0]
    assert flow["from"]["qid"] == "Q10" and flow["to"]["point"] == [20.0, 45.0]


def test_the_voyage_runs_from_the_start_of_the_start_bucket_to_the_end_of_the_end_bucket():
    # Start to the day, end to the month: the bucket of June 1502 ends on 1 July.
    (segment,) = outcome([row()])[0]["segments"]
    assert segment["t0"] == pytest.approx(1500.1694, abs=1e-3)  # 4 March 1500
    assert segment["t1"] == pytest.approx(1502.4959, abs=1e-3)  # 1 July 1502, start of the day after the month
    # Start and end in whole years: 1399 to 1403 covers 1399 through 1403.
    (year,) = outcome([row(start="1399-01-01T00:00:00Z", start_precision=9, end="1403-01-01T00:00:00Z", end_precision=9)])[0]["segments"]
    assert (year["t0"], year["t1"]) == (1399.0, 1404.0)


def test_a_voyage_with_no_end_time_has_no_t1():
    (segment,) = outcome([row(end=None)])[0]["segments"]
    assert segment["t1"] is None


def test_the_date_rule_of_the_events_applies_to_ranks_and_precision():
    # A deprecated start is dropped, so only the second start counts; the first alone would leave no start.
    flow, _ = outcome([row(start="1400-01-01T00:00:00Z", start_precision=9, start_rank=DEPRECATED, end=None),
                       row(start="1500-01-01T00:00:00Z", start_precision=9, end=None)])
    assert flow["segments"][0]["t0"] == 1500.0
    # Preferred beats normal even when the normal value is more precise.
    flow, _ = outcome([row(start="1500-01-01T00:00:00Z", start_precision=9, start_rank=PREFERRED, end=None),
                       row(start="1600-05-05T00:00:00Z", start_precision=11, end=None)])
    assert flow["segments"][0]["t0"] == 1500.0


@pytest.mark.parametrize("rows, reason", [
    ([row(start_rank=DEPRECATED)], "no-start"),
    ([row(start="1500-01-01T00:00:00Z", start_precision=8)], "coarse-date"),
    ([row(end="1600-01-01T00:00:00Z", end_precision=8)], "coarse-date"),
    ([row(from_rank=DEPRECATED)], "no-endpoint"),
    ([row(to_rank=DEPRECATED)], "no-endpoint"),
    ([row(frm="Q10"), row(frm="Q11")], "ambiguous-endpoint"),
    ([row(to="Q20"), row(to="Q21")], "ambiguous-endpoint"),
    ([row(from_coord_rank=DEPRECATED)], "no-coordinate"),
    ([row(from_coord=None)], "no-coordinate"),
    ([row(to_coord=None)], "no-coordinate"),
    ([row(to_coord_rank=DEPRECATED)], "no-coordinate"),
    ([row(end="1499-01-01T00:00:00Z", end_precision=9)], "end-before-start"),
    ([row(to_coord=(10.0, 41.0))], "too-short"),
    ([row(to="Q10", to_coord=(10.0, 40.0))], "too-short"),
])
def test_an_item_that_fails_a_rule_is_dropped_with_that_reason(rows, reason):
    assert outcome(rows) == (None, reason)


def test_a_place_without_a_coordinate_is_seen_so_it_makes_the_endpoint_ambiguous():
    # Q10 has a coordinate, Q11 has none: both are statements of P1427, so which one is meant is not known. Before the
    # query kept places without a coordinate, only Q10 was seen and the voyage was kept.
    assert outcome([row(frm="Q10"), row(frm="Q11", from_coord=None)]) == (None, "ambiguous-endpoint")
    assert outcome([row(to="Q20"), row(to="Q21", to_coord=None)]) == (None, "ambiguous-endpoint")
    # A deprecated place without a coordinate is dropped like any deprecated place.
    assert outcome([row(frm="Q10"), row(frm="Q11", from_coord=None, from_rank=DEPRECATED)])[1] is None


def test_an_endpoint_that_is_an_area_is_dropped_and_a_centroid_is_never_drawn():
    areas = {"Q20": ["Q6256"]}
    assert outcome([row()], areas=areas) == (None, "area-endpoint")
    assert outcome([row(frm="Q20", to="Q10")], areas=areas) == (None, "area-endpoint")
    assert outcome([row()], areas={"Q99": ["Q6256"]})[1] is None
    # The area rule comes after the endpoint rules and before the coordinate rule: an area with no coordinate is an area.
    assert outcome([row(to_coord=None)], areas=areas) == (None, "area-endpoint")


def test_a_place_over_20000_km2_is_an_area_and_a_small_island_is_a_place():
    # `areas.json` marks a place with an area over `LARGE_KM2` (P2046) with `LARGE_CLASS`: New Guinea (785,000 km2) is
    # dropped, Tahiti (1,045 km2) stays because the query returns nothing for it.
    areas = {"Q20": [source.LARGE_CLASS]}
    assert outcome([row()], areas=areas) == (None, "area-endpoint")
    assert outcome([row()], areas={"Q99": [source.LARGE_CLASS]})[1] is None
    query = source.large_query(["Q1", "Q2"])
    assert "P2046" in query and "DeprecatedRank" in query and "P518" in query and "> 20000" in query and "wd:Q1 wd:Q2" in query


def test_a_wiki_title_label_gets_spaces_and_any_other_label_is_left_alone():
    assert flows.unwiki("Mission_Lancrenon,_1905-1906") == "Mission Lancrenon, 1905-1906"
    assert flows.unwiki("Grijalva\u00b4s expedition") == "Grijalva\u00b4s expedition"
    assert flows.unwiki("Port_of Spain") == "Port_of Spain"  # it has a space: not a wiki title
    assert flows.names_of({"Q1": {"en": "A_B", "it": "A_B"}}, "Q1") == {"en": "A B"}


def test_an_item_of_the_reviewed_list_is_dropped_as_a_return_port_first():
    excluded = {"Q1": {"qid": "Q1"}}
    assert outcome([row()], excluded=excluded) == (None, "return-port")
    # It wins over every other reason: the reviewer's word is the first rule.
    assert outcome([row(start_rank=DEPRECATED)], excluded=excluded) == (None, "return-port")
    assert outcome([row()], excluded={"Q2": {}})[1] is None


def test_a_julian_date_gives_the_segment_a_julian_calendar_note_as_an_event_has():
    (segment,) = outcome([row(start_calendar=JULIAN)])[0]["segments"]
    assert segment["calendarNote"] == "julian"
    (segment,) = outcome([row()])[0]["segments"]
    assert "calendarNote" not in segment
    # An end date in the Julian calendar counts too.
    end_row = row() | {"endCalendar": JULIAN}
    assert outcome([end_row])[0]["segments"][0]["calendarNote"] == "julian"


def test_two_places_are_ambiguous_unless_one_is_preferred():
    flow, why = outcome([row(frm="Q10"), row(frm="Q11", from_rank=PREFERRED, from_coord=(11.0, 41.0))])
    assert why is None and flow["from"]["qid"] == "Q11"
    assert outcome([row(frm="Q10"), row(frm="Q11", from_rank=DEPRECATED)])[0]["from"]["qid"] == "Q10"


def test_a_place_with_two_coordinates_takes_the_events_coordinate_rule():
    # Preferred rank first; without one, the smallest longitude then latitude.
    flow, _ = outcome([row(from_coord=(12.0, 40.0)), row(from_coord=(11.0, 41.0), from_coord_rank=PREFERRED)])
    assert flow["from"]["point"] == [11.0, 41.0]
    flow, _ = outcome([row(from_coord=(12.0, 40.0)), row(from_coord=(11.5, 41.0))])
    assert flow["from"]["point"] == [11.5, 41.0]


def test_distance_under_200_km_is_dropped_and_200_km_is_kept():
    inside = (10.0, 40.0 + 199 / 111.195)
    outside = (10.0, 40.0 + 201 / 111.195)
    assert outcome([row(to_coord=inside)]) == (None, "too-short")
    assert outcome([row(to_coord=outside)])[1] is None
    assert flows.MIN_KM == 200.0


def test_a_circumnavigation_has_no_arc_and_is_dropped():
    assert outcome([row(to="Q10", to_coord=(10.0, 40.0), end="1522-09-06T00:00:00Z", end_precision=11)]) == (None, "too-short")


def test_the_label_chain_is_english_then_multilingual_then_italian():
    assert flows.names_of({"Q1": {"en": "A", "mul": "B", "it": "C"}}, "Q1") == {"en": "A", "it": "C"}
    assert flows.names_of({"Q1": {"mul": "B", "it": "C"}}, "Q1") == {"en": "B", "it": "C"}
    assert flows.names_of({"Q1": {"it": "C"}}, "Q1") == {"en": "C"}
    assert flows.names_of({"Q1": {"en": "A", "it": "A"}}, "Q1") == {"en": "A"}  # an Italian name equal to the English one adds nothing
    assert flows.names_of({}, "Q1") is None


def test_a_voyage_or_a_place_with_no_label_is_dropped():
    assert outcome([row()], {**LABELS, "Q1": {}}) == (None, "no-label")
    assert outcome([row()], {**LABELS, "Q20": {}}) == (None, "no-label")


def test_select_counts_each_drop_once_and_orders_by_time_then_id():
    rows = [row("Q3", start="1700-01-01T00:00:00Z", start_precision=9, end=None),
            row("Q2", start="1600-01-01T00:00:00Z", start_precision=9, end=None),
            row("Q4", start_rank=DEPRECATED), row("Q5", to_coord=(10.0, 40.1))]
    labels = {q: {"en": q} for q in ("Q2", "Q3", "Q4", "Q5", "Q10", "Q20")}
    selected, dropped = flows.select(rows, labels)
    assert [f["qid"] for f in selected] == ["Q2", "Q3"]
    assert dropped["no-start"] == 1 and dropped["too-short"] == 1 and sum(dropped.values()) == 2
    selected, dropped = flows.select(rows, labels, excluded={"Q2": {}})
    assert [f["qid"] for f in selected] == ["Q3"] and dropped["return-port"] == 1
    assert list(dropped) == list(flows.DROP_ORDER)


def test_shorten_and_expand_are_inverse_on_a_service_row():
    full = {"item": f"{sparql.ENTITY}Q1", "startRank": f"{source.WIKIBASE}PreferredRank", "startCalendar": f"{sparql.ENTITY}Q1985727",
            "from": f"{sparql.ENTITY}Q10", "toCoordRank": f"{source.WIKIBASE}NormalRank", "start": "1500-01-01T00:00:00Z"}
    short = source.shorten(full)
    assert short == {"item": "Q1", "startRank": "Preferred", "startCalendar": "Q1985727", "from": "Q10",
                     "toCoordRank": "Normal", "start": "1500-01-01T00:00:00Z"}
    assert flows.expand(short) == full


# --- The arc ---------------------------------------------------------------------------------------

def test_haversine_matches_known_distances():
    assert flows.haversine_km((0, 0), (0, 0)) == 0
    assert flows.haversine_km((0, 0), (0, 90)) == pytest.approx(10007.54, abs=0.1)  # a quarter meridian
    assert flows.haversine_km((-0.1275, 51.5072), (2.3522, 48.8566)) == pytest.approx(343.5, abs=1.0)  # London, Paris


def test_an_arc_keeps_its_ends_stays_on_the_great_circle_and_has_at_most_64_vertices():
    a, b = (-6.9, 37.2), (-64.9, 11.2)  # Palos to the Caribbean
    line = flows.arc(a, b)
    assert line[0] == [-6.9, 37.2] and line[-1] == [-64.9, 11.2]
    assert 2 <= len(line) <= flows.MAX_VERTICES
    total = flows.haversine_km(a, b)
    assert sum(flows.haversine_km(p, q) for p, q in zip(line, line[1:])) == pytest.approx(total, rel=0.01)
    assert all(abs(flows.haversine_km(a, tuple(p)) + flows.haversine_km(tuple(p), b) - total) < 0.01 * total for p in line)
    assert all(x == round(x, 2) for p in line for x in p)


@pytest.mark.parametrize("a, b", [((-170.0, 10.0), (170.0, 20.0)), ((10.0, -80.0), (10.0, 85.0)), ((0.0, 0.0), (179.0, 0.0)),
                                  ((0.0, 0.0), (0.0, 0.0001)), ((-179.5, 0.0), (179.5, 1.0))])
def test_an_arc_never_has_more_than_64_vertices_and_never_jumps_across_the_map(a, b):
    line = flows.arc(a, b)
    assert 2 <= len(line) <= flows.MAX_VERTICES
    assert all(abs(q[0] - p[0]) <= 180 for p, q in zip(line, line[1:]))
    assert all(-360 <= p[0] <= 360 and -90 <= p[1] <= 90 for p in line)


def test_an_arc_across_the_antimeridian_runs_past_180():
    line = flows.arc((170.0, 10.0), (-170.0, 20.0))
    assert max(p[0] for p in line) > 180 and line[-1][0] == pytest.approx(190.0)
    assert line[0] == [170.0, 10.0]


def test_vertex_count_grows_with_the_arc_and_stops_at_64():
    assert flows.vertex_count(0.5) == 2
    assert flows.vertex_count(15) == 11
    assert flows.vertex_count(180) == flows.MAX_VERTICES


def test_an_arc_is_the_same_on_every_call():
    assert flows.arc((-6.9, 37.2), (-64.9, 11.2)) == flows.arc((-6.9, 37.2), (-64.9, 11.2))


# --- Certainty and basis ---------------------------------------------------------------------------

def one_flow(**segment) -> list[dict]:
    base = {"id": "flow:wd:Q1#1", "certainty": "reconstruction", "basis": "endpoints", "sourceId": "src:test"}
    return [{"segments": [base | segment]}]


@pytest.mark.parametrize("basis", ["endpoints", "model"])
def test_the_build_refuses_a_certain_segment_on_endpoints_or_a_model(basis):
    with pytest.raises(flows.FlowsError, match=r"is certain on the basis .* never certain"):
        flows.check_segments(one_flow(certainty="certain", basis=basis), {"src:test"})


@pytest.mark.parametrize("certainty, basis", [("certain", "source"), ("estimate", "source"), ("estimate", "model"),
                                              ("estimate", "endpoints"), ("reconstruction", "endpoints"),
                                              ("reconstruction", "model"), ("reconstruction", "source")])
def test_every_other_pair_passes(certainty, basis):
    flows.check_segments(one_flow(certainty=certainty, basis=basis), {"src:test"})


def test_the_build_refuses_unknown_words_and_a_source_the_file_does_not_list():
    with pytest.raises(flows.FlowsError, match="outside the known words"):
        flows.check_segments(one_flow(certainty="probable"), {"src:test"})
    with pytest.raises(flows.FlowsError, match="outside the known words"):
        flows.check_segments(one_flow(basis="guess"), {"src:test"})
    with pytest.raises(flows.FlowsError, match="not in the file's sources"):
        flows.check_segments(one_flow(sourceId="src:other"), {"src:test"})


def test_the_file_validator_reports_certainty_basis_with_the_path_of_the_segment():
    doc = json.loads(Path("packages/schema/fixtures/files/valid/Flows.json").read_text(encoding="utf-8"))["document"]
    assert validate_file("Flows", doc) == []
    doc["flows"][0]["segments"][0]["certainty"] = "certain"
    assert [(e["kind"], e["path"]) for e in validate_file("Flows", doc)] == [("certainty-basis", "/flows/0/segments/0/certainty")]


def test_basis_is_a_word_in_the_flows_file_not_a_link():
    # In a record `basis` is a link (review entries); here `endpoints` must not trip the https check.
    doc = json.loads(Path("packages/schema/fixtures/files/valid/Flows.json").read_text(encoding="utf-8"))["document"]
    assert doc["flows"][0]["segments"][0]["basis"] == "endpoints"
    assert not [e for e in validate_file("Flows", doc) if e["kind"] == "url-not-https"]


# --- The snapshot ----------------------------------------------------------------------------------

@pytest.fixture
def snap(tmp_path) -> Path:
    shutil.copytree(flows.SOURCE_DIR, tmp_path / "flows")
    return tmp_path / "flows"


def edit_lock(snap: Path, change) -> None:
    path = snap / flows.LOCK_FILE
    lock = json.loads(path.read_text(encoding="utf-8"))
    change(lock)
    path.write_text(json.dumps(lock), encoding="utf-8")


def test_the_committed_snapshot_passes_its_lock():
    lock = flows.read_lock()
    entry = lock["sources"][0]
    assert entry["id"] == "src:wikidata-expeditions" and entry["license"] == "CC0-1.0"
    assert entry["changes"] == ["great_circle_arc", "points_rounded"]


def test_the_build_stops_when_the_licence_is_not_cc0(snap):
    edit_lock(snap, lambda lock: lock["sources"][0].update(license="CC-BY-4.0"))
    with pytest.raises(flows.FlowsError, match="CC0-1.0 only"):
        flows.read_lock(snap)


def test_the_build_stops_when_a_file_differs_from_its_hash(snap):
    (snap / source.ROWS_FILE).write_text('{"rows":[]}\n', encoding="utf-8")
    with pytest.raises(flows.FlowsError, match="does not match its lock entry"):
        flows.read_lock(snap)


def test_the_build_stops_when_a_file_is_missing_or_the_lock_is_not_a_flows_lock(snap):
    (snap / source.AREAS_FILE).unlink()
    with pytest.raises(flows.FlowsError, match="is missing"):
        flows.read_lock(snap)
    edit_lock(snap, lambda lock: lock["sources"][0].update(id="src:other"))
    with pytest.raises(flows.FlowsError, match="not a flows lock"):
        flows.read_lock(snap)
    with pytest.raises(flows.FlowsError, match="python -m pipeline.fetch.flows"):
        flows.read_lock(snap / "nowhere")


def test_the_build_stops_when_the_retrieval_date_is_missing(snap):
    edit_lock(snap, lambda lock: lock["sources"][0].pop("retrieved"))
    with pytest.raises(flows.FlowsError, match="retrieved date"):
        flows.read_lock(snap)


# --- The reviewed list of return ports ------------------------------------------------------------

#: The items whose Wikidata destination is a port the voyage came back to, or not a destination at all. Reviewed one by one
#: against the item's description and its article (issue #270, review of PR 1). A new entry is a decision: add it here too.
EXCLUDED = {
    "Q119129", "Q125145124", "Q124815298", "Q124738715", "Q121867527", "Q125260395", "Q127433321", "Q130639025",
    "Q134053232", "Q10684786", "Q3751621", "Q2750283", "Q5792277", "Q20948837", "Q108887245",
    "Q112672532", "Q113300900", "Q113301318", "Q113301432", "Q113301461", "Q113301583", "Q113301716", "Q113302355",
    "Q113302388", "Q114074752", "Q115284168",
}


def test_the_reviewed_list_is_pinned_and_each_entry_has_a_reason_and_evidence():
    entries = flows.read_excluded(flows.SOURCE_DIR, {r["item"] for r in flows.read_json(flows.SOURCE_DIR / source.ROWS_FILE)["rows"]})
    assert set(entries) == EXCLUDED
    for e in entries.values():
        assert "\n" not in e["reason"] and len(e["reason"]) > 20 and e["evidence"].startswith("https://")


@pytest.mark.parametrize("qid", ["Q2750283", "Q119129", "Q3751621", "Q130639025", "Q125260395", "Q134053232"])
def test_the_return_port_voyages_named_by_the_review_do_not_ship(published, qid):
    _, _, doc = published
    assert qid not in {f.get("qid") for f in doc["flows"]}


@pytest.mark.parametrize("qid", ["Q40285", "Q5078"])  # New Guinea and South Sulawesi
def test_no_published_arc_ends_on_an_island_or_province_over_20000_km2(published, qid):
    _, _, doc = published
    assert qid in flows.read_json(flows.SOURCE_DIR / source.AREAS_FILE)
    assert not [f["qid"] for f in doc["flows"] if qid in (f["from"]["qid"], f["to"]["qid"])]


def test_small_islands_and_municipalities_stay_published(published):
    _, _, doc = published
    ends = {f["to"]["qid"] for f in doc["flows"]}
    assert {"Q42000", "Q14452", "Q48827"} & ends  # Tahiti, Easter Island, Sør-Varanger: under 20,000 km2


def test_no_published_arc_ends_at_the_centroid_of_a_country_or_a_region(published):
    _, _, doc = published
    areas = flows.read_json(flows.SOURCE_DIR / source.AREAS_FILE)
    assert not [f["qid"] for f in doc["flows"] if f["from"]["qid"] in areas or f["to"]["qid"] in areas]


def test_the_excluded_list_refuses_a_bad_entry(tmp_path):
    def write(entries):
        (tmp_path / flows.EXCLUDED_FILE).write_text(json.dumps({"excluded": entries}), encoding="utf-8")
    good = {"qid": "Q1", "name": "N", "reason": "r", "evidence": "https://example.org/"}
    write([good])
    assert set(flows.read_excluded(tmp_path, {"Q1"})) == {"Q1"}
    for bad, match in [({**good, "evidence": "http://x"}, "evidence"), ({**good, "reason": " "}, "reason"),
                       ({**good, "qid": "Q2"}, "not an item"), ({**good, "qid": "x"}, "no QID")]:
        write([bad])
        with pytest.raises(flows.FlowsError, match=match):
            flows.read_excluded(tmp_path, {"Q1"})
    write([good, good])
    with pytest.raises(flows.FlowsError, match="twice"):
        flows.read_excluded(tmp_path, {"Q1"})


# --- The published file ------------------------------------------------------------------------------

@pytest.fixture(scope="module")
def published(tmp_path_factory):
    out = tmp_path_factory.mktemp("flows-out")
    counts = flows.publish(out)
    return out, counts, json.loads((out / flows.OUTPUT).read_text(encoding="utf-8"))


def test_the_published_counts_are_the_ones_the_pr_states(published):
    _, counts, doc = published
    assert counts["items"] == 166 and counts["flows"] == 23 and counts["segments"] == 23 and counts["before1700"] == 2
    assert counts["dropped"] == {"return-port": 26, "no-start": 0, "coarse-date": 0, "no-endpoint": 0, "ambiguous-endpoint": 5,
                                 "area-endpoint": 31, "no-coordinate": 13, "no-label": 0, "end-before-start": 1, "too-short": 67}
    assert counts["items"] == counts["flows"] + sum(counts["dropped"].values())
    assert len([f for f in doc["flows"] if f["kind"] == "voyage"]) == counts["flows"]
    assert "23 flows of 166 items" in flows.report_line(counts) and "2 before 1700" in flows.report_line(counts)


def test_every_published_segment_states_certainty_basis_and_a_listed_source(published):
    _, _, doc = published
    listed = {s["id"] for s in doc["sources"]}
    # The two sources of the ports' points are listed too: no segment cites them, the points of the trade flows come from them.
    assert {s["id"]: s["licence"] for s in doc["sources"]} == {
        "src:wikidata-expeditions": "CC0-1.0", "src:wikidata-mother-houses": "CC0-1.0", "src:das-voyages": "CC-BY-4.0",
        "src:globalise-places": "CC-BY-4.0", "src:wikidata-harbours": "CC0-1.0"}
    for f in doc["flows"]:
        for s in f["segments"]:
            assert (s["certainty"], s["basis"]) == ("reconstruction", "endpoints")
            assert s["sourceId"] == {"voyage": "src:wikidata-expeditions", "foundation": "src:wikidata-mother-houses", "trade": "src:das-voyages"}[f["kind"]]
            assert s["sourceId"] in listed
            assert s["ref"].startswith("das:") if f["kind"] == "trade" else s["ref"] == f["qid"]
            assert 2 <= len(s["line"]) <= flows.MAX_VERTICES
            assert s["t1"] is None or s["t1"] > s["t0"]
            assert flows.haversine_km(tuple(f["from"]["point"]), tuple(f["to"]["point"])) >= {"voyage": flows.MIN_KM, "foundation": flows.MIN_FOUNDATION_KM, "trade": flows.MIN_KM}[f["kind"]]


def test_the_file_is_valid_ordered_and_under_its_page_budget(published):
    out, counts, doc = published
    assert validate_file("Flows", doc) == []
    order = [(f["segments"][0]["t0"], f["id"]) for f in doc["flows"]]
    assert order == sorted(order)
    assert counts["bytes"] == (out / flows.OUTPUT).stat().st_size < budget.FLOWS_CAP == 150_000


def test_two_builds_write_the_same_bytes(published, tmp_path):
    out, _, _ = published
    flows.publish(tmp_path)
    assert (tmp_path / flows.OUTPUT).read_bytes() == (out / flows.OUTPUT).read_bytes()


def test_the_published_file_is_canonical_json(published):
    out, _, doc = published
    assert (out / flows.OUTPUT).read_bytes() == (canonical.dumps(doc) + "\n").encode("utf-8")


def test_a_snapshot_with_a_certain_endpoint_segment_cannot_ship(snap, monkeypatch):
    real = flows.voyage

    def certain(qid, rows, labels, *rest):
        flow, why = real(qid, rows, labels, *rest)
        if flow:
            flow = copy.deepcopy(flow)
            flow["segments"][0]["certainty"] = "certain"
        return flow, why

    monkeypatch.setattr(flows, "voyage", certain)
    with pytest.raises(flows.FlowsError, match="never certain"):
        flows.publish(snap.parent / "out", snap)


def test_the_flows_cap_is_150000_bytes_and_the_build_fails_above_it(tmp_path):
    folder = tmp_path / "data"
    (folder / "flows").mkdir(parents=True)
    assert budget.FLOWS_PREFIX == "flows/"
    (folder / "flows" / "flows.json").write_bytes(b"x" * (budget.FLOWS_CAP + 1))
    with pytest.raises(budget.BudgetError, match=r"flows/ is 150,001 B, over its 150,000 B cap"):
        budget.check(folder)
    (folder / "flows" / "flows.json").write_bytes(b"x" * budget.FLOWS_CAP)
    assert budget.check(folder)["total"] == budget.FLOWS_CAP


# --- The refresh -----------------------------------------------------------------------------------

class FakeClient:
    """Stands in for `PoliteClient`: answers each query from a table, records the calls."""

    def __init__(self, rows_body: dict, labels: list[dict], areas: list[dict] | None = None):
        self.rows_body, self.labels, self.areas = rows_body, labels, areas or []
        self.counts = {"sparql": 0, "api": 0}
        self.calls: list[tuple[str, dict]] = []

    def get_json(self, url, params, *, kind="api", **kw):
        self.counts[kind] += 1
        self.calls.append((url, params))
        query = params["query"]
        data = (self.rows_body if "?startRank" in query
                else {"results": {"bindings": []}} if "?km2" in query
                else {"results": {"bindings": self.areas}} if "?class" in query else {"results": {"bindings": self.labels}})
        return json.dumps(data).encode(), data


def binding(**kw):
    return {k: {"type": "literal", "value": v} for k, v in kw.items()}


def service_rows():
    full = {"item": f"{sparql.ENTITY}Q1", "start": "1500-01-01T00:00:00Z", "startPrecision": "9",
            "startCalendar": f"{sparql.ENTITY}Q1985727", "startRank": f"{source.WIKIBASE}NormalRank",
            "from": f"{sparql.ENTITY}Q10", "fromRank": f"{source.WIKIBASE}NormalRank", "fromCoordRank": f"{source.WIKIBASE}NormalRank",
            "fromLat": "40", "fromLon": "10", "to": f"{sparql.ENTITY}Q20", "toRank": f"{source.WIKIBASE}NormalRank",
            "toCoordRank": f"{source.WIKIBASE}NormalRank", "toLat": "45", "toLon": "20"}
    return {"results": {"bindings": [binding(**full)]}}


def test_the_refresh_writes_the_rows_the_labels_and_a_lock_with_the_request_hashes(tmp_path):
    labels = [binding(q=f"{sparql.ENTITY}Q1", lang="en", label="Voyage"), binding(q=f"{sparql.ENTITY}Q10", lang="it", label="Partenza")]
    areas = [binding(q=f"{sparql.ENTITY}Q20", **{"class": f"{sparql.ENTITY}Q6256"})]
    client = FakeClient(service_rows(), labels, areas)
    lock = source.fetch(tmp_path, "2026-12-21", client, log=lambda *_: None)
    assert json.loads((tmp_path / source.ROWS_FILE).read_text(encoding="utf-8"))["rows"][0]["item"] == "Q1"
    assert json.loads((tmp_path / source.LABELS_FILE).read_text(encoding="utf-8")) == {"Q1": {"en": "Voyage"}, "Q10": {"it": "Partenza"}}
    entry = lock["sources"][0]
    assert entry["retrieved"] == "2026-12-21" and entry["license"] == "CC0-1.0" and entry["id"] == source.SOURCE_ID
    assert json.loads((tmp_path / source.AREAS_FILE).read_text(encoding="utf-8")) == {"Q20": ["Q6256"]}
    assert [f["path"] for f in entry["files"]] == [source.ROWS_FILE, source.LABELS_FILE, source.AREAS_FILE]
    assert len(lock["responses"]) == 4 and all(len(r["sha256"]) == 64 and r["url"].startswith(sparql.ENDPOINT) for r in lock["responses"])
    assert client.counts["sparql"] == 4 and all(url == sparql.ENDPOINT for url, _ in client.calls)
    # The lock records the URL of each request: the first one is the one `rows_query()` builds today. A change of the
    # query without a refresh would leave the committed snapshot describing another query.
    assert lock["responses"][0]["url"] == source.request_url(source.rows_query())
    assert lock["responses"][2]["url"] == source.request_url(source.areas_query(["Q10", "Q20"]))
    assert lock["responses"][3]["url"] == source.request_url(source.large_query(["Q10", "Q20"]))
    flows.read_lock(tmp_path)  # the lock it wrote passes the build's own checks


def test_the_committed_lock_was_made_by_the_current_rows_query():
    lock = json.loads((flows.SOURCE_DIR / flows.LOCK_FILE).read_text(encoding="utf-8"))
    assert lock["responses"][0]["url"] == source.request_url(source.rows_query())


def test_the_queries_keep_a_place_without_a_coordinate_and_every_statement_with_its_rank():
    query = source.rows_query()
    assert query.count("OPTIONAL") == 3  # from coordinate, to coordinate, end time
    assert "wikibase:rank ?fromRank" in query and "wikibase:rank ?toRank" in query
    areas = source.areas_query(["Q1"])
    for cls in ("Q6256", "Q3624078", "Q5107", "Q82794"):
        assert f"wd:{cls}" in areas


def test_the_refresh_stops_on_an_empty_answer_or_missing_columns(tmp_path):
    with pytest.raises(FetchError, match="returned 0 rows"):
        source.fetch(tmp_path, "2026-12-21", FakeClient({"results": {"bindings": []}}, []), log=lambda *_: None)
    bad = {"results": {"bindings": [binding(item=f"{sparql.ENTITY}Q1", start="1500-01-01T00:00:00Z")]}}
    with pytest.raises(FetchError, match="rows lack"):
        source.fetch(tmp_path, "2026-12-21", FakeClient(bad, []), log=lambda *_: None)


def test_the_queries_ask_for_expeditions_on_earth_and_name_each_label_language():
    query = source.rows_query()
    assert "wd:Q2401485" in query and "P580" in query and "P1427" in query and "P1444" in query and "wd:Q2" in query
    labels = source.labels_query(["Q1", "Q2"])
    assert "wd:Q1 wd:Q2" in labels and '"en", "it", "mul"' in labels


def test_the_refresh_uses_the_generic_user_agent_of_the_pipeline():
    from pipeline.fetch.http import USER_AGENT
    assert USER_AGENT.startswith("DIORAMA-data-refresh/") and "@" not in USER_AGENT
