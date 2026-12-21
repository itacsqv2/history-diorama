"""The expedition snapshot for the flows file: Wikidata voyages with a start and a destination (issue #270, design 3.4).

    python -m pipeline.fetch.flows     # needs the network; run by hand, never by verify

The query service holds items under "expedition" (Q2401485) with a start time (P580), a start point (P1427) and a
destination point (P1444). Two kinds of request go through `PoliteClient`, so the pace, the retries and the generic
`User-Agent` are the refresh's own:

1. one query for every such item: its start and end times, with rank, precision and calendar model, and both points
   with their Earth coordinates and ranks;
2. the English, Italian and multilingual labels of those items and places, 100 QIDs per request (`sparql.BATCH`).

The snapshot is committed under `data/flows/` (about 100 KB) and the build reads it offline, as it does `data/cosmos/`:

    expeditions.json   the rows of request 1, values as the service sent them, entity and rank IRIs shortened, rows sorted
    labels.json        `{QID: {lang: label}}` from request 2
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
SOURCE_ID = "src:wikidata-expeditions"
EXPEDITION = "Q2401485"
LABEL_LANGUAGES = ("en", "it", "mul")
CAP = 3_000  # the refresh stops above this many query-service requests; the real number is about six
ROW_FIELDS = ("item", "start", "startPrecision", "startCalendar", "startRank", "end", "endPrecision", "endCalendar",
              "endRank", "from", "fromRank", "fromCoordRank", "fromLat", "fromLon", "to", "toRank", "toCoordRank",
              "toLat", "toLon")
MAX_ROWS = 5_000  # the query returned 248 rows on 2026-12-21; far more means the query is wrong


def rows_query() -> str:
    """Every expedition with a start time, a start point and a destination point that both have an Earth coordinate.
    The end time is optional. One row per combination of statements: an item with two start points has two rows."""
    return f"""SELECT ?item ?startRank ?start ?startPrecision ?startCalendar ?endRank ?end ?endPrecision ?endCalendar ?fromRank ?from ?fromCoordRank ?fromLat ?fromLon ?toRank ?to ?toCoordRank ?toLat ?toLon WHERE {{
  ?item wdt:P31/wdt:P279* wd:{EXPEDITION} .
  ?item p:P580 ?ss . ?ss wikibase:rank ?startRank ; psv:P580 ?sv .
  ?sv wikibase:timeValue ?start ; wikibase:timePrecision ?startPrecision ; wikibase:timeCalendarModel ?startCalendar .
  ?item p:P1427 ?fs . ?fs wikibase:rank ?fromRank ; ps:P1427 ?from .
  ?from p:P625 ?fcs . ?fcs wikibase:rank ?fromCoordRank ; psv:P625 ?fcv .
  ?fcv wikibase:geoGlobe wd:{sparql.EARTH} ; wikibase:geoLatitude ?fromLat ; wikibase:geoLongitude ?fromLon .
  ?item p:P1444 ?ts . ?ts wikibase:rank ?toRank ; ps:P1444 ?to .
  ?to p:P625 ?tcs . ?tcs wikibase:rank ?toCoordRank ; psv:P625 ?tcv .
  ?tcv wikibase:geoGlobe wd:{sparql.EARTH} ; wikibase:geoLatitude ?toLat ; wikibase:geoLongitude ?toLon .
  OPTIONAL {{ ?item p:P582 ?es . ?es wikibase:rank ?endRank ; psv:P582 ?ev .
    ?ev wikibase:timeValue ?end ; wikibase:timePrecision ?endPrecision ; wikibase:timeCalendarModel ?endCalendar . }}
}}"""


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


def get(client: PoliteClient, query: str, responses: list[dict]) -> list[dict]:
    """The result rows of one query; records the request URL and the sha256 of the body the service sent."""
    body, data = client.get_json(sparql.ENDPOINT, sparql.params(query), kind="sparql", timeout=sparql.QUERY_TIMEOUT,
                                 accept="application/sparql-results+json")
    responses.append({"url": f"{sparql.ENDPOINT}?{urlencode(sparql.params(query))}", "bytes": len(body),
                      "sha256": hashlib.sha256(body).hexdigest()})
    return sparql.rows(data)


def fetch(dest: Path, retrieved: str, client: PoliteClient | None = None, log=print) -> dict:
    """Runs the requests and writes the two files and the lock under `dest`. Returns the lock."""
    client = client or PoliteClient(limits={"sparql": CAP})
    responses: list[dict] = []
    rows = get(client, rows_query(), responses)
    if not rows or len(rows) > MAX_ROWS:
        raise FetchError(f"the expedition query returned {len(rows)} rows, expected between 1 and {MAX_ROWS}")
    present = {k for r in rows for k in r}
    missing = [f for f in ROW_FIELDS if f not in present and not f.startswith("end")]
    if missing:
        raise FetchError(f"the expedition rows lack {', '.join(missing)}")
    rows = [dict(r) for r in sorted({row_key(shorten(r)) for r in rows})]
    qids = sorted({r[k] for r in rows for k in ("item", "from", "to")}, key=sparql.qid_key)
    labels: dict[str, dict[str, str]] = {}
    for batch in sparql.qid_batches(qids):
        for r in get(client, labels_query(batch), responses):
            labels.setdefault(sparql.qid(r["q"]), {})[r["lang"]] = r["label"]
    dest.mkdir(parents=True, exist_ok=True)
    canonical.write(dest / ROWS_FILE, {"rows": rows})
    canonical.write(dest / LABELS_FILE, {q: labels[q] for q in sorted(labels, key=sparql.qid_key)})
    files = [{"about": "The rows of the expedition query, values as the query service sent them, with entity and rank IRIs shortened.", "path": ROWS_FILE,
              "url": responses[0]["url"]},
             {"about": "English, Italian and multilingual labels of the items and places in the rows.", "path": LABELS_FILE}]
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
    log(f"flows: {len(rows)} rows, {len({r['item'] for r in rows})} items, {len(labels)} labelled QIDs, "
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
    "changes": ["great_circle_arc"],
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
