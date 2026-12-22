"""The fossil occurrence counts (issues #202 and #203, design 3.4, 3.5, AC-20).

The build tests run the real stage on the committed fixtures (`fixtures/raw/pbdb/`: 405 real collections of the
Paleobiology Database on plates 101 and 701, eight stages, five slices and both models). The plate tests use a tiny model written in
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
GOLDEN = "23e4ef11c53c113e3a08db4f1cce450f7fb33e4f3f445e0e5622b376213d6606"

STAGES = [  # oldest first, as `read_stages` returns them
    {"id": "gts:age:a", "name": "A", "bAge": 100.0, "tAge": 80.0},
    {"id": "gts:age:b", "name": "B", "bAge": 80.0, "tAge": 50.0},
    {"id": "gts:age:c", "name": "C", "bAge": 50.0, "tAge": 0.0},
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


def test_a_tie_in_decimal_ages_goes_to_the_older_stage_though_the_floats_differ():
    """Review of #234: 517.3 to 511.7 Ma lies 2.8 Ma in Stage 3 (521.0 to 514.5) and 2.8 Ma in Stage 4 (514.5 to
    506.5). As floats the overlaps are 2.7999999999999545 and 2.8000000000000114, and the younger stage won."""
    stages = pbdb.read_stages(FIXTURES)
    assert 514.5 - 511.7 != 517.3 - 514.5
    assert pbdb.stage_of(517.3, 511.7, stages)[0]["name"] == "Stage 3"
    # The same tie rule over every symmetric range across a boundary: the older stage wins each time.
    for stage, older in zip(stages[1:], stages):
        boundary = stage["bAge"]
        for half in (0.1, 0.3, 1.7, 2.8):
            got = pbdb.stage_of(round(boundary + half, 6), round(boundary - half, 6), stages)[0]
            if min(half, older["bAge"] - boundary, boundary - stage["tAge"]) == half:  # both sides hold the range
                assert got["name"] == older["name"], (older["name"], stage["name"], half)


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


REAL_SLICES = [(a, "muller2019") for a in range(0, 251, 5)] + [(a, "merdith2021") for a in range(260, 1001, 10)]


def regions_of(slices):
    return pbdb.slice_regions(slices)


def test_a_slice_is_drawn_for_the_dates_nearest_to_it_and_the_older_one_wins_a_tie():
    """The map draws the nearest slice and the older one on a tie (#201): the region of 260 Ma is [255, 265)."""
    regions = {age: (lo, hi) for age, _, lo, hi in regions_of(REAL_SLICES)}
    assert regions[0] == (-math.inf, 2.5) and regions[5] == (2.5, 7.5)
    assert regions[250] == (247.5, 255.0) and regions[260] == (255.0, 265.0) and regions[270] == (265.0, 275.0)
    assert regions[1000] == (995.0, math.inf)
    # The regions tile the line: each one starts where the one before ends.
    spans = [(lo, hi) for _, _, lo, hi in regions_of(REAL_SLICES)]
    assert all(a[1] == b[0] for a, b in zip(spans, spans[1:]))


def test_the_slice_schedule_is_the_one_the_paleo_build_draws():
    real = pbdb.slice_schedule(FIXTURES)
    assert real == [(0, "muller2019"), (5, "muller2019"), (10, "muller2019"), (260, "merdith2021"), (270, "merdith2021")]


def names_slices(stage):
    return [age for age, _ in pbdb.stage_slices(stage, regions_of(REAL_SLICES))]


def test_a_stage_meets_the_slices_drawn_while_the_date_is_inside_it():
    def stage(b, t):
        return {"id": "x", "name": "X", "bAge": b, "tAge": t}
    assert names_slices(stage(5.333, 3.6)) == [5]  # 2.5 to 7.5 holds all of it
    assert names_slices(stage(11.63, 7.246)) == [5, 10]  # Tortonian: 7.5 is inside it
    assert names_slices(stage(2.4, 0.0)) == [0]
    assert names_slices(stage(2.5, 0.0)) == [0, 5]  # the date 2.5 is a tie, and the older slice wins it
    assert names_slices(stage(12.0, 7.5)) == [10]  # `tAge` is excluded: the date 7.5 is not in it, so slice 5 is not met
    assert names_slices(stage(7.5, 7.0)) == [5, 10]  # the date 7.5 is in it, and 7.5 is drawn as the older slice, 10
    assert names_slices(stage(264.3, 259.5)) == [260]  # a tie at 265 would go older, but the stage ends before it
    assert names_slices(stage(265.0, 259.5)) == [260, 270]  # 265 is in the stage and draws the older slice
    assert names_slices(stage(251.0, 247.0)) == [245, 250]


def test_every_date_from_the_present_to_the_oldest_stage_has_a_stage_and_the_drawn_slice_is_listed():
    """Walk 0 to 538.8 Ma inclusive in steps of 0.1: a stage holds each date (0 belongs to the youngest stage, closed at
    0) and lists the slice the map draws (nearest, older on a tie). Older dates have no stage and so no pair."""
    stages = pbdb.read_stages(FIXTURES)
    regions = regions_of(REAL_SLICES)
    oldest = stages[0]["bAge"]
    assert oldest == 538.8
    for tenths in range(0, int(round(oldest * 10)) + 1):
        date = tenths / 10
        held = [s for s in stages if s["tAge"] < date <= s["bAge"] or (date == 0 and s["tAge"] == 0)]
        assert len(held) == 1, date
        drawn = min(REAL_SLICES, key=lambda s: (abs(s[0] - date), -s[0]))[0]
        assert drawn in [a for a, _ in pbdb.stage_slices(held[0], regions)], date
    for date in (538.9, 541.0):
        assert not [s for s in stages if s["tAge"] < date <= s["bAge"]], date


def test_the_stages_are_the_phanerozoic_international_ages():
    stages = pbdb.read_stages(FIXTURES)
    assert len(stages) == 102 and stages[-1]["tAge"] == 0
    assert all(older["tAge"] == newer["bAge"] for older, newer in zip(stages, stages[1:]))  # one unbroken run
    names = {s["id"]: s for s in stages}
    assert set(names["gts:age:telychian"]) == {"id", "name", "bAge", "tAge"}


# --- The hex grid ----------------------------------------------------------------------------------

def plane(lon, lat):
    return math.radians(lon), math.sin(math.radians(lat))


@pytest.mark.parametrize("lon,lat", [(0, 0), (10.5, 45.25), (-179.99, 12.34), (179.99, -12.34), (0, 89.99), (0, -89.99),
                                      (-90, 60), (123.45, -33.33)])
def test_a_point_lies_within_one_cell_radius_of_its_cell_centre(lon, lat):
    q, r = pbdb.cell_of(lon, lat)
    clon, clat = pbdb.cell_centre(q, r)
    clon += 360 * round((lon - clon) / 360)  # a cell across the antimeridian is drawn on both sides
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


@pytest.mark.parametrize("lat", [-80.0, -45.5, -10.0, 0.0, 10.0, 33.3, 60.0, 85.0])
def test_a_cell_across_the_antimeridian_is_one_cell_with_one_id(lat):
    """Review of #234: -180 and 180 are one meridian, so the two sides of it share a cell id, every id has its
    centre in [-180, 180), and a point and the same point a turn away fall in the same cell."""
    assert pbdb.cell_of(180.0, lat) == pbdb.cell_of(-180.0, lat)
    west, east = pbdb.cell_of(-179.99, lat), pbdb.cell_of(179.99, lat)
    # 0.02 degrees apart across the meridian: the same cell, or two cells that touch there; never a world away
    gap = abs(pbdb.cell_centre(*west)[0] - pbdb.cell_centre(*east)[0]) % 360
    assert west == east or min(gap, 360 - gap) <= pbdb.CELL_DEGREES + 1e-9
    for cell in (west, east, pbdb.cell_of(180.0, lat)):
        lon, _ = pbdb.cell_centre(*cell)
        assert -180 <= lon < 180
        assert pbdb.wrap_cell(*cell) == cell  # the id is stable: wrapping it again changes nothing
    for lon in (-179.99, -90.0, 0.0, 33.33, 179.99):
        assert pbdb.cell_of(lon, lat) == pbdb.cell_of(lon + 360, lat) == pbdb.cell_of(lon - 360, lat)


def test_the_cells_of_the_equator_row_run_round_the_world_once():
    cells = {pbdb.cell_of(lon / 10, 0.0) for lon in range(-1800, 1800)}
    assert len(cells) == 120 and {r for _, r in cells} == {0}
    assert all(-180 <= pbdb.cell_centre(q, r)[0] < 180 for q, r in cells)


def test_each_slice_adds_up_and_the_sets_add_up_to_the_placements(built):
    out, report = built
    doc = doc_of(out)
    for s in doc["stages"]:
        for row in s["slices"]:
            assert row["occurrences"] == sum(n for _, _, n in row["cells"])
            assert row["cells"] == sorted(row["cells"], key=lambda c: (c[0], c[1]))
            assert len({(q, r) for q, r, _ in row["cells"]}) == len(row["cells"])
    # A collection that meets two slices is counted in each, so the sets add up to the placements, not the collections.
    assert report["pairs"] == 9 and report["placements"] == 450
    # The sum of the slices' occurrences is the placed occurrences counted once for each slice a collection meets.
    assert sum(row["occurrences"] for s in doc["stages"] for row in s["slices"]) == sum(
        n for s in doc["stages"] for row in s["slices"] for _, _, n in row["cells"])
    per_stage = {s["id"]: {row["occurrences"] for row in s["slices"]} for s in doc["stages"]}
    assert per_stage["gts:age:tortonian"] == {511}  # both slices of a stage hold the same collections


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
    assert report["collections"] == len(rows) == 405
    assert report["older than the Phanerozoic"] == 5
    assert report["placed"] == 400
    assert report["no age"] == report["no place"] == report["in no static polygon"] == 0
    assert report["occurrences"] == sum(int(r[3]) for r in rows)
    assert report["stages"] == 8 and report["pairs"] == 9 and report["placements"] == 450
    assert "pbdb/" in pbdb.report_line(report) and "span more than one stage" in pbdb.report_line(report)


def test_the_document_names_its_source_licence_rule_and_models(built):
    out, _ = built
    doc = doc_of(out)
    assert doc["sourceId"] == "src:pbdb" and doc["licence"] == "CC0-1.0" and doc["kind"] == "FossilOccurrences"
    assert doc["unit"] == "occurrences dated to this stage"
    assert "most of its age range" in doc["rule"] and "older" in doc["rule"]
    assert "older one on a tie" in doc["sliceRule"] and "exact age of the slice" in doc["positions"]
    assert doc["grid"]["widthDegreesAtEquator"] == 3.0 and "antimeridian" in doc["grid"]
    assert doc["models"]["muller2019"]["rangeMa"] == [0, 250]
    assert {s["id"]: [(w["ageMa"], w["model"]) for w in s["slices"]] for s in doc["stages"]} == {
        "gts:age:calabrian": [(0, "muller2019")], "gts:age:zanclean": [(5, "muller2019")],
        "gts:age:tortonian": [(5, "muller2019"), (10, "muller2019")], "gts:age:maastrichtian": [(10, "muller2019")],
        "gts:age:lutetian": [(10, "muller2019")], "gts:age:capitanian": [(260, "merdith2021")],
        "gts:age:wuchiapingian": [(260, "merdith2021")], "gts:age:telychian": [(270, "merdith2021")]}
    assert {m: v["sourceId"] for m, v in doc["models"].items()} == {
        "muller2019": "src:gplates-muller2019", "merdith2021": "src:gplates-merdith2021"}
    assert doc["stageTable"]["sourceId"] == "src:macrostrat-intervals"
    assert doc["retrieved"] == "2026-12-18"


# Golden values of the fixture build, per (stage, slice): its occurrences, its cell count, its fullest cell, and the
# occurrence-weighted centre of its cells in degrees. The plate model moves the rows to the centre listed, at the exact
# age of the slice.
EXPECTED = {
    # (stage, slice age): (occurrences, cells, fullest cell, centre)
    ("gts:age:calabrian", 0): (489, 11, [-45, 12, 183], (-106.78, 35.57)),
    ("gts:age:zanclean", 5): (464, 7, [-42, 12, 342], (-109.25, 33.48)),
    ("gts:age:tortonian", 5): (511, 9, [-41, 15, 146], (-99.77, 40.22)),
    ("gts:age:tortonian", 10): (511, 10, [-40, 15, 203], (-98.29, 40.04)),
    ("gts:age:maastrichtian", 10): (1696, 18, [-35, 12, 386], (-83.14, 31.5)),
    ("gts:age:lutetian", 10): (1711, 4, [-36, 12, 876], (-89.84, 32.39)),
    ("gts:age:capitanian", 260): (252, 5, [-12, 3, 172], (-29.88, 9.36)),
    ("gts:age:wuchiapingian", 260): (568, 6, [-15, 7, 312], (-31.27, 18.38)),
    ("gts:age:telychian", 270): (947, 15, [-4, 3, 411], (-12.4, 9.69)),
}


def test_the_fixture_cells_are_where_the_plate_model_puts_the_rows_at_each_slice_age(built):
    """Plates 101 (North America) and 701 (Africa) carry every fixture row. Each (stage, slice) is checked against the
    golden values above, and its cells against the rotation computed here, by pyGPlates, from the plate and the age.
    Tortonian shows that one stage has a different set of cells on each slice it meets."""
    out, _ = built
    doc = doc_of(out)
    assert {(s["id"], w["ageMa"]) for s in doc["stages"] for w in s["slices"]} == set(EXPECTED)
    gp = pbdb.paleo.pygplates()
    stages = list(pbdb.read_stages(FIXTURES))
    for s in doc["stages"]:
        for row in s["slices"]:
            occurrences, count, top, (clon, clat) = EXPECTED[(s["id"], row["ageMa"])]
            assert (row["occurrences"], len(row["cells"])) == (occurrences, count)
            assert max(row["cells"], key=lambda c: (c[2], -c[0], -c[1])) == top
            centres = [(pbdb.cell_centre(q, r), n) for q, r, n in row["cells"]]
            assert math.isclose(sum(c[0] * n for c, n in centres) / occurrences, clon, abs_tol=0.01)
            assert math.isclose(sum(c[1] * n for c, n in centres) / occurrences, clat, abs_tol=0.01)
            assert all(-180 <= c[0] < 180 and -90 < c[1] < 90 and n > 0 for c, n in centres)
            # The same rows, with the rotation read straight from pyGPlates: the cells must equal the ones in the file.
            plates = pbdb.Plates(FIXTURES, pbdb.models()[row["model"]]["source"])
            want: dict = {}
            for _, lon, lat, n, max_ma, min_ma in pbdb.read_collections(FIXTURES):
                found, _ = pbdb.stage_of(max_ma, min_ma, stages)
                if found is None or found["id"] != s["id"]:
                    continue
                plate = plates.partitioner.partition_point(gp.PointOnSphere(lat, lon)).get_feature().get_reconstruction_plate_id()
                assert plate in (101, 701)
                rotation = plates.rotations.get_rotation(float(row["ageMa"]), plate)
                new_lat, new_lon = (rotation * gp.PointOnSphere(lat, lon)).to_lat_lon()
                cell = pbdb.cell_of(new_lon, new_lat)
                want[cell] = want.get(cell, 0) + n
            assert {(q, r): n for q, r, n in row["cells"]} == want
    tortonian = {w["ageMa"]: w["cells"] for w in next(s for s in doc["stages"] if s["id"] == "gts:age:tortonian")["slices"]}
    assert tortonian[5] != tortonian[10]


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
        "pbdb/collections.csv", "pbdb/datainfo.json", "pbdb/oldest-occurrences.csv", "pbdb/taxa-datainfo.json", "pbdb/taxa.csv"]  # the last three: #247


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
    assert report["placed"] == 400


def test_a_collection_with_zero_occurrences_is_placed_but_adds_no_cell(raw, tmp_path):
    before = pbdb.publish(raw, tmp_path / "before")
    path = raw / source.CSV_FILE
    first = path.read_text(encoding="utf-8").splitlines()[1].split(",")
    with open(path, "a", encoding="utf-8", newline="") as fh:
        fh.write(",".join(["999999995", *first[1:3], "0", *first[4:]]) + "\n")  # a fixture row with no occurrence
    after = pbdb.publish(raw, tmp_path / "after")
    assert after["placed"] == before["placed"] + 1 and after["cells"] == before["cells"]
    assert (tmp_path / "after" / pbdb.OUTPUT).read_bytes() == (tmp_path / "before" / pbdb.OUTPUT).read_bytes()


def test_a_collection_with_no_occurrence_count_is_skipped_and_counted_not_fatal(raw, tmp_path):
    path = raw / source.CSV_FILE
    with open(path, "a", encoding="utf-8", newline="") as fh:
        fh.write("999999994,-98.98,31.17,,70.0,66.0\n")
    report = pbdb.publish(raw, tmp_path / "out")
    assert report["no count"] == 1 and report["placed"] == 400 and report["collections"] == 406
    assert "1 no count" in pbdb.report_line(report)


def test_more_than_one_percent_of_the_rows_with_no_occurrence_count_stops_the_build(raw, tmp_path):
    path = raw / source.CSV_FILE
    with open(path, "a", encoding="utf-8", newline="") as fh:
        fh.write("999999994,-98.98,31.17,,70.0,66.0\n" * 5)  # 5 of 410 is 1.2%
    with pytest.raises(pbdb.PbdbError, match=r"5 of 410 collections have no n_occs: more than 1%"):
        pbdb.publish(raw, tmp_path / "out")
    assert not (tmp_path / "out").exists()
    # The limit is "more than 1%": 4 of 409 rows (0.98%) pass. Of 405 rows, 4 would pass and 5 would fail.
    path.write_text(path.read_text(encoding="utf-8").replace("999999994,-98.98,31.17,,70.0,66.0\n", "", 1), encoding="utf-8")
    assert pbdb.publish(raw, tmp_path / "ok")["no count"] == 4


def test_the_document_has_exactly_the_keys_the_layer_reads(built):
    """Review of #234: no schema in packages/schema yet, so the build checks the full key set, the order and the
    cell shape (`check_document`) and the test breaks each rule once."""
    out, _ = built
    doc = doc_of(out)
    pbdb.check_document(doc)
    assert set(doc) == pbdb.DOCUMENT_KEYS and all(set(s) == pbdb.STAGE_KEYS for s in doc["stages"])
    assert all(set(w) == pbdb.SLICE_KEYS for s in doc["stages"] for w in s["slices"])
    assert [s["bAge"] for s in doc["stages"]] == sorted((s["bAge"] for s in doc["stages"]), reverse=True)

    def broken(change):
        copy = json.loads(json.dumps(doc))
        change(copy)
        with pytest.raises(pbdb.PbdbError):
            pbdb.check_document(copy)
    first = lambda d: d["stages"][0]["slices"][0]  # noqa: E731
    two = lambda d: next(s for s in d["stages"] if len(s["slices"]) > 1)  # noqa: E731
    broken(lambda d: d.pop("sliceRule"))
    broken(lambda d: d.update(extra=1))
    broken(lambda d: d["stages"][0].pop("slices"))
    broken(lambda d: d["stages"][0].update(model="muller2019"))  # the old shape
    broken(lambda d: first(d).pop("ageMa"))
    broken(lambda d: d["grid"].pop("antimeridian"))
    broken(lambda d: d["models"]["muller2019"].pop("rangeMa"))
    broken(lambda d: first(d)["cells"].reverse())  # not sorted
    broken(lambda d: first(d)["cells"].append(list(first(d)["cells"][0])))  # repeated
    broken(lambda d: first(d)["cells"].__setitem__(0, [200, 0, 1]))  # not the canonical id
    broken(lambda d: first(d)["cells"][0].__setitem__(2, 0))  # a cell with no occurrences
    broken(lambda d: first(d)["cells"][0].__setitem__(2, 1.5))  # not an integer
    broken(lambda d: first(d).update(occurrences=1))  # the sum is wrong
    broken(lambda d: first(d).update(model="nope"))
    broken(lambda d: first(d).update(cells=[]))  # an empty slice
    schedule = pbdb.slice_schedule(FIXTURES)
    meets = {s["id"]: pbdb.stage_slices(s, regions_of(schedule)) for s in pbdb.read_stages(FIXTURES)}
    pbdb.check_document(doc, schedule, meets)

    def broken_with(change):
        copy = json.loads(json.dumps(doc))
        change(copy)
        with pytest.raises(pbdb.PbdbError):
            pbdb.check_document(copy, schedule, meets)
    broken_with(lambda d: first(d).update(model="muller2019" if first(d)["model"] != "muller2019" else "merdith2021"))  # not the model of that slice
    broken_with(lambda d: first(d).update(ageMa=10 if first(d)["ageMa"] != 10 else 5))  # not a slice the stage meets (or the wrong model)
    broken_with(lambda d: d["stages"][0]["slices"][0].update(ageMa=999, model="muller2019"))  # not in the schedule
    broken(lambda d: two(d)["slices"].reverse())  # oldest first
    broken(lambda d: two(d)["slices"].append(dict(two(d)["slices"][0])))  # one age twice
    broken(lambda d: d["stages"].reverse())  # youngest first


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


def test_a_file_that_breaks_its_schema_stops_the_build(tmp_path, monkeypatch):
    # A source id that is not an id: `check_document` only counts keys, the FossilOccurrences schema (#252) reads the value.
    monkeypatch.setattr(pbdb, "PBDB_ID", "Not An Id")
    out = tmp_path / "out"
    with pytest.raises(pbdb.PbdbError, match=r"pbdb/occurrences\.json breaks its FossilOccurrences schema: /sourceId"):
        pbdb.publish(FIXTURES, out)
    assert not (out / pbdb.OUTPUT).exists()
