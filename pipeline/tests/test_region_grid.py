"""The macro-region grid, `pipeline/publish/regions.py` (issue #148, design 3.7, AC-19).

"Equals regions.py" means: each cell holds the region `RegionIndex.region_of` assigns to the cell centre.
`regionAt` in the browser returns the region of the cell holding a point, so a point near a border or at
sea between two regions may differ from `region_of` at the exact point. The shared table records both.
All runs use the committed Natural Earth 1:110m admin-0 fixture, offline. That two runs give the same
bytes is proven by `test_determinism.py`, which builds twice with different hash seeds and compares
`regions.json` byte for byte; a third grid run here would add its time for no extra proof.
"""

import json
import random

import pytest

from pipeline.fetch import regions
from pipeline.fetch.sources import FIXTURES
from pipeline.publish import regions as region_grid
from pipeline.schema import validate_document



@pytest.fixture(scope="module")
def features() -> list[dict]:
    return region_grid.features_of(FIXTURES)


@pytest.fixture(scope="module")
def index(features) -> regions.RegionIndex:
    return regions.RegionIndex(features)


@pytest.fixture(scope="module")
def cells(features) -> list[str]:
    return region_grid.grid(features)


def test_every_sampled_cell_holds_region_of_at_its_centre(index, cells):
    lon, lat = region_grid.centres()
    picked = sorted(set(random.Random(148).sample(range(len(cells)), 5000))
                    | {region_grid.cell_of(x, y) for x, y in region_grid.sample_points()}
                    | {region_grid.cell_of(x, y) for _, x, y in region_grid.NAMED})  # poles, antimeridian, Tonga
    differ = [c for c in picked if index.region_of(float(lon[c]), float(lat[c])) != cells[c]]
    assert differ == []
    assert len(picked) > 5000


def test_the_document_is_valid_and_every_row_covers_the_globe(cells):
    doc = region_grid.document(cells)
    assert validate_document(doc) == []
    record = doc["records"][0]
    assert len(record["runs"]) == region_grid.ROWS
    assert all(sum(row[1::2]) == region_grid.COLUMNS for row in record["runs"])
    assert {record["regions"][i] for row in record["runs"] for i in row[0::2]} == set(regions.REGIONS)
    assert record["sources"] == ["src:naturalearth"]


def test_the_committed_table_is_current(index, cells):
    """Rewrite it with `python -m pipeline.publish.regions --write-table`."""
    expected = region_grid.table(index, cells)
    text = region_grid.TABLE.read_text(encoding="utf-8").replace("\r\n", "\n")
    committed = json.loads(text)
    assert region_grid.table_text(committed) == text  # the layout `--write-table` writes, one point per line
    # `math.asin` may differ in the last digit between Windows and Linux, so only `lat` has a tolerance.
    for row in expected["sample"]:
        row["lat"] = pytest.approx(row["lat"], rel=0, abs=1e-12)
    assert committed == expected


def test_the_sample_meets_the_exact_point_floor_and_the_mid_atlantic_centre_takes_the_nearest_region(index, cells):
    sample = region_grid.table(index, cells)["sample"]
    assert len(sample) == 501
    same = sum(p["cellRegion"] == p["exactRegion"] for p in sample)
    assert same >= region_grid.EXACT_FLOOR
    # The mid-Atlantic is more than 500 km from any country: it takes the nearest region (AC-19).
    assert sample[-1] == {"lon": -40.0, "lat": 30.0, "cell": region_grid.cell_of(-40.0, 30.0),
                          "cellRegion": "northern-america", "exactRegion": "northern-america"}


@pytest.mark.parametrize("lon, lat, row, column", [
    (-180.0, 90.0, 0, 0),
    (180.0, 0.0, 180, 0),  # 180 wraps to -180
    (179.999, 0.0, 180, 719),
    (540.25, 0.0, 180, 0),  # past the antimeridian on the flat map
    (-180.5, 0.0, 180, 719),
    (0.5, 45.0, 90, 361),  # a cell edge belongs to the cell east and south of it
    (0.0, -90.0, 359, 360),  # the south pole is in the last row
    (0.0, 95.0, 0, 360),  # a latitude past the pole is clamped
])
def test_cell_of_wraps_the_longitude_and_clamps_the_latitude(lon, lat, row, column):
    assert region_grid.cell_of(lon, lat) == row * region_grid.COLUMNS + column


def test_the_build_line_names_the_file_size_and_runs():
    assert region_grid.report_line({"bytes": 12854, "runs": 2212}) == \
        "regions.json: 12,854 B, 2,212 runs over 360 rows of 720 cells"


@pytest.mark.parametrize("mutate, kind", [
    (lambda r: r["runs"][0].append(3), "region-grid"),  # odd length
    (lambda r: r["runs"].__setitem__(0, [10, 720]), "region-grid"),  # no such region
    (lambda r: r["runs"].__setitem__(0, [1, 0, 2, 720]), "region-grid"),  # a zero count
    (lambda r: r["runs"].__setitem__(0, [1, 360, 1, 360]), "region-grid"),  # neighbours share an index
    (lambda r: r["runs"].__setitem__(0, [1, 719]), "region-grid"),  # short row
    (lambda r: r["regions"].reverse(), "schema"),
    (lambda r: r.__setitem__("cellDegrees", 1), "schema"),
])
def test_the_validator_rejects_a_broken_grid(cells, mutate, kind):
    doc = region_grid.document(cells)
    mutate(doc["records"][0])
    assert {e["kind"] for e in validate_document(doc)} == {kind}


def test_the_validator_rejects_two_records(cells):
    doc = region_grid.document(cells)
    doc["records"].append(doc["records"][0])
    assert {e["kind"] for e in validate_document(doc)} == {"region-grid"}


def test_check_all_reports_the_cells_and_the_sample(monkeypatch, cells):
    """`--check-all` on the real grid takes about a minute, so this runs it on the cached grid."""
    monkeypatch.setattr(region_grid, "grid", lambda features: cells)
    lines = region_grid.check_all(FIXTURES)
    assert lines[0].endswith("259,200 of 259,200 cells equal region_of at their centre")
    assert lines[1] == "499 of 501 sample points equal region_of at the exact point (floor 495)"
    assert len(lines) == 5 and lines[-1] == "ok"


def test_check_all_fails_on_a_cell_that_differs(monkeypatch, cells):
    changed = list(cells)
    changed[0] = "oceania" if changed[0] != "oceania" else "europe"
    monkeypatch.setattr(region_grid, "grid", lambda features: changed)
    lines = region_grid.check_all(FIXTURES)
    assert "first differing cells [0]" in lines[0] and lines[-1] == "FAILED"


def test_a_failed_validation_fails_the_writer(monkeypatch, cells):
    monkeypatch.setattr(region_grid, "COLUMNS", 719)  # rows no longer sum to the schema's 720
    with pytest.raises(region_grid.RegionGridError, match=r"^regions.json is invalid"):
        region_grid.document(cells[:719 * 360])
