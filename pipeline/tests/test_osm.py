"""The OpenStreetMap extract of Milan (issue #61): the refresh step, the build's byte copy and notice, and the cap.

No test reaches Protomaps or GitHub: the download is replaced, `pmtiles extract` is a fake runner, and the source
archive is written here from invented tiles in the Protomaps layer names. None of it is OpenStreetMap data.
"""

import gzip
import hashlib
import io
import json
import shutil
import subprocess
import tarfile
from pathlib import Path

import mapbox_vector_tile
import pytest
from pmtiles.reader import MmapSource, Reader, all_tiles
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import write

from pipeline import build
from pipeline.fetch import osm, refresh
from pipeline.fetch.http import FetchError, sha256_file
from pipeline.fetch.sources import FIXTURES, OSM_ID, check_sources, notice_text, read_fixtures_lock
from pipeline.publish import budget, reference

BUILD = "20261225"
URL = f"https://build.protomaps.com/{BUILD}.pmtiles"


def vector_tile(*names: str) -> bytes:
    return mapbox_vector_tile.encode([
        {"name": name, "features": [{"geometry": "POINT(10 10)", "properties": {"kind": "invented"}}]} for name in names])


def source_archive(path, *, names=("water", "pois", "roads", "landuse", "buildings", "places"), zoom=12, **metadata):
    meta = {"version": osm.BUILD_VERSION,
            "attribution": '<a href="https://www.openstreetmap.org/copyright" target="_blank">&copy; OpenStreetMap</a>',
            "description": osm.BUILD_DESCRIPTION,
            "vector_layers": [{"id": n, "fields": {}} for n in names], **metadata}
    with write(str(path)) as writer:
        writer.write_tile(zxy_to_tileid(zoom, 2152, 1465), gzip.compress(vector_tile(*names), mtime=0))
        writer.finalize({"tile_type": TileType.MVT, "tile_compression": Compression.GZIP, "min_lon_e7": 0,
                         "min_lat_e7": 0, "max_lon_e7": 1, "max_lat_e7": 1, "center_zoom": zoom, "center_lon_e7": 0,
                         "center_lat_e7": 0}, meta)
    return path


def read(path):
    with open(path, "rb") as fh:
        source = MmapSource(fh)
        reader = Reader(source)
        header, meta = reader.header(), reader.metadata()
        tiles = {zxy: mapbox_vector_tile.decode(gzip.decompress(data)) for zxy, data in all_tiles(source)}
    return header, meta, tiles


@pytest.fixture
def fake_tool(monkeypatch, tmp_path):
    monkeypatch.setattr(osm, "tool", lambda cache, log=print: tmp_path / "pmtiles")


def runner_writing(calls, **archive):
    def run(cmd, check, timeout):
        calls.append(cmd)
        source_archive(cmd[3], **archive)
    return run


def fetch(tmp_path, runner):
    return osm.fetch(tmp_path / "raw", tmp_path / "work", tmp_path / "cache", BUILD, lambda *a: None, runner=runner)


# --- The pinned tool ---------------------------------------------------------------------------------------------


def test_every_pinned_platform_has_a_release_asset_and_a_sha256_and_others_are_refused():
    for (system, machine), (asset, digest) in osm.TOOL_ASSETS.items():
        assert osm.TOOL_VERSION in asset and system in asset and len(digest) == 64 and int(digest, 16)
        assert osm.tool_asset(system, machine) == (asset, digest)
    with pytest.raises(FetchError, match="no pinned go-pmtiles 1.31.2 binary for FreeBSD amd64"):
        osm.tool_asset("FreeBSD", "amd64")


def release(binary: bytes) -> bytes:
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz") as tar:
        info = tarfile.TarInfo("pmtiles")
        info.size = len(binary)
        tar.addfile(info, io.BytesIO(binary))
    return out.getvalue()


@pytest.fixture
def fake_release(monkeypatch):
    """A release archive served by a fake download that checks the sha256, as `http.download` does."""
    packed = release(b"#!the tool")
    monkeypatch.setattr(osm, "tool_asset", lambda: ("go-pmtiles_Linux.tar.gz", hashlib.sha256(packed).hexdigest()))
    served = {"body": packed, "downloads": 0}

    def download(url, dest, sha256, **kwargs):
        served["downloads"] += 1
        if hashlib.sha256(served["body"]).hexdigest() != sha256:
            raise FetchError(f"{url}: sha256 does not match")
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(served["body"])

    monkeypatch.setattr(osm, "download", download)
    return served


def test_the_tool_is_downloaded_once_and_taken_out_of_the_checked_archive_every_time(tmp_path, fake_release):
    binary = osm.tool(tmp_path, lambda *a: None)
    assert binary.read_bytes() == b"#!the tool" and binary.stat().st_mode & 0o100
    binary.write_bytes(b"changed in the cache")
    assert osm.tool(tmp_path, lambda *a: None).read_bytes() == b"#!the tool"
    assert fake_release["downloads"] == 1


def test_a_release_with_another_sha256_is_not_run(tmp_path, fake_release):
    fake_release["body"] = release(b"something else")
    with pytest.raises(FetchError, match="sha256"):
        osm.tool(tmp_path, lambda *a: None)
    assert not list(tmp_path.rglob("pmtiles"))


# --- The extract -------------------------------------------------------------------------------------------------


def test_the_extract_asks_for_the_rectangle_and_zooms_and_keeps_only_the_drawn_layers(tmp_path, fake_tool):
    calls = []
    assert fetch(tmp_path, runner_writing(calls)) == URL
    assert calls[0][1:3] == ["extract", URL]
    assert calls[0][4:] == ["--bbox=9.06,45.4,9.28,45.535", "--minzoom=10", "--maxzoom=14"]
    header, meta, tiles = read(tmp_path / "raw" / osm.PATH)
    assert [sorted(t) for t in tiles.values()] == [["buildings", "places", "roads", "water"]]
    assert [layer["id"] for layer in meta["vector_layers"]] == ["water", "roads", "buildings", "places"]
    assert osm.plain_text(meta["attribution"]) == "© OpenStreetMap"  # the build's own words stay
    assert (header["min_zoom"], header["max_zoom"], header["min_lon_e7"]) == (12, 12, 90_600_000)


def test_a_kept_layer_is_copied_byte_for_byte_and_the_file_is_deterministic(tmp_path):
    tile = vector_tile("water", "pois", "roads")
    kept = osm.keep_layers(tile)
    assert kept == vector_tile("water") + vector_tile("roads")
    source = source_archive(tmp_path / "source.pmtiles")
    osm.filter_archive(source, tmp_path / "a.pmtiles")
    osm.filter_archive(source, tmp_path / "b.pmtiles")
    assert (tmp_path / "a.pmtiles").read_bytes() == (tmp_path / "b.pmtiles").read_bytes()


@pytest.mark.parametrize("tile", [b"\x08\x01", b"\x1a\x7f", b"\x1a", b"\x1a\x02\x10\x01"])
def test_a_tile_that_is_not_a_vector_tile_is_refused(tile):
    with pytest.raises(FetchError, match="not a vector tile"):
        osm.keep_layers(tile)


@pytest.mark.parametrize("archive, message", [
    ({"attribution": "© OpenStreetMap, Overture Maps Foundation"}, "sources changed"),
    ({"description": "Basemap layers derived from OpenStreetMap, Natural Earth and Overture"}, "sources changed"),
    ({"attribution": ""}, "sources changed"),
    ({"version": "4.16.0"}, "version '4.16.0', not 4.15.2"),
    ({"version": None}, "version None"),
    ({"names": ("water", "roads", "places")}, "no buildings layer"),
    ({"zoom": 15}, "zoom 15, outside 10 to 14"),
])
def test_an_extract_with_another_source_or_shape_stops_the_refresh(tmp_path, fake_tool, archive, message):
    with pytest.raises(FetchError, match=message):
        fetch(tmp_path, runner_writing([], **archive))
    assert not (tmp_path / "raw" / osm.PATH).exists()


def cut_off(data: bytes) -> list[bytes]:
    return [b"", b"PM", b"not a PMTiles archive" * 10, data[:127], data[:len(data) // 2], data[:-5]]


@pytest.mark.parametrize("case", range(6), ids=["empty", "two bytes", "foreign", "header only", "half", "tail"])
def test_an_empty_cut_off_or_foreign_cut_is_a_refresh_failure_not_a_traceback(tmp_path, fake_tool, case):
    body = cut_off(source_archive(tmp_path / "whole.pmtiles").read_bytes())[case]

    def run(cmd, check, timeout):
        Path(cmd[3]).write_bytes(body)

    with pytest.raises(FetchError, match="not a readable PMTiles archive"):
        fetch(tmp_path, run)
    assert not (tmp_path / "raw" / osm.PATH).exists()


def test_a_tool_that_writes_no_file_is_a_refresh_failure(tmp_path, fake_tool):
    with pytest.raises(FetchError, match="not a readable PMTiles archive"):
        fetch(tmp_path, lambda cmd, **kwargs: None)


def test_an_extract_over_the_limit_is_removed_and_the_refresh_stops(tmp_path, fake_tool, monkeypatch):
    monkeypatch.setattr(osm, "MAX_BYTES", 100)
    with pytest.raises(FetchError, match="over the 100 B limit"):
        fetch(tmp_path, runner_writing([]))
    assert not (tmp_path / "raw" / osm.PATH).exists()


@pytest.mark.parametrize("error", [subprocess.CalledProcessError(1, "pmtiles"), subprocess.TimeoutExpired("pmtiles", 600)])
def test_a_failed_extract_names_the_build_flag(tmp_path, fake_tool, error):
    def failing(cmd, **kwargs):
        raise error

    with pytest.raises(FetchError, match="--osm-build"):
        fetch(tmp_path, failing)


def test_a_build_date_that_is_not_a_date_is_refused():
    with pytest.raises(FetchError, match="YYYYMMDD"):
        osm.build_url("../x")


def test_the_refresh_locks_the_extract_as_an_odbl_source_with_attribution_and_build_url(tmp_path, monkeypatch):
    def fake_fetch(raw, work, cache, build_date, log):
        (raw / "osm").mkdir(parents=True)
        (raw / osm.PATH).write_bytes(b"extract")
        return URL

    monkeypatch.setattr(osm, "fetch", fake_fetch)
    entry = refresh.fetch_osm(tmp_path, tmp_path / "work", tmp_path / "cache", BUILD, "2026-12-25")
    check_sources([entry], "test", [OSM_ID])
    assert entry["license"] == "ODbL-1.0" and entry["url"] == URL
    assert entry["extract"] == {"bbox": [9.06, 45.4, 9.28, 45.535], "minZoom": 10, "maxZoom": 14,
                                "layers": ["water", "roads", "buildings", "places"]}
    assert entry["attribution"].startswith("© OpenStreetMap contributors.")
    assert entry["version"] == "Protomaps daily build 20261225, zoom 10 to 14, bbox 9.06,45.4,9.28,45.535"
    assert entry["files"] == [{"path": osm.PATH, "bytes": 7, "url": URL, "sha256": hashlib.sha256(b"extract").hexdigest()}]
    others = read_fixtures_lock()["sources"]
    notice = notice_text([*others, entry], "Sources")
    assert "from ten sources" in notice and "- Licence: ODbL 1.0 (ODbL-1.0), https://opendatacommons.org/" in notice
    assert "from nine sources" in notice_text([*(e for e in others if e["id"] != "src:commons"), entry], "Sources")


# --- The build ---------------------------------------------------------------------------------------------------


def locked(raw):
    source_archive(raw / "source.pmtiles")
    (raw / "osm").mkdir(exist_ok=True)
    osm.filter_archive(raw / "source.pmtiles", raw / osm.PATH)
    (raw / "source.pmtiles").unlink()
    file = {"path": osm.PATH, "sha256": sha256_file(raw / osm.PATH), "bytes": (raw / osm.PATH).stat().st_size}
    return {**refresh.source_entry(OSM_ID, "2026-12-25", [file], version="Protomaps daily build 20261225"), "url": URL,
            "extract": osm.extract_facts()}


def test_the_build_copies_the_extract_unchanged_with_its_notice_and_credit(tmp_path, stub_tiles):
    raw = tmp_path / "raw"
    shutil.copytree(FIXTURES, raw)
    (raw / osm.PATH).unlink()  # the synthetic archive of the browser tests: replaced, never published
    entry = locked(raw)
    lock = read_fixtures_lock()
    lock["sources"] = [*lock["sources"], entry]
    out = tmp_path / "out"
    written = [p.as_posix() for p in build.build(lock, raw, out)]
    assert [p for p in written if p.startswith("osm/")] == ["osm/NOTICE.txt", "osm/milan.pmtiles"]
    assert (out / osm.PATH).read_bytes() == (raw / osm.PATH).read_bytes()
    notice = (out / "osm" / "NOTICE.txt").read_text(encoding="utf-8")
    for line in ("Open Database License (ODbL) 1.0", "https://opendatacommons.org/licenses/odbl/1-0/",
                 "© OpenStreetMap contributors", "as plain text: © OpenStreetMap", "Natural Earth (public domain)", f"Source build: {URL}",
                 "Retrieved: 2026-12-25", "9.06,45.4,9.28,45.535", "Zoom: 10 to 14", entry["files"][0]["sha256"],
                 "/data/osm/milan.pmtiles"):
        assert line in notice, line
    records = {r["id"]: r for r in json.loads((out / "sources.json").read_text(encoding="utf-8"))["records"]}
    assert records[OSM_ID]["license"] == "ODbL-1.0" and records[OSM_ID]["url"] == URL
    assert records[OSM_ID]["changes"] == ["fixture_cut", "area_extract"] or records[OSM_ID]["changes"] == ["area_extract"]


def test_a_lock_without_the_extract_publishes_nothing_and_a_wrong_file_list_fails(tmp_path):
    assert reference.publish(FIXTURES, read_fixtures_lock(), tmp_path) is None
    assert not list(tmp_path.iterdir())
    lock = {"sources": [{"id": OSM_ID, "files": [{"path": "osm/other.pmtiles"}]}]}
    with pytest.raises(reference.ExtractError, match="must lock osm/milan.pmtiles alone"):
        reference.publish(FIXTURES, lock, tmp_path)


def test_the_notice_states_the_area_zooms_and_layers_the_lock_records_not_the_constants():
    entry = {"url": URL, "version": "v", "retrieved": "2026-12-25",
             "extract": {"bbox": [1, 2, 3, 4], "minZoom": 8, "maxZoom": 12, "layers": ["water", "roads"]}}
    text = reference.notice_text(entry, {"sha256": "0" * 64, "bytes": 1}, None)
    assert "Area (west,south,east,north): 1,2,3,4\nZoom: 8 to 12\n" in text and "only the water, roads layers" in text
    with pytest.raises(reference.ExtractError, match="records no `extract` facts"):
        reference.notice_text({**entry, "extract": None}, {"sha256": "0" * 64, "bytes": 1}, None)


def test_the_largest_extract_the_refresh_accepts_and_its_notice_fit_the_build_cap(tmp_path):
    entry = {"url": URL, "version": "Protomaps daily build 20261225, " + "x" * 200, "retrieved": "2026-12-25",
             "extract": osm.extract_facts()}
    long_url = "https://github.com/itacsqv2/history-diorama/releases/download/" + "x" * 200
    notice = reference.notice_text(entry, {"sha256": "0" * 64, "bytes": osm.MAX_BYTES}, long_url).encode("utf-8")
    assert osm.MAX_BYTES + len(notice) <= budget.OSM_CAP
    (tmp_path / "osm").mkdir()
    (tmp_path / osm.PATH).write_bytes(b"x" * osm.MAX_BYTES)
    (tmp_path / reference.NOTICE).write_bytes(notice)
    budget.check(tmp_path)


def test_the_notice_names_the_snapshot_release_when_the_lock_has_one():
    entry = {"url": URL, "version": "v", "retrieved": "2026-12-25", "extract": osm.extract_facts()}
    file = {"sha256": "0" * 64, "bytes": 1}
    assert "https://example.org/raw.tar.zst" in reference.notice_text(entry, file, "https://example.org/raw.tar.zst")
    assert "raw data snapshot" not in reference.notice_text(entry, file, None)


def test_the_folder_is_capped_at_5_mb_and_takes_no_room_from_the_events(tmp_path):
    (tmp_path / "osm").mkdir()
    (tmp_path / osm.PATH).write_bytes(b"x" * (budget.OSM_CAP - 1))
    (tmp_path / "osm" / "NOTICE.txt").write_bytes(b"x")
    assert budget.OSM_CAP == 5_000_000
    assert budget.check(tmp_path, total_cap=0) == {"events": 0, "total": 0}
    assert budget.other_bytes(tmp_path) == 0
    line = build.size_line(tmp_path, 0)
    assert line.startswith("public/data: 0 B in 2 files")
    assert "osm/ 5,000,000 B of its 5,000,000 B cap, outside the cap" in line
    (tmp_path / "osm" / "NOTICE.txt").write_bytes(b"xx")
    with pytest.raises(budget.BudgetError, match="osm/ is 5,000,001 B"):
        budget.check(tmp_path)
