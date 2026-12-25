"""The modern city-scale reference: the Protomaps extract of OpenStreetMap for Milan (issue #61, design 3.4).

`data:refresh` cuts the rectangle out of one dated Protomaps daily build with go-pmtiles `extract`, keeps the four
layers the map draws (`LAYERS`, each feature byte for byte), and saves `raw/osm/milan.pmtiles`. The build copies that
file unchanged. It is an OpenStreetMap Derivative Database under ODbL 1.0, so it stays its own file and nothing else
reads it.

The tool is a pinned go-pmtiles release (BSD-3-Clause), checked by sha256 and kept under `data/cache/tools/`. Only the
refresh runs it: `npm run data` and `verify` never do. The extract reads byte ranges of the build once.

The refresh stops, and keeps the old lock, when the platform is not pinned, the tool's sha256 differs, the build's
metadata version, attribution or description is not the checked one, the cut is not a readable archive, a kept layer
is absent, or the result is over `MAX_BYTES`.

The metadata check cannot see a new data source by itself. Protomaps writes those three strings into its own code, and
no tile is inspected for where its values come from. So a build of the checked version that took a new input, without
changing its strings, would pass. The version pin makes each Protomaps version change ask for a new licence read.

Natural Earth (public domain) is accepted in `places`: Protomaps takes the `min_zoom` and `population_rank` of some
places from a list derived from it.
"""

import gzip
import html
import json
import platform
import re
import shutil
import subprocess
import tarfile
import zipfile
from pathlib import Path

from pmtiles.reader import MmapSource, Reader, all_tiles
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import write

from .http import FetchError, download, sha256_file

TOOL_VERSION = "1.31.2"
TOOL_BASE = f"https://github.com/protomaps/go-pmtiles/releases/download/v{TOOL_VERSION}"
# `(platform.system(), platform.machine())`: the release asset and its sha256, as GitHub reports them for v1.31.2.
TOOL_ASSETS = {
    ("Linux", "x86_64"): (f"go-pmtiles_{TOOL_VERSION}_Linux_x86_64.tar.gz",
                          "3ed7dbf4ec2e6dfe5e25b6f70d1ffc932729f93c86db353bf514dd71010a312f"),
    ("Linux", "aarch64"): (f"go-pmtiles_{TOOL_VERSION}_Linux_arm64.tar.gz",
                           "f8bd47e7ea866863489cad588fbaf2f31f42e5821f7a03f009b3769f05801cb1"),
    ("Darwin", "x86_64"): (f"go-pmtiles-{TOOL_VERSION}_Darwin_x86_64.zip",
                           "1f0dc02eee6c58312dd6c509faee1b5c32f0596568af1bf51f1b034e7a88a65b"),
    ("Darwin", "arm64"): (f"go-pmtiles-{TOOL_VERSION}_Darwin_arm64.zip",
                          "40528f7f616fcbf91207cd48c8fc023d213f6d86c0cbf1f748732803d1880f3d"),
    ("Windows", "AMD64"): (f"go-pmtiles_{TOOL_VERSION}_Windows_x86_64.zip",
                           "a658baa4d7e55020aef6ca17bd9ff9faa1582671266b36f58c52db0ac8e785a1"),
    ("Windows", "ARM64"): (f"go-pmtiles_{TOOL_VERSION}_Windows_arm64.zip",
                           "8780a17453c63af757917a694cbbb50b943db89cc3f1b07e6fd62c1ff8e6963b"),
}
TOOL_DOWNLOAD_CAP = 30_000_000

BUILD_BASE = "https://build.protomaps.com"
# The city of Milan, `[west, south, east, north]`: `REFERENCE_AREA` in `app/src/map/reference.ts` repeats it. B5 asked
# for the metropolitan area (8.70,45.15,9.56,45.66) at zoom 10 to 15, which measured 85 MB on the 2026-12-25 build
# (55 MB with `LAYERS` only), far over `MAX_BYTES`.
BBOX = (9.06, 45.4, 9.28, 45.535)
MIN_ZOOM = 10
MAX_ZOOM = 14
# The source layers `reference.ts` draws. The others (land use, POIs, boundaries, earth, land cover) are dropped.
LAYERS = ("water", "roads", "buildings", "places")
# The approval of 2026-12-12 on issue #61 gives 5 MB, which `pipeline.publish.budget.OSM_CAP` enforces on the published
# folder. The archive gets 10,000 B less, the room for `NOTICE.txt`, so an extract the refresh accepts never fails the build.
MAX_BYTES = 4_990_000

PATH = "osm/milan.pmtiles"
# The metadata of the builds this code was checked against. Another version, attribution or description stops the
# refresh until someone reads the licences again (design 3.4; the module docstring says what this cannot see).
BUILD_VERSION = "4.15.2"
BUILD_ATTRIBUTION = "© OpenStreetMap"
BUILD_DESCRIPTION = "Basemap layers derived from OpenStreetMap and Natural Earth"
EXTRACT_TIMEOUT = 600


def extract_facts() -> dict:
    """What this code cuts. The lock entry records it, the notice states it, and a carried refresh cuts again when the
    carried entry records something else."""
    return {"bbox": list(BBOX), "minZoom": MIN_ZOOM, "maxZoom": MAX_ZOOM, "layers": list(LAYERS)}


def build_url(build: str) -> str:
    if not re.fullmatch(r"\d{8}", build):
        raise FetchError(f"--osm-build {build!r}: expected the date of a Protomaps daily build, YYYYMMDD")
    return f"{BUILD_BASE}/{build}.pmtiles"


def tool_asset(system: str | None = None, machine: str | None = None) -> tuple[str, str]:
    key = (system or platform.system(), machine or platform.machine())
    if key not in TOOL_ASSETS:
        raise FetchError(f"no pinned go-pmtiles {TOOL_VERSION} binary for {key[0]} {key[1]}: add its sha256 to "
                         "pipeline/fetch/osm.py")
    return TOOL_ASSETS[key]


def tool(cache: Path, log=print) -> Path:
    """The pinned go-pmtiles binary. The release archive is checked by its sha256 and the binary is taken out of it
    again on every call, so a changed file in the cache is never run."""
    asset, sha256 = tool_asset()
    folder = cache / "tools" / f"go-pmtiles-{TOOL_VERSION}"
    packed = folder / asset
    if not packed.is_file():
        log(f"go-pmtiles {TOOL_BASE}/{asset}")
    # `download` keeps nothing that does not match; a cached copy is checked the same way.
    if not (packed.is_file() and sha256_file(packed) == sha256):
        download(f"{TOOL_BASE}/{asset}", packed, sha256, max_bytes=TOOL_DOWNLOAD_CAP)
    name = "pmtiles.exe" if "_Windows_" in asset else "pmtiles"
    binary = folder / name
    try:
        if asset.endswith(".zip"):
            with zipfile.ZipFile(packed) as z:
                binary.write_bytes(z.read(name))
        else:
            with tarfile.open(packed, "r:gz") as tar:
                with tar.extractfile(name) as src, open(binary, "wb") as dst:
                    shutil.copyfileobj(src, dst)
    except (KeyError, tarfile.TarError, zipfile.BadZipFile) as e:
        raise FetchError(f"{packed}: cannot take {name} out of it: {e}") from e
    binary.chmod(0o755)
    return binary


def extract_command(binary: Path, source: str, dest: Path) -> list[str]:
    return [str(binary), "extract", source, str(dest), f"--bbox={','.join(f'{v:g}' for v in BBOX)}",
            f"--minzoom={MIN_ZOOM}", f"--maxzoom={MAX_ZOOM}"]


def _varint(data: bytes, i: int) -> tuple[int, int]:
    value = shift = 0
    while True:
        if i >= len(data):
            raise FetchError("a tile is not a vector tile: it ends inside a number")
        byte = data[i]
        i += 1
        value |= (byte & 0x7F) << shift
        if byte < 0x80:
            return value, i
        shift += 7


def _layer_name(layer: bytes) -> str:
    i = 0
    while i < len(layer):
        tag, i = _varint(layer, i)
        if tag & 7 == 0:
            _, i = _varint(layer, i)
        elif tag & 7 == 2:
            length, i = _varint(layer, i)
            if tag >> 3 == 1:
                return layer[i:i + length].decode("utf-8")
            i += length
        else:
            raise FetchError(f"a tile is not a vector tile: a layer holds wire type {tag & 7}")
    raise FetchError("a tile is not a vector tile: a layer has no name")


def keep_layers(tile: bytes, keep=LAYERS) -> bytes:
    """The Mapbox Vector Tile with only the layers in `keep`, each byte for byte. A tile is a list of layers
    (protobuf field 3), so this drops whole entries and decodes no feature."""
    out, i = [], 0
    while i < len(tile):
        start = i
        tag, i = _varint(tile, i)
        if tag != 0x1A:
            raise FetchError(f"a tile is not a vector tile: field tag {tag}")
        length, i = _varint(tile, i)
        if i + length > len(tile):
            raise FetchError("a tile is not a vector tile: a layer runs past its end")
        name = _layer_name(tile[i:i + length])
        i += length
        if name in keep:
            out.append(tile[start:i])
    return b"".join(out)


def plain_text(markup: str) -> str:
    return " ".join(html.unescape(re.sub(r"<[^>]*>", "", markup)).split())


def check_metadata(metadata: dict) -> None:
    """Stops when the build is not of the version, attribution and description this code was checked against."""
    attribution, description = metadata.get("attribution") or "", metadata.get("description") or ""
    if metadata.get("version") != BUILD_VERSION:
        raise FetchError(f"the Protomaps build is version {metadata.get('version')!r}, not {BUILD_VERSION}: read the "
                         "licences of its data again (LICENSE_DATA.md) before changing BUILD_VERSION (issue #61)")
    if plain_text(attribution) != BUILD_ATTRIBUTION or description != BUILD_DESCRIPTION:
        raise FetchError(f"the Protomaps build's sources changed (attribution {attribution!r}, description "
                         f"{description!r}): check the licence of every kept layer before shipping it (issue #61)")


def _kept_tiles(source: Path) -> tuple[dict, list[tuple[int, bytes]]]:
    """The metadata and the filtered tiles of the cut, checked."""
    with open(source, "rb") as fh:
        data = MmapSource(fh)
        reader = Reader(data)
        header, metadata = reader.header(), reader.metadata()
        if header["tile_type"] != TileType.MVT or header["tile_compression"] != Compression.GZIP:
            raise FetchError(f"{source}: expected gzipped vector tiles, got {header['tile_type']} "
                             f"{header['tile_compression']}")
        check_metadata(metadata)
        tiles, found = [], set()
        for (z, x, y), packed in all_tiles(data):
            if not MIN_ZOOM <= z <= MAX_ZOOM:
                raise FetchError(f"{source}: a tile at zoom {z}, outside {MIN_ZOOM} to {MAX_ZOOM}")
            kept = keep_layers(gzip.decompress(packed))
            if not kept:
                continue
            i = 0
            while i < len(kept):  # the names, to check below that every kept layer is in the extract
                _, i = _varint(kept, i)
                length, i = _varint(kept, i)
                found.add(_layer_name(kept[i:i + length]))
                i += length
            tiles.append((zxy_to_tileid(z, x, y), gzip.compress(kept, 9, mtime=0)))
    absent = [name for name in LAYERS if name not in found]
    if absent:
        raise FetchError(f"{source}: the extract has no {', '.join(absent)} layer; the map draws it")
    return metadata, tiles


def filter_archive(source: Path, dest: Path) -> dict:
    """Writes `source` to `dest` with the layers of `LAYERS` only. The same input gives the same bytes. Returns
    `{"tiles", "bytes"}`."""
    try:
        metadata, tiles = _kept_tiles(source)
    except FetchError:
        raise
    except Exception as e:  # an empty, cut off or foreign file fails in many ways in the reader, gzip and JSON
        raise FetchError(f"{source}: not a readable PMTiles archive ({type(e).__name__}: {e})") from e
    metadata["vector_layers"] = [layer for layer in metadata.get("vector_layers", []) if layer.get("id") in LAYERS]
    west, south, east, north = (round(v * 10_000_000) for v in BBOX)
    out_header = {
        "tile_compression": Compression.GZIP, "tile_type": TileType.MVT,
        "min_lon_e7": west, "min_lat_e7": south, "max_lon_e7": east, "max_lat_e7": north,
        "center_zoom": 12, "center_lon_e7": (west + east) // 2, "center_lat_e7": (south + north) // 2,
    }
    dest.parent.mkdir(parents=True, exist_ok=True)
    with write(str(dest)) as writer:
        for tile_id, packed in sorted(tiles):
            writer.write_tile(tile_id, packed)
        writer.finalize(out_header, metadata)
    return {"tiles": len(tiles), "bytes": dest.stat().st_size}


def fetch(raw: Path, work: Path, cache: Path, build: str, log=print, *, runner=subprocess.run) -> str:
    """Cuts the extract of the daily build `build` into `raw/osm/milan.pmtiles`. Returns the build URL."""
    url = build_url(build)
    binary = tool(cache, log)
    work.mkdir(parents=True, exist_ok=True)
    cut = work / "extract.pmtiles"
    cut.unlink(missing_ok=True)
    log(f"Protomaps {url}, bbox {','.join(f'{v:g}' for v in BBOX)}, zoom {MIN_ZOOM} to {MAX_ZOOM}")
    try:
        runner(extract_command(binary, url, cut), check=True, timeout=EXTRACT_TIMEOUT)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as e:
        raise FetchError(f"{url}: pmtiles extract failed ({e}). Protomaps keeps a daily build for a few days only: "
                         "give a recent one with --osm-build YYYYMMDD") from e
    dest = raw / PATH
    dest.unlink(missing_ok=True)
    summary = filter_archive(cut, dest)
    if summary["bytes"] > MAX_BYTES:
        dest.unlink()
        raise FetchError(f"{url}: the extract is {summary['bytes']:,} B, over the {MAX_BYTES:,} B limit (issue #61). "
                         "Lower MAX_ZOOM or shrink BBOX in pipeline/fetch/osm.py, with the map's REFERENCE_AREA")
    log(f"OpenStreetMap extract: {summary['tiles']} tiles, {summary['bytes']:,} B of {MAX_BYTES:,} B")
    return url
