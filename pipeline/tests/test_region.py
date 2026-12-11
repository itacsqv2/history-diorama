"""Macro-region lookup of the event stage, `pipeline/events/region.py` (issue #51, design 3.7).

All points run on the committed Natural Earth 1:110m admin-0 fixture, offline.
"""

import copy

import pytest

from pipeline.events import region
from pipeline.fetch import regions
from pipeline.fetch.sources import FIXTURES, natural_earth_file, read_geojson


@pytest.fixture(scope="module")
def features() -> list[dict]:
    return read_geojson(FIXTURES / f"{natural_earth_file(regions.ADMIN0_LAYER)}.zip")["features"]


@pytest.fixture(scope="module")
def lookup(features) -> region.Regions:
    return region.Regions(features)


def test_load_reads_the_admin0_file_of_the_raw_folder(lookup):
    assert region.load(FIXTURES).by_qid == lookup.by_qid


@pytest.mark.parametrize("name, lon, lat, expected", [
    ("Milan", 9.19, 45.464, "europe"),
    ("Cairo", 31.236, 30.044, "west-asia-north-africa"),
    # The Tyrrhenian Sea, about 100 km off Italy: the nearest country within 500 km.
    ("Tyrrhenian Sea", 12.0, 40.0, "europe"),
    # The mid-Atlantic: the nearest country is Canada (Newfoundland, about 2,170 km; Morocco about
    # 2,470 km), beyond 500 km, so the point takes the nearest region.
    ("mid-Atlantic", -40.0, 30.0, "northern-america"),
    # Tonga is not in the 1:110m file: the nearest country is Fiji, about 715 km away.
    ("Tonga", -175.2, -21.13, "oceania"),
])
def test_a_point_takes_the_region_of_its_country_or_the_nearest_one(lookup, name, lon, lat, expected):
    assert lookup.of_point(lon, lat) == expected, name


def test_a_point_in_antarctica_is_treated_like_a_point_at_sea(lookup):
    """Antarctica has no region (amendment of 2026-12-10), so the point takes the nearest country's."""
    assert lookup.of_point(0.0, -80.0) in regions.REGIONS


def test_a_country_qid_maps_through_wikidataid(lookup):
    assert lookup.of_country("Q38") == "europe"  # Italy
    assert lookup.of_country("Q79") == "west-asia-north-africa"  # Egypt
    assert lookup.of_country("Q51") is None  # Antarctica: no region
    assert lookup.of_country("Q900000001") is None  # not a country


def test_an_unknown_subregion_fails_and_names_it(features):
    changed = copy.deepcopy(features)
    changed[0]["properties"]["SUBREGION"] = "Atlantis"
    with pytest.raises(regions.RegionError) as e:
        region.Regions(changed)
    assert "'Atlantis'" in str(e.value) and changed[0]["properties"]["ADMIN"] in str(e.value)
