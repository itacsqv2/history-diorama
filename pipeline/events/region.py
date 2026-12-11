"""The macro-region of a point or of a linked country (issue #51, design 3.7).

`Regions` wraps `pipeline/fetch/regions.RegionIndex`, which #49 ships, over the Natural Earth 1:110m
admin-0 countries of the build's raw folder:

- `of_point` gives the region of the country containing the point. A point at sea, or in a country with
  no region ("Antarctica", "Seven seas (open ocean)"), takes the region of the nearest country with one.
  That is design 3.7's rule: the nearest country within 500 km, else the nearest region, because every
  region is a union of countries.
- `of_country` maps a Wikidata QID through the countries' `WIKIDATAID` field (amendment of 2026-12-10,
  cross-region reach). A country with no region maps to None.

The build fails only on a `SUBREGION` value missing from `regions.SUBREGION_TO_REGION`; the error names
the country and the value. Countries are a lookup key only and are never published.
"""

from pathlib import Path

from pipeline.fetch import regions
from pipeline.fetch.sources import find_file, natural_earth_file, read_geojson


class Regions:
    def __init__(self, features: list[dict]):
        self.index = regions.RegionIndex(features)  # raises RegionError on an unknown SUBREGION
        self.by_qid: dict[str, str] = {}
        for f in features:
            p = f["properties"]
            region = regions.SUBREGION_TO_REGION[p.get("SUBREGION")]
            if p.get("WIKIDATAID") and region is not None:
                self.by_qid[p["WIKIDATAID"]] = region
        self._points: dict[tuple[float, float], str] = {}

    def of_point(self, lon: float, lat: float) -> str:
        key = (lon, lat)
        if key not in self._points:
            self._points[key] = self.index.region_of(lon, lat)
        return self._points[key]

    def of_country(self, qid: str) -> str | None:
        return self.by_qid.get(qid)


def load(raw: Path) -> Regions:
    """The regions of the admin-0 file in `raw`, a snapshot folder or the fixtures."""
    return Regions(read_geojson(find_file(raw, natural_earth_file(regions.ADMIN0_LAYER)))["features"])
