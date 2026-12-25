"""Monastic foundations in the flows file (issue #270): the selection, the reviewed list, the snapshot and its refresh.

Rules are tested on small synthetic rows. The last tests read the committed snapshot and pin the counts the PR states;
refreshing it (`python -m pipeline.fetch.foundations`) means updating those numbers.
"""

import json
import shutil

import pytest

from pipeline import flows
from pipeline.fetch import foundations as source
from pipeline.fetch import sparql
from pipeline.fetch.http import FetchError

GREGORIAN = "Q1985727"
LABELS = {"Q1": {"en": "Daughter", "it": "Figlia"}, "Q2": {"en": "Mother"}, "Q3": {"en": "Other"}}


def pair(mother="Q2", rank="Normal", references=1):
    return {"daughter": "Q1", "mother": mother, "rank": rank, "references": str(references), "imports": "0"}


def date(house="Q1", year=1132, precision=9, rank="Normal", references=1):
    return {"house": house, "time": f"{year}-01-01T00:00:00Z", "precision": str(precision), "calendar": GREGORIAN, "rank": rank,
            "references": str(references), "imports": "0"}


def place(house, lon, lat, rank="Normal"):
    return {"house": house, "lon": str(lon), "lat": str(lat), "rank": rank}


def faith(house, kind="class", value="Q160742"):
    return {"house": house, "kind": kind, "value": value}


def outcome(pairs=None, dates=None, coordinates=None, faiths=None, labels=None, excluded=None):
    """`(flow, reason)` of the one daughter, Q1: founded in 1132 from Q2, an abbey founded in 1115, unless the test says otherwise."""
    doc = {"pairs": pairs or [pair()], "dates": [date(), date("Q2", 1115)] if dates is None else dates,
           "coordinates": [place("Q1", 1.0, 54.0), place("Q2", 5.0, 48.0)] if coordinates is None else coordinates,
           "faith": [faith("Q2")] if faiths is None else faiths}
    found, dropped = flows.select_foundations(doc, LABELS if labels is None else labels, excluded)
    assert len(found) + sum(dropped.values()) == 1
    return (found[0], None) if found else (None, next(why for why, n in dropped.items() if n))


def test_a_foundation_is_a_reconstruction_from_the_mother_house_to_the_daughter_from_its_founding_year_on():
    flow, why = outcome()
    assert why is None
    assert (flow["id"], flow["kind"], flow["names"]) == ("flow:wd:Q1", "foundation", {"en": "Daughter", "it": "Figlia"})
    assert (flow["from"]["qid"], flow["to"]["qid"]) == ("Q2", "Q1")
    (segment,) = flow["segments"]
    assert (segment["t0"], segment["t1"]) == (1132, None)
    assert (segment["certainty"], segment["basis"]) == ("reconstruction", "endpoints")
    assert segment["sourceId"] == "src:wikidata-mother-houses" and segment["ref"] == "Q1"
    assert segment["line"][0] == [5.0, 48.0] and segment["line"][-1] == [1.0, 54.0]


@pytest.mark.parametrize("change, reason", [
    ({"pairs": [pair(rank="Deprecated")]}, "no-mother"),
    ({"pairs": [pair(), pair("Q3")]}, "ambiguous-mother"),
    ({"faiths": []}, "not-shown-christian"),
    ({"faiths": [faith("Q2", "order", "Q999")]}, "not-shown-christian"),
    ({"faiths": [faith("Q2"), faith("Q1", "religion", "Q748")]}, "not-shown-christian"),  # Buddhism on one side
    ({"pairs": [pair(references=0)]}, "unreferenced-mother"),
    ({"dates": []}, "no-date"),
    ({"dates": [date(rank="Deprecated")]}, "no-date"),
    ({"dates": [date(precision=8)]}, "coarse-date"),
    ({"dates": [date(precision=7)]}, "coarse-date"),
    ({"dates": [date(references=0)]}, "unreferenced-date"),
    ({"dates": [date(), date(year=1147)]}, "ambiguous-date"),
    ({"dates": [date(), date("Q2", 1133)]}, "mother-later"),
    ({"coordinates": [place("Q1", 1.0, 54.0)]}, "no-coordinate"),
    ({"coordinates": [place("Q1", 1.0, 54.0), place("Q2", 5.0, 48.0, "Deprecated")]}, "no-coordinate"),
    ({"labels": {"Q1": {"en": "Daughter"}}}, "no-label"),
    ({"coordinates": [place("Q1", 5.0, 48.0), place("Q2", 5.0, 48.008)]}, "too-short"),
    ({"excluded": {"Q1": {"drop": "womens-house"}}}, "womens-house"),
    ({"excluded": {"Q1": {"drop": "unsettled"}}}, "unsettled"),
])
def test_a_house_that_fails_a_rule_is_dropped_with_that_reason(change, reason):
    assert outcome(**change) == (None, reason)


@pytest.mark.parametrize("change", [
    {"pairs": [pair(), pair("Q3", rank="Preferred")], "faiths": [faith("Q1")],
     "coordinates": [place("Q1", 1.0, 54.0), place("Q3", 5.0, 48.0)]},  # a preferred mother house decides
    {"faiths": [faith("Q1", "order", "Q166861")]},  # one Christian house is enough, by its order
    {"faiths": [faith("Q1", "religion", "Q1841")]},  # or by its religion
    {"dates": [date()]},  # a mother house with no known date
    {"dates": [date(), date("Q2", 1132)]},  # founded in the same year: not later
    {"dates": [date(), date("Q2", 1101, 7)]},  # a mother house known to the century only: it may be earlier
    {"dates": [date(references=0), date()]},  # one of two statements of the same date has the reference
    {"dates": [date(), date(year=1147, rank="Deprecated")]},
    {"coordinates": [place("Q1", 5.0, 48.0), place("Q2", 5.0, 48.02)]},  # 2 km
])
def test_a_house_at_the_edge_of_a_rule_is_kept(change):
    assert outcome(**change)[1] is None


# --- The snapshot ----------------------------------------------------------------------------------

@pytest.fixture(scope="module")
def published(tmp_path_factory):
    out = tmp_path_factory.mktemp("foundations-out")
    counts = flows.publish(out)["foundations"]
    doc = json.loads((out / flows.OUTPUT).read_text(encoding="utf-8"))
    return counts, {f["qid"]: f for f in doc["flows"] if f["kind"] == "foundation"}


def test_the_published_counts_are_the_ones_the_pr_states(published):
    counts, found = published
    assert (counts["items"], counts["flows"], len(found)) == (772, 138, 138)
    assert counts["dropped"] == {
        "womens-house": 11, "not-daughter-at-founding": 55, "unsettled": 20, "no-mother": 0, "ambiguous-mother": 27, "not-shown-christian": 16, "unreferenced-mother": 296,
        "no-date": 12, "coarse-date": 100, "unreferenced-date": 49, "ambiguous-date": 4, "mother-later": 21, "no-coordinate": 5,
        "no-label": 18, "too-short": 0}
    assert counts["items"] == counts["flows"] + sum(counts["dropped"].values())


@pytest.mark.parametrize("daughter, mother, year", [
    ("Q464918", "Q647070", 1118),  # Fontenay, from Clairvaux
    ("Q935936", "Q561860", 1299),  # Himmelpfort, from Lehnin
    ("Q314084", "Q561860", 1258),  # Chorin, from Lehnin
    ("Q874316", "Q697221", 1988),  # Stiepel, from Heiligenkreuz
])
def test_known_foundations_have_their_mother_house_and_year(published, daughter, mother, year):
    flow = published[1][daughter]
    assert int(flow["segments"][0]["t0"]) == year
    assert flow["from"]["qid"] == mother


def test_every_line_has_two_ends_that_differ_and_a_reference_on_the_date_and_the_link(published):
    doc = flows.read_json(flows.SOURCE_DIR / source.ROWS_FILE)
    linked = {(p["daughter"], p["mother"]) for p in doc["pairs"] if int(p["references"])}
    dated = {d["house"] for d in doc["dates"] if int(d["references"]) and int(d["precision"]) >= 9}
    for qid, flow in published[1].items():
        assert (qid, flow["from"]["qid"]) in linked and qid in dated
        assert flow["from"]["point"] != flow["to"]["point"]


DAUGHTERS = {p["daughter"] for p in flows.read_json(flows.SOURCE_DIR / source.ROWS_FILE)["pairs"]}


def test_the_reviewed_lists_are_complete_and_none_of_their_houses_ships(published):
    counts, found = published
    dropped = flows.read_reviewed(flows.SOURCE_DIR, DAUGHTERS)
    assert not set(dropped) & set(found)
    # Every entry removes a house: none is stale. (The counts are pinned above.)
    assert len(dropped) == sum(counts["dropped"][r] for r in flows.REVIEW_DROPS)
    # The independent review of 2026-12-25 found these three.
    assert [dropped[q]["drop"] for q in ("Q1636185", "Q1775840", "Q1494181")] == ["womens-house", "womens-house", "unsettled"]


def test_a_womens_house_ships_only_from_the_kept_list(published):
    kept = flows.read_excluded(flows.SOURCE_DIR, DAUGHTERS, flows.WOMENS_HOUSES_FILE, "kept")
    assert set(kept) == {"Q19758177", "Q1776190", "Q334033", "Q56294079"}
    assert set(kept) <= set(published[1])


@pytest.mark.parametrize("excluded, women, kept, message", [
    ([("Q1", "other")], [], [], "Q1 has drop 'other'"),
    ([("Q1", None)], [], [], "Q1 has drop None"),
    ([("Q1", "unsettled")], ["Q1"], [], "Q1 is on two lists"),
    ([], ["Q1"], ["Q1"], "Q1 is on two lists"),
])
def test_the_reviewed_lists_refuse_a_bad_drop_and_a_house_on_two_lists(tmp_path, excluded, women, kept, message):
    def entry(qid, **more):
        return {"qid": qid, "name": "A", "reason": "B", "evidence": "https://example.org/", **more}
    (tmp_path / flows.FOUNDATIONS_EXCLUDED_FILE).write_text(json.dumps({"excluded": [entry(q, drop=d) for q, d in excluded]}), encoding="utf-8")
    (tmp_path / flows.WOMENS_HOUSES_FILE).write_text(
        json.dumps({"excluded": [entry(q) for q in women], "kept": [entry(q) for q in kept]}), encoding="utf-8")
    with pytest.raises(flows.FlowsError, match=message):
        flows.read_reviewed(tmp_path, {"Q1"})


def test_the_build_stops_when_a_foundations_file_differs_from_its_hash(tmp_path):
    snap = tmp_path / "flows"
    shutil.copytree(flows.SOURCE_DIR, snap)
    (snap / source.ROWS_FILE).write_text('{"pairs":[]}\n', encoding="utf-8")
    with pytest.raises(flows.FlowsError, match="does not match its lock entry"):
        flows.publish(tmp_path / "out", snap)
    (snap / source.LOCK_FILE).unlink()
    with pytest.raises(flows.FlowsError, match="python -m pipeline.fetch.foundations"):
        flows.publish(tmp_path / "out", snap)


# --- The refresh -----------------------------------------------------------------------------------

def binding(**kw):
    return {k: {"type": "uri", "value": v} for k, v in kw.items()}


class FakeClient:
    """Stands in for `PoliteClient`: answers each query by what it selects, and records it."""

    def __init__(self, pairs):
        self.answers = {"?daughter": pairs,
                        "?time": [binding(house=f"{sparql.ENTITY}Q1", rank=f"{source.WIKIBASE}NormalRank", time="1132-01-01T00:00:00Z",
                                          precision="9", calendar=f"{sparql.ENTITY}{GREGORIAN}", references="1", imports="1")],
                        "?lat": [binding(house=f"{sparql.ENTITY}Q1", rank=f"{source.WIKIBASE}PreferredRank", lat="54", lon="1")],
                        "?kind": [binding(house=f"{sparql.ENTITY}Q1", kind="class", value=f"{sparql.ENTITY}Q160742")],
                        "?label": [binding(q=f"{sparql.ENTITY}Q1", lang="en", label="Daughter")]}
        self.counts = {"sparql": 0}
        self.queries: list[str] = []

    def get_json(self, url, params, *, kind, **kw):
        assert url == sparql.ENDPOINT
        self.counts[kind] += 1
        self.queries.append(params["query"])
        head = params["query"].split("WHERE")[0]
        data = {"results": {"bindings": next(v for k, v in self.answers.items() if k in head)}}
        return json.dumps(data).encode(), data


def statement(mother=f"{sparql.ENTITY}Q2"):
    return binding(daughter=f"{sparql.ENTITY}Q1", mother=mother, rank=f"{source.WIKIBASE}NormalRank", references="1", imports="0")


def test_the_refresh_writes_short_rows_and_a_lock_the_build_accepts(tmp_path):
    client = FakeClient([statement(), statement("http://www.wikidata.org/.well-known/genid/abc")])
    lock = source.fetch(tmp_path, "2026-12-25", client, log=lambda *_: None)
    doc = json.loads((tmp_path / source.ROWS_FILE).read_text(encoding="utf-8"))
    assert doc["pairs"] == [pair()]  # a mother house of unknown value is left out
    assert doc["dates"] == [date() | {"imports": "1"}]
    assert doc["coordinates"] == [{"house": "Q1", "lat": "54", "lon": "1", "rank": "Preferred"}]
    assert doc["faith"] == [faith("Q1")]
    assert json.loads((tmp_path / source.LABELS_FILE).read_text(encoding="utf-8")) == {"Q1": {"en": "Daughter"}}
    assert len(lock["responses"]) == client.counts["sparql"] == 5
    flows.read_lock(tmp_path, source)


def test_the_refresh_stops_when_the_query_returns_no_pair(tmp_path):
    with pytest.raises(FetchError, match="returned 0 pairs"):
        source.fetch(tmp_path, "2026-12-25", FakeClient([]), log=lambda *_: None)
    assert not (tmp_path / source.ROWS_FILE).exists()


def test_only_houses_of_a_monastery_class_are_asked_for_so_no_person_is_fetched():
    query = source.pairs_query()
    for house in ("daughter", "mother"):
        assert f"FILTER EXISTS {{ ?{house} wdt:P31/wdt:P279* wd:Q44613 }}" in query


def test_the_committed_lock_was_made_by_the_current_queries():
    lock = flows.read_lock(of=source)
    urls = {r["url"] for r in lock["responses"]}
    doc = flows.read_json(flows.SOURCE_DIR / source.ROWS_FILE)
    first = sparql.qid_batches({p[k] for p in doc["pairs"] for k in ("daughter", "mother")})[0]
    from pipeline.fetch.flows import request_url
    assert lock["responses"][0]["url"] == request_url(source.pairs_query())
    assert {request_url(q(first)) for q in (source.dates_query, source.coordinates_query, source.faith_query)} <= urls
