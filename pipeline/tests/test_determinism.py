"""Determinism (design 3.5, INV-8): JSON outputs are byte-identical; PMTiles compare as decoded tiles.

This is the check design 3.5 asks the first pipeline task to confirm. Era archives arrive with #6;
here the fixture polities are written to PMTiles twice with GDAL's PMTiles driver (pyogrio), as the
spike did, and every tile is decoded and compared with its features sorted.
"""

import gzip
import os
import subprocess
import sys
from pathlib import Path

import mapbox_vector_tile
import numpy as np
import shapely
from pmtiles.reader import MmapSource, Reader, all_tiles
from pyogrio.raw import write
from shapely.geometry import shape

from pipeline import canonical
from pipeline.fetch.sources import CLIOPATRIA_FILE, FIXTURES, ROOT, read_geojson

MAXZOOM = "4"


def files(root: Path) -> dict[str, bytes]:
    return {p.relative_to(root).as_posix(): p.read_bytes() for p in sorted(root.rglob("*")) if p.is_file()}


def test_two_fixture_builds_with_different_hash_seeds_are_byte_identical(tmp_path):
    outputs = []
    for seed in ("1", "2"):
        out = tmp_path / f"out-{seed}"
        env = {**os.environ, "PYTHONHASHSEED": seed, "PYTHONUTF8": "1", "PYTHONDONTWRITEBYTECODE": "1"}
        result = subprocess.run([sys.executable, "-m", "pipeline.build", "--fixtures", "--out", str(out)],
                                cwd=ROOT, env=env, capture_output=True, text=True)
        assert result.returncode == 0, result.stderr
        outputs.append(files(out))
    assert outputs[0].keys() == outputs[1].keys() and len(outputs[0]) == 4
    for name in outputs[0]:
        assert outputs[0][name] == outputs[1][name], name


def write_polities(folder: Path, rows: list[dict]) -> Path:
    """Writes `folder/polities.pmtiles`; GDAL names the tile layer after the file, so the name is fixed."""
    folder.mkdir()
    path = folder / "polities.pmtiles"
    geoms = shapely.make_valid(np.array([shape(f["geometry"]) for f in rows]))
    props = [f["properties"] for f in rows]
    fields = [
        np.array([p["Name"] for p in props], dtype=object),
        np.array([p["FromYear"] for p in props], dtype=np.int32),
        np.array([p["ToYear"] + 1 for p in props], dtype=np.int32),
        np.array([p["Wikidata"] for p in props], dtype=object),
    ]
    write(str(path), shapely.to_wkb(geoms), fields, ["n", "f", "t", "w"], driver="PMTiles",
          geometry_type="MultiPolygon", crs="EPSG:4326", encoding="UTF-8",
          dataset_options={"MINZOOM": "0", "MAXZOOM": MAXZOOM, "NAME": "polities"})
    return path


def decoded(path: Path) -> dict:
    """`{(z, x, y): {layer: sorted canonical features}}`, feature IDs left out (GDAL numbers them)."""
    tiles = {}
    with open(path, "rb") as fh:
        get_bytes = MmapSource(fh)
        Reader(get_bytes).header()
        for zxy, data in all_tiles(get_bytes):
            if data[:2] == b"\x1f\x8b":
                data = gzip.decompress(data)
            layers = mapbox_vector_tile.decode(data)
            tiles[zxy] = {
                name: sorted(canonical.dumps({"g": f["geometry"], "p": f["properties"], "t": f["type"]})
                             for f in layer["features"])
                for name, layer in layers.items()
            }
    return tiles


def test_pmtiles_writes_of_the_same_rows_decode_equal_and_a_change_shows(tmp_path):
    rows = read_geojson(FIXTURES / CLIOPATRIA_FILE)["features"]
    a = decoded(write_polities(tmp_path / "a", rows))
    b = decoded(write_polities(tmp_path / "b", rows))
    assert len(a) > 50 and sum(len(f) for t in a.values() for f in t.values()) > len(rows)
    assert a == b
    assert {name for t in a.values() for name in t} == {"polities"}

    changed = [dict(f, properties=dict(f["properties"])) for f in rows]
    changed[0]["properties"]["Name"] += " (changed)"
    assert decoded(write_polities(tmp_path / "c", changed)) != a
