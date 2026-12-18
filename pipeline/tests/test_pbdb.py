"""The fossil occurrence counts (issue #202, design 3.4, 3.5, AC-20).

The build tests run the real stage on the committed fixtures (`fixtures/raw/pbdb/`: 205 real collections of the
Paleobiology Database on plates 101 and 701, four stages and both models). The plate tests use a tiny model written in
the test, so the expected positions are computed by hand. The fetch tests run against a local copy of the list.
"""

import csv
import hashlib
import json
import math
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from pipeline import pbdb
from pipeline.fetch import pbdb as source
from pipeline.fetch.http import FetchError
from pipeline.fetch.sources import FIXTURES, ROOT, read_fixtures_lock, verify_files
from pipeline.publish import budget

# The fixture output, hashed over its one file. A change of pyGPlates, GEOS or platform that moves a byte fails here
# and is reviewed, instead of drifting unnoticed (AC-20).
GOLDEN = "0a50fed6a069a47b84dcfb7f0ffbcb0bc5cb198ace7021fbf4452ab06041f7b5"

STAGES = [  # oldest first, as `read_stages` returns them
    {"id": "gts:age:a", "name": "A", "bAge": 100.0, "tAge": 80.0, "mid": 90.0, "model": "muller2019"},
    {"id": "gts:age:b", "name": "B", "bAge": 80.0, "tAge": 50.0, "mid": 65.0, "model": "muller2019"},
    {"id": "gts:age:c", "name": "C", "bAge": 50.0, "tAge": 0.0, "mid": 25.0, "model": "muller2019"},
]


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    out = tmp_path_factory.mktemp("pbdb-out")
    report = pbdb.publish(FIXTURES, out)
    return out, report


def doc_of(out: Path) -> dict:
    return json.loads((out / pbdb.OUTPUT).read_text(encoding="utf-8"))


# --- The stage rule --------------------------------------------------------------------------------

def stage_id(max_ma, min_ma):
    stage, _ = pbdb.stage_of(max_ma, min_ma, STAGES)
    return stage and stage["id"]


def test_a_collection_inside_one_stage_goes_to_it():
    assert stage_id(70, 60) == "gts:age:b"
    assert pbdb.stage_of(70, 60, STAGES)[1] == 1


def test_a_collection_across_a_boundary_goes_to_the_stage_that_holds_most_of_its_range():
    assert stage_id(85, 60) == "gts:age:b"  # 5 Ma in A, 20 in B
    assert stage_id(95, 70) == "gts:age:a"  # 15 Ma in A, 10 in B
    assert stage_id(75, 40) == "gts:age:b"  # 25 in B, 10 in C
    assert pbdb.stage_of(75, 40, STAGES)[1] == 2


def test_an_exact_tie_goes_to_the_older_stage():
    assert stage_id(60, 40) == "gts:age:b"  # 10 in B, 10 in C
    assert stage_id(90, 70) == "gts:age:a"  # 10 in A, 10 in B


def test_a_single_age_goes_to_the_stage_that_holds_it_and_a_boundary_to_the_older_one():
    assert stage_id(70, 70) == "gts:age:b"
    assert stage_id(80, 80) == "gts:age:a"
    assert stage_id(50, 50) == "gts:age:b"
    assert stage_id(0, 0) == "gts:age:c"
    assert stage_id(100, 100) == "gts:age:a"


def test_a_collection_that_lies_mostly_before_the_first_stage_is_left_out():
    assert stage_id(150, 120) is None
    assert stage_id(100.1, 100.1) is None
    assert stage_id(110, 95) is None  # 10 Ma before the scale, 5 inside
    assert stage_id(105, 95) is None  # 5 Ma before, 5 inside: a tie goes to the older side, the Precambrian
    assert stage_id(104, 95) == "gts:age:a"  # 4 before, 5 inside


def test_an_age_range_that_runs_backwards_fails():
    with pytest.raises(pbdb.PbdbError, match="runs backwards"):
        pbdb.stage_of(10, 20, STAGES)


def test_the_model_changes_at_250_ma():
    assert pbdb.model_for(250.0) == "muller2019"
    assert pbdb.model_for(250.1) == "merdith2021"
    assert pbdb.model_for(10.0) == "muller2019"


def test_the_stages_are_the_phanerozoic_international_ages():
    stages = pbdb.read_stages(FIXTURES)
    assert len(stages) == 102 and stages[-1]["tAge"] == 0
    assert all(older["tAge"] == newer["bAge"] for older, newer in zip(stages, stages[1:]))  # one unbroken run
    names = {s["id"]: s for s in stages}
    assert names["gts:age:maastrichtian"]["model"] == "muller2019"
    assert names["gts:age:wuchiapingian"]["model"] == "merdith2021"
    assert names["gts:age:telychian"]["mid"] == round((names["gts:age:telychian"]["bAge"] + names["gts:age:telychian"]["tAge"]) / 2, 1)


# --- The hex grid ----------------------------------------------------------------------------------

def plane(lon, lat):
    return math.radians(lon), math.sin(math.radians(lat))


@pytest.mark.parametrize("lon,lat", [(0, 0), (10.5, 45.25), (-179.99, 12.34), (179.99, -12.34), (0, 89.99), (0, -89.99),
                                      (-90, 60), (123.45, -33.33)])
def test_a_point_lies_within_one_cell_radius_of_its_cell_centre(lon, lat):
    q, r = pbdb.cell_of(lon, lat)
    clon, clat = pbdb.cell_centre(q, r)
    x, y = plane(lon, lat)
    cx, cy = plane(clon, clat)
    assert math.hypot(x - cx, y - cy) <= pbdb.CELL_SIZE * 1.0001


def test_a_cell_is_three_degrees_wide_at_the_equator_and_the_grid_is_equal_area():
    q0, r0 = pbdb.cell_of(0, 0)
    q1, r1 = pbdb.cell_of(3.0, 0)
    assert (q1 - q0, r1 - r0) == (1, 0)
    assert math.isclose(pbdb.cell_centre(q1, r1)[0] - pbdb.cell_centre(q0, r0)[0], 3.0, rel_tol=1e-9)
    # Equal area: in the plane (longitude in radians, sine of latitude) the centres of a row are sqrt(3) * size apart
    # and the rows 1.5 * size apart, whatever the latitude, so every hexagon has the area 3 * sqrt(3) / 2 * size ** 2.
    for q, r in ((0, 0), (5, 3), (-4, 20), (7, -15)):
        (lon_a, lat_a), (lon_b, _) = pbdb.cell_centre(q, r), pbdb.cell_centre(q + 1, r)
        assert math.isclose(math.radians(lon_b - lon_a), math.sqrt(3) * pbdb.CELL_SIZE, rel_tol=1e-9)
        _, lat_up = pbdb.cell_centre(q, r + 1)
        assert math.isclose(math.sin(math.radians(lat_up)) - math.sin(math.radians(lat_a)), 1.5 * pbdb.CELL_SIZE, rel_tol=1e-9)


def test_two_points_across_the_dateline_fall_in_cells_a_cell_apart():
    west = pbdb.cell_of(-179.99, 10)
    east = pbdb.cell_of(179.99, 10)
    assert west != east


def test_the_cell_counts_add_up_to_the_placed_occurrences(built):
    out, report = built
    doc = doc_of(out)
    total = sum(n for s in doc["stages"] for _, _, n in s["cells"])
    assert total == report["placed occurrences"] == sum(s["occurrences"] for s in doc["stages"])
    for s in doc["stages"]:
        assert s["cells"] == sorted(s["cells"], key=lambda c: (c[0], c[1]))
        assert len({(q, r) for q, r, _ in s["cells"]}) == len(s["cells"])


# --- The plate model -------------------------------------------------------------------------------

def tiny_model(root: Path, angle_at_100: float, handover_pole=(90.0, 0.0)) -> None:
    """Both models as one plate, 9001, that spins `angle_at_100` degrees about the pole by 100 Ma (and is still at 0
    Ma), with one static polygon over a 40 by 40 degree box at the equator."""
    import pygplates as gp
    lat, lon = handover_pole
    for model in ("muller2019", "merdith2021"):
        folder = root / "paleo" / model
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "rotations.rot").write_text(
            f"9001 0.0 {lat} {lon} 0.0 000 !test\n9001 100.0 {lat} {lon} {angle_at_100} 000 !test\n"
            f"9001 1000.0 {lat} {lon} {angle_at_100} 000 !test\n", encoding="latin-1")
        poly = gp.PolygonOnSphere([(-20, -20), (-20, 20), (20, 20), (20, -20)])  # (lat, lon) pairs
        feature = gp.Feature.create_reconstructable_feature(gp.FeatureType.gpml_unclassified_feature, poly,
                                                            reconstruction_plate_id=9001)
        gp.FeatureCollection([feature]).write(str(folder / "static.gpmlz"))


def test_a_point_is_moved_by_the_rotation_of_its_plate_to_the_stage_age(tmp_path):
    """The pole is the north pole, so a rotation of 30 degrees at 100 Ma adds 30 degrees of longitude, and half of
    it (15 degrees) at 50 Ma: the positions are known without a library."""
    tiny_model(tmp_path, 30.0)
    plates = pbdb.Plates(tmp_path, "src:gplates-muller2019")
    plate = plates.plate(10.0, 5.0)
    assert plate == 9001
    lon, lat = plates.move(10.0, 5.0, plate, 100.0)
    assert (round(lon, 6), round(lat, 6)) == (40.0, 5.0)
    lon, lat = plates.move(10.0, 5.0, plate, 50.0)
    assert (round(lon, 6), round(lat, 6)) == (25.0, 5.0)
    assert plates.move(10.0, 5.0, plate, 0.0) == pytest.approx((10.0, 5.0))


def test_a_point_in_no_static_polygon_has_no_plate_and_is_never_moved_to_the_nearest(tmp_path):
    tiny_model(tmp_path, 30.0)
    plates = pbdb.Plates(tmp_path, "src:gplates-muller2019")
    assert plates.plate(100.0, 60.0) is None


def test_each_model_moves_its_own_stages(tmp_path):
    tiny_model(tmp_path, 30.0)
    # Make Merdith's rotation different: 90 degrees at 100 Ma.
    (tmp_path / "paleo" / "merdith2021" / "rotations.rot").write_text(
        "9001 0.0 90.0 0.0 0.0 000 !t\n9001 100.0 90.0 0.0 90.0 000 !t\n9001 1000.0 90.0 0.0 90.0 000 !t\n", encoding="latin-1")
    muller = pbdb.Plates(tmp_path, "src:gplates-muller2019")
    merdith = pbdb.Plates(tmp_path, "src:gplates-merdith2021")
    assert round(muller.move(0.0, 0.0, 9001, 100.0)[0], 6) == 30.0
    assert round(merdith.move(0.0, 0.0, 9001, 100.0)[0], 6) == 90.0


def test_a_plate_with_no_rotation_at_the_age_returns_none(tmp_path):
    tiny_model(tmp_path, 30.0)
    plates = pbdb.Plates(tmp_path, "src:gplates-muller2019")
    assert plates.move(0.0, 0.0, 12345, 50.0) is None


def test_a_missing_model_file_fails_with_its_name(tmp_path):
    with pytest.raises(pbdb.PbdbError, match="static.gpmlz is missing|rotations.rot is missing"):
        pbdb.Plates(tmp_path, "src:gplates-muller2019")


# --- The build on the fixtures ---------------------------------------------------------------------

def test_the_fixture_build_counts_every_row_and_says_what_it_left_out(built):
    out, report = built
    rows = list(csv.reader((FIXTURES / source.CSV_FILE).open(encoding="utf-8", newline="")))[1:]
    assert report["collections"] == len(rows) == 205
    assert report["older than the Phanerozoic"] == 5
    assert report["placed"] == 200
    assert report["no age"] == report["no place"] == report["in no static polygon"] == 0
    assert report["occurrences"] == sum(int(r[3]) for r in rows)
    assert report["stages"] == 4
    assert "pbdb/" in pbdb.report_line(report) and "span more than one stage" in pbdb.report_line(report)


def test_the_document_names_its_source_licence_rule_and_models(built):
    out, _ = built
    doc = doc_of(out)
    assert doc["sourceId"] == "src:pbdb" and doc["licence"] == "CC0-1.0" and doc["kind"] == "FossilOccurrences"
    assert doc["unit"] == "occurrences dated to this stage"
    assert "most of its age range" in doc["rule"] and "older" in doc["rule"]
    assert doc["handoverMa"] == 250 and doc["grid"]["widthDegreesAtEquator"] == 3.0
    assert {s["id"]: s["model"] for s in doc["stages"]} == {
        "gts:age:maastrichtian": "muller2019", "gts:age:lutetian": "muller2019",
        "gts:age:wuchiapingian": "merdith2021", "gts:age:telychian": "merdith2021"}
    assert {m: v["sourceId"] for m, v in doc["models"].items()} == {
        "muller2019": "src:gplates-muller2019", "merdith2021": "src:gplates-merdith2021"}
    assert doc["stageTable"]["sourceId"] == "src:macrostrat-intervals"
    assert doc["retrieved"] == "2026-12-18"


def test_the_fixture_cells_lie_near_the_two_plates_at_their_stage_age(built):
    """Plates 101 (North America) and 701 (Africa) carry every fixture row, so no cell is at a pole."""
    out, _ = built
    for s in doc_of(out)["stages"]:
        for q, r, n in s["cells"]:
            lon, lat = pbdb.cell_centre(q, r)
            assert -180 <= lon <= 180 and -90 < lat < 90 and n > 0


def test_the_output_is_byte_identical_across_runs_and_hash_seeds(tmp_path):
    outs = []
    for seed in ("0", "12345"):
        out = tmp_path / seed
        code = ("import sys; from pathlib import Path; from pipeline import pbdb; "
                "pbdb.publish(Path(sys.argv[1]), Path(sys.argv[2]))")
        subprocess.run([sys.executable, "-c", code, str(FIXTURES), str(out)], check=True, cwd=ROOT,
                       env={**os.environ, "PYTHONHASHSEED": seed})
        outs.append((out / pbdb.OUTPUT).read_bytes())
    assert outs[0] == outs[1]
    assert hashlib.sha256(outs[0]).hexdigest() == GOLDEN


def test_the_fixtures_match_the_fixtures_lock():
    flock = read_fixtures_lock()
    verify_files(FIXTURES, [e for e in flock["sources"] if e["id"] in ("src:pbdb", "src:macrostrat-intervals")])
    entry = next(e for e in flock["sources"] if e["id"] == "src:pbdb")
    assert entry["license"] == "CC0-1.0" and sorted(f["path"] for f in entry["files"]) == [
        "pbdb/collections.csv", "pbdb/datainfo.json"]


# --- Failure paths: each stops with its cause and writes nothing -----------------------------------

@pytest.fixture
def raw(tmp_path):
    root = tmp_path / "raw"
    for folder in ("pbdb", "geologic", "paleo"):
        shutil.copytree(FIXTURES / folder, root / folder)
    return root


def test_a_licence_that_is_not_cc0_stops_the_build(raw, tmp_path):
    info = raw / source.INFO_FILE
    data = json.loads(info.read_text(encoding="utf-8"))
    data["dataLicense"] = "Creative Commons CC BY 4.0"
    info.write_text(json.dumps(data), encoding="utf-8")
    with pytest.raises(pbdb.PbdbError, match="Data License"):
        pbdb.publish(raw, tmp_path / "out")
    assert not (tmp_path / "out").exists()


def test_a_row_with_an_age_that_is_not_a_number_stops_the_build(raw, tmp_path):
    path = raw / source.CSV_FILE
    lines = path.read_text(encoding="utf-8").splitlines()
    first = lines[1].split(",")
    first[4] = "about 60"
    lines[1] = ",".join(first)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    with pytest.raises(pbdb.PbdbError, match=r"row 2: max_ma 'about 60' is not a number"):
        pbdb.publish(raw, tmp_path / "out")
    assert not (tmp_path / "out").exists()


def test_a_collection_in_no_static_polygon_is_counted_and_dropped_not_fatal(raw, tmp_path):
    path = raw / source.CSV_FILE
    with open(path, "a", encoding="utf-8", newline="") as fh:
        fh.write("999999991,150.0,-30.0,7,70.0,66.0\n")  # Australia is on no plate of the fixture polygons
        fh.write("999999992,10.0,10.0,3,,\n")  # no age
        fh.write("999999993,,,4,70.0,66.0\n")  # no coordinates
    report = pbdb.publish(raw, tmp_path / "out")
    assert report["in no static polygon"] == 1 and report["no age"] == 1 and report["no place"] == 1
    assert report["placed"] == 200


def test_a_header_that_is_not_the_cut_columns_stops_the_build(raw, tmp_path):
    path = raw / source.CSV_FILE
    path.write_text(path.read_text(encoding="utf-8").replace("collection_no", "id", 1), encoding="utf-8")
    with pytest.raises(pbdb.PbdbError, match="header"):
        pbdb.publish(raw, tmp_path / "out")


def test_a_missing_file_stops_the_build_with_its_name(raw, tmp_path):
    (raw / source.CSV_FILE).unlink()
    with pytest.raises(pbdb.PbdbError, match="collections.csv is missing"):
        pbdb.publish(raw, tmp_path / "out")


def test_a_stage_table_that_is_not_readable_stops_the_build(raw, tmp_path):
    (raw / "geologic" / "macrostrat" / "intervals-age.json").write_text("{}", encoding="utf-8")
    with pytest.raises(pbdb.PbdbError, match="stage table"):
        pbdb.publish(raw, tmp_path / "out")


def test_pbdb_bytes_over_their_cap_fail_the_budget_and_bytes_at_the_cap_pass(tmp_path):
    assert budget.PBDB_CAP == 1_500_000 and budget.PBDB_PREFIX == "pbdb/"
    folder = tmp_path / "data"
    (folder / "pbdb").mkdir(parents=True)
    (folder / "pbdb" / "occurrences.json").write_bytes(b"x" * budget.PBDB_CAP)
    assert budget.check(folder)["total"] == budget.PBDB_CAP
    (folder / "pbdb" / "occurrences.json").write_bytes(b"x" * (budget.PBDB_CAP + 1))
    with pytest.raises(budget.BudgetError, match=r"pbdb/ is 1,500,001 B, over its 1,500,000 B cap"):
        budget.check(folder)


def test_the_pbdb_file_counts_as_not_events_when_the_events_cap_is_computed(tmp_path):
    (tmp_path / "pbdb").mkdir()
    (tmp_path / "pbdb" / "occurrences.json").write_bytes(b"x" * 300_000)
    (tmp_path / "events").mkdir()
    (tmp_path / "events" / "index.json").write_bytes(b"x" * 1_000)
    assert budget.other_bytes(tmp_path) == 300_000


# --- The fetch ---------------------------------------------------------------------------------------

def list_text(licence="Creative Commons CC0", found=None, extra_column=True) -> str:
    rows = [("1", "col", "x", "", "Chappel", "-98.98", "31.17", "n", "", "", "37", "Ivorian", "", "353.7", "346.7", "1"),
            ("2", "col", "x", "", "", "10.0", "20.0", "m", "", "", "2", "Ivorian", "", "353.7", "346.7", "1")]
    head = ["collection_no", "record_type", "authorization", "release_on", "formation", "lng", "lat", "collection_name",
            "container_no", "collection_aka", "n_occs", "early_interval", "late_interval", "max_ma", "min_ma", "reference_no"]
    lines = [["Data Provider", "The Paleobiology Database"], ["Data License", licence],
             ["License URL", source.LICENCE_URL], ["Access Time", "Fri 2026-12-18 01:24:09 GMT"],
             ["Parameters:"], ["", "all_records", "1"], ["Records Found", str(len(rows) if found is None else found)],
             ["Records:"], head, *rows]
    return "\n".join(",".join(f'"{c}"' for c in line) for line in lines) + "\n"


def test_the_cut_keeps_the_six_columns_and_the_licence_statement(tmp_path):
    full = tmp_path / "full.csv"
    full.write_text(list_text(), encoding="utf-8")
    entries = source.cut(full, tmp_path / "raw", log=lambda *a: None)
    assert [e["path"] for e in entries] == ["pbdb/collections.csv", "pbdb/datainfo.json"]
    assert (tmp_path / "raw" / source.CSV_FILE).read_text(encoding="utf-8") == (
        "collection_no,lng,lat,n_occs,max_ma,min_ma\n1,-98.98,31.17,37,353.7,346.7\n2,10.0,20.0,2,353.7,346.7\n")
    info = json.loads((tmp_path / "raw" / source.INFO_FILE).read_text(encoding="utf-8"))
    assert info["dataLicense"] == "Creative Commons CC0" and info["recordsFound"] == 2
    assert entries[0]["sha256"] == hashlib.sha256((tmp_path / "raw" / source.CSV_FILE).read_bytes()).hexdigest()


def test_a_list_whose_licence_is_not_cc0_stores_nothing(tmp_path):
    full = tmp_path / "full.csv"
    full.write_text(list_text(licence="All rights reserved"), encoding="utf-8")
    with pytest.raises(FetchError, match="Data License is 'All rights reserved'"):
        source.cut(full, tmp_path / "raw", log=lambda *a: None)
    assert not (tmp_path / "raw").exists()


def test_a_list_that_holds_fewer_rows_than_the_service_found_fails(tmp_path):
    full = tmp_path / "full.csv"
    full.write_text(list_text(found=5), encoding="utf-8")
    with pytest.raises(FetchError, match="found '5' records but the table holds 2"):
        source.cut(full, tmp_path / "raw", log=lambda *a: None)


def test_a_list_without_a_collection_table_fails(tmp_path):
    full = tmp_path / "full.csv"
    full.write_text('"Data License","Creative Commons CC0"\n', encoding="utf-8")
    with pytest.raises(FetchError, match="no `Records:` line"):
        source.cut(full, tmp_path / "raw", log=lambda *a: None)
