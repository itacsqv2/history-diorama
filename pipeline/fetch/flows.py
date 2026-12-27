"""The expedition snapshot for the flows file: Wikidata voyages with a start and a destination (issue #270, design 3.4).

    python -m pipeline.fetch.flows     # needs the network; run by hand, never by verify

The query service holds items under "expedition" (Q2401485) with a start time (P580), a start point (P1427) and a
destination point (P1444). Two kinds of request go through `PoliteClient`, so the pace, the retries and the generic
`User-Agent` are the refresh's own:

1. one query for every such item: its start and end times, with rank, precision and calendar model, and both points
   with their Earth coordinates and ranks;
2. the English, Italian and multilingual labels of those items and places, 100 QIDs per request (`sparql.BATCH`);
3. which of those places are a country, sovereign state, continent, geographic region or a close class (`AREA_CLASSES`), and which have an area over 20,000 km2 (P2046), 100 QIDs per request each, 100 QIDs per request.

The snapshot is committed under `data/flows/` (about 130 KB) and the build reads it offline, as it does `data/cosmos/`:

    expeditions.json   the rows of request 1, values as the service sent them, entity and rank IRIs shortened, rows sorted
    labels.json        `{QID: {lang: label}}` from request 2
    areas.json         `{QID: [class QIDs]}` of the places that are an area, from request 3
    flows.lock.json    one `Source` record (CC0) with the two files, their sha256, the request URLs and the
                       sha256 of each response body the service sent

It is not a file of the data snapshot because it is small and needs no release: a new snapshot would repack 127 MB
for 100 KB. The data lock stays as it is. Dates, ranks and coordinates are never read from `wbgetentities`
(issue #49); the selection rules are in `pipeline.flows`.
"""

import hashlib
import sys
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlencode

from pipeline import canonical

from . import sparql
from .http import FetchError, PoliteClient, sha256_file
from .sources import ROOT, write_json

DIR = ROOT / "data" / "flows"
LOCK_FILE = "flows.lock.json"
ROWS_FILE = "expeditions.json"
LABELS_FILE = "labels.json"
AREAS_FILE = "areas.json"
FILES = (ROWS_FILE, LABELS_FILE, AREAS_FILE)
SOURCE_ID = "src:wikidata-expeditions"
EXPEDITION = "Q2401485"
LABEL_LANGUAGES = ("en", "it", "mul")
CAP = 3_000  # the refresh stops above this many query-service requests; the real number is about six
ROW_FIELDS = ("item", "start", "startPrecision", "startCalendar", "startRank", "end", "endPrecision", "endCalendar",
              "endRank", "from", "fromRank", "fromCoordRank", "fromLat", "fromLon", "to", "toRank", "toCoordRank",
              "toLat", "toLon")
MAX_ROWS = 5_000  # the query returned 248 rows on 2026-12-21; far more means the query is wrong


def rows_query() -> str:
    """Every expedition with a start time, a start statement (P1427) and a destination statement (P1444). The end time
    and each place's Earth coordinate are optional, so a place without a coordinate is still seen (it makes the item
    `no-coordinate`, or `ambiguous-endpoint` beside another place). One row per combination of statements: an item with
    two start points has two rows."""
    return f"""SELECT ?item ?startRank ?start ?startPrecision ?startCalendar ?endRank ?end ?endPrecision ?endCalendar ?fromRank ?from ?fromCoordRank ?fromLat ?fromLon ?toRank ?to ?toCoordRank ?toLat ?toLon WHERE {{
  ?item wdt:P31/wdt:P279* wd:{EXPEDITION} .
  ?item p:P580 ?ss . ?ss wikibase:rank ?startRank ; psv:P580 ?sv .
  ?sv wikibase:timeValue ?start ; wikibase:timePrecision ?startPrecision ; wikibase:timeCalendarModel ?startCalendar .
  ?item p:P1427 ?fs . ?fs wikibase:rank ?fromRank ; ps:P1427 ?from .
  OPTIONAL {{ ?from p:P625 ?fcs . ?fcs wikibase:rank ?fromCoordRank ; psv:P625 ?fcv .
    ?fcv wikibase:geoGlobe wd:{sparql.EARTH} ; wikibase:geoLatitude ?fromLat ; wikibase:geoLongitude ?fromLon . }}
  ?item p:P1444 ?ts . ?ts wikibase:rank ?toRank ; ps:P1444 ?to .
  OPTIONAL {{ ?to p:P625 ?tcs . ?tcs wikibase:rank ?toCoordRank ; psv:P625 ?tcv .
    ?tcv wikibase:geoGlobe wd:{sparql.EARTH} ; wikibase:geoLatitude ?toLat ; wikibase:geoLongitude ?toLon . }}
  OPTIONAL {{ ?item p:P582 ?es . ?es wikibase:rank ?endRank ; psv:P582 ?ev .
    ?ev wikibase:timeValue ?end ; wikibase:timePrecision ?endPrecision ; wikibase:timeCalendarModel ?endCalendar . }}
}}"""


#: A country, a sovereign state, a continent, a geographic region, and the close classes found among the places of the
#: rows: a cultural region, a transcontinental region, a part of the world, a U.S. state, a subcontinent, an ethnic territory. An endpoint of one of these
#: classes is an area, not a place: a point drawn for it would be its centroid, so the build drops the item
#: (`area-endpoint`). Subclasses count for the first three (a historical country, a federal republic). The others are read as
#: the item's own class only: through the subclasses of "geographic region" the query reaches cities.
AREA_SUBCLASSED = ("Q6256", "Q3624078", "Q5107")
AREA_DIRECT = ("Q82794", "Q3502482", "Q137186904", "Q2418896", "Q35657", "Q855697", "Q3920906")
AREA_CLASSES = (*AREA_SUBCLASSED, *AREA_DIRECT)


def areas_query(qids: list[str]) -> str:
    """Which of `qids` are an instance of an area class, with the class matched."""
    return (f"SELECT DISTINCT ?q ?class WHERE {{ VALUES ?q {{ {sparql.entity_values(qids)} }} "
            f"{{ VALUES ?class {{ {sparql.entity_values(list(AREA_SUBCLASSED))} }} ?q wdt:P31/wdt:P279* ?class . }} UNION "
            f"{{ VALUES ?class {{ {sparql.entity_values(list(AREA_DIRECT))} }} ?q wdt:P31 ?class . }} }}")


#: A place larger than this is an area too: the arc would end at the centroid of an island or a province (New Guinea,
#: 785,000 km2; South Sulawesi, 46,000 km2). Small islands and municipalities stay (Tahiti, Easter Island, Cozumel).
LARGE_KM2 = 20_000
LARGE_CLASS = "area>20000km2"


def large_query(qids: list[str]) -> str:
    """Which of `qids` have a non-deprecated area (P2046) over `LARGE_KM2`, normalised to km2 by Wikidata (psn is in m2).
    A statement with an "applies to part" qualifier (P518: land, water, forest...) is a part of the place, not its extent, so
    it does not count: Sør-Varanger has one of 469,000 km2 for a sea part beside its 3,972 km2."""
    return (f"SELECT DISTINCT ?q ?km2 WHERE {{ VALUES ?q {{ {sparql.entity_values(qids)} }} "
            f"?q p:P2046 ?s . ?s wikibase:rank ?r ; psn:P2046/wikibase:quantityAmount ?m2 . FILTER NOT EXISTS {{ ?s pq:P518 ?part }} "
            f"FILTER(?r != wikibase:DeprecatedRank) BIND(?m2 / 1000000 AS ?km2) FILTER(?km2 > {LARGE_KM2}) }}")


def labels_query(qids: list[str]) -> str:
    langs = ", ".join(f'"{lang}"' for lang in LABEL_LANGUAGES)
    return (f"SELECT ?q ?lang ?label WHERE {{ VALUES ?q {{ {sparql.entity_values(qids)} }} ?q rdfs:label ?label . "
            f"BIND(LANG(?label) AS ?lang) FILTER(?lang IN ({langs})) }}")


WIKIBASE = "http://wikiba.se/ontology#"
IRI_FIELDS = ("item", "from", "to", "startCalendar", "endCalendar")
RANK_FIELDS = ("startRank", "endRank", "fromRank", "toRank", "fromCoordRank", "toCoordRank")


def shorten(row: dict) -> dict:
    """The row with each entity IRI cut to its QID and each rank IRI to its name (`Preferred`, `Normal`, `Deprecated`),
    which keeps the committed file at a third of its size. `pipeline.flows.expand` puts the prefixes back."""
    out = dict(row)
    for k in IRI_FIELDS:
        if k in out:
            out[k] = out[k].removeprefix(sparql.ENTITY)
    for k in RANK_FIELDS:
        if k in out:
            out[k] = out[k].removeprefix(WIKIBASE).removesuffix("Rank")
    return out


def row_key(row: dict) -> tuple:
    return tuple(sorted(row.items()))


def request_url(query: str) -> str:
    """The GET URL of a query, as the lock records it."""
    return f"{sparql.ENDPOINT}?{urlencode(sparql.params(query))}"


def get(client: PoliteClient, query: str, responses: list[dict]) -> list[dict]:
    """The result rows of one query; records the request URL and the sha256 of the body the service sent."""
    body, data = client.get_json(sparql.ENDPOINT, sparql.params(query), kind="sparql", timeout=sparql.QUERY_TIMEOUT,
                                 accept="application/sparql-results+json")
    responses.append({"url": request_url(query), "bytes": len(body),
                      "sha256": hashlib.sha256(body).hexdigest()})
    return sparql.rows(data)


def fetch(dest: Path, retrieved: str, client: PoliteClient | None = None, log=print) -> dict:
    """Runs the requests and writes the three files and the lock under `dest`. Returns the lock."""
    client = client or PoliteClient(limits={"sparql": CAP})
    responses: list[dict] = []
    rows = get(client, rows_query(), responses)
    if not rows or len(rows) > MAX_ROWS:
        raise FetchError(f"the expedition query returned {len(rows)} rows, expected between 1 and {MAX_ROWS}")
    present = {k for r in rows for k in r}
    missing = [f for f in ROW_FIELDS if f not in present and not f.startswith(("end", "fromCoord", "toCoord", "fromL", "toL"))]
    if missing:
        raise FetchError(f"the expedition rows lack {', '.join(missing)}")
    rows = [dict(r) for r in sorted({row_key(shorten(r)) for r in rows})]
    qids = sorted({r[k] for r in rows for k in ("item", "from", "to")}, key=sparql.qid_key)
    labels: dict[str, dict[str, str]] = {}
    for batch in sparql.qid_batches(qids):
        for r in get(client, labels_query(batch), responses):
            labels.setdefault(sparql.qid(r["q"]), {})[r["lang"]] = r["label"]
    places = sorted({r[k] for r in rows for k in ("from", "to")}, key=sparql.qid_key)
    areas: dict[str, list[str]] = {}
    for batch in sparql.qid_batches(places):
        for r in get(client, areas_query(batch), responses):
            areas.setdefault(sparql.qid(r["q"]), []).append(sparql.qid(r["class"]))
    for batch in sparql.qid_batches(places):
        for r in get(client, large_query(batch), responses):
            found = areas.setdefault(sparql.qid(r["q"]), [])
            if LARGE_CLASS not in found:
                found.append(LARGE_CLASS)
    dest.mkdir(parents=True, exist_ok=True)
    canonical.write(dest / ROWS_FILE, {"rows": rows})
    canonical.write(dest / LABELS_FILE, {q: labels[q] for q in sorted(labels, key=sparql.qid_key)})
    canonical.write(dest / AREAS_FILE, {q: sorted(areas[q]) for q in sorted(areas, key=sparql.qid_key)})
    files = [{"about": "The rows of the expedition query, values as the query service sent them, with entity and rank IRIs shortened.", "path": ROWS_FILE,
              "url": responses[0]["url"]},
             {"about": "English, Italian and multilingual labels of the items and places in the rows.", "path": LABELS_FILE},
             {"about": "The places in the rows that are a country, sovereign state, continent, geographic region or a close class, with the class matched.",
              "path": AREAS_FILE}]
    for f in files:
        f["sha256"], f["bytes"] = sha256_file(dest / f["path"]), (dest / f["path"]).stat().st_size
    lock = {
        "lockVersion": 1,
        "purpose": "Wikidata expeditions for the flows file (issue #270): committed, read offline by the build.",
        "responses": responses,
        "retrieved": retrieved,
        "sources": [{**SOURCE, "retrieved": retrieved, "version": f"query service, retrieved {retrieved}", "files": files}],
    }
    write_json(dest / LOCK_FILE, lock)
    log(f"flows: {len(rows)} rows, {len({r['item'] for r in rows})} items, {len(labels)} labelled QIDs, {len(areas)} areas, "
        f"{client.counts['sparql']} requests")
    return lock


SOURCE = {
    "id": SOURCE_ID,
    "title": "Wikidata expeditions with a recorded start and destination",
    "url": "https://www.wikidata.org/wiki/Q2401485",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "attribution": ("Wikidata (https://www.wikidata.org/), dedicated to the public domain under CC0 1.0. The dates, the "
                    "start point and the destination of each voyage are Wikidata's. Wikidata holds no route between "
                    "the two points: the line drawn between them is DIORAMA's, a great-circle arc."),
    "changes": ["great_circle_arc", "points_rounded"],
}


def main() -> int:
    today = datetime.now(UTC).strftime("%Y-%m-%d")
    try:
        fetch(DIR, today)
    except FetchError as e:
        print(f"flows fetch FAILED: {e}", file=sys.stderr)
        return 1
    print(f"wrote {DIR}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
