"""DIORAMA's ten macro-regions (design 3.7), looked up from Natural Earth admin-0 countries.

`SUBREGION_TO_REGION` maps the `SUBREGION` field of Natural Earth 1:110m admin-0 countries v5.1.2
to the region IDs of `packages/schema` (`REGIONS`). Natural Earth takes `SUBREGION` from the UN M49
geoscheme (https://unstats.un.org/unsd/methodology/m49/); the grouping is design 3.7's table. Issue
#49 creates the table and #50 reuses it. Every `SUBREGION` value in the locked file is listed, so a
new value fails the lookup instead of being guessed. Natural Earth's two values outside M49,
"Antarctica" and "Seven seas (open ocean)", have no region: a point there takes the nearest
country's region, like a point at sea.

Modern countries are a lookup key only; they are never drawn (design 3.4).
"""

import math

import numpy as np
import shapely
import shapely.ops
from shapely.geometry import shape

from .http import FetchError

ADMIN0_LAYER = "ne_110m_admin_0_countries"

REGIONS = ("europe", "west-asia-north-africa", "sub-saharan-africa", "central-asia", "south-asia",
           "east-asia", "southeast-asia", "northern-america", "latin-america-caribbean", "oceania")

SUBREGION_TO_REGION: dict[str, str | None] = {
    "Northern Europe": "europe",
    "Western Europe": "europe",
    "Southern Europe": "europe",
    "Eastern Europe": "europe",
    "Western Asia": "west-asia-north-africa",
    "Northern Africa": "west-asia-north-africa",
    "Eastern Africa": "sub-saharan-africa",
    "Middle Africa": "sub-saharan-africa",
    "Southern Africa": "sub-saharan-africa",
    "Western Africa": "sub-saharan-africa",
    "Central Asia": "central-asia",
    "Southern Asia": "south-asia",
    "Eastern Asia": "east-asia",
    "South-Eastern Asia": "southeast-asia",
    "Northern America": "northern-america",
    "Caribbean": "latin-america-caribbean",
    "Central America": "latin-america-caribbean",
    "South America": "latin-america-caribbean",
    "Australia and New Zealand": "oceania",
    "Melanesia": "oceania",
    "Micronesia": "oceania",
    "Polynesia": "oceania",
    "Antarctica": None,
    "Seven seas (open ocean)": None,
}

EARTH_RADIUS_KM = 6371.0088
NEAREST_CANDIDATES = 8


class RegionError(FetchError):
    pass


def haversine_km(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(min(1.0, math.sqrt(a)))


class RegionIndex:
    """Point to macro-region, from the admin-0 features (design 3.7).

    A point inside a country with a region takes it. Any other point (at sea, in Antarctica) takes the
    region of the nearest such country by great-circle distance to its nearest boundary point. The
    candidates are the `NEAREST_CANDIDATES` nearest in degrees, so the result is approximate near the
    poles and the antimeridian.
    """

    def __init__(self, features: list[dict]):
        geoms, regions = [], []
        for f in features:
            sub = f["properties"].get("SUBREGION")
            if sub not in SUBREGION_TO_REGION:
                raise RegionError(f"{f['properties'].get('ADMIN')}: SUBREGION {sub!r} is not in the table")
            region = SUBREGION_TO_REGION[sub]
            if region is not None and f.get("geometry"):
                geoms.append(shape(f["geometry"]))
                regions.append(region)
        self.geoms = np.array(geoms, dtype=object)
        self.regions = regions
        self.tree = shapely.STRtree(self.geoms)

    def region_of(self, lon: float, lat: float) -> str:
        point = shapely.Point(lon, lat)
        inside = self.tree.query(point, predicate="intersects")
        if len(inside):
            return self.regions[int(min(inside))]
        degrees = shapely.distance(point, self.geoms)
        best = None
        for i in np.argsort(degrees, kind="stable")[:NEAREST_CANDIDATES]:
            near = shapely.ops.nearest_points(self.geoms[i], point)[0]
            d = haversine_km(lon, lat, near.x, near.y)
            if best is None or d < best[0]:
                best = (d, self.regions[int(i)])
        return best[1]
