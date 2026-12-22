"""The Itiner-e refresh (issue #270 PR 3): the licence and version check, the pinned file, and the reduction.

No test touches the network. The checks run on small answers shaped like DataCite's and Zenodo's; the reduction runs on a
synthetic FeatureCollection in EPSG:3395.
"""

import copy
import math

import pytest

from pipeline.fetch import roads as source
from pipeline.fetch.http import FetchError

DATACITE = {"data": {"attributes": {"version": source.VERSION, "rightsList": [{"rights": "CC BY 4.0", "rightsUri": source.RIGHTS_URI}]}}}
RECORD = {"files": [{"key": source.FILE_NAME, "size": source.FILE_BYTES, "checksum": f"md5:{source.FILE_MD5}"}]}


def test_the_record_that_is_still_cc_by_4_with_the_pinned_version_and_file_passes():
    source.check_record(DATACITE, RECORD)


@pytest.mark.parametrize("rights", [[], [{"rightsUri": "https://creativecommons.org/licenses/by-nc/4.0/"}],
                                    [{"rightsUri": source.RIGHTS_URI}, {"rightsUri": "https://example.org/"}]])
def test_a_licence_that_is_not_exactly_cc_by_4_stops_the_refresh(rights):
    doc = copy.deepcopy(DATACITE)
    doc["data"]["attributes"]["rightsList"] = rights
    with pytest.raises(FetchError, match="rights"):
        source.check_record(doc, RECORD)


def test_a_new_version_stops_the_refresh_until_someone_pins_it():
    doc = copy.deepcopy(DATACITE)
    doc["data"]["attributes"]["version"] = "1.4"
    with pytest.raises(FetchError, match="pinned to"):
        source.check_record(doc, RECORD)


@pytest.mark.parametrize("change", [{"size": 1}, {"checksum": "md5:" + "0" * 32}, {"key": "other.geojson"}])
def test_a_file_that_is_not_the_pinned_one_stops_the_refresh(change):
    record = copy.deepcopy(RECORD)
    record["files"][0].update(change)
    with pytest.raises(FetchError, match="does not list"):
        source.check_record(DATACITE, record)


def test_the_pinned_hashes_have_the_right_lengths_and_the_url_names_the_record():
    assert len(source.FILE_MD5) == 32 and len(source.FILE_SHA256) == 64
    assert source.FILE_URL.startswith(f"https://zenodo.org/api/records/{source.RECORD}/files/")
    assert source.DOI.endswith(str(source.RECORD))


# --- The projection -----------------------------------------------------------------------------

def mercator(lon: float, lat: float) -> tuple[float, float]:
    """EPSG:3395 forward, to build the test input."""
    phi = math.radians(lat)
    s = source._E * math.sin(phi)
    return source._A * math.radians(lon), source._A * math.log(math.tan(math.pi / 4 + phi / 2) * ((1 - s) / (1 + s)) ** (source._E / 2))


@pytest.mark.parametrize("lon,lat", [(0.0, 0.0), (12.4964, 41.9028), (-5.81, 35.79), (35.2, 31.8), (-9.1, 38.7), (44.4, 33.3)])
def test_the_inverse_of_mercator_returns_the_point(lon, lat):
    x, y = mercator(lon, lat)
    got = source.unproject(x, y)
    assert got == pytest.approx((lon, lat), abs=1e-9)


# --- The reduction ------------------------------------------------------------------------------

def feature(fid, coords, *, name="A-B", kind=1, grade="Conjectured", lower=9999.0, upper=9999.0, period=None):
    xy = [[*mercator(lon, lat), 10.0] for lon, lat in coords]
    return {"type": "Feature", "properties": {"InLine_FID": fid, "Name": name, "Route_Type": kind, "Segment_s": grade,
                                              "Lower_Date": lower, "Upper_Date": upper, "Cons_per_e": period},
            "geometry": {"type": "MultiLineString", "coordinates": [xy]}}


def collection(*features, crs="urn:ogc:def:crs:EPSG::3395"):
    return {"type": "FeatureCollection", "crs": {"type": "name", "properties": {"name": crs}}, "features": list(features)}


STRAIGHT = [(12.0, 41.0), (12.01, 41.01), (12.02, 41.02), (12.1, 41.1)]


def test_a_section_becomes_one_row_with_wgs84_lines_rounded_to_a_thousandth():
    rows, dropped = source.reduce_features(collection(feature(5, STRAIGHT, name=" Roma-Ostia ", kind=2, grade="Certain", lower=-44.0, upper=300.0)))
    assert dropped == 0
    (fid, name, kind, grade, lower, upper, period, lines), = rows
    assert (fid, name, kind, grade, lower, upper, period) == (5, "Roma-Ostia", "main", "certain", -44, 300, None)
    assert lines[0][0] == [12.0, 41.0] and lines[0][-1] == [12.1, 41.1]
    assert all(isinstance(v, float) and round(v, 3) == v for p in lines[0] for v in p)


def test_a_straight_road_loses_its_middle_vertices_to_the_simplification():
    rows, _ = source.reduce_features(collection(feature(1, STRAIGHT)))
    assert len(rows[0][7][0]) == 2


def test_a_bend_larger_than_the_tolerance_is_kept():
    bend = [(12.0, 41.0), (12.05, 41.1), (12.1, 41.0)]
    rows, _ = source.reduce_features(collection(feature(1, bend)))
    assert len(rows[0][7][0]) == 3


def test_a_stub_that_collapses_to_a_point_is_left_out_and_counted():
    stub = [(12.0, 41.0), (12.00001, 41.00001)]
    rows, dropped = source.reduce_features(collection(feature(1, STRAIGHT), feature(2, stub)))
    assert [r[0] for r in rows] == [1] and dropped == 1


def test_rows_are_sorted_by_id_whatever_the_order_of_the_file():
    rows, _ = source.reduce_features(collection(feature(9, STRAIGHT), feature(3, STRAIGHT)))
    assert [r[0] for r in rows] == [3, 9]


@pytest.mark.parametrize("bad,match", [
    (collection(feature(1, STRAIGHT), crs="urn:ogc:def:crs:EPSG::4326"), "EPSG:3395"),
    (collection(), "features"),
    (collection(feature(1, STRAIGHT), feature(1, STRAIGHT)), "id"),
    (collection(feature(1, STRAIGHT, grade="Probable")), "certainty"),
    (collection(feature(1, STRAIGHT, kind=7)), "class"),
    (collection(feature(1, STRAIGHT, name="  ")), "name"),
    (collection(feature(1, STRAIGHT, lower="46 CE")), "Lower_Date"),
    (collection(feature(1, STRAIGHT, upper="unknown")), "Upper_Date"),
    (collection(feature(1, STRAIGHT, lower=46.5)), "Lower_Date"),
    (collection(feature(1, STRAIGHT, upper=None)), "Upper_Date"),
    (collection(feature(1, STRAIGHT, lower=True)), "Lower_Date"),
    (collection(feature(1, STRAIGHT, period=46)), "Cons_per_e"),
])
def test_a_file_the_reduction_does_not_know_stops_the_refresh(bad, match):
    with pytest.raises(FetchError, match=match):
        source.reduce_features(bad)


def test_the_construction_period_is_kept_as_text_and_a_blank_one_is_none():
    rows, _ = source.reduce_features(collection(feature(1, STRAIGHT, period=" Claudius (46 CE) "), feature(2, STRAIGHT, period="  "),
                                                feature(3, STRAIGHT)))
    assert [r[6] for r in rows] == ["Claudius (46 CE)", None, None]


def test_a_missing_date_field_is_no_date():
    f = feature(1, STRAIGHT)
    del f["properties"]["Lower_Date"]
    rows, _ = source.reduce_features(collection(f))
    assert rows[0][4] == source.NO_DATE


def test_a_section_that_is_not_a_multilinestring_stops_the_refresh():
    f = feature(1, STRAIGHT)
    f["geometry"]["type"] = "Polygon"
    with pytest.raises(FetchError, match="MultiLineString"):
        source.reduce_features(collection(f))


def test_the_source_record_credits_the_authors_and_cites_the_paper():
    rec = source.SOURCE
    assert rec["license"] == "CC-BY-4.0" and rec["id"] == "src:itinere"
    assert "Brughmans" in rec["attribution"] and source.PAPER_DOI in rec["citation"]


def test_the_source_record_has_the_records_exact_title_and_the_full_paper_citation():
    rec = source.SOURCE
    assert rec["title"] == "A High-Resolution Dataset of Roads of the Roman Empire: Itiner-e static version 2024"
    # All 20 authors of the paper, then the journal, volume and article number.
    assert rec["citation"].startswith("de Soto, P., Pažout, A., Brughmans, T., Vahlstrup, P. B.") and "Weissova, B." in rec["citation"]
    for family in ("de Soto", "Brughmans", "Vahlstrup", "Auir", "Bongers", "Christoffersen", "Johansen", "Lewis", "Massa", "Redon", "Renda",
                   "Verhagen", "Weissova"):
        assert family in rec["citation"]
    assert "Scientific Data 12, 1731 (2025)" in rec["citation"] and "et al" not in rec["citation"]
