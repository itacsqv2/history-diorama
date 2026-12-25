"""The sources of the snapshot, and the lock that records them (design 3.4, 3.5).

Cliopatria, Natural Earth, Wikidata, the NOAA NCEI earthquakes (issue #52), the two plate models (#200), Macrostrat's
stage table and the Paleobiology Database's collection list (#202) are fetched, and two optional ones: the Commons
photos (#130) and the OpenStreetMap extract of Milan (#61). Every lock entry is a `Source` record plus
`files[]`, and the build validates it against the shared schema before using any file.
"""

import io
import json
import zipfile
from pathlib import Path

from pipeline.schema import validate_document

from .geologic import MACROSTRAT_ID, SOURCES as GEOLOGIC_SOURCES
from .http import sha256_file

ROOT = Path(__file__).resolve().parents[2]
LOCK = ROOT / "data" / "sources.lock.json"
FIXTURES = ROOT / "fixtures" / "raw"
FIXTURES_LOCK = FIXTURES / "fixtures.lock.json"
REPO = "itacsqv2/history-diorama"
LOCK_VERSION = 1

CLIOPATRIA_VERSION = "v0.2.2"
CLIOPATRIA_URL = (f"https://raw.githubusercontent.com/Seshat-Global-History-Databank/cliopatria/"
                  f"{CLIOPATRIA_VERSION}/cliopatria.geojson.zip")
NATURAL_EARTH_VERSION = "v5.1.2"
NATURAL_EARTH_LAYERS = ("ne_50m_land", "ne_50m_lakes", "ne_50m_rivers_lake_centerlines")
# Admin-0 countries, for region lookup only (design 3.7, decision B2); never drawn.
NATURAL_EARTH_LOOKUP_LAYERS = ("ne_110m_admin_0_countries",)
NATURAL_EARTH_BASE = f"https://raw.githubusercontent.com/nvkelso/natural-earth-vector/{NATURAL_EARTH_VERSION}/geojson"

# Paths inside the snapshot archive (and under `fixtures/raw/`).
CLIOPATRIA_FILE = "cliopatria/cliopatria.geojson.zip"
NOTICE_FILE = "LICENSES/ATTRIBUTION.md"
NOAA_ID = "src:noaa-ncei-earthquakes"
# The two plate models of the paleogeography slices (issue #200, design 3.4). Each is a Zenodo record; the snapshot
# keeps the four members the slices need (`pipeline/fetch/paleo.py`).
MULLER_ID = "src:gplates-muller2019"
MERDITH_ID = "src:gplates-merdith2021"
PALEO_IDS = (MULLER_ID, MERDITH_ID)
# The clothing harvest (issue #280): the Met's and Cleveland's open-access records. They are not in the data lock: the
# harvest (`pipeline.dress.harvest`) writes their `Source` records to `dress/sources.json`, from the entries below.
MET_ID = "src:met-open-access"
CLEVELAND_ID = "src:cleveland-open-access"
DRESS_IDS = (MET_ID, CLEVELAND_ID)
# Photos (#130): the Commons thumbnails and their licences. Optional, so a lock written before the source existed
# (the `data-2026-12-11` snapshot) is still a valid lock and builds with no photos.
COMMONS_ID = "src:commons"
# The modern city-scale reference (#61): the Protomaps extract of OpenStreetMap, ODbL 1.0 (`pipeline/fetch/osm.py`).
# Optional too: the locks up to `data-2026-12-22b` have none, and the fixtures never hold OpenStreetMap data.
OSM_ID = "src:osm-protomaps"
OPTIONAL_SOURCES = (COMMONS_ID, OSM_ID, *DRESS_IDS)
# The fossil occurrence counts (issue #202): the Paleobiology Database collection list (CC0) and Macrostrat's
# stage boundaries, which say which stage a collection belongs to. Macrostrat sits under `geologic/macrostrat/`
# in the snapshot, the layout of `fixtures/raw/geologic/` (`pipeline/geologic.py` reads it there).
PBDB_ID = "src:pbdb"
STAGE_IDS = (MACROSTRAT_ID, PBDB_ID)


def natural_earth_file(layer: str) -> str:
    return f"naturalearth/{layer}.geojson"


# Record fields per source. Attribution texts are quoted from each source's own repository at the
# locked version: Cliopatria README.md and LICENSE.md at v0.2.2 (the README links the data paper by
# DOI and has no formatted citation), and Natural Earth LICENSE.md at v5.1.2. Cliopatria's `citation`
# is the author-year form of that DOI, checked on Crossref by the project lead (issue #4); it stays out
# of `attribution`, which the published 2026-12-09 snapshot fixes.
SOURCES = {
    "src:cliopatria": {
        "title": "Cliopatria, Seshat Global History Databank",
        "url": "https://github.com/Seshat-Global-History-Databank/cliopatria/tree/v0.2.2",
        "license": "CC-BY-4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "attribution": ("Cliopatria v0.2.2, Seshat Global History Databank "
                        "(https://github.com/Seshat-Global-History-Databank/cliopatria), licensed under a Creative "
                        "Commons Attribution 4.0 International License. Its construction and source material are "
                        "described in https://doi.org/10.1038/s41597-025-04516-9."),
        "citation": "Bennett et al. (2025), Scientific Data 12, 247, https://doi.org/10.1038/s41597-025-04516-9",
        "version": CLIOPATRIA_VERSION,
    },
    "src:naturalearth": {
        "title": "Natural Earth 1:50m physical vectors (land, lakes, rivers) and 1:110m admin-0 countries",
        "url": "https://github.com/nvkelso/natural-earth-vector/tree/v5.1.2/geojson",
        "license": "LicenseRef-PublicDomain",
        "licenseUrl": "https://www.naturalearthdata.com/about/terms-of-use/",
        "attribution": "Made with Natural Earth. Free vector and raster map data @ naturalearthdata.com.",
        "version": NATURAL_EARTH_VERSION,
    },
    OSM_ID: {
        "title": "OpenStreetMap streets, water, buildings and place names of the city of Milan (Protomaps extract)",
        "url": "https://maps.protomaps.com/builds/",  # each lock entry holds the URL of the build it cut
        "license": "ODbL-1.0",
        "licenseUrl": "https://opendatacommons.org/licenses/odbl/1-0/",
        "attribution": ("© OpenStreetMap contributors. Available under the Open Database License 1.0 (ODbL), "
                        "https://opendatacommons.org/licenses/odbl/1-0/."),
    },
    COMMONS_ID: {
        "title": "Wikimedia Commons photos of places and events (thumbnails, authors and licences)",
        "url": "https://commons.wikimedia.org/",
        "license": "LicenseRef-WikimediaCommons-PerFile",
        "licenseUrl": "https://commons.wikimedia.org/wiki/Commons:Reuse_of_content_outside_Wikimedia",
        "attribution": ("Photographs from Wikimedia Commons (https://commons.wikimedia.org/), each under its own free "
                        "licence (CC0, public domain, CC BY or CC BY-SA). Each photo's author, licence and file page "
                        "are shown next to it. Thumbnails are scaled copies; the pictures are otherwise unchanged."),
        "modified": "Each photo is scaled to at most 960 px on the long side, with a 320 px copy, and saved as WebP.",
    },
    "src:wikidata": {
        "title": "Wikidata events, places and people, and labels and sitelinks of the Cliopatria items",
        "url": "https://www.wikidata.org/",
        "license": "CC0-1.0",
        "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
        "attribution": "Wikidata (https://www.wikidata.org/), dedicated to the public domain under CC0 1.0.",
    },
    # Design 3.4: public domain on the basis of NCEI's Open Data Policy PD-10-2-02, section 4.a; the
    # attribution names the database and NCEI and quotes NOAA's no-warranty sentence from the ISO record.
    # The citation is NCEI's own (design 3.2), dated per snapshot by `noaa_citation`.
    NOAA_ID: {
        "title": "NCEI/WDS Global Significant Earthquake Database",
        "url": "https://www.ncei.noaa.gov/products/natural-hazards/tsunamis-earthquakes-volcanoes/earthquakes",
        "license": "LicenseRef-PublicDomain",
        "licenseUrl": ("https://www.ncei.noaa.gov/sites/default/files/2023-12/"
                       "NCEI%20PD-10-2-02%20-%20Open%20Data%20Policy%20Signed.pdf"),
        "attribution": ("NCEI/WDS Global Significant Earthquake Database, NOAA National Centers for Environmental "
                        "Information. NOAA makes no warranty, expressed or implied, nor does the fact of distribution "
                        "constitute such a warranty."),
    },
    MULLER_ID: {
        "title": "GPlates plate model of Müller et al. (2019), global coastlines and rotations",
        "url": "https://doi.org/10.5281/zenodo.11601026",
        "license": "CC-BY-4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "attribution": ("Müller, R. D., Zahirovic, S., Williams, S. E., Cannon, J., Seton, M., Bower, D. J., Tetley, "
                        "M. G., Heine, C., Le Breton, E., Liu, S., Russell, S. H. J., Yang, T., Leonard, J., & Gurnis, "
                        "M. (2019). A global plate model including lithospheric deformation along major rifts and "
                        "orogens since the Triassic. Tectonics, 38(6), 1884-1907. https://doi.org/10.1029/2018TC005462. "
                        "Data: Zenodo https://doi.org/10.5281/zenodo.11601026, version 3.0, licensed under a Creative "
                        "Commons Attribution 4.0 International License."),
        "citation": "Müller et al. (2019), Tectonics 38(6), 1884-1907, https://doi.org/10.1029/2018TC005462",
        "version": "v3.0",
    },
    MERDITH_ID: {
        "title": "GPlates plate model of Merdith et al. (2021), global coastlines and rotations",
        "url": "https://doi.org/10.5281/zenodo.13635864",
        "license": "CC-BY-4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "attribution": ("Merdith, A. S., Williams, S. E., Collins, A. S., Tetley, M. G., Mulder, J. A., Blades, M. L., "
                        "Young, A., Armistead, S. E., Cannon, J., Zahirovic, S., & Müller, R. D. (2021). Extending "
                        "full-plate tectonic models into deep time: Linking the Neoproterozoic and the Phanerozoic. "
                        "Earth-Science Reviews, 214, 103477. https://doi.org/10.1016/j.earscirev.2020.103477. Data: "
                        "Zenodo https://doi.org/10.5281/zenodo.13635864, version 1.2.4, licensed under a Creative "
                        "Commons Attribution 4.0 International License."),
        "citation": "Merdith et al. (2021), Earth-Science Reviews 214, 103477, https://doi.org/10.1016/j.earscirev.2020.103477",
        "version": "v1.2.4",
    },
}

SOURCES[PBDB_ID] = {
    "title": "Paleobiology Database, collections of fossil occurrences",
    "url": "https://paleobiodb.org/data1.2/colls/list.csv",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "attribution": ("The Paleobiology Database (https://paleobiodb.org), the list of collections with their place, age "
                    "range and number of occurrences, released into the public domain (the data service states "
                    "\"Creative Commons CC0\")."),
}
SOURCES[MACROSTRAT_ID] = {**GEOLOGIC_SOURCES[MACROSTRAT_ID], "version": "defs/intervals API"}

# The lock entries a `--carry-from` refresh keeps from an earlier snapshot (issue #52, decision 6).
CARRIED_SOURCES = ("src:cliopatria", "src:naturalearth", "src:wikidata")
NOAA_CITATION = ("National Geophysical Data Center / World Data Service (NGDC/WDS): NCEI/WDS Global Significant "
                 "Earthquake Database. NOAA National Centers for Environmental Information. doi:10.7289/V5TD9V7K "
                 "[access date]")


def noaa_citation(retrieved: str) -> str:
    """NCEI's requested citation (design 3.2) with `[access date]` set to the snapshot date, written
    `(accessed <date>)` as in `fixtures/raw/calendar/calendar.lock.json`."""
    return NOAA_CITATION.replace("[access date]", f"(accessed {retrieved})")


LICENSE_NAMES = {
    "CC-BY-4.0": "CC BY 4.0",
    "LicenseRef-PublicDomain": "Public domain",
    "CC0-1.0": "CC0 1.0",
    "ODbL-1.0": "ODbL 1.0",
    "LicenseRef-WikimediaCommons-PerFile": "Per file: see each photo",
}
# Named in the notice only when a snapshot holds first-revision timestamps (`wikidata/first-revisions.json`
# not empty). The 2026-12-09 snapshot holds none, so its notice has no such line.
WIKIPEDIA_REVISIONS_ORIGIN = (
    "wikidata/first-revisions.json: first-revision timestamps of Wikipedia sitelinks, from each Wikipedia's "
    "MediaWiki API (action=query, prop=revisions), for the earliest-edition label fallback (design 3.10)")
RECORD_FIELDS = ("id", "title", "url", "license", "attribution", "citation", "changes", "modified", "retrieved", "version")


class LockError(Exception):
    pass


def read_geojson(path: Path) -> dict:
    """A GeoJSON file, or a zip holding exactly one `.geojson` member (Cliopatria's release form)."""
    if path.suffix == ".zip":
        with zipfile.ZipFile(path) as z:
            names = [n for n in z.namelist() if n.endswith(".geojson")]
            if len(names) != 1:
                raise LockError(f"{path}: expected one .geojson member, found {names}")
            with z.open(names[0]) as fh:
                return json.load(io.TextIOWrapper(fh, encoding="utf-8"))
    return json.loads(path.read_text(encoding="utf-8"))


def find_file(root: Path, rel: str) -> Path:
    """`root/rel`, or `root/rel.zip` when the fixtures hold it zipped."""
    for candidate in (root / rel, root / f"{rel}.zip"):
        if candidate.is_file():
            return candidate
    raise LockError(f"{root / rel} is missing")


def snapshot_names(date: str) -> dict:
    asset = f"diorama-raw-{date}.tar.zst"
    tag = f"data-{date}"
    return {
        "id": f"diorama-raw-{date}", "tag": tag, "asset": asset,
        "url": f"https://github.com/{REPO}/releases/download/{tag}/{asset}",
    }


def source_record(entry: dict) -> dict:
    """The `Source` record part of a lock entry: everything except `files`, `origins` and `licenseUrl`."""
    return {k: entry[k] for k in RECORD_FIELDS if k in entry}


def check_sources(entries: list[dict], where: str, ids=None) -> None:
    """Validates each entry as a `Source` record and checks its `files[]`.

    The entries must be exactly `ids` (default: every source in `SOURCES` but the optional ones), plus any of
    `OPTIONAL_SOURCES`."""
    doc = {"schemaVersion": 1, "kind": "Source", "records": [source_record(e) for e in entries]}
    errors = validate_document(doc)
    if errors:
        raise LockError(f"{where}: invalid Source records: " + "; ".join(f"{e['path']} {e['message']}" for e in errors))
    expected = sorted(s for s in SOURCES if s not in OPTIONAL_SOURCES) if ids is None else sorted(ids)
    found = sorted(e["id"] for e in entries if e["id"] not in OPTIONAL_SOURCES or e["id"] in expected)
    if found != expected:
        raise LockError(f"{where}: sources are {found}, expected {expected}")
    for e in entries:
        files = e.get("files")
        if not isinstance(files, list) or not files:
            raise LockError(f"{where}: {e['id']} lists no files")
        for f in files:
            if not (isinstance(f.get("path"), str) and isinstance(f.get("sha256"), str) and len(f["sha256"]) == 64
                    and type(f.get("bytes")) is int):
                raise LockError(f"{where}: {e['id']} has a file without path, sha256 and bytes: {f}")


def write_json(path: Path, value: dict) -> None:
    """Writes a lock: sorted keys and a two-space indent, because locks are committed and read in review."""
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(value, sort_keys=True, indent=2, ensure_ascii=False, allow_nan=False) + "\n"
    path.write_bytes(text.encode("utf-8"))


def read_lock(path: Path, ids=None) -> dict:
    """Reads and checks `data/sources.lock.json`. A missing file names the command that makes it.

    `ids` names the sources the lock must hold (default: every source in `SOURCES`)."""
    if not path.exists():
        raise LockError(f"{path} is missing: run `npm run data:refresh` to fetch the sources and write it")
    lock = json.loads(path.read_text(encoding="utf-8"))
    if lock.get("lockVersion") != LOCK_VERSION:
        raise LockError(f"{path}: lockVersion {lock.get('lockVersion')!r}, expected {LOCK_VERSION}")
    snap = lock.get("snapshot") or {}
    for key in ("id", "tag", "asset", "url", "sha256", "bytes"):
        if key not in snap:
            raise LockError(f"{path}: snapshot.{key} is missing")
    check_sources(lock.get("sources") or [], str(path), ids)
    return lock


def read_fixtures_lock(path: Path = FIXTURES_LOCK) -> dict:
    if not path.exists():
        raise LockError(f"{path} is missing: cut the fixtures with `python -m pipeline.fetch.cut_fixtures`")
    lock = json.loads(path.read_text(encoding="utf-8"))
    check_sources(lock.get("sources") or [], str(path))
    return lock


def locked_files(lock: dict) -> dict[str, dict]:
    """Every archive member the lock names: source files plus the snapshot's own files (the notice)."""
    files = {}
    for entry in lock["sources"]:
        for f in entry["files"]:
            files[f["path"]] = f
    for f in lock["snapshot"].get("files", []) if isinstance(lock.get("snapshot"), dict) else []:
        files[f["path"]] = f
    return files


def verify_files(root: Path, entries: list[dict]) -> None:
    """Checks every file of every entry under `root` against its locked size and sha256."""
    for e in entries:
        for f in e["files"]:
            p = root / f["path"]
            if not p.is_file():
                raise LockError(f"{p} is missing ({e['id']})")
            size = p.stat().st_size
            if size != f["bytes"] or sha256_file(p) != f["sha256"]:
                raise LockError(f"{p} does not match its lock entry ({e['id']}): {size} bytes, sha256 {sha256_file(p)}")


def _files_line(files: list[dict]) -> str:
    if len(files) <= 4:
        return ", ".join(f["path"] for f in files)
    folders = sorted({f["path"].split("/", 1)[0] for f in files})
    return f"{len(files)} files under {', '.join(folder + '/' for folder in folders)}"


SNAPSHOT_INTRO = "This snapshot holds raw files from eight sources, unchanged. Each keeps its own licence."


def with_citations(entries: list[dict]) -> list[dict]:
    """The entries, each with its source's `citation` when the entry has none.

    Entries written by a refresh already carry it. The 2026-12-09 lock predates the field, and its
    archived notice must not change, so only the release notes and `sources.json` fill it in.
    """
    return [{"citation": SOURCES[e["id"]]["citation"], **e} if "citation" in SOURCES.get(e["id"], {}) else e for e in entries]


def notice_text(entries: list[dict], title: str, intro: str = SNAPSHOT_INTRO) -> str:
    """`LICENSES/ATTRIBUTION.md` inside the archive and the fixtures. Prints each entry's own `citation`."""
    if intro == SNAPSHOT_INTRO:  # the photo pool (#130) and the OpenStreetMap extract (#61) are optional
        optional = sum(e["id"] in (COMMONS_ID, OSM_ID) for e in entries)
        intro = intro.replace("eight", ("eight", "nine", "ten")[optional])
    lines = [f"# {title}", "", intro, ""]
    for e in sorted(entries, key=lambda e: e["id"]):
        lines += [
            f"## {e['title']}",
            "",
            f"- Licence: {LICENSE_NAMES[e['license']]} ({e['license']}), {SOURCES[e['id']]['licenseUrl']}",
            f"- Version: {e['version']}",
            f"- Retrieved: {e['retrieved']}",
            f"- Source: {e['url']}",
            f"- Attribution: {e['attribution']}",
            *([f"- Modified: {e['modified']}"] if e.get("modified") else []),
            *(f"- Also from: {origin}" for origin in e.get("origins", [])),
            f"- Files: {_files_line(e['files'])}",
            *([f"- Citation: {e['citation']}"] if e.get("citation") else []),
            "",
        ]
    return "\n".join(lines)

SOURCES[MET_ID] = {
    "title": "The Metropolitan Museum of Art, Open Access: clothing, textiles, jewellery and portraits",
    "url": "https://github.com/metmuseum/openaccess",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "attribution": ("The Metropolitan Museum of Art, New York, Open Access dataset "
                    "(https://github.com/metmuseum/openaccess), which waives all copyright and related or neighboring "
                    "rights under the Creative Commons Zero license. Only objects whose record says public domain are used. "
                    "Each object links to its page on metmuseum.org."),
}
SOURCES[CLEVELAND_ID] = {
    "title": "The Cleveland Museum of Art, Open Access: textiles, lace, jewellery and portraits",
    "url": "https://www.clevelandart.org/open-access",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "attribution": ("The Cleveland Museum of Art, Open Access API (https://openaccess-api.clevelandart.org/), made "
                    "available under a Creative Commons Zero (CC0) designation. Only records whose share_license_status "
                    "is CC0 are used. Each object links to its page on clevelandart.org."),
}
