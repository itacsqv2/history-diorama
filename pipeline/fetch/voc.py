"""The voyages of the Dutch East India Company for the flows file: Dutch-Asiatic Shipping, grouped (issue #270, design 3.4).

    python -m pipeline.fetch.voc     # needs the network; run by hand, never by verify

Dutch-Asiatic Shipping (Bruijn, Gaastra and Schöffer, 1979-1987) is a register of the voyages between the Netherlands and Asia of
the Dutch East India Company (VOC) and, before 1602, of the companies it grew from, 1595 to 1795. The enriched edition of
the Huygens Institute (Petram, 2026) is CC BY 4.0. The older edition was CC BY-NC-SA; `PERMISSION` quotes the record's own
statement that the release under CC BY was allowed. The refresh checks four things before it keeps anything:

1. the licence: each of the two records must still answer CC BY 4.0, at the pinned version;
2. the files: each record lists the pinned files with the pinned SHA-1. The documentation that holds the permission is one of them,
   so the quote cannot change unseen;
3. the downloads: size and SHA-256. The originals stay in `data/raw/voc/` (git-ignored);
4. the shape: the columns the reduction reads, `VOYAGES` rows, and an entry in `voc-places.json` for each place.

**What is committed** is the reduction, not the tables. `voc.json` has one row per group: direction, start, destination, whether
the register dates a call at the Cape, and the decade of departure; with the first year of departure, the last year of arrival, and the
numbers of the voyages in it (the register's page of a voyage is `VOYAGE_URL` and its number), so every count can be checked.
`voc-gazetteer.json` and `voc-harbours.json` hold the points of the places, from the GLOBALISE gazetteer and from Wikidata.

**Which voyages are counted.** One that arrived: with a place and a date for both the departure and the arrival. The date of arrival is the
register's "date of arrival at destination", and a ship that was lost or taken on the way has none. `DROP_ORDER` lists why a voyage is
left out, and each is counted once, under the first reason that applies:

- `lost-at-arrival`: in `voc-excluded.json`, the reviewed voyages with an arrival whose notes say the ship was lost on the way in;
- `no-departure-date`, `no-departure-place`, `no-arrival-date`, `no-arrival-place`;
- `dates-disagree`: a date that cannot be read, dates out of order, or more than `MAX_LEG_YEARS` years between two of them.

**The Cape.** `cape` is true when the register gives a date of arrival at or departure from the Cape (it counts a call at False Bay as
one). False means only that no call is dated. It is false when the Cape is itself the start or the destination.

**The decade.** `PERIOD_YEARS` is 10, measured on the 6,136 voyages the map draws. With 5 years, 45% of the groups hold fewer than five
voyages and 15% of the voyages end in a later period than they start in; with 10 years, 40% and 7%. With 25 years the groups are fuller (28%), but
the outward voyages of 1700 to 1724 are one number, 688, although they rose from 238 in the first decade to 327 in the third. Ten years
keeps that rise, and is a period a reader knows.
"""

import csv
import hashlib
import io
import json
import re
import sys
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlencode
from xml.etree import ElementTree

from pipeline import canonical

from . import sparql
from .flows import DIR
from .http import FetchError, PoliteClient, download, sha256_file
from .sources import ROOT, write_json

RAW_DIR = ROOT / "data" / "raw" / "voc"
LOCK_FILE = "voc.lock.json"
GROUPS_FILE = "voc.json"
GAZETTEER_FILE = "voc-gazetteer.json"
HARBOURS_FILE = "voc-harbours.json"
PLACES_FILE = "voc-places.json"
EXCLUDED_FILE = "voc-excluded.json"
SOURCE_ID = "src:das-voyages"
GAZETTEER_ID = "src:globalise-places"
HARBOURS_ID = "src:wikidata-harbours"
#: The files each source of the lock must list.
FILES = {SOURCE_ID: [GROUPS_FILE], GAZETTEER_ID: [GAZETTEER_FILE], HARBOURS_ID: [HARBOURS_FILE]}

DATAVERSE = "https://dataverse.nl/api"
WIKIDATA_API = "https://www.wikidata.org/w/api.php"
VOYAGE_URL = "https://resources.huygens.knaw.nl/das/detailVoyage/"
LICENCE_NAME = "CC-BY-4.0"
#: The records: DOI, version, and the files the refresh pins as `(id, name, bytes, SHA-1 as the record gives it, SHA-256)`.
RECORDS = {
    SOURCE_ID: ("10.34894/RJ7UEA", (1, 0), [
        (615572, "das_voyage.csv", 2_409_826, "0ef312ad10eb289247ebabf766523d5c8ad008c6", "bd30e1004755f33359391eb646149508345f924a1d2862ac1d5ac5f91e022a4c"),
        (615575, "das_place.csv", 4_580, "27ec5db662547a667209be5d4719922d65cda115", "05e357923507c550ecc3b4465bbfac9cf49ff817c9df45c09ff84806204adcab"),
        (615585, "dataset-documentation.pdf", 86_518, "501666f3062d1b18979dd884fa2749486f21d496", "783cb6bbcfce680dda2cc59c93416a57353cd2e78fbb0268e33907619ef9504c"),
    ]),
    GAZETTEER_ID: ("10.34894/UFFFNO", (3, 0), [
        (615664, "GLOBALISE - Places in the Dutch East India Company Archives (1602-1799).xlsx", 1_281_398,
         "443d61b84a300da95534de62db4ab7c87da00185", "b0fc884f27bc38da148bef25c3ab9b3c4db139f997eaa6c2dd3fa19ceeb322e9"),
    ]),
}
#: `dataset-documentation.pdf`, page 1, "Note on rights", word for word (read on 2026-12-26).
PERMISSION = ("Note on rights: while the original DAS dataset is licensed under CC BY-NC-SA 4.0, the GLOBALISE project was granted permission by "
              "Sebastiaan Derks, head of the Huygens Data & Collections department, to use all Huygens data and make them available "
              "under a CC BY 4.0 license.")
VOYAGES = 8_189
PLACES = 74
PERIOD_YEARS = 10
MAX_LEG_YEARS = 3
CAPE = "DAS_pl066"
DROP_ORDER = ("lost-at-arrival", "no-departure-date", "no-departure-place", "no-arrival-date", "no-arrival-place", "dates-disagree")
COLUMNS = ["direction", "from", "to", "cape", "decade", "first", "last", "voyages"]
VOYAGE_FIELDS = ("voyId", "voyNumberDAS", "heenreis", "terugreis", "voyDepartureEDTF", "voyDeparturePlaceID", "voyCapeArrivalEDTF",
                 "voyCapeDepartureEDTF", "voyArrivalDateEDTF", "voyArrivalPlaceID")
_DAY = r"[0-9]{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12][0-9]|3[01]))?)?"
_ONE = re.compile(rf"({_DAY})[?~]?")
_RANGE = re.compile(rf"\[?({_DAY})[,/]({_DAY})\]?")
_TWO_YEARS = re.compile(r"([0-9]{4})/([0-9]{2})")
_BEFORE = re.compile(rf"\[\.\.({_DAY})\]")


# --- The register -----------------------------------------------------------------------------------

def read_date(value: str) -> tuple[str, str] | None:
    """`(earliest, latest)` of a date of the register: `1601`, `1601-02`, `1601-02-03`, with `?` or `~` for doubt, a range
    (`[1614-01-05,1614-02-05]`, `1604/1605`, or `1632/33` for two years in a row) or `[..1627-07-06]`, on or before. None for anything else, such as a month 43."""
    if m := _ONE.fullmatch(value) or _BEFORE.fullmatch(value):
        return m[1], m[1]
    if m := _RANGE.fullmatch(value):
        return m[1], m[2]
    if (m := _TWO_YEARS.fullmatch(value)) and (int(m[1]) + 1) % 100 == int(m[2]):
        return m[1], str(int(m[1]) + 1)
    return None


def year(day: str) -> int:
    return int(day[:4])


def in_order(a: tuple[str, str], b: tuple[str, str]) -> bool:
    """Whether date `b` can follow `a` on one voyage: not before it, as far as both say, and at most `MAX_LEG_YEARS` later."""
    n = min(len(a[0]), len(b[1]))
    return a[0][:n] <= b[1][:n] and year(b[1]) - year(a[0]) <= MAX_LEG_YEARS


def voyage(row: dict, lost: set[int]) -> tuple[tuple | None, str | None]:
    """`((direction, from, to, cape, departure year, arrival year), None)` for a voyage that counts, else `(None, reason)`."""
    if int(row["voyId"]) in lost:
        return None, "lost-at-arrival"
    for field, reason in (("voyDepartureEDTF", "no-departure-date"), ("voyDeparturePlaceID", "no-departure-place"),
                          ("voyArrivalDateEDTF", "no-arrival-date"), ("voyArrivalPlaceID", "no-arrival-place")):
        if not row[field]:
            return None, reason
    days = [read_date(row[f]) for f in ("voyDepartureEDTF", "voyCapeArrivalEDTF", "voyCapeDepartureEDTF", "voyArrivalDateEDTF") if row[f]]
    if None in days or not all(in_order(a, b) for a, b in zip(days, days[1:])) or not in_order(days[0], days[-1]):
        return None, "dates-disagree"
    ends = row["voyDeparturePlaceID"], row["voyArrivalPlaceID"]
    cape = bool(row["voyCapeArrivalEDTF"] or row["voyCapeDepartureEDTF"]) and CAPE not in ends
    return ("out" if row["heenreis"] == "1" else "home", *ends, cape, year(days[0][0]), year(days[-1][1])), None


def group(rows: list[dict], lost: set[int]) -> tuple[list[list], dict[str, int]]:
    """The rows of `voc.json` in the order of `COLUMNS`, sorted, and how many voyages each reason left out."""
    groups: dict[tuple, list[tuple[int, int, int]]] = {}
    dropped = dict.fromkeys(DROP_ORDER, 0)
    for row in rows:
        kept, reason = voyage(row, lost)
        if kept is None:
            dropped[reason] += 1
            continue
        *key, start, end = kept
        groups.setdefault((*key, start // PERIOD_YEARS * PERIOD_YEARS), []).append((start, end, int(row["voyId"])))
    return [[*key, min(v[0] for v in found), max(v[1] for v in found), sorted(v[2] for v in found)]
            for key, found in sorted(groups.items())], dropped


def read_table(data: bytes, fields: tuple[str, ...], what: str) -> list[dict]:
    rows = list(csv.DictReader(io.StringIO(data.decode("utf-8-sig"))))
    if not rows or any(f not in rows[0] for f in fields):
        raise FetchError(f"{what} does not have the columns {', '.join(fields)}")
    return rows


def check_voyages(rows: list[dict], places: set[str]) -> None:
    if len(rows) != VOYAGES or len({r["voyId"] for r in rows}) != VOYAGES:
        raise FetchError(f"the register holds {len(rows)} voyages, expected {VOYAGES} with one id each")
    for r in rows:
        if {r["heenreis"], r["terugreis"]} != {"0", "1"}:
            raise FetchError(f"voyage {r['voyNumberDAS']} is neither outward nor homeward")
        for f in ("voyDeparturePlaceID", "voyArrivalPlaceID"):
            if r[f] and r[f] not in places:
                raise FetchError(f"voyage {r['voyNumberDAS']} has the place {r[f]}, which {PLACES_FILE} does not list")


# --- The places -------------------------------------------------------------------------------------

_XML = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
_RELATION = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"


def read_sheet(data: bytes, name: str) -> list[dict[str, str]]:
    """The rows of one sheet of an .xlsx file as `{column title: text}`. The first row holds the titles."""
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        shared = ["".join(t.text or "" for t in si.iter(f"{_XML}t")) for si in ElementTree.fromstring(z.read("xl/sharedStrings.xml"))]
        targets = {r.get("Id"): r.get("Target") for r in ElementTree.fromstring(z.read("xl/_rels/workbook.xml.rels"))}
        sheet = next((s for s in ElementTree.fromstring(z.read("xl/workbook.xml")).iter(f"{_XML}sheet") if s.get("name") == name), None)
        if sheet is None:
            raise FetchError(f"the gazetteer has no sheet {name!r}")
        rows = []
        for r in ElementTree.fromstring(z.read("xl/" + targets[sheet.get(_RELATION)].removeprefix("/xl/"))).iter(f"{_XML}row"):
            cells = {}
            for c in r.iter(f"{_XML}c"):
                v = c.find(f"{_XML}v")
                text = "".join(t.text or "" for t in c.iter(f"{_XML}t")) if c.get("t") == "inlineStr" else None if v is None else v.text
                if text is not None:
                    cells[re.match("[A-Z]+", c.get("r"))[0]] = shared[int(text)] if c.get("t") == "s" else text
            rows.append(cells)
    titles = rows[0]
    return [{titles[k]: v for k, v in cells.items() if k in titles} for cells in rows[1:]]


def gazetteer_points(places: list[dict], overview: list[dict], labels: list[dict]) -> dict[str, dict]:
    """`{GLOBALISE id: {label, lat, lon}}` of the entries `voc-places.json` matches. The entry's point must be `certain`, and one of
    its labels must be the register's name exactly, letter case aside, unless the review says why it is the place (`why`)."""
    entries = {r["glob_id"]: r for r in overview if "glob_id" in r}
    names: dict[str, set[str]] = {}
    for r in overview:
        names.setdefault(r.get("glob_id", ""), set()).update(x.casefold() for x in (r.get("pref_label", ""), *r.get("alt_labels", "").split("|")) if x)
    for r in labels:
        names.setdefault(r.get("glob_id", ""), set()).add(r.get("label", "").casefold())
    out = {}
    for p in places:
        if p["use"] != "gazetteer":
            continue
        e = entries.get(p["match"])
        if e is None or e.get("coord_certainty") != "certain" or not e.get("latitude") or not e.get("longitude"):
            raise FetchError(f"{p['id']} {p['name']}: the gazetteer has no certain point for {p['match']}")
        if p["name"].casefold() not in names[p["match"]] and not p.get("why"):
            raise FetchError(f"{p['id']} {p['name']}: {p['match']} ({e['pref_label']}) does not have that name, and the review gives no reason")
        out[p["match"]] = {"label": e["pref_label"], "lat": e["latitude"], "lon": e["longitude"]}
    return dict(sorted(out.items()))


def point_item(place: dict) -> str:
    """The Wikidata item that gives the point of a `wikidata` place: its own, or `pointQid` when its own has no coordinate."""
    return place.get("pointQid", place["qid"])


def item_points(client: PoliteClient, qid: str, responses: list[dict]) -> list[dict]:
    """The coordinates (P625) of one Wikidata item on Earth as rows of `voc-harbours.json`, deprecated ones left out. Each item is read by
    its id from the Wikidata API, not from the query service, which limits generic clients hard and is not needed for known items."""
    params = {"action": "wbgetclaims", "entity": qid, "property": "P625", "format": "json"}
    body, doc = client.get_json(WIKIDATA_API, params)
    responses.append({"url": f"{WIKIDATA_API}?{urlencode(params)}", "bytes": len(body), "sha256": hashlib.sha256(body).hexdigest()})
    found = []
    for claim in (doc.get("claims") or {}).get("P625") or []:
        value = (claim["mainsnak"].get("datavalue") or {}).get("value")
        if value and claim["rank"] != "deprecated" and value["globe"].endswith("/Q2"):
            found.append({"qid": qid, "lat": str(value["latitude"]), "lon": str(value["longitude"]), "rank": claim["rank"].capitalize()})
    if not found:
        raise FetchError(f"Wikidata has no coordinate for {qid}")
    return sorted(found, key=lambda r: sorted(r.items()))


def check_record(meta: dict, doi: str, version: tuple[int, int], files: list[tuple]) -> None:
    """The licence, the version and the files of a DataverseNL record. Raises `FetchError` on any difference from what is pinned."""
    latest = (meta.get("data") or {}).get("latestVersion") or {}
    if (latest.get("license") or {}).get("name") != LICENCE_NAME or latest.get("termsOfUse") or latest.get("termsOfAccess"):
        raise FetchError(f"{doi} has licence {latest.get('license')!r}, the refresh takes only {LICENCE_NAME} without other terms")
    if (latest.get("versionNumber"), latest.get("versionMinorNumber")) != version:
        raise FetchError(f"{doi} is at version {latest.get('versionNumber')}.{latest.get('versionMinorNumber')}, the refresh is pinned to {version[0]}.{version[1]}")
    listed = {f["dataFile"]["id"]: f for f in latest.get("files") or []}
    for file_id, name, _, sha1, _ in files:
        f = listed.get(file_id)
        if not f or f.get("restricted") or (f["dataFile"].get("checksum") or {}).get("value") != sha1:
            raise FetchError(f"{doi} does not list {name} ({file_id}) with SHA-1 {sha1}")


SOURCES = [
    {
        "id": SOURCE_ID,
        "title": "Dutch-Asiatic Shipping (DAS) – Enriched Dataset",
        "url": "https://doi.org/10.34894/RJ7UEA",
        "license": "CC-BY-4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "attribution": ("Dutch-Asiatic Shipping, enriched dataset 1.0, by Lodewijk Petram (Huygens Institute), after J. R. Bruijn, F. S. Gaastra and "
                        "I. Schöffer, licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). DIORAMA counted the "
                        "voyages that arrived, by start, destination, dated call at the Cape and decade, and drew the lines: "
                        "great-circle arcs, not routes sailed."),
        "citation": ("Petram, Lodewijk, 2026, Dutch-Asiatic Shipping (DAS) – Enriched Dataset, https://doi.org/10.34894/RJ7UEA, DataverseNL, V1. After "
                     "Bruijn, J. R., Gaastra, F. S., Schöffer, I., Dutch-Asiatic Shipping in the 17th and 18th Centuries, 3 vols, The Hague, 1979-1987."),
        "changes": ["voyages_grouped", "great_circle_arc"],
    },
    {
        "id": GAZETTEER_ID,
        "title": "GLOBALISE - Places in the Dutch East India Company Archives (1602-1799)",
        "url": "https://doi.org/10.34894/UFFFNO",
        "license": "CC-BY-4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "attribution": ("GLOBALISE project (Huygens Institute), Places in the Dutch East India Company Archives, version 3.0, licensed under CC BY 4.0 "
                        "(https://creativecommons.org/licenses/by/4.0/). DIORAMA took the points of the ports of the Dutch-Asiatic Shipping "
                        "register and rounded them to 0.01 degree."),
        "citation": ("Pham, Thuy Dung; Nijman, Brecht; Land, Ruben; Bellarykar, Nikhil; Tabroni, Roni; Yeh, Chun-ting; Rabecca Mathai, Meenu; van Wissen, "
                     "Leon; Houwer, Andy; Widmer, Marc; Kuruppath, Manjusha, 2026, GLOBALISE - Places in the Dutch East India Company Archives "
                     "(1602-1799), https://doi.org/10.34894/UFFFNO, DataverseNL, V3."),
        "changes": ["points_rounded"],
    },
    {
        "id": HARBOURS_ID,
        "title": "Wikidata coordinates of places of the Dutch-Asiatic Shipping register",
        "url": "https://www.wikidata.org/wiki/Property:P625",
        "license": "CC0-1.0",
        "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
        "attribution": ("Wikidata (https://www.wikidata.org/), dedicated to the public domain under CC0 1.0: the points of the places of the "
                        "Dutch-Asiatic Shipping register that the GLOBALISE gazetteer does not have or has in another town, rounded to 0.01 degree."),
        "changes": ["points_rounded"],
    },
]


def fetch(dest: Path, retrieved: str, raw_dir: Path = RAW_DIR, client: PoliteClient | None = None, log=print, download=download) -> dict:
    """Checks the records, downloads the originals into `raw_dir` when they are not there, and writes the three files and the
    lock under `dest`, which holds the two reviewed files. Returns the lock."""
    client = client or PoliteClient()
    data: dict[str, bytes] = {}
    origins = {}
    for source_id, (doi, version, files) in RECORDS.items():
        _, meta = client.get_json(f"{DATAVERSE}/datasets/:persistentId/", {"persistentId": f"doi:{doi}"})
        check_record(meta, doi, version, files)
        for file_id, name, size, _, sha256 in files:
            raw = raw_dir / name
            if not (raw.is_file() and raw.stat().st_size == size and sha256_file(raw) == sha256):
                log(f"voc: downloading {name} ({size:,} B)")
                client.wait_turn()
                download(f"{DATAVERSE}/access/datafile/{file_id}?format=original", raw, sha256, max_bytes=size)
            data[name] = raw.read_bytes()
        origins[source_id] = {"doi": doi, "version": f"{version[0]}.{version[1]}", "rights": LICENCE_NAME,
                              "files": [{"id": i, "name": n, "bytes": b, "sha1": s, "sha256": h} for i, n, b, s, h in files]}
    origins[SOURCE_ID]["permission"] = {"quote": PERMISSION, "file": "dataset-documentation.pdf", "page": 1}

    places = json.loads((dest / PLACES_FILE).read_text(encoding="utf-8"))["places"]
    listed = {r["placeID"] for r in read_table(data["das_place.csv"], ("placeID", "toponym_original"), "das_place.csv")}
    if len(places) != PLACES or {p["id"] for p in places} != listed:
        raise FetchError(f"{PLACES_FILE} must list the {PLACES} places of the register, once each")
    rows = read_table(data["das_voyage.csv"], VOYAGE_FIELDS, "das_voyage.csv")
    check_voyages(rows, listed)
    numbers = {int(r["voyId"]): r["voyNumberDAS"] for r in rows}
    lost = {e["voyage"]: e["number"] for e in json.loads((dest / EXCLUDED_FILE).read_text(encoding="utf-8"))["excluded"]}
    if any(numbers.get(v) != n for v, n in lost.items()):
        raise FetchError(f"{EXCLUDED_FILE} names a voyage that the register does not have under that number")
    groups, dropped = group(rows, set(lost))
    book = data[RECORDS[GAZETTEER_ID][2][0][1]]
    points = gazetteer_points(places, read_sheet(book, "Sheet2 Places – Overview"), read_sheet(book, "Sheet4 Places – Labels Detail"))
    wanted = sparql.sorted_qids({point_item(p) for p in places if p["use"] == "wikidata"})
    responses: list[dict] = []
    harbours = [row for qid in wanted for row in item_points(client, qid, responses)]

    canonical.write(dest / GROUPS_FILE, {"voyages": len(rows), "dropped": dropped, "columns": COLUMNS, "groups": groups})
    canonical.write(dest / GAZETTEER_FILE, points)
    canonical.write(dest / HARBOURS_FILE, harbours)
    about = {
        GROUPS_FILE: "One row per group of voyages that arrived, in the order of `columns`; `voyages` lists the register's ids. `dropped` counts the others.",
        GAZETTEER_FILE: "The points of the gazetteer entries that voc-places.json matches, as the gazetteer gives them.",
        HARBOURS_FILE: "The coordinates (P625) of the Wikidata items that voc-places.json names.",
    }
    entries = []
    for s in SOURCES:
        files = [{"about": about[f], "path": f, "sha256": sha256_file(dest / f), "bytes": (dest / f).stat().st_size} for f in FILES[s["id"]]]
        version = f"{origins[s['id']]['version']} (DataverseNL)" if s["id"] in origins else f"Wikidata API, retrieved {retrieved}"
        entries.append({**s, "retrieved": retrieved, "version": version, "files": files})
    lock = {
        "lockVersion": 1,
        "purpose": "Voyages of the Dutch East India Company for the flows file (issue #270): grouped, committed, read offline by the build.",
        "origins": origins,
        "responses": responses,
        "retrieved": retrieved,
        "sources": entries,
    }
    write_json(dest / LOCK_FILE, lock)
    log(f"voc: {len(groups)} groups, {sum(len(g[-1]) for g in groups)} of {len(rows)} voyages; left out "
        + ", ".join(f"{n} {why}" for why, n in dropped.items() if n))
    return lock


def main() -> int:
    try:
        fetch(DIR, datetime.now(UTC).strftime("%Y-%m-%d"))
    except FetchError as e:
        print(f"voc fetch FAILED: {e}", file=sys.stderr)
        return 1
    print(f"wrote {DIR}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
