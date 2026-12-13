"""The macro-region grid, `regions.json` (issue #148; design 3.5, 3.7; AC-19).

The browser needs the macro-region of the map centre. This writer publishes a 0.5-degree grid (720 x 360
cells) whose every cell holds the region `pipeline/fetch/regions.RegionIndex.region_of` assigns to the
cell centre, the sea rule included. `regionAt` in `packages/schema/src/regionGrid.ts` reads it. "Equals
regions.py" therefore means: the region of the centre of the cell that holds the point. A point near a
border, or at sea where two regions are about equally near, may differ from `region_of` at the exact point.

The envelope is `RegionGrid` (packages/schema): one record with the grid shape, `regions` (the order of
`REGIONS`) and `runs`, one flat `[regionIndex, count, ...]` run list per row from north to south.
`sources` names Natural Earth, whose admin-0 countries are the lookup key; no country is published.

`grid` computes the same result as calling `region_of` on every cell centre, which takes about 80 s one
cell at a time. Land cells come from one bulk STRtree query that keeps `region_of`'s smallest-index rule.
Sea cells (about three quarters) run `region_of`'s nearest rule on blocks of points, split across a
process pool and joined in block order: the same GEOS distances for every country that can be a
candidate (`_degrees`), the same stable sort, the same shortest lines and the same `haversine_km`, so
every value and tie matches. `pipeline/tests/test_region_grid.py` proves it against `region_of`, and that
two runs give the same bytes.

`python -m pipeline.publish.regions --write-table` rewrites the shared test table
`packages/schema/fixtures/region-grid-points.json` from the fixture admin-0 file. pytest fails while the
committed table is stale, and Vitest checks `regionAt` against it.

`python -m pipeline.publish.regions --check-all <raw folder>` is the opt-in full check, too slow for
verify (about 50 s on the fixtures, over 2 minutes on a snapshot): it compares every cell of `grid` with
`region_of` at its centre, and prints how many of the 501 table points agree with `region_of` at the
exact point, listing the misses. It exits 1 on any cell that differs or a count below `EXACT_FLOOR`.
`<raw folder>` is `fixtures/raw` or an extracted snapshot such as `data/raw/diorama-raw-2026-12-11`.
"""

import argparse
import json
import math
import os
import random
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import shapely

from pipeline import canonical, offline
from pipeline.fetch import regions
from pipeline.fetch.sources import FIXTURES, ROOT, find_file, natural_earth_file, read_geojson
from pipeline.schema import validate_document

PATH = "regions.json"
CELL_DEGREES = 0.5
WEST, NORTH = -180.0, 90.0
COLUMNS, ROWS = 720, 360
SOURCES = ["src:naturalearth"]
BLOCK = 4096  # sea cells per task: 4,096 x 175 countries of float64 is under 6 MB per matrix
WORKERS = 8

TABLE = ROOT / "packages" / "schema" / "fixtures" / "region-grid-points.json"
TABLE_SEED = 148
EXACT_FLOOR = 495  # of the 501 sample points, the lead's floor for agreement at the exact point (#148, D1)
TABLE_SAMPLE = 500
MID_ATLANTIC = (-40.0, 30.0)
NAMED = [  # (name, lon, lat): fixed places and the edges of the cell rule
    ("Milan", 9.19, 45.464),
    ("Cairo", 31.236, 30.044),
    ("Tyrrhenian Sea", 12.0, 40.0),
    ("Tonga", -175.2, -21.13),
    ("north pole", 0.0, 90.0),
    ("south pole", 0.0, -90.0),
    ("antimeridian east", 180.0, 0.0),
    ("antimeridian west", -180.0, 0.0),
    ("cell corner", 0.5, 45.0),
]


class RegionGridError(Exception):
    pass


def centres() -> tuple[np.ndarray, np.ndarray]:
    """The cell centres' longitudes and latitudes, row-major from the north-west corner."""
    lons = WEST + CELL_DEGREES / 2 + CELL_DEGREES * np.arange(COLUMNS)
    lats = NORTH - CELL_DEGREES / 2 - CELL_DEGREES * np.arange(ROWS)
    lon, lat = np.meshgrid(lons, lats)
    return lon.ravel(), lat.ravel()


def cell_of(lon: float, lat: float) -> int:
    """The cell index of a point, as `regionCell` in TypeScript computes it: the longitude wraps into
    [-180, 180) with JavaScript's `%` (`math.fmod`), the latitude is clamped to [-90, 90], a point on an
    edge belongs to the cell east or south of it, and the south pole to the last row."""
    x = math.fmod(math.fmod(lon - WEST, 360) + 360, 360)
    column = min(math.floor(x / CELL_DEGREES), COLUMNS - 1)
    row = min(math.floor((NORTH - min(max(lat, -90.0), 90.0)) / CELL_DEGREES), ROWS - 1)
    return row * COLUMNS + column


def _degrees(index: regions.RegionIndex, points: np.ndarray) -> np.ndarray:
    """The planar distance in degrees from each point to each country, as `region_of` computes it, except
    that a country that cannot be among the `NEAREST_CANDIDATES` nearest gets infinity.

    GEOS distances are the slow part, so only the needed ones are computed. A country's bounding box gives
    a lower bound on its distance. The exact distances to the `NEAREST_CANDIDATES` countries with the
    lowest bounds give an upper bound on the true `NEAREST_CANDIDATES`-th distance. A country whose lower
    bound is above it is farther than that many countries, so it can be in no point's candidates. The
    countries kept get their exact GEOS distance, so the stable sort sees the same values and ties."""
    n = regions.NEAREST_CANDIDATES
    x, y = shapely.get_x(points)[:, None], shapely.get_y(points)[:, None]
    minx, miny, maxx, maxy = (b[None, :] for b in shapely.bounds(index.geoms).T)
    dx, dy = np.maximum(np.maximum(minx - x, x - maxx), 0), np.maximum(np.maximum(miny - y, y - maxy), 0)
    lower = np.hypot(dx, dy) * (1 - 1e-9) - 1e-9  # a margin, so float rounding never lifts it over the truth
    out = np.full(lower.shape, np.inf)
    rows = np.arange(len(points))[:, None]
    first = np.argpartition(lower, n - 1, axis=1)[:, :n] if lower.shape[1] > n else np.broadcast_to(
        np.arange(lower.shape[1]), (len(points), lower.shape[1]))
    out[rows, first] = shapely.distance(points[:, None], index.geoms[first])
    upper = out[rows, first].max(axis=1, keepdims=True)
    need = (lower <= upper) & np.isinf(out)
    p, g = np.nonzero(need)
    out[p, g] = shapely.distance(points[p], index.geoms[g])
    return out


def _nearest(index: regions.RegionIndex, points: np.ndarray) -> list[str]:
    """`region_of`'s rule for points inside no country, on a block of points at once."""
    degrees = _degrees(index, points)
    candidates = np.argsort(degrees, axis=1, kind="stable")[:, :regions.NEAREST_CANDIDATES]
    lines = shapely.shortest_line(index.geoms[candidates], points[:, None])
    near_x = shapely.get_x(shapely.get_point(lines, 0))
    near_y = shapely.get_y(shapely.get_point(lines, 0))
    out = []
    for p, point in enumerate(points):
        lon, lat = point.x, point.y
        best = None
        for c, i in enumerate(candidates[p]):
            d = regions.haversine_km(lon, lat, float(near_x[p, c]), float(near_y[p, c]))
            if best is None or d < best[0]:
                best = (d, index.regions[int(i)])
        out.append(best[1])
    return out


_worker_index: regions.RegionIndex | None = None
_worker_centres: tuple[np.ndarray, np.ndarray] | None = None


def _start_worker(features: list[dict]) -> None:
    global _worker_index, _worker_centres
    offline.install()
    _worker_index = regions.RegionIndex(features)
    _worker_centres = centres()


def _sea_block(cells: np.ndarray) -> list[str]:
    lon, lat = _worker_centres
    return _nearest(_worker_index, shapely.points(lon[cells], lat[cells]))


def grid(features: list[dict]) -> list[str]:
    """The region of every cell centre, row-major: `RegionIndex(features).region_of` on each, computed in
    bulk. Sea cells run on `WORKERS` processes, at most the CPU count, and come back in block order."""
    index = regions.RegionIndex(features)
    points = shapely.points(*centres())
    inside, tree = index.tree.query(points, predicate="intersects")
    first = np.full(points.size, len(index.regions))
    np.minimum.at(first, inside, tree)  # region_of takes the smallest index among the countries hit
    out = [index.regions[int(i)] if i < len(index.regions) else "" for i in first]
    sea = np.flatnonzero(first == len(index.regions))
    blocks = [sea[start:start + BLOCK] for start in range(0, sea.size, BLOCK)]
    with ProcessPoolExecutor(min(WORKERS, os.cpu_count() or 1), initializer=_start_worker, initargs=(features,)) as pool:
        found = list(pool.map(_sea_block, blocks))
    for block, block_regions in zip(blocks, found):
        for cell, region in zip(block, block_regions):
            out[int(cell)] = region
    return out


def runs(cells: list[str]) -> list[list[int]]:
    """Each row's `[regionIndex, count, ...]` run list, indices into `regions.REGIONS`."""
    position = {r: i for i, r in enumerate(regions.REGIONS)}
    out = []
    for j in range(ROWS):
        row: list[int] = []
        for region in cells[j * COLUMNS:(j + 1) * COLUMNS]:
            if row and row[-2] == position[region]:
                row[-1] += 1
            else:
                row += [position[region], 1]
        out.append(row)
    return out


def document(cells: list[str]) -> dict:
    """The `RegionGrid` envelope of `cells`. Fails on any validator error."""
    doc = {"schemaVersion": 1, "kind": "RegionGrid", "records": [{
        "cellDegrees": CELL_DEGREES, "west": int(WEST), "north": int(NORTH), "columns": COLUMNS, "rows": ROWS,
        "regions": list(regions.REGIONS), "runs": runs(cells), "sources": SOURCES,
    }]}
    errors = validate_document(doc)
    if errors:
        raise RegionGridError(f"{PATH} is invalid: {errors[:3]}")
    return doc


def features_of(raw: Path) -> list[dict]:
    """The admin-0 countries in `raw`, a snapshot folder or the fixtures."""
    return read_geojson(find_file(raw, natural_earth_file(regions.ADMIN0_LAYER)))["features"]


def publish(raw: Path, out: Path) -> dict:
    """Writes `out/regions.json` from the admin-0 file in `raw`. Returns `{"runs", "bytes"}`."""
    doc = document(grid(features_of(raw)))
    canonical.write(out / PATH, doc)
    return {"runs": sum(len(r) // 2 for r in doc["records"][0]["runs"]), "bytes": (out / PATH).stat().st_size}


def report_line(counts: dict) -> str:
    return f"{PATH}: {counts['bytes']:,} B, {counts['runs']:,} runs over {ROWS} rows of {COLUMNS} cells"


def sample_points(seed: int = TABLE_SEED, n: int = TABLE_SAMPLE) -> list[tuple[float, float]]:
    """`n` seeded points uniform on the sphere, then the mid-Atlantic centre of AC-19."""
    rng = random.Random(seed)
    points = []
    for _ in range(n):
        lon = rng.uniform(-180, 180)
        lat = math.degrees(math.asin(rng.uniform(-1, 1)))
        points.append((lon, lat))
    return [*points, MID_ATLANTIC]


def table(index: regions.RegionIndex, cells: list[str]) -> dict:
    """The shared test table: for each point its cell, the cell's region (`cellRegion`, which `regionAt` must
    return) and `region_of` at the exact point (`exactRegion`)."""
    def entry(lon: float, lat: float, name: str | None = None) -> dict:
        cell = cell_of(lon, lat)
        row = {"lon": lon, "lat": lat, "cell": cell, "cellRegion": cells[cell], "exactRegion": index.region_of(lon, lat)}
        return {"name": name, **row} if name else row
    return {
        "note": "Written by `python -m pipeline.publish.regions --write-table` from the fixture admin-0 file (#148).",
        "sample": [entry(lon, lat) for lon, lat in sample_points()],
        "named": [entry(lon, lat, name) for name, lon, lat in NAMED],
    }


def table_text(t: dict) -> str:
    """The table as JSON with one point per line, so a diff shows the points that changed."""
    def lines(rows: list[dict]) -> str:
        return ",\n".join(f"    {json.dumps(r, ensure_ascii=False)}" for r in rows)
    return (f'{{\n  "note": {json.dumps(t["note"])},\n  "sample": [\n{lines(t["sample"])}\n  ],\n'
            f'  "named": [\n{lines(t["named"])}\n  ]\n}}\n')


def fixture_table() -> str:
    features = features_of(FIXTURES)
    return table_text(table(regions.RegionIndex(features), grid(features)))


def check_all(raw: Path) -> list[str]:
    """The full check on the admin-0 file in `raw`: every cell against `region_of` at its centre, then the
    501 sample points at the exact point. Returns the report lines; the last line is `ok` or `FAILED`."""
    features = features_of(raw)
    cells, index = grid(features), regions.RegionIndex(features)
    lon, lat = centres()
    differ = [c for c in range(len(cells)) if index.region_of(float(lon[c]), float(lat[c])) != cells[c]]
    sample = table(index, cells)["sample"]
    misses = [p for p in sample if p["cellRegion"] != p["exactRegion"]]
    lines = [f"{raw}: {len(cells) - len(differ):,} of {len(cells):,} cells equal region_of at their centre"
             + (f"; first differing cells {differ[:10]}" if differ else ""),
             f"{len(sample) - len(misses)} of {len(sample)} sample points equal region_of at the exact point "
             f"(floor {EXACT_FLOOR})"]
    lines += [f"  miss ({p['lon']}, {p['lat']}): cell {p['cellRegion']}, point {p['exactRegion']}" for p in misses]
    ok = not differ and len(sample) - len(misses) >= EXACT_FLOOR
    return [*lines, "ok" if ok else "FAILED"]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="pipeline.publish.regions", description=__doc__.split("\n\n")[0])
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--write-table", action="store_true", help=f"rewrite {TABLE.relative_to(ROOT).as_posix()}")
    mode.add_argument("--check-all", type=Path, metavar="RAW", help="check every cell against region_of (slow)")
    args = parser.parse_args(argv)
    if args.check_all:
        lines = check_all(args.check_all)
        print("\n".join(lines))
        return 0 if lines[-1] == "ok" else 1
    TABLE.write_bytes(fixture_table().encode("utf-8"))
    print(f"wrote {TABLE}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
