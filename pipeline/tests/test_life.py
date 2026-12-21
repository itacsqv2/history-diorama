"""First appearances and extinction events (issue #247, part a).

The rules are tested on small inputs written here. The build tests run the real stage on the committed fixtures
(`fixtures/raw/pbdb/taxa.csv` holds the whole real taxon list of 2026-12-21; the oldest occurrences and the plate models are
cut to the fixture polygons, like the fossil fixtures).
"""

import json
import shutil
from pathlib import Path

import pytest

from pipeline import life, pbdb
from pipeline.fetch import life as source
from pipeline.fetch.sources import FIXTURES
from pipeline.publish import budget
from pipeline.schema import validate_file

STAGES = [  # oldest first, as `pbdb.read_stages` returns them
    {"id": "gts:age:b", "name": "B", "bAge": 100.0, "tAge": 50.0},
    {"id": "gts:age:c", "name": "C", "bAge": 50.0, "tAge": 0.0},
]
PERIODS = [
    {"id": "gts:period:edi", "name": "Edi", "bAge": 200.0, "tAge": 150.0},
    {"id": "gts:period:cry", "name": "Cry", "bAge": 300.0, "tAge": 200.0},
]
PERIODS.sort(key=lambda s: -s["bAge"])


# --- The stage rule ----------------------------------------------------------------------------------

def stage_id(top, bottom):
    found = life.stage_of(top, bottom, STAGES, PERIODS)
    return found and found["id"]


def test_a_range_goes_to_the_stage_that_holds_most_of_it_and_a_tie_to_the_older_stage():
    assert stage_id(90, 80) == "gts:age:b"
    assert stage_id(70, 30) == "gts:age:b"  # 20 Myr in each stage: the older one
    assert stage_id(75, 25) == "gts:age:b"  # 25 and 25: the older one
    assert stage_id(60, 20) == "gts:age:c"  # 10 and 20: the younger holds more
    assert stage_id(60, 10) == "gts:age:c"


def test_a_range_mostly_before_the_phanerozoic_goes_to_the_precambrian_period_that_holds_most_of_it():
    assert stage_id(180, 160) == "gts:period:edi"
    assert stage_id(250, 210) == "gts:period:cry"
    assert stage_id(120, 60) == "gts:age:b"  # 40 Myr in the stage, 20 before it


def test_a_range_older_than_every_period_has_no_stage():
    assert stage_id(900, 800) is None
    assert life.stage_of(180, 160, STAGES, []) is None


# --- The events --------------------------------------------------------------------------------------

SCALE = [
    {"id": "gts:period:triassic", "rank": "period", "ageMa": 251.9},
    {"id": "gts:age:induan", "rank": "age", "ageMa": 251.9},
    {"id": "gts:epoch:lopingian", "rank": "epoch", "ageMa": 259.51},
    {"id": "gts:period:cretaceous", "rank": "period", "ageMa": 145.0},
]


def test_a_date_within_the_tolerance_takes_the_boundary_and_one_just_outside_takes_none():
    assert life.TOLERANCE_MA == 0.8
    assert life.match_boundary(251.9 + 0.79, SCALE)["ageMa"] == 251.9
    assert life.match_boundary(251.9 - 0.79, SCALE)["ageMa"] == 251.9
    assert life.match_boundary(251.9 + 0.81, SCALE) is None
    assert life.match_boundary(251.9 - 0.81, SCALE) is None


def test_the_nearest_boundary_wins_and_a_tie_goes_to_the_coarser_rank():
    assert life.match_boundary(259.0, SCALE)["id"] == "gts:epoch:lopingian"  # 0.51 from it, 7.1 from the Triassic
    assert life.match_boundary(251.9, SCALE)["id"] == "gts:period:triassic"  # the period and the age are both exact
    assert life.match_boundary(255.7, [{"id": "gts:age:x", "rank": "age", "ageMa": 255.0},
                                       {"id": "gts:period:y", "rank": "period", "ageMa": 256.4}])["id"] == "gts:period:y"


def event(qid, year, label="An extinction"):
    return {"qid": qid, "en": label, "it": None, "year": year, "article": None}


def test_events_younger_than_a_million_years_or_far_from_a_boundary_are_dropped_and_counted():
    kept, dropped, counts = life.match_events(
        [event("Q1", -251_900_000), event("Q2", -9_750), event("Q3", -200_000_000), event("Q4", -145_500_000)], SCALE)
    assert [(e["qid"], e["boundaryId"], e["ageMa"]) for e in kept] == [("Q1", "gts:period:triassic", 251.9), ("Q4", "gts:period:cretaceous", 145.0)]
    assert [(d["qid"], d["reason"]) for d in dropped] == [("Q2", "too recent"), ("Q3", "no boundary")]
    assert counts == {"too recent": 1, "no boundary": 1, "shipped": 2}
    assert kept[1]["dateMa"] == 145.5  # the Wikidata date stays in memory for the report, not in the file


def rows(*bindings) -> dict:
    return {"results": {"bindings": list(bindings)}}


def b(qid, label=None, date=None, it=None, article=None, start=None):
    out = {"item": {"value": f"http://www.wikidata.org/entity/{qid}"}, "itemLabel": {"value": label or qid}}
    if date:
        out["date"] = {"value": date}
    if start:
        out["start"] = {"value": start}
    if it:
        out["itemLabel_it"] = {"value": it}
    if article:
        out["article"] = {"value": article}
    return out


def raw_with(tmp_path: Path, body: dict) -> Path:
    (tmp_path / "wikidata").mkdir(parents=True, exist_ok=True)
    (tmp_path / source.EXTINCTIONS_FILE).write_text(json.dumps(body), encoding="utf-8")
    return tmp_path


def test_one_event_per_item_with_its_labels_and_english_article(tmp_path):
    raw = raw_with(tmp_path, rows(
        b("Q2", "B event", "-100000000-01-01T00:00:00Z", "Evento B", "https://en.wikipedia.org/wiki/B_event"),
        b("Q1", "A event", "-90000000-01-01T00:00:00Z", None, None),
        b("Q2", "B event", "-100000000-01-01T00:00:00Z", None, "https://en.wikipedia.org/wiki/B_event")))
    events, counts = life.read_extinctions(raw)
    assert events == [{"qid": "Q1", "en": "A event", "it": None, "year": -90_000_000, "article": None},
                      {"qid": "Q2", "en": "B event", "it": "Evento B", "year": -100_000_000, "article": "https://en.wikipedia.org/wiki/B_event"}]
    assert counts == {"events": 2, "no label": 0, "no date": 0, "two dates": 0}


def test_an_item_with_no_label_no_date_or_two_dates_is_dropped_and_counted(tmp_path):
    raw = raw_with(tmp_path, rows(
        b("Q1"), b("Q2", "No date"), b("Q3", "Holocene", start="-10000-01-01T00:00:00Z"),
        b("Q4", "Two", "-100000000-01-01T00:00:00Z"), b("Q4", "Two", "-101000000-01-01T00:00:00Z"),
        b("Q5", "Fine", "-100000000-01-01T00:00:00Z", article="https://de.wikipedia.org/wiki/X")))
    events, counts = life.read_extinctions(raw)
    assert [e["qid"] for e in events] == ["Q5"] and events[0]["article"] is None  # only the English article is linked
    assert counts == {"events": 5, "no label": 1, "no date": 2, "two dates": 1}


def test_a_row_that_is_not_an_item_or_has_no_year_stops_the_build(tmp_path):
    with pytest.raises(life.LifeError, match="not a Wikidata item"):
        life.read_extinctions(raw_with(tmp_path, rows({"item": {"value": "http://example.org/x"}})))
    with pytest.raises(life.LifeError, match="has no year"):
        life.read_extinctions(raw_with(tmp_path, rows(b("Q1", "X", "soon"))))


# --- The files ---------------------------------------------------------------------------------------

def write_table(raw: Path, rel: str, header: str, *lines: str) -> None:
    (raw / rel).parent.mkdir(parents=True, exist_ok=True)
    (raw / rel).write_text("\n".join([header, *lines]) + "\n", encoding="utf-8")


TAXA_HEAD = ",".join(source.TAXA_COLUMNS)
OLD_HEAD = ",".join(source.OLDEST_COLUMNS)


def test_the_taxa_are_read_with_their_ranges_and_a_blank_age_is_none(tmp_path):
    write_table(tmp_path, source.TAXA_FILE, TAXA_HEAD, "3,Actinopoda,phylum,,,,,Eukaryota", "754,Rhizopodea,phylum,extant,459.7,449.9,Darriwilian,Eukaryota",
                "9,Trilobita,class,extinct,521,251.9,Fortunian,Arthropoda")
    taxa = life.read_taxa(tmp_path)
    assert [(t["id"], t["name"], t["extant"], t["max"], t["min"]) for t in taxa] == [
        ("txn:3", "Actinopoda", None, None, None), ("txn:754", "Rhizopodea", True, 459.7, 449.9),
        ("txn:9", "Trilobita", False, 521.0, 251.9)]


@pytest.mark.parametrize("line, message", [
    ("0,A,phylum,,1,1,x,P", "not a new taxon number"),
    ("1,A,order,,1,1,x,P", "is not accepted"),
    ("1,A,phylum,fossil,1,1,x,P", "none of blank, 'extant' and 'extinct'"),
    ("1,A,phylum,,old,1,x,P", "is not a number"),
    ("1,A,phylum,,1,5,x,P", "runs backwards"),
    ("1,A,phylum,,5,-1,x,P", "runs backwards or below 0"),
])
def test_a_taxon_row_that_breaks_a_rule_stops_the_build(tmp_path, line, message):
    write_table(tmp_path, source.TAXA_FILE, TAXA_HEAD, line)
    with pytest.raises(life.LifeError, match=message):
        life.read_taxa(tmp_path)


def test_two_taxa_with_the_same_name_read_name_and_parent_and_one_name_stays_bare():
    rows = [{"id": "txn:1", "name": "Thelodonti", "rank": "class"}, {"id": "txn:2", "name": "Thelodonti", "rank": "class"}, {"id": "txn:3", "name": "Rhizopodea", "rank": "class"}]
    life.label_homonyms(rows, {"txn:1": "Agnatha", "txn:2": "Vertebrata", "txn:3": "Eukaryota"})
    assert [r["name"] for r in rows] == ["Thelodonti (Agnatha)", "Thelodonti (Vertebrata)", "Rhizopodea"]
    # The same name under the same parent takes the rank too.
    same = [{"id": "txn:1", "name": "Spirotrichea", "rank": "phylum"}, {"id": "txn:2", "name": "Spirotrichea", "rank": "class"}]
    life.label_homonyms(same, {"txn:1": "Intramacronucleata", "txn:2": "Intramacronucleata"})
    assert [r["name"] for r in same] == ["Spirotrichea (Intramacronucleata, phylum)", "Spirotrichea (Intramacronucleata, class)"]
    # Same name, parent and rank: the taxon number.
    three = [{"id": "txn:722", "name": "S", "rank": "class"}, {"id": "txn:518968", "name": "S", "rank": "class"}]
    life.label_homonyms(three, {"txn:722": "I", "txn:518968": "I"})
    assert [r["name"] for r in three] == ["S (I, class, #722)", "S (I, class, #518968)"]
    # A parent PBDB does not give leaves the name as it is, and the build then stops on the twin.
    twins = [{"id": "txn:1", "name": "A"}, {"id": "txn:2", "name": "A"}]
    life.label_homonyms(twins, {"txn:1": "P"})
    assert [r["name"] for r in twins] == ["A (P)", "A"]


def test_the_taxon_parent_is_read_and_a_name_that_two_rows_share_stops_the_build(tmp_path):
    write_table(tmp_path, source.TAXA_FILE, TAXA_HEAD, "3,Actinopoda,phylum,,,,,Eukaryota")
    assert life.read_taxa(tmp_path)[0]["parent"] == "Eukaryota"
    doc = {k: [] for k in life.DOCUMENT_KEYS}
    doc["appearances"] = [{"id": "txn:1", "name": "A", "firstMaxMa": 5, "firstMinMa": 1}, {"id": "txn:2", "name": "A", "firstMaxMa": 5, "firstMinMa": 1}]
    with pytest.raises(life.LifeError, match="two taxa read the same"):
        life.check_document(doc)


def test_the_retrieved_date_is_the_first_access_time_of_the_first_appearance_fetch(tmp_path):
    info = {"dataLicense": source.LICENCE, "licenseUrl": source.LICENCE_URL,
            "accessTimes": {"phylum": "Tue 2026-12-22 00:10:03 GMT", "class": "Tue 2026-12-22 00:10:05 GMT",
                            "occurrencesFirst": "Tue 2026-12-22 00:10:07 GMT", "occurrencesLast": "Wed 2026-12-23 00:02:11 GMT"}}
    (tmp_path / "pbdb").mkdir()
    (tmp_path / source.INFO_FILE).write_text(json.dumps(info), encoding="utf-8")
    assert life.retrieved_date(tmp_path) == "2026-12-22"  # not the date of pbdb/datainfo.json
    (tmp_path / source.INFO_FILE).write_text(json.dumps({**info, "accessTimes": {"phylum": "soon"}}), encoding="utf-8")
    with pytest.raises(life.LifeError, match="hold no date"):
        life.retrieved_date(tmp_path)


def test_a_taxon_listed_twice_or_a_wrong_header_stops_the_build(tmp_path):
    write_table(tmp_path, source.TAXA_FILE, TAXA_HEAD, "1,A,phylum,,5,1,x,P", "1,B,phylum,,5,1,x,P")
    with pytest.raises(life.LifeError, match="not a new taxon number"):
        life.read_taxa(tmp_path)
    write_table(tmp_path, source.TAXA_FILE, "orig_no,name", "1,A")
    with pytest.raises(life.LifeError, match="header is not"):
        life.read_taxa(tmp_path)


def test_the_oldest_occurrences_are_read_and_a_bad_row_stops_the_build(tmp_path):
    write_table(tmp_path, source.OLDEST_FILE, OLD_HEAD, "3,254,-75.456108,43.212776,538.8,486.85")
    assert life.read_oldest(tmp_path) == {"3": {"collection": "254", "lng": -75.456108, "lat": 43.212776, "max": 538.8, "min": 486.85}}
    for line in ("3,254,181,43,538.8,486.85", "3,254,10,43,10,20", "3,x,10,43,20,10", "3,254,north,43,20,10"):
        write_table(tmp_path, source.OLDEST_FILE, OLD_HEAD, line)
        with pytest.raises(life.LifeError):
            life.read_oldest(tmp_path)
    write_table(tmp_path, source.OLDEST_FILE, OLD_HEAD, "3,254,10,43,20,10", "3,255,10,43,20,10")
    with pytest.raises(life.LifeError, match="two rows for the taxon 3"):
        life.read_oldest(tmp_path)


def test_the_licence_of_the_datainfo_file_is_checked_again_at_build_time(tmp_path):
    info = {"dataLicense": source.LICENCE, "licenseUrl": source.LICENCE_URL}
    (tmp_path / "pbdb").mkdir()
    path = tmp_path / source.INFO_FILE
    path.write_text(json.dumps(info), encoding="utf-8")
    assert life.read_info(tmp_path)["dataLicense"] == source.LICENCE
    path.write_text(json.dumps({**info, "dataLicense": "Creative Commons BY"}), encoding="utf-8")
    with pytest.raises(life.LifeError, match="expected 'Creative Commons CC0'"):
        life.read_info(tmp_path)
    path.unlink()
    with pytest.raises(life.LifeError, match="is missing"):
        life.read_info(tmp_path)


def test_a_snapshot_cut_before_the_files_existed_builds_without_the_file(tmp_path):
    assert not life.present(tmp_path)
    assert life.publish(tmp_path, tmp_path / "out") is None
    assert not (tmp_path / "out").exists()
    assert "not written" in life.report_line(None)


# --- The size cap ------------------------------------------------------------------------------------

def test_the_life_files_may_not_pass_the_cap(tmp_path):
    (tmp_path / "life").mkdir()
    (tmp_path / life.OUTPUT).write_bytes(b"x" * budget.LIFE_CAP)
    budget.check(tmp_path)
    (tmp_path / life.OUTPUT).write_bytes(b"x" * (budget.LIFE_CAP + 1))
    with pytest.raises(budget.BudgetError, match=r"life/ is 150,001 B, over its 150,000 B cap"):
        budget.check(tmp_path)
    assert budget.LIFE_CAP == 150_000  # the real data measures 94,729 B


# --- The build on the fixtures -----------------------------------------------------------------------

@pytest.fixture(scope="module")
def built(tmp_path_factory):
    out = tmp_path_factory.mktemp("life-out")
    report = life.publish(FIXTURES, out)
    return out, report


def doc_of(out: Path) -> dict:
    return json.loads((out / life.OUTPUT).read_text(encoding="utf-8"))


def test_the_fixture_build_counts_every_taxon_and_event_it_leaves_out(built):
    _, report = built
    assert {k: v for k, v in report.items() if k not in ("dropped", "bytes")} == {
        "taxa": 628, "no age": 266, "no stage": 4, "no occurrence": 344, "no slice": 8, "placed": 6, "appearances": 358,
        "slices": 6, "events": 29, "no label": 0, "no date": 8, "two dates": 0, "too recent": 1, "no boundary": 7, "shipped": 13}
    # Every taxon is accounted for once: left out for its age or stage, or published.
    assert report["no age"] + report["no stage"] + report["appearances"] == report["taxa"]
    assert report["no occurrence"] + report["no slice"] + report["placed"] == report["appearances"]
    # Every event is accounted for once.
    assert report["no label"] + report["no date"] + report["two dates"] + report["too recent"] + report["no boundary"] + report["shipped"] == report["events"]


def test_the_events_that_take_an_ics_boundary_and_those_that_do_not_are_listed(built):
    """The pairs behind the 0.8 Ma tolerance (owner decision, #247): each Wikidata date, the boundary it took and how far
    away it was; and every event left out with the reason. A change of the tolerance, the table or the Wikidata answer
    changes this list, and the diff is the review."""
    out, report = built
    events = {e["qid"]: e for e in life.read_extinctions(FIXTURES)[0]}
    shipped = [(e["id"].removeprefix("wd:"), -events[e["id"].removeprefix("wd:")]["year"] / 1e6, e["boundaryId"], e["ageMa"])
               for e in doc_of(out)["extinctions"]]
    assert shipped == [
        ("Q1065985", 443.8, "gts:period:silurian", 443.1),            # Ordovician-Silurian, 0.7 Ma off
        ("Q6069422", 433.4, "gts:epoch:wenlock", 432.9),              # Ireviken
        ("Q6933856", 427.0, "gts:epoch:ludlow", 426.7),               # Mulde
        ("Q678023", 372.2, "gts:age:famennian", 372.15),              # Late Devonian
        ("Q5647935", 358.9, "gts:period:carboniferous", 358.86),      # Hangenberg
        ("Q5038049", 307.0, "gts:age:kasimovian", 307.0),             # Carboniferous rainforest collapse
        ("Q21014121", 259.1, "gts:epoch:lopingian", 259.51),          # mid-Permian
        ("Q141118", 251.9, "gts:era:mesozoic", 251.902),              # Permian-Triassic: era, period and age tie, the coarsest wins
        ("Q835034", 201.3, "gts:period:jurassic", 201.4),             # Triassic-Jurassic
        ("Q5058878", 93.9, "gts:age:turonian", 93.9),                 # Cenomanian-Turonian
        ("Q55811", 66.0, "gts:era:cenozoic", 66.0),                   # Cretaceous-Paleogene
        ("Q1542955", 33.9, "gts:epoch:oligocene", 33.9),              # Eocene-Oligocene
        ("Q6841504", 14.0, "gts:age:serravallian", 13.82),            # Middle Miocene
    ]
    assert all(abs(date - age) <= life.TOLERANCE_MA for _, date, _, age in shipped)
    assert [(d["qid"], round(d["ageMa"], 1), d["reason"]) for d in report["dropped"]] == [
        ("Q378170", 182.7, "no boundary"),   # Toarcian turnover: 1.5 Ma from the Toarcian
        ("Q774248", 116.0, "no boundary"),   # Aptian: 2.8 Ma
        ("Q1050953", 485.4, "no boundary"),  # Cambrian-Ordovician: 1.45 Ma
        ("Q1759232", 0.0, "too recent"),     # Quaternary extinction, 9750 years ago
        ("Q3215912", 273.0, "no boundary"),  # Olson's extinction: 1.4 Ma
        ("Q5375752", 517.0, "no boundary"),  # End-Botomian
        ("Q5375753", 541.0, "no boundary"),  # End-Ediacaran
        ("Q6497665", 424.0, "no boundary"),  # Lau event
    ]


def test_the_file_is_valid_sorted_and_names_only_stages_and_boundaries_of_the_scale(built):
    out, _ = built
    doc = doc_of(out)
    assert validate_file("FirstAppearances", doc) == []
    from pipeline import geologic
    scale = {i["id"] for i in geologic.build(geologic.RAW)["intervals"]}  # `life.publish` writes only its own file
    assert {a["stageId"] for a in doc["appearances"]} <= scale
    assert {e["boundaryId"] for e in doc["extinctions"]} <= scale
    ages = [a["firstMaxMa"] for a in doc["appearances"]]
    assert ages == sorted(ages, reverse=True)
    assert all(a["rank"] in ("phylum", "class") for a in doc["appearances"])
    assert doc["sourceId"] == "src:pbdb" and doc["eventSourceId"] == "src:wikidata" and doc["licence"] == "CC0-1.0"


def test_a_name_two_taxa_share_keeps_each_taxon_its_own_collection_and_label(built):
    """Bdelloidea (txn:374055, a rotifer class) once took a mite's collection from Campanian amber, and the phylum
    Rhizopodea (txn:754) took the collection of its class (txn:755): the files are asked for by taxon number."""
    out, _ = built
    oldest = life.read_oldest(FIXTURES)
    assert oldest["374055"]["collection"] == "124475" and oldest["374055"]["max"] == 20.45  # Burdigalian to Langhian
    assert oldest["754"]["collection"] != oldest["755"]["collection"]
    names = {a["id"]: a["name"] for a in doc_of(out)["appearances"]}
    assert names["txn:754"] == "Rhizopodea (Eukaryota)" and names["txn:755"] == "Rhizopodea (Protozoa)"
    assert names["txn:374055"] == "Bdelloidea"  # one published taxon of that name: no suffix
    assert len(set(names.values())) == len(names)


def test_a_stage_published_under_another_rank_keeps_the_id_the_scale_has():
    scale = {"gts:epoch:pridoli": {"id": "gts:epoch:pridoli", "name": "Pridoli", "bAge": 423.0, "tAge": 419.2},
             "gts:age:wenlock-x": {"id": "gts:age:wenlock-x", "name": "Wenlock-x", "bAge": 400.0, "tAge": 300.0}}
    assert life.scale_id({"id": "gts:age:pridoli", "name": "Pridoli", "bAge": 423.0, "tAge": 419.2}, scale) == "gts:epoch:pridoli"
    assert life.scale_id({"id": "gts:age:wenlock-x", "name": "Wenlock-x", "bAge": 400.0, "tAge": 300.0}, scale) == "gts:age:wenlock-x"
    with pytest.raises(life.LifeError, match="matches 0 intervals"):
        life.scale_id({"id": "gts:age:nowhere", "name": "Nowhere", "bAge": 1.0, "tAge": 0.5}, scale)


def test_a_precambrian_taxon_goes_to_its_period_and_a_phanerozoic_one_to_its_stage(built):
    doc = doc_of(built[0])
    by_name = {a["name"]: a for a in doc["appearances"]}
    assert by_name["Chlorophycophyta"]["stageId"] == "gts:period:orosirian"  # 2050 to 1800 Ma
    assert by_name["Filicophyta"]["stageId"] == "gts:age:tithonian"
    assert not any("place" in a for a in doc["appearances"] if a["stageId"].startswith("gts:period:"))  # no slice that old


def test_a_place_is_the_oldest_occurrence_moved_to_each_slice_the_stage_meets(built):
    doc = doc_of(built[0])
    placed = [a for a in doc["appearances"] if "place" in a]
    assert len(placed) == 6
    for a in placed:
        slices = a["place"]["slices"]
        assert [s[0] for s in slices] == sorted({s[0] for s in slices})
        assert all(-180 <= s[1] <= 180 and -90 <= s[2] <= 90 for s in slices)
        assert a["place"]["rangeMa"][0] >= a["place"]["rangeMa"][1]
    assert {a["name"]: [s[0] for s in a["place"]["slices"]] for a in placed}["Filicophyta"] == [260]
    assert doc["models"].keys() == {"muller2019", "merdith2021"}


def test_a_taxon_whose_point_lies_in_no_static_polygon_has_no_place_and_is_counted(built):
    out, report = built
    doc = doc_of(out)
    assert report["no slice"] == 8
    assert sum(1 for a in doc["appearances"] if "place" in a) == report["placed"] == 6


def test_two_builds_write_the_same_bytes(tmp_path):
    life.publish(FIXTURES, tmp_path / "a")
    life.publish(FIXTURES, tmp_path / "b")
    assert (tmp_path / "a" / life.OUTPUT).read_bytes() == (tmp_path / "b" / life.OUTPUT).read_bytes()


def test_the_fixture_file_is_well_under_the_cap(built):
    out, report = built
    assert report["bytes"] == (out / life.OUTPUT).stat().st_size < budget.LIFE_CAP


def test_a_licence_other_than_cc0_in_the_snapshot_stops_the_build(tmp_path):
    raw = tmp_path / "raw"
    shutil.copytree(FIXTURES, raw)
    info = json.loads((raw / source.INFO_FILE).read_text(encoding="utf-8"))
    (raw / source.INFO_FILE).write_text(json.dumps({**info, "dataLicense": "Creative Commons BY"}), encoding="utf-8")
    with pytest.raises(life.LifeError, match="expected 'Creative Commons CC0'"):
        life.publish(raw, tmp_path / "out")
    assert not (tmp_path / "out").exists()
