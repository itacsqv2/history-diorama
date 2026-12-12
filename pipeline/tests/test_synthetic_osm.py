"""The synthetic modern-reference fixture (issue #61, map PR B): invented data, never OpenStreetMap data.

The browser tests of the modern reference read `fixtures/raw/osm/milan.pmtiles`. OpenStreetMap data may not
enter the repository until the owner confirms the licence handling, so the file is made by
`pipeline.fetch.synthetic_osm` from invented shapes. These tests fail when the committed file is not what the
generator writes, when the notice stops saying it is synthetic, when the file leaves the Protomaps schema the
style reads, or when it outgrows its share of the fixture cap.
"""

import mapbox_vector_tile
from pmtiles.reader import MemorySource, Reader, all_tiles
from pmtiles.tile import Compression, TileType

from pipeline.fetch import synthetic_osm
from pipeline.fetch.cut_fixtures import MAX_BYTES
from pipeline.fetch.sources import FIXTURES

FOLDER = FIXTURES / synthetic_osm.DIR
# Far below the 400 KB the plan allowed an OSM fixture; the fixtures had 522,634 bytes left before it.
SIZE_CAP = 64_000


def read(path):
    """Header, metadata and every tile of an archive, decoded so the gzip of the directory does not matter."""
    data = path.read_bytes()
    reader = Reader(MemorySource(data))
    return reader.header(), reader.metadata(), dict(all_tiles(reader.get_bytes))


def test_the_committed_fixture_is_what_the_generator_writes(tmp_path):
    written = synthetic_osm.generate(tmp_path)
    assert sorted(p.name for p in written) == sorted(p.name for p in FOLDER.iterdir())
    assert (tmp_path / synthetic_osm.NOTICE).read_bytes() == (FOLDER / synthetic_osm.NOTICE).read_bytes()
    fresh, committed = read(tmp_path / synthetic_osm.ARCHIVE), read(FOLDER / synthetic_osm.ARCHIVE)
    keys = ("min_zoom", "max_zoom", "tile_type", "tile_compression", "min_lon_e7", "min_lat_e7", "max_lon_e7",
            "max_lat_e7", "addressed_tiles_count")
    assert {k: fresh[0][k] for k in keys} == {k: committed[0][k] for k in keys}
    assert fresh[1] == committed[1]
    assert fresh[2] == committed[2]


def test_the_generator_is_deterministic(tmp_path):
    synthetic_osm.generate(tmp_path / "a")
    synthetic_osm.generate(tmp_path / "b")
    for name in (synthetic_osm.ARCHIVE, synthetic_osm.NOTICE):
        assert (tmp_path / "a" / name).read_bytes() == (tmp_path / "b" / name).read_bytes(), name


def test_the_notice_and_the_metadata_say_it_is_synthetic_and_not_osm_data():
    notice = (FOLDER / synthetic_osm.NOTICE).read_text(encoding="ascii")
    assert notice.startswith("SYNTHETIC TEST FIXTURE: NOT OPENSTREETMAP DATA")
    assert "No OpenStreetMap or Protomaps data was downloaded, read or\ncopied" in notice
    _, meta, _ = read(FOLDER / synthetic_osm.ARCHIVE)
    assert meta["description"].startswith("SYNTHETIC TEST DATA") and "Not OpenStreetMap data" in meta["description"]
    assert "not OpenStreetMap" in meta["attribution"]


def test_every_name_is_invented():
    names = [p[k] for items in synthetic_osm.features().values() for _, p in items for k in ("name", "name:it") if k in p]
    assert names
    for name in names:
        assert any(w in name for w in ("Synthetic", "Fixture", "Placeholder", "Test", "sintetico", "di prova")), name


def test_it_uses_the_protomaps_layers_and_kinds_the_style_reads():
    header, meta, tiles = read(FOLDER / synthetic_osm.ARCHIVE)
    assert header["tile_type"] == TileType.MVT and header["tile_compression"] == Compression.NONE
    assert (header["min_zoom"], header["max_zoom"]) == (10, 15)  # decision B5
    assert [layer["id"] for layer in meta["vector_layers"]] == ["water", "roads", "buildings", "places"]
    kinds: dict[str, set] = {}
    zooms: dict[str, set] = {}
    for (z, _, _), data in tiles.items():
        for name, layer in mapbox_vector_tile.decode(data).items():
            zooms.setdefault(name, set()).add(z)
            kinds.setdefault(name, set()).update(f["properties"]["kind"] for f in layer["features"])
    assert kinds == {"water": {"water", "river"}, "roads": {"highway", "major_road", "minor_road"},
                     "buildings": {"building"}, "places": {"locality", "neighbourhood"}}
    assert min(zooms["buildings"]) == 13 and zooms["roads"] == set(range(10, 16))


def test_it_lies_inside_the_milan_area_and_outside_the_fixtures_lock():
    west, south, east, north = synthetic_osm.bounds()
    # The B5 rectangle of `app/src/map/reference.ts`, REFERENCE_AREA.
    assert 8.70 <= west < east <= 9.56 and 45.15 <= south < north <= 45.66
    assert "osm/" not in (FIXTURES / "fixtures.lock.json").read_text(encoding="utf-8")


def test_it_fits_its_share_of_the_fixture_cap():
    size = sum(p.stat().st_size for p in FOLDER.iterdir())
    assert size < SIZE_CAP < MAX_BYTES
