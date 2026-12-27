"""The monastic foundations snapshot for the flows file: Wikidata houses with a mother house (issue #270, design 3.4).

    python -m pipeline.fetch.foundations     # needs the network; run by hand, never by verify

"Mother house" (P612) links a religious house to its mother house: the house it was founded from, or came under. Wikidata also uses the property for the
head shrine of a Shinto shrine, so the first query keeps a statement only when both items are an instance of
"monastery" (Q44613) or a subclass. That is also what keeps people out (decision B6): a person is never an instance of a
monastery, so no label, date or place of a person is ever asked for.

The requests go through `PoliteClient`, with the pace, the retries and the generic `User-Agent` of `pipeline.fetch.flows`:

1. every P612 statement between two monasteries, with its rank and how many references it has;
2. the founding dates (P571) of those houses, with rank, precision, calendar model and references;
3. their Earth coordinates (P625), with rank;
4. what says a house is Christian: a class under one of `CHRISTIAN_CLASSES`, its religious orders (P611), its religions (P140);
5. their English, Italian and multilingual labels.

Requests 2 to 5 take 100 QIDs each. Every statement comes back, referenced or not, so the build can count what it drops.
`imports` is the number of references that only say "imported from Wikimedia project" (P143) or give a Wikimedia import
URL (P4656): a reference in Wikidata's sense, and a weak one.

Committed under `data/flows/` beside the voyages, read offline by `pipeline.foundations`:

    foundations.json          the rows of requests 1 to 4, IRIs shortened, sorted
    foundations-labels.json   `{QID: {lang: label}}` from request 5
    foundations.lock.json     one `Source` record (CC0), the files' sha256, the request URLs and response hashes
"""

import sys
from datetime import UTC, datetime
from pathlib import Path

from pipeline import canonical

from . import sparql
from .flows import DIR, WIKIBASE, get, labels_query
from .http import FetchError, PoliteClient, sha256_file
from .sources import write_json

LOCK_FILE = "foundations.lock.json"
ROWS_FILE = "foundations.json"
LABELS_FILE = "foundations-labels.json"
FILES = (ROWS_FILE, LABELS_FILE)
SOURCE_ID = "src:wikidata-mother-houses"
MONASTERY = "Q44613"
#: Classes that are Christian by definition: "christian monastery", "abbey", "priory". "Abbey" and "priory" sit directly
#: under "monastery" in Wikidata, so the first alone would miss most houses.
CHRISTIAN_CLASSES = ("Q132289901", "Q160742", "Q2750108")
CAP = 200  # the refresh stops above this many query-service requests; the real number is about 40
MAX_PAIRS = 5_000  # 813 pairs on 2026-12-25; far more means the query is wrong

REFERENCES = """OPTIONAL { ?s prov:wasDerivedFrom ?r . OPTIONAL { ?r pr:P143|pr:P4656 ?x . BIND(?r AS ?import) } }"""
COUNTS = "(COUNT(DISTINCT ?r) AS ?references) (COUNT(DISTINCT ?import) AS ?imports)"


def pairs_query() -> str:
    return f"""SELECT ?daughter ?mother ?rank {COUNTS} WHERE {{
  ?daughter p:P612 ?s . ?s ps:P612 ?mother ; wikibase:rank ?rank .
  FILTER EXISTS {{ ?daughter wdt:P31/wdt:P279* wd:{MONASTERY} }}
  FILTER EXISTS {{ ?mother wdt:P31/wdt:P279* wd:{MONASTERY} }}
  {REFERENCES}
}} GROUP BY ?s ?daughter ?mother ?rank"""


def dates_query(qids: list[str]) -> str:
    return f"""SELECT ?house ?rank ?time ?precision ?calendar {COUNTS} WHERE {{
  VALUES ?house {{ {sparql.entity_values(qids)} }}
  ?house p:P571 ?s . ?s wikibase:rank ?rank ; psv:P571 ?v .
  ?v wikibase:timeValue ?time ; wikibase:timePrecision ?precision ; wikibase:timeCalendarModel ?calendar .
  {REFERENCES}
}} GROUP BY ?s ?house ?rank ?time ?precision ?calendar"""


def coordinates_query(qids: list[str]) -> str:
    return f"""SELECT DISTINCT ?house ?rank ?lat ?lon WHERE {{
  VALUES ?house {{ {sparql.entity_values(qids)} }}
  ?house p:P625 ?s . ?s wikibase:rank ?rank ; psv:P625 ?v .
  ?v wikibase:geoGlobe wd:{sparql.EARTH} ; wikibase:geoLatitude ?lat ; wikibase:geoLongitude ?lon .
}}"""


def faith_query(qids: list[str]) -> str:
    """The Christian classes, the orders and the religions of each house, as `kind` `class`, `order` or `religion`."""
    return f"""SELECT DISTINCT ?house ?kind ?value WHERE {{
  VALUES ?house {{ {sparql.entity_values(qids)} }}
  {{ VALUES ?value {{ {sparql.entity_values(list(CHRISTIAN_CLASSES))} }} ?house wdt:P31/wdt:P279* ?value . BIND("class" AS ?kind) }}
  UNION {{ ?house wdt:P611 ?value . BIND("order" AS ?kind) }}
  UNION {{ ?house wdt:P140 ?value . BIND("religion" AS ?kind) }}
  FILTER(ISIRI(?value))
}}"""


def shorten(row: dict) -> dict:
    """The row with entity IRIs cut to QIDs and rank IRIs to `Preferred`, `Normal` or `Deprecated`."""
    return {k: v.removeprefix(sparql.ENTITY).removeprefix(WIKIBASE).removesuffix("Rank") for k, v in row.items()}


def table(rows: list[dict]) -> list[dict]:
    return [dict(r) for r in sorted({tuple(sorted(shorten(r).items())) for r in rows})]


def fetch(dest: Path, retrieved: str, client: PoliteClient | None = None, log=print) -> dict:
    """Runs the requests and writes the two files and the lock under `dest`. Returns the lock."""
    client = client or PoliteClient(limits={"sparql": CAP})
    responses: list[dict] = []
    found = [r for r in get(client, pairs_query(), responses) if "daughter" in r]
    # A mother house of unknown value is a blank node, not an entity: there is no house to draw from.
    pairs = table([r for r in found if sparql.qid(r["daughter"]) and sparql.qid(r["mother"])])
    if not pairs or len(pairs) > MAX_PAIRS:
        raise FetchError(f"the mother house query returned {len(pairs)} pairs, expected between 1 and {MAX_PAIRS}")
    houses = {r[k] for r in pairs for k in ("daughter", "mother")}
    doc: dict[str, list[dict]] = {"pairs": pairs}
    for name, query in (("dates", dates_query), ("coordinates", coordinates_query), ("faith", faith_query)):
        doc[name] = table([r for batch in sparql.qid_batches(houses) for r in get(client, query(batch), responses) if "house" in r])
    labels: dict[str, dict[str, str]] = {}
    for batch in sparql.qid_batches(houses):
        for r in get(client, labels_query(batch), responses):
            labels.setdefault(sparql.qid(r["q"]), {})[r["lang"]] = r["label"]
    dest.mkdir(parents=True, exist_ok=True)
    canonical.write(dest / ROWS_FILE, doc)
    canonical.write(dest / LABELS_FILE, {q: labels[q] for q in sorted(labels, key=sparql.qid_key)})
    files = [{"about": "Mother house statements between monasteries, and the dates, coordinates, classes, orders and religions "
                       "of those houses, as the query service sent them, with entity and rank IRIs shortened.",
              "path": ROWS_FILE, "url": responses[0]["url"]},
             {"about": "English, Italian and multilingual labels of the houses.", "path": LABELS_FILE}]
    for f in files:
        f["sha256"], f["bytes"] = sha256_file(dest / f["path"]), (dest / f["path"]).stat().st_size
    lock = {
        "lockVersion": 1,
        "purpose": "Wikidata mother houses for the flows file (issue #270): committed, read offline by the build.",
        "responses": responses,
        "retrieved": retrieved,
        "sources": [{**SOURCE, "retrieved": retrieved, "version": f"query service, retrieved {retrieved}", "files": files}],
    }
    write_json(dest / LOCK_FILE, lock)
    log(f"foundations: {len(pairs)} pairs, {len(houses)} houses, {len(labels)} labelled, {client.counts['sparql']} requests")
    return lock


SOURCE = {
    "id": SOURCE_ID,
    "title": "Wikidata monasteries with a recorded mother house",
    "url": "https://www.wikidata.org/wiki/Property:P612",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "attribution": ("Wikidata (https://www.wikidata.org/), dedicated to the public domain under CC0 1.0. The mother house, the "
                    "founding date and the place of each monastery are Wikidata's; almost all the references it gives for "
                    "them point to Wikipedia. Wikidata holds no journey between the two houses: the line drawn between them is "
                    "DIORAMA's, a great-circle arc."),
    "changes": ["great_circle_arc", "points_rounded"],
}


def main() -> int:
    try:
        fetch(DIR, datetime.now(UTC).strftime("%Y-%m-%d"))
    except FetchError as e:
        print(f"foundations fetch FAILED: {e}", file=sys.stderr)
        return 1
    print(f"wrote {DIR}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
