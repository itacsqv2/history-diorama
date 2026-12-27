"""The Roman road snapshot for the roads file: Itiner-e, 2024 canonical version (issue #270 PR 3, design 3.4).

    python -m pipeline.fetch.roads     # needs the network; run by hand, never by verify

Itiner-e is the first spatially detailed dataset of the roads of the Roman Empire (de Soto, Pažout, Brughmans et al., Scientific
Data 2025, https://doi.org/10.1038/s41597-025-06140-z). The data is a Zenodo record, licensed CC BY 4.0. The refresh pins one
version and checks four things before it keeps anything:

1. the licence: DataCite, the registry that holds the record's metadata, must still answer `CC-BY-4.0` for the DOI and the pinned
   version (`RIGHTS_URI`, `VERSION`). A record that changes licence stops the refresh;
2. the file: the record lists `itinere_roads.geojson` with the pinned size and MD5 (`FILE_MD5`);
3. the download: its length is at most the pinned size, and its MD5 and SHA-256 are the pinned ones (`FILE_SHA256`). The 78 MB
   original is cached in `data/raw/itinere/` (git-ignored) and never committed;
4. the shape: 14,769 `MultiLineString` sections in EPSG:3395 with the fields the reduction reads.

The reduction (`reduce`) is what is committed, as `data/roads/sections.json` (about 3 MB) beside `roads.lock.json`, and the build
reads it offline, as it does `data/flows/`. For each section it keeps the id, the name, the class (`Route_Type`), the certainty
grade (`Segment_s`) and the two dates (`Lower_Date`, `Upper_Date`; the source writes 9999 for none), the construction period it names
(`Cons_per_e`, kept as text), and its lines: reprojected
from EPSG:3395 to longitude and latitude on WGS 84, simplified to `SIMPLIFY_METRES` (Douglas-Peucker, in the source's metres),
rounded to 0.001 degree, and with the height dropped. Which dates a road is drawn over is the build's rule (`pipeline.roads`).
"""

import hashlib
import json
import math
import sys
from datetime import UTC, datetime
from pathlib import Path

from pipeline import canonical

from .http import FetchError, PoliteClient, download, sha256_file
from .sources import ROOT, write_json

DIR = ROOT / "data" / "roads"
RAW_DIR = ROOT / "data" / "raw" / "itinere"
LOCK_FILE = "roads.lock.json"
SECTIONS_FILE = "sections.json"
SOURCE_ID = "src:itinere"

RECORD = 17122148
DOI = "10.5281/zenodo.17122148"
VERSION = "1.3"
PAPER_DOI = "10.1038/s41597-025-06140-z"
FILE_NAME = "itinere_roads.geojson"
FILE_BYTES = 78_054_413
FILE_MD5 = "1316a6aa975b5e3db2e3c9e90fb3714b"
FILE_SHA256 = "4f8f5cf99f387bab2c509b1bf50143e9a3117691e316f2f46a9bb1d3d4b1cc34"
FILE_URL = f"https://zenodo.org/api/records/{RECORD}/files/{FILE_NAME}/content"
RECORD_URL = f"https://zenodo.org/api/records/{RECORD}"
DATACITE_URL = f"https://api.datacite.org/dois/{DOI}"
RIGHTS_URI = "https://creativecommons.org/licenses/by/4.0/"
FEATURES = 14_769
SIMPLIFY_METRES = 200.0
POSITION_DIGITS = 3
COLUMNS = ["id", "name", "class", "certainty", "lower", "upper", "period", "lines"]
CLASSES = {1: "secondary", 2: "main"}
GRADES = ("Certain", "Conjectured", "Hypothetical")
NO_DATE = 9999
MAX_SECTIONS = 20_000  # the source holds 14,769; far more means the wrong file

#: WGS 84 ellipsoid, for the inverse of EPSG:3395 (World Mercator, ellipsoidal).
_A = 6378137.0
_E = 0.0818191908426215


def unproject(x: float, y: float) -> tuple[float, float]:
    """`(longitude, latitude)` in degrees of an EPSG:3395 point (metres): the standard iteration for the inverse of the
    ellipsoidal Mercator, converged to 1e-12 rad (below a millimetre)."""
    t = math.exp(-y / _A)
    phi = math.pi / 2 - 2 * math.atan(t)
    for _ in range(20):
        s = _E * math.sin(phi)
        nxt = math.pi / 2 - 2 * math.atan(t * ((1 - s) / (1 + s)) ** (_E / 2))
        done = abs(nxt - phi) < 1e-12
        phi = nxt
        if done:
            break
    return math.degrees(x / _A), math.degrees(phi)


def reduce_lines(multiline: list, metres: float = SIMPLIFY_METRES, digits: int = POSITION_DIGITS) -> list[list[list[float]]]:
    """The lines of one section: each part simplified in the source's metres, reprojected, rounded, height dropped, with
    repeated vertices removed. A part that is left with one vertex is dropped."""
    from shapely.geometry import LineString  # build tool only; imported here so the build's other steps do not need it

    out: list[list[list[float]]] = []
    for part in multiline:
        simple = LineString([(p[0], p[1]) for p in part]).simplify(metres, preserve_topology=False)
        line: list[list[float]] = []
        for x, y in simple.coords:
            lon, lat = unproject(x, y)
            p = [round(lon, digits) + 0.0, round(lat, digits) + 0.0]
            if not line or p != line[-1]:
                line.append(p)
        if len(line) >= 2:
            out.append(line)
    return out


def source_date(fid: int, props: dict, key: str) -> int:
    """A section's start or end year as the source writes it: a whole number (9999 for none; a missing field is none too).
    Anything else, text or a fraction, raises `FetchError`: a date is never guessed."""
    value = props.get(key, NO_DATE)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value != int(value):
        raise FetchError(f"road section {fid} has {key} {value!r}, expected a whole year or {NO_DATE}")
    return int(value)


def period(fid: int, props: dict) -> str | None:
    """The construction period the source names for a section (`Cons_per_e`, for example "Claudius (46 CE)"), or `None`. The
    text is kept as the source writes it; `pipeline.roads` reads the years from it."""
    value = props.get("Cons_per_e")
    if value is None:
        return None
    if not isinstance(value, str):
        raise FetchError(f"road section {fid} has Cons_per_e {value!r}, expected text")
    return value.strip() or None


def reduce_features(doc: dict) -> tuple[list[list], int]:
    """The rows of `sections.json`, sorted by id, and the number of sections left out, from the source's FeatureCollection.
    A section is left out when its lines collapse to a point at 0.001 degree: the 331 stubs of junctions, up to about 120 m
    long, that no map zoom could draw. Raises `FetchError` on a shape the reduction does not know."""
    crs = ((doc.get("crs") or {}).get("properties") or {}).get("name", "")
    if not str(crs).endswith("EPSG::3395"):
        raise FetchError(f"the roads are in {crs!r}, the reduction reads EPSG:3395")
    features = doc.get("features")
    if not isinstance(features, list) or not 0 < len(features) <= MAX_SECTIONS:
        raise FetchError(f"the roads file holds {len(features) if isinstance(features, list) else features!r} features")
    rows, seen, dropped = [], set(), 0
    for f in features:
        p, g = f.get("properties") or {}, f.get("geometry") or {}
        if g.get("type") != "MultiLineString":
            raise FetchError(f"a road section is a {g.get('type')}, expected MultiLineString")
        fid, name, grade, kind = p.get("InLine_FID"), p.get("Name"), p.get("Segment_s"), CLASSES.get(p.get("Route_Type"))
        if not isinstance(fid, int) or fid in seen or not (0 <= fid < 100_000):
            raise FetchError(f"a road section has the id {fid!r}")
        if not isinstance(name, str) or not name.strip() or grade not in GRADES or kind is None:
            raise FetchError(f"road section {fid} has name {name!r}, certainty {grade!r}, class {p.get('Route_Type')!r}")
        seen.add(fid)
        lines = reduce_lines(g["coordinates"])
        if not lines:
            dropped += 1
            continue
        rows.append([fid, name.strip(), kind, grade.lower(), source_date(fid, p, "Lower_Date"), source_date(fid, p, "Upper_Date"),
                     period(fid, p), lines])
    rows.sort(key=lambda r: r[0])
    return rows, dropped


def md5_file(path: Path) -> str:
    h = hashlib.md5(usedforsecurity=False)  # the record publishes MD5, so that is what the check compares
    with open(path, "rb") as fh:
        while chunk := fh.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


def check_record(datacite: dict, record: dict) -> None:
    """The licence and the version, from DataCite, and the file, from Zenodo. Raises `FetchError` on any difference from
    what is pinned."""
    attrs = (datacite.get("data") or {}).get("attributes") or {}
    rights = [r.get("rightsUri") for r in attrs.get("rightsList") or []]
    if rights != [RIGHTS_URI]:
        raise FetchError(f"DataCite rights for {DOI} are {rights}, the refresh takes only {RIGHTS_URI} (CC BY 4.0)")
    if attrs.get("version") != VERSION:
        raise FetchError(f"DataCite version of {DOI} is {attrs.get('version')!r}, the refresh is pinned to {VERSION!r}")
    files = {f.get("key"): f for f in record.get("files") or []}
    entry = files.get(FILE_NAME)
    if not entry or entry.get("size") != FILE_BYTES or entry.get("checksum") != f"md5:{FILE_MD5}":
        raise FetchError(f"the record does not list {FILE_NAME} with {FILE_BYTES} bytes and md5 {FILE_MD5}: {entry}")


SOURCE = {
    "id": SOURCE_ID,
    "title": "A High-Resolution Dataset of Roads of the Roman Empire: Itiner-e static version 2024",  # the record's own title
    "url": f"https://doi.org/{DOI}",
    "license": "CC-BY-4.0",
    "licenseUrl": RIGHTS_URI,
    "attribution": ("Itiner-e, 2024 version 1.3, by Pau de Soto, Adam Pažout, Tom Brughmans and collaborators (Universitat Autònoma "
                    "de Barcelona, Aarhus University), licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). "
                    f"DIORAMA simplified the lines to {SIMPLIFY_METRES:.0f} m and rounded them to 0.001 degree, converted the "
                    "dates to astronomical years, read construction years from the period the source names (Cons_per_e) for roads "
                    "that have no date of their own, and gave the remaining undated roads the whole span of the dataset, c. 300 BCE "
                    "to 300 CE."),
    "citation": ("de Soto, P., Pažout, A., Brughmans, T., Vahlstrup, P. B., Auir, Á., Bongers, T., Christoffersen, J. E. B., Crépy, M., Johansen, M. H., Lewis, J., Manière, L., Massa, M. R., Møller, L. M. H., Redon, B., Renda, G., Şahin, H., Sobotková, A., Spatzek, A. L., Verhagen, P., Weissova, B.. Itiner-e: A high-resolution dataset of roads of the Roman Empire. "
                 f"Scientific Data 12, 1731 (2025). https://doi.org/{PAPER_DOI}"),
    "changes": ["bce_to_astronomical", "lines_rounded", "lines_simplified", "dated_by_span"],
}


def fetch(dest: Path, retrieved: str, raw_dir: Path = RAW_DIR, client: PoliteClient | None = None, log=print) -> dict:
    """Checks the record, downloads the original into `raw_dir` when it is not there, reduces it, and writes
    `sections.json` and the lock under `dest`. Returns the lock."""
    client = client or PoliteClient()
    _, datacite = client.get_json(DATACITE_URL, {}, kind="api")
    _, record = client.get_json(RECORD_URL, {}, kind="api")
    check_record(datacite, record)
    raw = raw_dir / FILE_NAME
    if not (raw.is_file() and raw.stat().st_size == FILE_BYTES and sha256_file(raw) == FILE_SHA256):
        log(f"roads: downloading {FILE_NAME} ({FILE_BYTES:,} B)")
        got = download(FILE_URL, raw, FILE_SHA256, max_bytes=FILE_BYTES)
        if got["bytes"] != FILE_BYTES:
            raise FetchError(f"{FILE_NAME} is {got['bytes']} bytes, expected {FILE_BYTES}")
    if md5_file(raw) != FILE_MD5:
        raise FetchError(f"{raw} does not have the md5 the record publishes ({FILE_MD5})")
    rows, dropped = reduce_features(json.loads(raw.read_text(encoding="utf-8")))
    if len(rows) + dropped != FEATURES:
        raise FetchError(f"the reduction kept {len(rows)} sections and left out {dropped}, the pinned file holds {FEATURES}")
    dest.mkdir(parents=True, exist_ok=True)
    canonical.write(dest / SECTIONS_FILE, {"columns": COLUMNS, "rows": rows})
    files = [{"about": ("One row per road section of Itiner-e, in the order of `columns`: lines reprojected to WGS 84, simplified "
                        f"to {SIMPLIFY_METRES:.0f} m and rounded to 0.001 degree; dates as the source gives them (9999 for none)."),
              "path": SECTIONS_FILE, "url": FILE_URL}]
    for f in files:
        f["sha256"], f["bytes"] = sha256_file(dest / f["path"]), (dest / f["path"]).stat().st_size
    lock = {
        "lockVersion": 1,
        "purpose": "Itiner-e Roman roads for the roads file (issue #270): committed, read offline by the build.",
        "origin": {"record": RECORD, "doi": DOI, "version": VERSION, "file": FILE_NAME, "bytes": FILE_BYTES, "md5": FILE_MD5,
                   "sha256": FILE_SHA256, "url": FILE_URL, "rights": RIGHTS_URI, "paper": f"https://doi.org/{PAPER_DOI}",
                   "simplifyMetres": SIMPLIFY_METRES, "positionDigits": POSITION_DIGITS, "sections": FEATURES,
                   "leftOut": dropped},
        "retrieved": retrieved,
        "sources": [{**SOURCE, "retrieved": retrieved, "version": f"{VERSION} (Zenodo record {RECORD}, 2024 canonical version)",
                     "files": files}],
    }
    write_json(dest / LOCK_FILE, lock)
    log(f"roads: {len(rows)} sections ({dropped} left out), {sum(len(r[7]) for r in rows)} lines, {sum(len(l) for r in rows for l in r[7]):,} vertices, "
        f"{(dest / SECTIONS_FILE).stat().st_size:,} B")
    return lock


def main() -> int:
    today = datetime.now(UTC).strftime("%Y-%m-%d")
    try:
        fetch(DIR, today)
    except FetchError as e:
        print(f"roads fetch FAILED: {e}", file=sys.stderr)
        return 1
    print(f"wrote {DIR}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
