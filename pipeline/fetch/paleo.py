"""The two plate models of the paleogeography slices, fetched into the snapshot (issue #200, design 3.4).

Both models are Zenodo records under CC BY 4.0. The snapshot keeps only the members the slices need: the
global coastlines and the rotation file of each model (about 6.8 MB), plus the Müller licence text. The
build rebuilds every slice from them with the network blocked. Each zip is checked against the MD5 Zenodo
publishes before a member is taken out, and every member is locked by its own sha256 like any other file.

    Müller et al. 2019, Zenodo 11601026, v3.0:   SimplifiedFiles/Muller_etal_2019_Global_Coastlines.gpmlz
                                                 SimplifiedFiles/Muller_etal_2019_CombinedRotations.rot
    Merdith et al. 2021, Zenodo 13635864, v1.2.4: Coastlines/shapes_coastlines_Merdith_et_al_v2.gpmlz
                                                 Rotations/1000_0_rotfile_Merdith_etal.rot

Both coastline files are present-day coastlines that the rotation file moves. They are not ancient shorelines.

The fossil occurrence counts (#202) also need each model's static plate polygons, which give a present-day point
its plate:

    Müller:  SimplifiedFiles/Muller_etal_2019_Global_StaticPlatePolygons.gpmlz   (1.6 MB, kept as it is)
    Merdith: StaticPolygons/shapes_static_polygons_Merdith_etal.gpml                    (23 MB; the snapshot keeps it
             gzip-compressed as `static.gpmlz`, 2.1 MB, which is what a `.gpmlz` file is)
"""

import gzip
import hashlib
import io
import zipfile
from pathlib import Path

from .http import FetchError, download, sha256_file
from .sources import MERDITH_ID, MULLER_ID

ZENODO = "https://zenodo.org/api/records"

MODELS = {
    MULLER_ID: {
        "record": 11601026,
        "zip": "Muller_etal_2019_Tectonics_PlateMotionModel_v3.0.zip",
        "zipMd5": "5e9ee8f142c30041a6abc2b217103bad",
        "zipBytes": 85689718,
        "folder": "paleo/muller2019",
        "coastlines": ("SimplifiedFiles/Muller_etal_2019_Global_Coastlines.gpmlz", "coastlines.gpmlz"),
        "rotations": ("SimplifiedFiles/Muller_etal_2019_CombinedRotations.rot", "rotations.rot"),
        "static": ("SimplifiedFiles/Muller_etal_2019_Global_StaticPlatePolygons.gpmlz", "static.gpmlz"),
        # Zenodo lists the licence text as its own file of the record.
        "licence": ("License.txt", "LICENSE.txt", "9e00802340255ec8002490c25f811b2b"),
    },
    MERDITH_ID: {
        "record": 13635864,
        "zip": "Merdith_etal_2021_ESR_v1.2.4.zip",
        "zipMd5": "181ab32d1d235a923ee343568731e64a",
        "zipBytes": 8496217,
        "folder": "paleo/merdith2021",
        "coastlines": ("Coastlines/shapes_coastlines_Merdith_et_al_v2.gpmlz", "coastlines.gpmlz"),
        "rotations": ("Rotations/1000_0_rotfile_Merdith_etal.rot", "rotations.rot"),
        "static": ("StaticPolygons/shapes_static_polygons_Merdith_etal.gpml", "static.gpmlz", "gzip"),
    },
}


def file_url(source_id: str, name: str) -> str:
    return f"{ZENODO}/{MODELS[source_id]['record']}/files/{name}/content"


def md5_file(path: Path) -> str:
    h = hashlib.md5(usedforsecurity=False)
    with open(path, "rb") as fh:
        while chunk := fh.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


def raw_path(source_id: str, key: str) -> str:
    """The snapshot path of a model's `coastlines`, `rotations`, `static` or `licence` file."""
    return f"{MODELS[source_id]['folder']}/{MODELS[source_id][key][1]}"


def gzip_member(data: bytes) -> bytes:
    """`data` as a `.gpmlz` file (gzip), with no name and no time in the header so the bytes depend on `data` only."""
    out = io.BytesIO()
    with gzip.GzipFile(filename="", mode="wb", fileobj=out, compresslevel=9, mtime=0) as g:
        g.write(data)
    return out.getvalue()


def fetch_model(raw: Path, source_id: str, work: Path, log=print) -> list[dict]:
    """Downloads the model's zip into `work`, checks its MD5, and writes its members under `raw`.

    Returns the lock `files[]` entries (path, sha256, bytes, url). A zip whose MD5 is not Zenodo's, or a zip
    without a member, fails with its cause and writes nothing."""
    m = MODELS[source_id]
    url = file_url(source_id, m["zip"])
    zip_path = work / m["zip"]
    if not (zip_path.is_file() and zip_path.stat().st_size == m["zipBytes"] and md5_file(zip_path) == m["zipMd5"]):
        log(f"Paleo {url}")
        download(url, zip_path, max_bytes=m["zipBytes"])
    if md5_file(zip_path) != m["zipMd5"]:
        zip_path.unlink(missing_ok=True)
        raise FetchError(f"{url}: MD5 is not the {m['zipMd5']} Zenodo publishes; the file was deleted")
    entries = []
    try:
        with zipfile.ZipFile(zip_path) as z:
            names = set(z.namelist())
            for key in ("coastlines", "rotations", "static"):
                member, dest_name, *transform = m[key]
                if member not in names:
                    raise FetchError(f"{zip_path.name} has no member {member}")
                dest = raw / m["folder"] / dest_name
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(gzip_member(z.read(member)) if transform == ["gzip"] else z.read(member))
                entries.append({"path": f"{m['folder']}/{dest_name}", "sha256": sha256_file(dest),
                                "bytes": dest.stat().st_size, "url": url})
    except zipfile.BadZipFile as e:
        raise FetchError(f"{zip_path}: not a zip file ({e})") from e
    if "licence" in m:
        name, dest_name, md5 = m["licence"]
        licence_url = file_url(source_id, name)
        dest = raw / m["folder"] / dest_name
        download(licence_url, dest)
        if md5_file(dest) != md5:
            dest.unlink(missing_ok=True)
            raise FetchError(f"{licence_url}: MD5 is not the {md5} Zenodo publishes; the file was deleted")
        entries.append({"path": f"{m['folder']}/{dest_name}", "sha256": sha256_file(dest),
                        "bytes": dest.stat().st_size, "url": licence_url})
    return sorted(entries, key=lambda e: e["path"])
