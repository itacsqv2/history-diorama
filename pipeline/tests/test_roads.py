"""The roads file (issue #270 PR 3): the dating rule, the certainty words, the snapshot lock, the cap.

The rules are tested on small synthetic sections. The last tests read the committed snapshot `data/roads/` and pin the counts
the PR states; refreshing the snapshot (`python -m pipeline.fetch.roads`) means updating those numbers.
"""

import json
import shutil
from pathlib import Path

import pytest

from pipeline import canonical, roads
from pipeline.fetch import roads as source
from pipeline.publish import budget
from pipeline.schema import validate_file

NO = roads.NO_DATE
LINE = [[[12.5, 41.9], [12.6, 42.0]]]


# --- Dating ---------------------------------------------------------------------------------------

def test_a_road_with_no_date_carries_the_whole_span_and_says_so():
    assert roads.dates(NO, NO) == (-299, 301, "span")


def test_a_start_date_runs_to_the_end_of_the_span():
    assert roads.dates(50, NO) == (50, 301, "start")
    assert roads.dates(-200, NO) == (-199, 301, "start")  # 200 BCE is the astronomical year -199


def test_a_start_after_the_span_is_drawn_for_that_year_only_because_the_source_gives_no_end():
    assert roads.dates(406, NO) == (406, 407, "start")
    assert roads.dates(700, NO) == (700, 701, "start")


def test_an_end_date_starts_at_the_beginning_of_the_span_and_draws_the_end_year():
    assert roads.dates(NO, -250) == (-299, -248, "end")
    assert roads.dates(NO, 250) == (-299, 251, "end")


def test_a_start_and_an_end_in_the_same_year_are_drawn_for_that_year():
    assert roads.dates(250, 250) == (250, 251, "both")
    assert roads.dates(-250, 100) == (-249, 101, "both")


def test_an_end_before_the_start_is_an_error_and_not_a_one_year_road():
    with pytest.raises(roads.RoadsError, match="ends in 100, before it starts in 300"):
        roads.dates(300, 100)
    with pytest.raises(roads.RoadsError, match="road section 9"):
        roads.row([9, "A-B", "main", "certain", 300, 100, None, LINE])
    with pytest.raises(roads.RoadsError, match="before it starts"):
        roads.dates(-100, -300)  # 100 BCE to 300 BCE


def test_a_start_before_the_span_keeps_its_own_year():
    assert roads.dates(-514, NO) == (-513, 301, "start")


def test_zero_is_not_a_date_in_this_source():
    assert roads.dates(0, 0) == (-299, 301, "span")


@pytest.mark.parametrize("text,years", [
    ("Claudius (46 CE)", (46, 46)),
    ("Caracalla (213 CE)", (213, 213)),
    ("Hadrian (119-138 CE)", (119, 138)),
    ("Tetrarchy (293-305 CE)", (293, 305)),
    ("Augustus (27 BCE)", (-26, -26)),
    ("Manius Aquilius (129-126 BCE)", (-128, -125)),
    ("Ptolemaic (200-100 BC)", (-199, -99)),
    ("Julio-Claudian (1 CE-50 CE)", (1, 50)),
    ("Someone (5 BCE-10 CE)", (-4, 10)),
    ("Lucius Cornelius Scipio Asiaticus and Gaius Laelius (190 BCE)", (-189, -189)),
    ("Septimius Severus Caracalla and Geta (201 CE)", (201, 201)),
    ("Claudius (  44 - 47 CE )", (44, 47)),
])
def test_the_construction_period_gives_its_years(text, years):
    assert roads.construction_years(text) == years


@pytest.mark.parametrize("text", [
    None, "", "Augustus", "Byzantine", "Nabatean", "Julius Caesar", "Tetrarchy or later",
    "Septimius Severus or Severus Alexander (193-211/222-235 CE)",  # a pair of ranges
    "Commodus (183-85 CE)",  # runs backwards: not swapped to 85-183
    "Marcus Aemilius Lepidus (189-187 CE)",  # the source's era is wrong (187 BCE): not read as 187 CE
    "Marcus (126-129 BCE)",  # 129 BCE is before 126 BCE: also backwards
    "Claudius (46)",  # no era
    "Claudius 46 CE",  # not in brackets
    "Claudius (CE 46)", "Claudius (46 CE) and later", "Claudius ()", "Claudius (12345 CE)",
])
def test_a_construction_period_without_years_it_can_read_gives_none(text):
    assert roads.construction_years(text) is None


def test_a_construction_period_dates_a_road_that_has_no_source_date_of_its_own():
    assert roads.dates(NO, NO, "Claudius (46 CE)") == (46, 301, "construction")
    assert roads.dates(NO, NO, "Manius Aquilius (129-126 BCE)") == (-128, 301, "construction")
    assert roads.dates(NO, NO, "Tetrarchy (293-305 CE)") == (293, 301, "construction")
    assert roads.dates(NO, NO, "Someone (406 CE)") == (406, 407, "construction")  # after the span: one year, as for a start


def test_a_backwards_range_leaves_the_road_on_the_span_and_keeps_the_period():
    for text in ("Commodus (183-85 CE)", "Marcus Aemilius Lepidus (189-187 CE)"):
        assert roads.dates(NO, NO, text) == (-299, 301, "span")
        assert roads.row([7, "A-B", "main", "certain", NO, NO, text, LINE]) == [7, "A-B", "main", "certain", "span", -299, 301, LINE, text]


def test_a_period_that_cannot_be_read_leaves_the_road_on_the_span_and_the_period_is_still_carried():
    assert roads.dates(NO, NO, "Byzantine") == (-299, 301, "span")
    assert roads.row([7, "A-B", "main", "certain", NO, NO, "Byzantine", LINE]) == [7, "A-B", "main", "certain", "span", -299, 301, LINE, "Byzantine"]


def test_the_source_dates_win_over_the_construction_period():
    assert roads.dates(79, NO, "Vespasian (69-79 CE)") == (79, 301, "start")
    assert roads.dates(NO, 120, "Hadrian (119-138 CE)") == (-299, 121, "end")


def test_bce_has_no_year_zero_in_the_source_and_one_bce_is_astronomical_zero():
    assert [roads.astronomical(y) for y in (-1, -44, 1, 100)] == [0, -43, 1, 100]


# --- Certainty --------------------------------------------------------------------------------------

def test_the_source_grades_become_the_three_certainty_words():
    assert roads.GRADES == {"certain": "certain", "conjectured": "estimate", "hypothetical": "reconstruction"}
    assert roads.row([7, "A-B", "main", "conjectured", NO, NO, None, LINE])[3] == "estimate"
    with pytest.raises(roads.RoadsError, match="certainty"):
        roads.row([7, "A-B", "main", "probable", NO, NO, None, LINE])


def test_a_row_is_the_columns_in_order():
    assert roads.row([7, "A-B", "secondary", "certain", 50, NO, "Claudius (46 CE)", LINE]) == [7, "A-B", "secondary", "certain", "start", 50, 301, LINE, "Claudius (46 CE)"]
    assert roads.COLUMNS == ["id", "name", "class", "certainty", "dating", "t0", "t1", "lines", "period"]


# --- The snapshot -----------------------------------------------------------------------------------

@pytest.fixture
def snap(tmp_path) -> Path:
    shutil.copytree(roads.SOURCE_DIR, tmp_path / "roads")
    return tmp_path / "roads"


def edit_lock(snap: Path, change) -> None:
    path = snap / roads.LOCK_FILE
    lock = json.loads(path.read_text(encoding="utf-8"))
    change(lock)
    path.write_text(json.dumps(lock), encoding="utf-8")


def test_the_committed_snapshot_passes_its_lock():
    lock = roads.read_lock()
    entry = lock["sources"][0]
    assert entry["id"] == "src:itinere" and entry["license"] == "CC-BY-4.0"
    assert entry["changes"] == ["bce_to_astronomical", "lines_rounded", "lines_simplified", "dated_by_span"]
    origin = lock["origin"]
    assert origin["doi"] == "10.5281/zenodo.17122148" and origin["version"] == "1.3" and origin["rights"] == source.RIGHTS_URI
    assert origin["md5"] == source.FILE_MD5 and origin["sha256"] == source.FILE_SHA256 and origin["bytes"] == source.FILE_BYTES
    assert origin["sections"] == origin["leftOut"] + len(json.loads((roads.SOURCE_DIR / source.SECTIONS_FILE).read_text(encoding="utf-8"))["rows"])


def test_the_source_record_cites_the_paper_and_names_what_diorama_changed():
    entry = roads.read_lock()["sources"][0]
    assert "10.1038/s41597-025-06140-z" in entry["citation"]
    assert "CC BY 4.0" in entry["attribution"] and "simplified" in entry["attribution"] and "whole span" in entry["attribution"]


def test_the_build_stops_when_the_licence_is_not_cc_by(snap):
    edit_lock(snap, lambda lock: lock["sources"][0].update(license="CC-BY-NC-4.0"))
    with pytest.raises(roads.RoadsError, match="CC-BY-4.0 only"):
        roads.read_lock(snap)
    edit_lock(snap, lambda lock: (lock["sources"][0].update(license="CC-BY-4.0"), lock["origin"].update(rights="https://example.org/")))
    with pytest.raises(roads.RoadsError, match="CC-BY-4.0 only"):
        roads.read_lock(snap)


def test_the_build_stops_when_the_sections_differ_from_their_hash(snap):
    (snap / source.SECTIONS_FILE).write_text('{"columns":[],"rows":[]}\n', encoding="utf-8")
    with pytest.raises(roads.RoadsError, match="does not match its lock entry"):
        roads.read_lock(snap)


def test_the_build_stops_when_the_sections_are_missing_or_the_lock_is_not_a_roads_lock(snap):
    (snap / source.SECTIONS_FILE).unlink()
    with pytest.raises(roads.RoadsError, match="is missing"):
        roads.read_lock(snap)
    edit_lock(snap, lambda lock: lock["sources"][0].update(id="src:other"))
    with pytest.raises(roads.RoadsError, match="not a roads lock"):
        roads.read_lock(snap)


def test_columns_that_changed_stop_the_build():
    lock = roads.read_lock()
    with pytest.raises(roads.RoadsError, match="columns"):
        roads.document(lock, {"columns": ["id"], "rows": []})


# --- The published file -----------------------------------------------------------------------------

@pytest.fixture(scope="module")
def published(tmp_path_factory):
    out = tmp_path_factory.mktemp("roads-out")
    counts = roads.publish(out)
    return out, counts, json.loads((out / roads.OUTPUT).read_text(encoding="utf-8"))


def test_the_published_counts_are_the_ones_the_pr_states(published):
    _, counts, doc = published
    assert counts["roads"] == 14438 and counts["leftOut"] == 331 and counts["roads"] + counts["leftOut"] == 14769
    assert counts["dated"] + counts["construction"] + counts["span"] == counts["roads"] and counts["span"] > 10000
    assert counts["construction"] > 2000
    assert "14438 road sections" in roads.report_line(counts)
    assert len(doc["roads"]) == counts["roads"]


def test_a_road_dated_by_span_carries_exactly_the_span_and_a_dated_one_does_not_claim_it(published):
    _, _, doc = published
    assert doc["span"] == {"t0": -299, "t1": 301}
    for r in doc["roads"]:
        if r[4] == "span":
            assert (r[5], r[6]) == (-299, 301)
        else:
            assert (r[5], r[6]) != (-299, 301)
        assert r[5] < r[6]


def test_the_published_certainty_grades_are_the_sources(published):
    _, counts, doc = published
    words = {r[3] for r in doc["roads"]}
    assert words == {"certain", "estimate", "reconstruction"}
    assert counts["certain"] == sum(1 for r in doc["roads"] if r[3] == "certain") > 900


def test_the_file_is_valid_in_id_order_and_under_its_own_cap(published):
    out, counts, doc = published
    assert validate_file("Roads", doc) == []
    ids = [r[0] for r in doc["roads"]]
    assert ids == sorted(set(ids))
    assert counts["bytes"] == (out / roads.OUTPUT).stat().st_size < budget.ROADS_CAP == 5_000_000


def test_one_source_with_its_licence_is_listed(published):
    _, _, doc = published
    assert [(s["id"], s["licence"]) for s in doc["sources"]] == [("src:itinere", "CC-BY-4.0")]


def test_two_builds_write_the_same_bytes(published, tmp_path):
    out, _, _ = published
    roads.publish(tmp_path)
    assert (tmp_path / roads.OUTPUT).read_bytes() == (out / roads.OUTPUT).read_bytes()


def test_the_published_file_is_canonical_json(published):
    out, _, doc = published
    assert (out / roads.OUTPUT).read_bytes() == (canonical.dumps(doc) + "\n").encode("utf-8")


def test_the_roads_cap_is_its_own_and_check_fails_above_it(tmp_path):
    (tmp_path / "roads").mkdir()
    (tmp_path / "roads" / "roads.json").write_bytes(b"x" * (budget.ROADS_CAP + 1))
    with pytest.raises(budget.BudgetError, match="roads/ is 5,000,001 B"):
        budget.check(tmp_path, 1_000_000, budget.TOTAL_CAP)
