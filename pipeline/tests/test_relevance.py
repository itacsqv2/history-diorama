"""Relevance score and `minZoom`, `pipeline/events/relevance.py` (issue #51, design 3.7, INV-5, AC-11).

Unit tests use synthetic rows with unassigned QIDs (Q900000001 and up) and the committed Natural Earth
fixture; the stage tests run on the committed fixtures. Everything runs offline.
"""

import copy
import json
import re
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest

from pipeline import publish
from pipeline.events import dates, noaa, read, region, relevance, report, stage
from pipeline.fetch import regions, sparql
from pipeline.fetch.sources import FIXTURES

E = sparql.ENTITY
NORMAL, PREFERRED, DEPRECATED = (f"http://wikiba.se/ontology#{r}Rank" for r in ("Normal", "Preferred", "Deprecated"))
PIPELINE = Path(__file__).resolve().parents[1]


def row(prop: str, value: str, rank: str = NORMAL, **extra) -> dict:
    return {"prop": E + prop, "value": E + value, "rank": rank, **extra}


def quantity(prop: str, amount: str, unit: str = "Q199", rank: str = NORMAL) -> dict:
    return {"prop": E + prop, "value": amount, "amount": amount, "unit": E + unit, "rank": rank}


@pytest.fixture(scope="module")
def lookup() -> region.Regions:
    return region.load(FIXTURES)


# Normalisation and score.

@pytest.mark.parametrize("values, expected", [
    ([], []),
    ([5.0], [1.0]),
    ([2.0, 2.0, 2.0], [1.0, 1.0, 1.0]),
    ([3.0, 1.0, 2.0], [1.0, 0.0, 0.5]),
    ([1.0, 1.0, 2.0], [0.25, 0.25, 1.0]),
    ([0.0, 4.0, 4.0, 9.0], [0.0, 0.5, 0.5, 1.0]),
])
def test_percentile_rank_averages_ties_and_gives_one_to_a_flat_group(values, expected):
    assert relevance.percentile_ranks(values) == expected


def test_a_small_group_is_pulled_towards_the_rank_in_the_whole_domain():
    """#360: as if the group held three more events of the rank that the event has among every century."""
    raw = {"low": (("war", 100), 1.0), "high": (("war", 300), 9.0),
           "a": (("war", 1400), 2.0), "b": (("war", 1400), 3.0), "c": (("war", 1400), 4.0), "other": (("art", 100), 7.0)}
    got = relevance.normalise(raw)
    assert got.plain == {"low": 1.0, "high": 1.0, "a": 0.0, "b": 0.5, "c": 1.0, "other": 1.0}
    # Alone in its group, an event takes its rank in the domain: 0 of 4, 4 of 4; alone in the domain, 0.5.
    assert got.pulled == pytest.approx({"low": 0.0, "high": 1.0, "a": (0 * 2 + 3 * 0.25) / 5, "b": 0.5,
                                        "c": (1 * 2 + 3 * 0.75) / 5, "other": 0.5})


def test_a_large_group_keeps_its_ranks():
    """#360: in a group of 500 no rank moves by more than 0.006, and the order stays."""
    raw = {f"e{i:03d}": (("war", 1900), float(i)) for i in range(500)}
    raw |= {f"x{i}": (("war", 1800), 1000.0 + i) for i in range(5000)}  # a domain where all 500 rank low
    ranks = [relevance.normalise(raw).pulled[f"e{i:03d}"] for i in range(500)]
    assert ranks == sorted(ranks) and len(set(ranks)) == 500
    assert max(abs(r - i / 499) for i, r in enumerate(ranks)) <= 0.006


def test_the_score_renormalises_the_weights_over_the_present_signals():
    """INV-5: the weighted mean over the signals present, weights renormalised."""
    assert relevance.score({"language-breadth": 0.7}) == 0.7
    assert relevance.score({"language-breadth": 1.0, "curated-inclusion": 0.0}) == round(0.20 / 0.45, 4)
    assert relevance.score(dict.fromkeys(relevance.WEIGHTS, 0.5)) == 0.5
    assert sum(relevance.WEIGHTS.values()) == pytest.approx(1.0)


@pytest.mark.parametrize("value, zoom", [(1.0, 0), (0.0, 11), (0.5, 6), (0.9545, 1), (0.9546, 0), (0.6, 4)])
def test_min_zoom_is_the_rounded_inverse_of_the_score(value, zoom):
    assert relevance.min_zoom(value) == zoom


def test_the_report_quartiles_use_the_inclusive_method():
    """#51 approved decision 8 (issue comment): `statistics.quantiles(n=4, method="inclusive")`. The
    exclusive method would give q1 0.125 and q3 0.7 on the same scores."""
    assert report.score_spread([0.8, 0.1, 0.4, 0.2]) == {"min": 0.1, "q1": 0.175, "median": 0.3, "q3": 0.5,
                                                         "max": 0.8}
    assert report.score_spread([0.3]) == dict.fromkeys(("min", "q1", "median", "q3", "max"), 0.3)


# Raw signals.

def test_the_non_wikipedia_sites_are_one_named_list():
    assert {"commonswiki", "specieswiki", "metawiki", "wikidatawiki", "mediawikiwiki", "sourceswiki"} <= \
        relevance.NON_WIKIPEDIA_SITES


def test_every_other_fixture_sitelink_ending_in_wiki_is_a_wikipedia_edition():
    """A new Wikimedia project site in the fixtures fails here, so the list stays complete."""
    path = FIXTURES / "wikidata" / "events" / "entities.jsonl.zip"
    with zipfile.ZipFile(path) as z:
        sites = {s for line in z.read(z.namelist()[0]).decode().splitlines()
                 for s in (json.loads(line).get("sitelinks") or {}) if s.endswith("wiki")}
    edition = re.compile(r"([a-z]{2,3}(_[a-z]+)*|simple)wiki")
    assert sites & relevance.NON_WIKIPEDIA_SITES
    assert [s for s in sorted(sites - relevance.NON_WIKIPEDIA_SITES) if not edition.fullmatch(s)] == []


def test_language_breadth_counts_wikipedia_editions_only_with_english_like_any_other():
    entity = {"sitelinks": dict.fromkeys(["enwiki", "itwiki", "simplewiki", "commonswiki", "wikidatawiki",
                                          "enwikivoyage", "itwikiquote"], {})}
    assert relevance.language_breadth(entity) == 3
    assert relevance.language_breadth({"sitelinks": {"enwiki": {}}}) == relevance.language_breadth(
        {"sitelinks": {"swwiki": {}}}) == 1
    assert relevance.language_breadth(None) == 0


def test_curated_inclusion_counts_distinct_allowed_works_and_designations():
    rows = [row("P1343", "Q900000001"), row("P1343", "Q900000001"), row("P1343", "Q900000002"),
            row("P1343", "Q900000003", DEPRECATED), row("P1343", "Q900000004"),  # Q900000004: no row (B6)
            row("P1435", "Q900000001"), row("P17", "Q900000005")]
    humans = dict.fromkeys(["Q900000001", "Q900000002", "Q900000003", "Q900000005"], False)
    assert relevance.curated_inclusion(rows, humans) == 3


def test_a_quantity_takes_the_largest_value_of_the_best_rank():
    stats = relevance.Stats()
    rows = [quantity("P1082", "500"), quantity("P1082", "900"), quantity("P1082", "100", rank=PREFERRED),
            quantity("P1120", "70"), quantity("P1120", "9000", rank=DEPRECATED)]
    assert relevance.quantities(rows, stats) == {"P1082": 100.0, "P1120": 70.0}


def test_area_is_converted_to_square_kilometres_and_an_unknown_unit_is_counted():
    stats = relevance.Stats()
    rows = [quantity("P2046", "250", "Q35852"), quantity("P2046", "1", "Q232291"),
            quantity("P2046", "5e6", "Q25343"), quantity("P2046", "1e9", "Q900000009")]
    assert relevance.quantities(rows, stats) == {"P2046": 5.0}
    assert relevance.quantities([quantity("P2046", "1", "Q232291")], stats) == {"P2046": 2.589988110336}
    assert stats.unknown_area_units == {"Q900000009": 1}


def test_square_kilometres_are_taken_as_they_are():
    stats = relevance.Stats()
    assert relevance.quantities([quantity("P2046", "12.5", "Q712226")], stats) == {"P2046": 12.5}
    rows = [quantity("P2046", "3", "Q712226"), quantity("P2046", "250", "Q35852")]
    assert relevance.quantities(rows, stats) == {"P2046": 3.0}
    assert not stats.unknown_area_units


# The P2046 units the 2026-12-10 snapshot uses outside the table. The snapshot holds no entity record for
# any of them, so none is verified as an area unit; each stays ignored and counted.
UNVERIFIED_UNITS = ("Q81292", "Q21074767", "Q216795", "Q857027", "Q11573", "Q199", "Q185078", "Q1063786",
                    "Q11570", "Q1399890", "Q268847", "Q9933")


def test_the_unverified_snapshot_units_stay_ignored_and_counted():
    stats = relevance.Stats()
    rows = [quantity("P2046", "7", unit) for unit in UNVERIFIED_UNITS]
    assert relevance.quantities(rows, stats) == {}
    assert stats.unknown_area_units == dict.fromkeys(UNVERIFIED_UNITS, 1)


def test_cross_region_reach_counts_target_regions_other_than_its_own(lookup):
    """Amendment of 2026-12-10: a kept item's coordinate, else the P276 coordinate the event came
    through, else Natural Earth WIKIDATAID, else not counted."""
    humans = dict.fromkeys(["Q38", "Q79", "Q148", "Q900000001", "Q900000002", "Q900000003"], False)
    kept = {"Q900000001": (116.4, 39.9)}  # a kept item in Beijing
    milan = (9.19, 45.464)

    def reach(rows, via=None):
        return relevance.reach("Q900000010", "europe", rows, humans, kept, via, milan, lookup)

    assert reach([row("P17", "Q38")]) == 0  # Italy: its own region only, present
    assert reach([row("P710", "Q79"), row("P17", "Q38"), row("P1366", "Q900000001")]) == 2
    assert reach([row("P276", "Q900000002")], via="Q900000002") == 0  # through its own coordinate
    assert reach([row("P710", "Q900000002")], via="Q900000002") is None  # only P276 may use it
    assert reach([row("P276", "Q900000002")], via="Q900000003") is None  # a P276 target that is not `via`
    assert reach([row("P710", "Q900000003"), row("P361", "Q79")]) is None  # unresolved; P361 not read
    assert reach([row("P17", "Q79", DEPRECATED)]) is None
    assert reach([row("P17", "Q900000004")]) is None  # no linked-humans row (B6), even unresolved


# The assignment.

def event(event_id: str, start: float, domain: str = "war", precision: float = 1, point=(9.19, 45.464)) -> dict:
    return {"id": event_id, "interval": {"start": start, "end": start + 1}, "precisionYears": precision,
            "geometry": {"type": "Point", "coordinates": list(point)}, "domain": domain,
            "sources": [{"sourceId": "src:wikidata", "locator": event_id.removeprefix("wd:")}]}


def assign(events: list[dict], entities: dict, links: dict | None = None, lookup_=None,
           humans: dict | None = None) -> relevance.Stats:
    stores = read.Stores(items={}, links=links or {}, humans=humans or {}, entities=entities)
    qids = {relevance.item_qid(e["id"]) for e in events}
    normalized = SimpleNamespace(items={q: SimpleNamespace(coordinate=None) for q in qids})
    return relevance.assign(events, [], stores, normalized, lookup_ or region.load(FIXTURES))


def sitelinks(n: int) -> dict:
    return {"sitelinks": {f"x{i:02d}wiki": {} for i in range(n)}}


def test_a_multi_century_event_is_normalised_in_the_century_of_its_start(lookup):
    """Amendment of 2026-12-10: 1490 to 1510 ranks among the 1400s, not the 1500s."""
    events = [event("wd:Q900000001", 1490), event("wd:Q900000002", 1450), event("wd:Q900000003", 1505)]
    events[0]["interval"]["end"] = 1510
    assign(events, {"Q900000001": sitelinks(5), "Q900000002": sitelinks(9), "Q900000003": sitelinks(1)}, lookup_=lookup)
    breadth = {e["id"]: e["relevance"]["signals"]["language-breadth"] for e in events}
    assert breadth == {"wd:Q900000001": 0.375, "wd:Q900000002": 1.0, "wd:Q900000003": 0.0}  # domain ranks 0.5, 1 and 0


def test_the_record_lists_the_signals_used_and_its_score(lookup):
    """AC-11 (score part), INV-5: every event gets region, score, signals and minZoom; signals without a
    value are left out, never set to 0."""
    events = [event("wd:Q900000001", 1500), event("wd:Q900000002", 1520, precision=10, point=(31.236, 30.044))]
    links = {"Q900000001": [quantity("P1120", "1000")]}
    stats = assign(events, {"Q900000001": sitelinks(3), "Q900000002": sitelinks(1)}, links, lookup)
    first, second = events
    assert first["region"] == "europe" and second["region"] == "west-asia-north-africa"
    assert first["relevance"]["signals"] == {"language-breadth": 1.0, "curated-inclusion": 0.625,
                                             "physical-impact": 0.5, "evidence-quality": 0.8125}
    assert second["relevance"]["signals"] == {"language-breadth": 0.0, "curated-inclusion": 0.625,
                                              "evidence-quality": 0.3125}
    assert second["relevance"]["score"] == round((0.25 * 0.625 + 0.10 * 0.3125) / 0.55, 4)
    assert (first["relevance"]["score"], second["relevance"]["score"]) == (0.6912, 0.3409)
    assert (first["minZoom"], second["minZoom"]) == (3, 7)
    # Before the pull: 1 on every signal, and (0.25 + 0.10 * 0.5) / 0.55.
    assert stats.selection == {"wd:Q900000001": 1.0, "wd:Q900000002": 0.5455}
    assert stats.present == {"language-breadth": 2, "curated-inclusion": 2, "physical-impact": 1, "evidence-quality": 2}


def test_physical_impact_keeps_the_largest_rank_of_its_quantities(lookup):
    """Each quantity is ranked on its own; the event keeps its best rank, not a mean or the worst."""
    events = [event(f"wd:Q90000000{i}", 1500) for i in range(1, 4)]
    links = {"Q900000001": [quantity("P1120", "1000"), quantity("P1082", "10")],
             "Q900000002": [quantity("P1082", "1000")], "Q900000003": [quantity("P1120", "10")]}
    assign(events, {}, links, lookup)
    impact = {e["id"]: e["relevance"]["signals"]["physical-impact"] for e in events}
    # P1120 ranks Q1 1.0 and Q3 0.0; P1082 ranks Q1 0.0 and Q2 1.0.
    assert impact == {"wd:Q900000001": 1.0, "wd:Q900000002": 1.0, "wd:Q900000003": 0.0}


@pytest.mark.parametrize("rivals", [0, 1, 4])
def test_an_earthquake_without_deaths_or_magnitude_is_not_on_the_world_view_for_want_of_rivals(lookup, rivals):
    """#360: alone in its century, or among equals, such an event scored 1.0 and had `minZoom` 0."""
    events = [event(f"noaa-eq:{i}", -300 + i, domain="nature") for i in range(1, rivals + 2)]
    signals = {e["id"]: noaa.Signals(None, None) for e in events}
    relevance.assign(events, [], read.Stores(items={}, links={}, humans={}, entities={}),
                     SimpleNamespace(items={}), lookup, signals)
    for e in events:
        assert set(e["relevance"]["signals"]) == {"evidence-quality"}
        assert e["relevance"]["score"] < 0.8 and e["minZoom"] >= 2


def test_a_famous_event_alone_in_its_century_keeps_its_place(lookup):
    """#360 follow-up: the only medicine event of its century scored 0.5, had `minZoom` 6 and was cut."""
    events = [event("wd:Q900000001", 1346, domain="medicine")]
    events += [event(f"wd:Q9100000{i:02d}", 1900 + i, domain="medicine") for i in range(20)]
    entities = {"Q900000001": sitelinks(90)} | {f"Q9100000{i:02d}": sitelinks(i) for i in range(20)}
    links = {"Q900000001": [quantity("P1120", "50000000")], "Q910000000": [quantity("P1120", "10")]}
    stats = assign(events, entities, links, lookup)
    assert events[0]["minZoom"] <= 3
    assert stats.selection["wd:Q900000001"] == 1.0  # the publish step sees it first of its group


def test_an_earthquake_without_deaths_or_magnitude_is_chosen_late_unless_noaa_calls_it_severe(lookup):
    """#119: alone in its century such an earthquake had selection score 1.0 and took the place of a battle."""
    events = [event("noaa-eq:1", -218, domain="environment"), event("noaa-eq:2", -318, domain="environment"),
              event("noaa-eq:3", -417, domain="environment"), event("wd:Q900000001", -201), event("wd:Q900000002", -202)]
    signals = {"noaa-eq:1": noaa.Signals(None, None), "noaa-eq:2": noaa.Signals(None, None, severe=True),
               "noaa-eq:3": noaa.Signals(None, 7.0)}
    stores = read.Stores(items={}, links={}, humans={}, entities={"Q900000001": sitelinks(60), "Q900000002": sitelinks(2)})
    items = {q: SimpleNamespace(coordinate=None) for q in ("Q900000001", "Q900000002")}
    stats = relevance.assign(events, [], stores, SimpleNamespace(items=items), lookup, signals)
    assert stats.selection["noaa-eq:1"] == 0.0
    assert stats.selection["noaa-eq:2"] == events[1]["relevance"]["score"] < 0.8
    assert stats.selection["noaa-eq:3"] == stats.selection["wd:Q900000001"] == 1.0


@pytest.mark.parametrize("row, severe", [
    ({}, False), ({"deathsAmountOrder": 2, "damageAmountOrder": 2, "intensity": 8}, False),
    ({"deathsAmountOrder": 3}, True), ({"damageAmountOrder": 4}, True), ({"intensity": 9}, True), ({"intensity": None}, False),
])
def test_noaas_own_classes_say_which_earthquake_is_severe(row, severe):
    assert noaa.is_severe(row) is severe and noaa.signals(row).severe is severe


def test_signals_are_rounded_before_the_score(lookup):
    """Seven events give ranks in sixths. The first ranks 0 on language breadth and 4/6 on curated inclusion.
    Its selection score is 0.4849 from the rounded signals and 0.4848 from the exact ranks."""
    events = [event(f"wd:Q90000000{i}", 1500) for i in range(7)]
    curated = [4, 0, 1, 2, 3, 5, 6]
    works = [f"Q9000001{j:02d}" for j in range(6)]
    links = {f"Q90000000{i}": [row("P1343", w) for w in works[:n]] for i, n in enumerate(curated)}
    entities = {f"Q90000000{i}": sitelinks(i) for i in range(7)}
    stats = assign(events, entities, links, lookup, humans=dict.fromkeys(works, False))
    first = events[0]["relevance"]
    assert first["signals"] == {"language-breadth": 0.0, "curated-inclusion": 0.6667, "evidence-quality": 0.8333}
    assert stats.selection["wd:Q900000000"] == 0.4849
    assert round((0.25 * 4 / 6 + 0.10) / 0.55, 4) == 0.4848
    for e in events:
        r = e["relevance"]
        assert all(round(v, 4) == v for v in r["signals"].values()) and r["score"] == relevance.score(r["signals"])


def test_no_signal_reads_page_views(lookup):
    """INV-5: page-view data added to every input changes nothing, and no pipeline module names a
    page-view source (the Wikimedia `metrics/pageviews` API)."""
    events = [event(f"wd:Q90000000{i}", 1500 + i) for i in range(1, 4)]
    entities = {f"Q90000000{i}": {**sitelinks(i), "pageviews": 10 ** (6 - i)} for i in range(1, 4)}
    links = {f"Q90000000{i}": [{"prop": E + "pageviews", "value": str(10 ** i), "rank": NORMAL}] for i in range(1, 4)}
    with_views = copy.deepcopy(events)
    assign(events, {q: {"sitelinks": e["sitelinks"]} for q, e in entities.items()}, {}, lookup)
    assign(with_views, entities, links, lookup)
    assert with_views == events
    for path in PIPELINE.rglob("*.py"):
        if path.parent.name != "tests":
            assert not re.search(r"page_?views|metrics/per-article", path.read_text(encoding="utf-8"), re.I), path


# The stage on the fixtures.

@pytest.fixture(scope="module")
def fixture_stage_run(tmp_path_factory) -> tuple[Path, dict]:
    out = tmp_path_factory.mktemp("stage") / "wikidata"
    rep, _ = stage.run(FIXTURES, out)
    return out, rep


@pytest.fixture(scope="module")
def fixture_stage(fixture_stage_run) -> tuple[list[dict], dict]:
    out, rep = fixture_stage_run
    return json.loads((out / "events.json").read_text(encoding="utf-8"))["records"], rep


@pytest.fixture(scope="module")
def fixture_published(fixture_stage_run, fixture_stage, tmp_path_factory) -> tuple[list[dict], dict]:
    """`(shipped events, publish report)`: the publish step on the fixture stage, with the real caps. The
    table per region and century is in the publish report (#146)."""
    events, _ = fixture_stage
    rep = publish.run(fixture_stage_run[0], tmp_path_factory.mktemp("published"))
    shipped, _ = publish.select.split_early(events)
    assert rep["kept"] == len(shipped) and rep["dropped"] == 0  # nothing dropped by the cap on the fixtures
    return shipped, rep


def test_every_fixture_event_has_a_region_a_score_and_a_min_zoom(fixture_stage):
    events, _ = fixture_stage
    for e in events:
        assert e["region"] in regions.REGIONS, e["id"]
        r = e["relevance"]
        assert r["signals"] and set(r["signals"]) <= set(relevance.WEIGHTS)
        # A NOAA-only event has neither sitelinks nor curated inclusion (#52, lead's decision of 2026-12-11).
        always = {"evidence-quality"} | ({"language-breadth", "curated-inclusion"} if e["id"].startswith("wd:") else set())
        assert always <= set(r["signals"])
        assert r["score"] == relevance.score(r["signals"]) and e["minZoom"] == relevance.min_zoom(r["score"])
    byid = {e["id"]: e for e in events}
    assert byid["wd:Q128910"]["region"] == "europe"  # The Last Supper, Milan
    assert byid["wd:Q4549898"]["region"] == "east-asia"  # the Meio earthquake, Japan


def test_the_report_per_region_and_century(fixture_stage, fixture_published):
    """Issue #51: per macro-region and century, counts, score quartiles and the Italian-title share of the
    shipped events (#146); and the per-region shares."""
    events, rep = fixture_stage
    assert list(rep["regions"]) == list(regions.REGIONS)
    assert sum(v["events"] for v in rep["regions"].values()) == len(events)
    assert "byRegionCentury" not in rep["relevance"]
    shipped, pub = fixture_published
    groups = pub["byRegionCentury"]
    assert sum(g["events"] for g in groups) == len(shipped)
    for g in groups:
        s = g["score"]
        assert s["min"] <= s["q1"] <= s["median"] <= s["q3"] <= s["max"]
        assert 0 <= g["withIt"] <= g["events"]
    present = rep["relevance"]["signalsPresent"]
    wikidata = [e for e in events if e["id"].startswith("wd:")]
    assert present["evidence-quality"] == len(events)
    # NOAA-only events have no sitelinks and no curated inclusion (#52)
    assert present["language-breadth"] == present["curated-inclusion"] == len(wikidata) < len(events)
    assert any(line.startswith("  regions: europe") for line in report.summary_lines(rep))
    lines = publish.report.summary_lines(pub)
    assert sum(line.startswith("    ") for line in lines) == len(groups)


@pytest.mark.parametrize("region_, century_, events_, with_it, italian_share, without_it", [
    ("southeast-asia", 1600, 5, 3, 0.6, ["noaa-eq:816", "wd:Q103872#P571"]),  # NOAA titles are English only
    ("southeast-asia", 1900, 4, 3, 0.75, ["wd:Q875070#P571"]),
    ("northern-america", 1100, 1, 0, 0.0, ["wd:Q4187393"]),
])
def test_the_fixture_report_gives_the_exact_italian_share_per_region_and_century(
        fixture_published, region_, century_, events_, with_it, italian_share, without_it):
    events, rep = fixture_published
    (group,) = [g for g in rep["byRegionCentury"]
                if (g["region"], g["century"]) == (region_, century_)]
    assert (group["events"], group["withIt"], group["italianShare"]) == (events_, with_it, italian_share)
    members = [e for e in events if (e["region"], relevance.century(e)) == (region_, century_)]
    assert sorted(e["id"] for e in members if "it" not in e["title"]) == without_it
