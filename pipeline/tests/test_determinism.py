"""Determinism (design 3.5, INV-8, AC-20): JSON outputs are byte-identical; PMTiles compare as decoded tiles.

Two fixture builds run with different hash seeds, each with its own event stage folder (issue #50). Every
JSON output, the stage files included, must match byte for byte. The
era archives are written by GDAL's PMTiles driver, which may order features differently between
runs, so each tile is decoded and its features compared sorted.
"""

import dataclasses
import gzip
import os
import subprocess
import sys
from pathlib import Path

import mapbox_vector_tile
from pmtiles.reader import MmapSource, Reader, all_tiles

from pipeline import canonical
from pipeline.fetch.sources import CLIOPATRIA_FILE, FIXTURES, ROOT
from pipeline.polities import era
from pipeline.publish import places


def files(root: Path) -> dict[str, bytes]:
    return {p.relative_to(root).as_posix(): p.read_bytes() for p in sorted(root.rglob("*")) if p.is_file()}


def test_two_fixture_builds_with_different_hash_seeds_give_identical_outputs(tmp_path):
    runs = []
    for seed in ("1", "2"):
        out, stage = tmp_path / f"out-{seed}", tmp_path / f"stage-{seed}"
        env = {**os.environ, "PYTHONHASHSEED": seed, "PYTHONUTF8": "1", "PYTHONDONTWRITEBYTECODE": "1"}
        # Both builds run at once; each takes about a minute, mostly GDAL writing tiles.
        # The stage folder is `stage/wikidata`, so `stage/publish-report.json` is compared too (#146).
        command = [sys.executable, "-m", "pipeline.build", "--fixtures", "--out", str(out),
                   "--stage", str(stage / "wikidata")]
        runs.append((out, stage, subprocess.Popen(command, cwd=ROOT, env=env, stdout=subprocess.PIPE,
                                                  stderr=subprocess.PIPE, text=True)))
    outputs, stages = [], []
    for out, stage, proc in runs:
        _, stderr = proc.communicate()
        assert proc.returncode == 0, stderr
        outputs.append(files(out))
        stages.append(files(stage))
    assert stages[0] == stages[1] and "wikidata/events.json" in stages[0] and "wikidata/report.json" in stages[0]
    assert "publish-report.json" in stages[0]
    a, b = outputs
    assert a.keys() == b.keys()
    assert "paleo/index.json" in a and "pbdb/occurrences.json" in a  # compared byte for byte below (#200, #202)
    tiles = [name for name in a if name.endswith(".pmtiles")]
    assert len(tiles) >= 3 and any(name.endswith(".labels.json") for name in a) and "polities.changes.json" in a
    assert "places.pmtiles" in tiles and "redirects.json" in a  # #53 PR 3: place tiles compare decoded too
    assert "cosmos/epochs.json" in a and any(n.startswith("cosmos/img/") for n in a)  # #196: compared byte for byte
    assert "flows/flows.json" in a  # #270: the voyages compare byte for byte
    assert "roads/roads.json" in a  # #270 PR 3: the Roman roads compare byte for byte
    assert "regions.json" in a  # #148: the region grid compares byte for byte
    assert "search/f.json" in a and "search/_.json" in a  # #150: every search bucket compares byte for byte
    # Colour slots (design 3.6) are part of both comparisons: every label and tile row carries `c`.
    assert b'"c":' in a["polities/era_1000_1500.labels.json"]
    for name in a:
        if name.endswith(".pmtiles"):
            assert decoded(tmp_path / "out-1" / name) == decoded(tmp_path / "out-2" / name), name
        else:
            assert a[name] == b[name], name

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


def test_the_decoded_comparison_sees_a_one_property_change(tmp_path):
    rows = era.read_rows(FIXTURES / CLIOPATRIA_FILE)[:40]
    copies = [(r, r.f, r.t) for r in rows]
    era.write_tiles(tmp_path / "a.pmtiles", copies)
    era.write_tiles(tmp_path / "b.pmtiles", copies)
    a = decoded(tmp_path / "a.pmtiles")
    assert len(a) > 10 and {name for t in a.values() for name in t} == {era.LAYER}
    assert decoded(tmp_path / "b.pmtiles") == a
    # The tiles carry no name since #107; the entity ID `e` is a tile property.
    changed = [(dataclasses.replace(copies[0][0], entity="wd:Q1"), copies[0][1], copies[0][2]), *copies[1:]]
    era.write_tiles(tmp_path / "c.pmtiles", changed)
    assert decoded(tmp_path / "c.pmtiles") != a
    recoloured = [(dataclasses.replace(copies[0][0], colour=copies[0][0].colour + 1), copies[0][1], copies[0][2]),
                  *copies[1:]]
    era.write_tiles(tmp_path / "d.pmtiles", recoloured)
    assert decoded(tmp_path / "d.pmtiles") != a


def test_the_decoded_comparison_sees_a_one_property_change_in_the_places_archive(tmp_path):
    """#53 PR 3: the places archive is compared decoded, so the comparison must see a changed place name."""
    items = [([9.0 + i / 10, 45.0], {"id": f"test:pl{i}", "n": f"Place {i} (fixture)", "type": "fixture-place", "f": 1400 + i})
             for i in range(20)]
    places.write_tiles(tmp_path / "a.pmtiles", items)
    places.write_tiles(tmp_path / "b.pmtiles", list(reversed(items)))
    a = decoded(tmp_path / "a.pmtiles")
    assert len(a) > 1 and {name for t in a.values() for name in t} == {places.LAYER}
    assert decoded(tmp_path / "b.pmtiles") == a  # input order does not matter
    changed = [(items[0][0], {**items[0][1], "n": "Changed (fixture)"}), *items[1:]]
    places.write_tiles(tmp_path / "c.pmtiles", changed)
    assert decoded(tmp_path / "c.pmtiles") != a
