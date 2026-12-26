"""Dutch East India voyages in the flows file (issue #270): the dates, the grouping, the reviewed places, the snapshot and its refresh.

Rules are tested on small synthetic rows. The last tests read the committed snapshot and pin the counts the PR states;
refreshing it (`python -m pipeline.fetch.voc`) means updating those numbers.
"""

import copy
import json
import shutil

import pytest

from pipeline import flows
from pipeline.fetch import voc
from pipeline.fetch.http import FetchError
from pipeline.fetch.sources import sha256_file
from pipeline.schema import validate_file


def row(number=1, **changes):
    """An outward voyage from A (001) to B (002) that left in 1650 and arrived in 1651, with no dated call at the Cape."""
    return {"voyId": str(number), "voyNumberDAS": f"{number}.1", "heenreis": "1", "terugreis": "0", "voyDepartureEDTF": "1650-05-01",
            "voyDeparturePlaceID": "DAS_pl001", "voyCapeArrivalEDTF": "", "voyCapeDepartureEDTF": "", "voyArrivalDateEDTF": "1651-01-10",
            "voyArrivalPlaceID": "DAS_pl002"} | changes


# --- The register -----------------------------------------------------------------------------------

@pytest.mark.parametrize(("text", "read"), [
    ("1601", ("1601", "1601")), ("1601-02", ("1601-02", "1601-02")), ("1601-02-03", ("1601-02-03", "1601-02-03")), ("1601-02?", ("1601-02", "1601-02")),
    ("1601~", ("1601", "1601")), ("[1614-01-05,1614-02-05]", ("1614-01-05", "1614-02-05")), ("1604/1605", ("1604", "1605")), ("1632/33", ("1632", "1633")), ("1699/00", ("1699", "1700")), ("1632/12", None),
    ("[..1627-07-06]", ("1627-07-06", "1627-07-06")), ("1700-43", None), ("1700-02-40", None), ("spring 1700", None), ("", None)])
def test_a_date_of_the_register_is_read_or_refused(text, read):
    assert voc.read_date(text) == read


def test_a_voyage_that_arrived_is_counted_with_its_years():
    assert voc.voyage(row(), set()) == (("out", "DAS_pl001", "DAS_pl002", False, 1650, 1651), None)
    assert voc.voyage(row(heenreis="0", terugreis="1"), set())[0][0] == "home"


@pytest.mark.parametrize(("changes", "reason"), [
    ({"voyDepartureEDTF": ""}, "no-departure-date"), ({"voyDeparturePlaceID": ""}, "no-departure-place"),
    ({"voyArrivalDateEDTF": ""}, "no-arrival-date"), ({"voyArrivalPlaceID": ""}, "no-arrival-place"),
    ({"voyArrivalDateEDTF": "", "voyArrivalPlaceID": ""}, "no-arrival-date"),
    ({"voyArrivalDateEDTF": "1649-01-10"}, "dates-disagree"), ({"voyArrivalDateEDTF": "1654-01-10"}, "dates-disagree"),
    ({"voyArrivalDateEDTF": "1651-43"}, "dates-disagree"), ({"voyCapeArrivalEDTF": "1649-01-01"}, "dates-disagree"),
    ({"voyCapeDepartureEDTF": "1651-02-01"}, "dates-disagree")])
def test_a_voyage_that_did_not_arrive_or_has_bad_dates_is_left_out_with_its_reason(changes, reason):
    assert voc.voyage(row(**changes), set()) == (None, reason)


def test_a_voyage_lost_on_the_way_in_is_not_drawn_as_arrived():
    assert voc.voyage(row(7), {7}) == (None, "lost-at-arrival")


def test_a_coarse_date_does_not_disagree_with_a_finer_one_in_the_same_year():
    assert voc.voyage(row(voyArrivalDateEDTF="1650"), set())[1] is None


def test_the_cape_counts_only_when_the_register_dates_the_call():
    for field in ("voyCapeArrivalEDTF", "voyCapeDepartureEDTF"):
        assert voc.voyage(row(**{field: "1650-10-01"}), set())[0][3] is True
    # A voyage that ends at the Cape does not also call there.
    assert voc.voyage(row(voyCapeArrivalEDTF="1650-10-01", voyArrivalPlaceID=voc.CAPE), set())[0][3] is False


def test_voyages_are_grouped_by_route_and_decade_of_departure_and_each_is_counted_once():
    rows = [row(1), row(2, voyDepartureEDTF="1659-12-30", voyArrivalDateEDTF="1660-07-01"), row(3, voyDepartureEDTF="1660-01-02", voyArrivalDateEDTF="1660-07-01"),
            row(4, voyCapeArrivalEDTF="1650-10-01"), row(5, voyArrivalDateEDTF="")]
    groups, dropped = voc.group(rows, set())
    route = ["out", "DAS_pl001", "DAS_pl002"]
    assert groups == [[*route, False, 1650, 1650, 1660, [1, 2]], [*route, False, 1660, 1660, 1660, [3]], [*route, True, 1650, 1650, 1651, [4]]]
    assert dropped["no-arrival-date"] == 1 and sum(len(g[-1]) for g in groups) + sum(dropped.values()) == len(rows)


# --- The places and the records -----------------------------------------------------------------------

ENTRY = {"glob_id": "G1", "pref_label": "Batavia", "alt_labels": "Jacatra|Jakarta", "latitude": "-6.1", "longitude": "106.8", "coord_certainty": "certain"}
PLACE = {"id": "DAS_pl002", "name": "batavia", "use": "gazetteer", "match": "G1"}


def test_a_place_takes_the_gazetteer_point_only_by_its_exact_name_or_a_written_reason():
    assert voc.gazetteer_points([PLACE], [ENTRY], []) == {"G1": {"label": "Batavia", "lat": "-6.1", "lon": "106.8"}}
    assert voc.gazetteer_points([{**PLACE, "name": "Jacatra"}], [ENTRY], [])
    assert voc.gazetteer_points([{**PLACE, "name": "Batavia Roads"}], [ENTRY], [{"glob_id": "G1", "label": "Batavia roads"}])
    with pytest.raises(FetchError, match="does not have that name"):
        voc.gazetteer_points([{**PLACE, "name": "Batavi"}], [ENTRY], [])
    assert voc.gazetteer_points([{**PLACE, "name": "Batavi", "why": "a spelling"}], [ENTRY], [])
    for bad in ({**ENTRY, "coord_certainty": "approximate"}, {**ENTRY, "latitude": ""}, {**ENTRY, "glob_id": "G2"}):
        with pytest.raises(FetchError, match="no certain point"):
            voc.gazetteer_points([PLACE], [bad], [])


def record(source_id=voc.SOURCE_ID):
    _, version, files = voc.RECORDS[source_id]
    return {"data": {"latestVersion": {"license": {"name": "CC-BY-4.0"}, "versionNumber": version[0], "versionMinorNumber": version[1],
                                       "files": [{"restricted": False, "dataFile": {"id": i, "checksum": {"type": "SHA-1", "value": s}}} for i, _, _, s, _ in files]}}}


def test_the_record_must_still_be_cc_by_at_the_pinned_version_with_the_pinned_files():
    doi, version, files = voc.RECORDS[voc.SOURCE_ID]
    voc.check_record(record(), doi, version, files)

    def change(fn):
        doc = record()
        fn(doc["data"]["latestVersion"])
        return doc
    for fn, match in [(lambda v: v.update(license={"name": "CC-BY-NC-SA-4.0"}), "licence"), (lambda v: v.pop("license"), "licence"),
                      (lambda v: v.update(termsOfUse="Ask first"), "licence"), (lambda v: v.update(versionNumber=2), "version"),
                      (lambda v: v["files"].pop(), "does not list"), (lambda v: v["files"][0].update(restricted=True), "does not list"),
                      (lambda v: v["files"][2]["dataFile"]["checksum"].update(value="0"), "dataset-documentation.pdf")]:
        with pytest.raises(FetchError, match=match):
            voc.check_record(change(fn), doi, version, files)


def test_a_refused_licence_stops_the_refresh_before_any_download_or_write(tmp_path):
    class Client:
        def get_json(self, url, params):
            doc = record()
            doc["data"]["latestVersion"]["license"] = {"name": "CC-BY-NC-SA-4.0"}
            return b"", doc

    def no_download(*_, **__):
        raise AssertionError("downloaded")
    with pytest.raises(FetchError, match="licence"):
        voc.fetch(tmp_path / "flows", "2026-12-26", tmp_path / "raw", Client(), download=no_download)
    assert list(tmp_path.iterdir()) == []


def test_the_points_of_an_item_are_read_by_its_id_and_a_missing_one_stops_the_refresh():
    def claim(lat, rank="normal", globe="Q2"):
        return {"rank": rank, "mainsnak": {"datavalue": {"value": {"latitude": lat, "longitude": 4.5, "globe": f"http://www.wikidata.org/entity/{globe}"}}}}

    class Client:
        def __init__(self, claims):
            self.claims = claims

        def get_json(self, url, params):
            assert params["entity"] == "Q1" and params["property"] == "P625"
            return b"{}", {"claims": {"P625": self.claims} if self.claims else {}}
    responses = []
    rows = voc.item_points(Client([claim(52), claim(51.5, "preferred"), claim(1, "deprecated"), claim(2, globe="Q111"), {"rank": "normal", "mainsnak": {}}]), "Q1", responses)
    assert rows == [{"qid": "Q1", "lat": "51.5", "lon": "4.5", "rank": "Preferred"}, {"qid": "Q1", "lat": "52", "lon": "4.5", "rank": "Normal"}]
    assert responses[0]["url"].startswith("https://www.wikidata.org/w/api.php?action=wbgetclaims&entity=Q1") and len(responses[0]["sha256"]) == 64
    for claims in ([], [claim(1, "deprecated")]):
        with pytest.raises(FetchError, match="no coordinate for Q1"):
            voc.item_points(Client(claims), "Q1", [])


def test_the_register_must_hold_every_voyage_once_with_a_direction_and_a_listed_place(monkeypatch):
    monkeypatch.setattr(voc, "VOYAGES", 2)
    listed = {"DAS_pl001", "DAS_pl002"}
    voc.check_voyages([row(1), row(2)], listed)
    for rows, match in [([row(1)], "holds 1 voyages"), ([row(1), row(1)], "one id each"), ([row(1), row(2, terugreis="1")], "neither"),
                        ([row(1), row(2, voyArrivalPlaceID="DAS_pl999")], "does not list")]:
        with pytest.raises(FetchError, match=match):
            voc.check_voyages(rows, listed)


# --- The flows ----------------------------------------------------------------------------------------

PLACES = {
    "DAS_pl001": {"id": "DAS_pl001", "use": "wikidata", "qid": "Q1", "names": {"en": "Texel (roads)", "it": "Texel (rada)"}},
    "DAS_pl002": {"id": "DAS_pl002", "use": "gazetteer", "qid": "Q2", "names": {"en": "Batavia (Jakarta)"}},
    "DAS_pl003": {"id": "DAS_pl003", "use": "area"}, "DAS_pl004": {"id": "DAS_pl004", "use": "unmatched"}}
POINTS = {"DAS_pl001": (4.8, 53.0), "DAS_pl002": (106.8, -6.1), voc.CAPE: (18.42, -33.92)}


def select(*groups):
    return flows.select_trade({"columns": voc.COLUMNS, "dropped": dict.fromkeys(voc.DROP_ORDER, 0), "groups": [list(g) for g in groups]}, PLACES, POINTS)


def test_a_flow_is_a_reconstruction_with_one_period_per_decade():
    route = ("out", "DAS_pl001", "DAS_pl002", False)
    (flow,), dropped = select((*route, 1660, 1661, 1669, [9, 8]), (*route, 1650, 1652, 1661, [3, 1, 2]))
    assert sum(dropped.values()) == 0
    assert (flow["id"], flow["kind"]) == ("flow:das:out:pl001-pl002", "trade") and "qid" not in flow
    assert flow["names"] == {"en": "Texel to Batavia, no dated call at the Cape", "it": "Da Texel a Batavia, senza scalo datato al Capo"}
    (seg,) = flow["segments"]
    assert seg["periods"] == [[1652, 1662, 3], [1661, 1670, 2]] and (seg["t0"], seg["t1"]) == (1652, 1670)
    assert (seg["certainty"], seg["basis"], seg["ref"]) == ("reconstruction", "endpoints", "das:1")
    assert seg["line"][0] == [4.8, 53.0] and seg["line"][-1] == [106.8, -6.1]


def test_the_line_passes_the_cape_only_when_the_call_is_dated():
    cape = [18.42, -33.92]
    for dated in (True, False):
        (flow,), _ = select(("out", "DAS_pl001", "DAS_pl002", dated, 1650, 1650, 1651, [1, 2, 3, 4, 5]))
        assert (cape in flow["segments"][0]["line"]) is dated is flow["id"].endswith(":cape")
        assert ("calling at the Cape" in flow["names"]["en"]) is ("con scalo al Capo" in flow["names"]["it"]) is dated
        assert ("no dated call" in flow["names"]["en"]) is ("senza scalo datato" in flow["names"]["it"]) is not dated


def test_areas_unmatched_places_and_rare_routes_are_left_out_and_counted_by_voyage():
    found, dropped = select(("out", "DAS_pl001", "DAS_pl003", False, 1650, 1650, 1651, [1, 2]), ("out", "DAS_pl001", "DAS_pl004", False, 1650, 1650, 1651, [3]),
                            ("home", "DAS_pl003", "DAS_pl004", False, 1650, 1650, 1651, [4]), ("out", "DAS_pl001", "DAS_pl002", False, 1650, 1650, 1651, [5, 6, 7, 8]))
    assert found == []
    assert {k: v for k, v in dropped.items() if v} == {"area-endpoint": 3, "unmatched-place": 1, "rare-route": 4}


def test_a_place_can_take_the_point_of_another_item_or_one_of_two_points():
    def points(rows, **place):
        return flows.place_points({"DAS_pl001": {"id": "DAS_pl001", "use": "wikidata", "qid": "Q1", **place}}, {}, rows)
    two = [{"qid": "Q1", "lat": "15.5", "lon": "73.9", "rank": "Normal"}, {"qid": "Q1", "lat": "15.4", "lon": "73.8", "rank": "Normal"}]
    assert points(two, point={"lat": "15.5", "lon": "73.9"}) == {"DAS_pl001": (73.9, 15.5)}
    assert points([{**two[0], "qid": "Q9"}], pointQid="Q9") == {"DAS_pl001": (73.9, 15.5)}
    for rows, place in [(two, {}), (two, {"point": {"lat": "1", "lon": "1"}}), ([{**two[0], "qid": "Q9"}], {})]:
        with pytest.raises(flows.FlowsError, match="the review must name one"):
            points(rows, **place)


# --- The snapshot --------------------------------------------------------------------------------------

@pytest.fixture
def snap(tmp_path):
    shutil.copytree(flows.SOURCE_DIR, tmp_path / "flows")
    return tmp_path / "flows"


def test_the_lock_quotes_the_permission_and_pins_the_files():
    lock = flows.read_voc_lock()
    assert lock["origins"]["src:das-voyages"]["permission"]["quote"] == voc.PERMISSION and "all Huygens data" in voc.PERMISSION
    assert {k: v["rights"] for k, v in lock["origins"].items()} == {"src:das-voyages": "CC-BY-4.0", "src:globalise-places": "CC-BY-4.0"}
    for s in lock["sources"]:
        assert all(sha256_file(flows.SOURCE_DIR / f["path"]) == f["sha256"] for f in s["files"])


def test_a_changed_licence_permission_or_file_stops_the_build(snap):
    path = snap / voc.LOCK_FILE
    good = json.loads(path.read_text(encoding="utf-8"))
    for fn, match in [(lambda d: d["sources"][0].update(license="CC-BY-NC-SA-4.0"), "licence"),
                      (lambda d: d["origins"]["src:das-voyages"]["permission"].update(quote="Allowed."), "permission"),
                      (lambda d: d["sources"].pop(), "not a flows lock"), (lambda d: d["sources"][1].pop("retrieved"), "retrieved"),
                      (lambda d: d["sources"][0]["files"].clear(), "must list")]:
        lock = copy.deepcopy(good)
        fn(lock)
        path.write_text(json.dumps(lock), encoding="utf-8")
        with pytest.raises(flows.FlowsError, match=match):
            flows.read_voc_lock(snap)
    path.write_text(json.dumps(good), encoding="utf-8")
    flows.read_voc_lock(snap)
    (snap / voc.GROUPS_FILE).write_text("{}", encoding="utf-8")
    with pytest.raises(flows.FlowsError, match="voc.json"):
        flows.read_voc_lock(snap)


def test_each_reviewed_place_is_a_point_with_a_name_or_says_why_it_is_not_one(snap):
    places = flows.read_places(snap)
    uses = [p["use"] for p in places.values()]
    assert {u: uses.count(u) for u in sorted(set(uses))} == {"area": 17, "gazetteer": 33, "unmatched": 4, "wikidata": 20}
    path = snap / voc.PLACES_FILE
    good = json.loads(path.read_text(encoding="utf-8"))
    at = {u: next(i for i, p in enumerate(good["places"]) if p["use"] == u) for u in ("area", "wikidata")}
    for fn, match in [(lambda p: p.append(p[0]), "twice"), (lambda p: p[at["wikidata"]].pop("qid"), "without a QID"),
                      (lambda p: p[at["area"]].pop("why"), "no reason"), (lambda p: p[at["area"]].update(use="guess"), "guess"),
                      (lambda p: p[at["wikidata"]].update(why="x", evidence="http://x"), "https")]:
        doc = copy.deepcopy(good)
        fn(doc["places"])
        path.write_text(json.dumps(doc), encoding="utf-8")
        with pytest.raises(flows.FlowsError, match=match):
            flows.read_places(snap)


@pytest.fixture(scope="module")
def published(tmp_path_factory):
    out = tmp_path_factory.mktemp("voc-out")
    counts = flows.publish(out)["trade"]
    doc = json.loads((out / flows.OUTPUT).read_text(encoding="utf-8"))
    return counts, {f["id"]: f for f in doc["flows"] if f["kind"] == "trade"}, doc


def test_the_published_counts_are_the_ones_the_pr_states(published):
    counts, found, doc = published
    assert (counts["items"], counts["flows"], counts["periods"], counts["voyages"]) == (8189, 47, 269, 6136) and len(found) == 47
    assert counts["dropped"] == {
        "lost-at-arrival": 5, "no-departure-date": 6, "no-departure-place": 24, "no-arrival-date": 443, "no-arrival-place": 183, "dates-disagree": 33,
        "area-endpoint": 1199, "unmatched-place": 7, "rare-route": 153}
    assert counts["items"] == counts["voyages"] + sum(counts["dropped"].values())
    assert validate_file("Flows", doc) == []


def test_the_maas_and_goa_are_drawn_at_the_reviewed_points(published):
    _, found, _ = published
    assert found["flow:das:out:pl038-pl007:cape"]["from"]["point"] == [4.05, 51.92]  # the old mouth, not the Nieuwe Waterweg
    assert found["flow:das:out:pl065-pl029"]["to"]["point"] == [73.91, 15.5]  # Old Goa, not Goa Velha


def test_two_flows_of_one_pair_of_ports_never_share_a_name(published):
    _, found, _ = published
    twins = [f for k, f in found.items() if f"{k}:cape" in found]
    assert len(twins) == 12 and all("no dated call" in f["names"]["en"] and "senza scalo datato" in f["names"]["it"] for f in twins)
    assert len({f["names"]["en"] for f in found.values()}) == len({f["names"]["it"] for f in found.values()}) == len(found)


def test_the_busiest_route_is_texel_to_batavia_by_the_cape(published):
    _, found, _ = published
    count = {k: sum(p[2] for p in f["segments"][0]["periods"]) for k, f in found.items()}
    busiest = max(count, key=count.get)
    assert count[busiest] == 2091 and found[busiest]["names"]["en"] == "Texel to Batavia, calling at the Cape"


def test_every_published_line_passes_the_cape_only_when_its_id_says_so(published):
    _, found, doc = published
    snapshot = json.loads((flows.SOURCE_DIR / voc.GAZETTEER_FILE).read_text(encoding="utf-8"))
    cape = flows.read_places(flows.SOURCE_DIR)[voc.CAPE]
    point = [flows.round_position(float(snapshot[cape["match"]][k])) for k in ("lon", "lat")]
    for f in found.values():
        ends = [f["from"]["point"], f["to"]["point"]]
        line = f["segments"][0]["line"]
        assert [line[0], line[-1]] == ends
        assert (point in line[1:-1]) is f["id"].endswith(":cape")
        assert min(p[2] for p in f["segments"][0]["periods"]) >= 1 and all(1595 <= p[0] < p[1] <= 1797 for p in f["segments"][0]["periods"])
