"""The first-appearance sources: PBDB phyla and classes, their oldest occurrences, and the Wikidata extinction events
(issue #247, part a).

    python -m pipeline.fetch.life --raw <folder>   # writes the five files below under <folder>

Three kinds of request, all part of the refresh (the build makes none, AC-20):

1. `taxa/list.csv?all_taxa&rank=phylum|class&show=app,parent&taxon_status=valid`, two requests. Each row holds the taxon's
   first-appearance age range (`firstapp_max_ma`, `firstapp_min_ma`).
2. For each taxon with an age, `occs/list.json?base_id=txn:<orig_no>&show=coords&order=max_ma.desc,agespan.asc,coll_id.asc&limit=1`:
   the one occurrence the rule below picks. The request names the taxon by number: a name can belong to two taxa (the
   rotifer class Bdelloidea and a mite of the same name), and `base_name` takes the wrong one. `oldest_occurrence`
   still checks the record.
3. One Wikidata query: the instances of "extinction event" (Q55814) with their date, English and Italian label and
   English Wikipedia article.

Files, under `raw`:

    pbdb/taxa.csv                 the seven columns the build uses, phyla then classes, the service's order
    pbdb/oldest-occurrences.csv   one row per taxon that has an occurrence: the occurrence `oldest_occurrence` chose
    pbdb/taxa-datainfo.json       the licence and access times the service stated, and the request counts
    wikidata/extinctions.json     the query service's answer, byte for byte

Every PBDB answer must state `Data License: Creative Commons CC0` with the CC0 URL. The refresh stops, and stores
nothing, when one says anything else.
"""

import argparse
import csv
import io
import json
import sys
from pathlib import Path
from urllib.parse import urlencode

from . import sparql
from .http import FetchError, PoliteClient, download, sha256_file
from .pbdb import LICENCE, LICENCE_URL, parse
from .sources import PBDB_ID

TAXA_API = "https://paleobiodb.org/data1.2/taxa/list.csv"
OCCS_API = "https://paleobiodb.org/data1.2/occs/list.json"
RANKS = ("phylum", "class")
TAXA_COLUMNS = ("orig_no", "taxon_name", "taxon_rank", "is_extant", "firstapp_max_ma", "firstapp_min_ma", "early_interval",
                "parent_name")
OLDEST_COLUMNS = ("orig_no", "collection_no", "lng", "lat", "max_ma", "min_ma")
OCCS_LIMIT = 1
OCCS_ORDER = "max_ma.desc,agespan.asc,coll_id.asc"
OCCS_TIMEOUT = 120  # the answer for Mollusca takes about 30 s
KIND = "pbdb"
INTERVAL = 1.0
REQUEST_CAP = 600  # 2 taxa lists are not counted; about 360 occurrence requests are expected
FOLDER = "pbdb"
TAXA_FILE = f"{FOLDER}/taxa.csv"
OLDEST_FILE = f"{FOLDER}/oldest-occurrences.csv"
INFO_FILE = f"{FOLDER}/taxa-datainfo.json"
EXTINCTIONS_FILE = "wikidata/extinctions.json"
FILES = (TAXA_FILE, OLDEST_FILE, INFO_FILE, EXTINCTIONS_FILE)
PBDB_FILES = (TAXA_FILE, OLDEST_FILE, INFO_FILE)
WIKIDATA_FILES = (EXTINCTIONS_FILE,)
OCCURRENCE_RULE = ("the occurrence of the taxon, subtaxa included, with the highest upper age bound (`max_ma`); among those "
                   "the narrowest age span, then the lowest collection number (the service sorts: "
                   "`order=max_ma.desc,agespan.asc,coll_id.asc`, `limit=1`)")

EXTINCTION_QUERY = """SELECT ?item ?itemLabel ?itemLabel_it ?date ?article WHERE {
  ?item wdt:P31 wd:Q55814 .
  OPTIONAL { ?item wdt:P585 ?date }
  OPTIONAL { ?item rdfs:label ?itemLabel_it . FILTER(LANG(?itemLabel_it) = "it") }
  OPTIONAL { ?article schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY ?item ?date ?article"""


def client(counts: dict | None = None, **options) -> PoliteClient:
    """A client with PBDB's spacing and request cap."""
    return PoliteClient(interval=INTERVAL, limits={KIND: REQUEST_CAP}, counts={KIND: 0, **(counts or {})}, **options)


def taxa_url(rank: str) -> str:
    return f"{TAXA_API}?all_taxa&rank={rank}&show=app,parent&taxon_status=valid&vocab=pbdb&datainfo&rowcount"


def occurrence_params(orig_no: str) -> dict:
    """The request for the oldest occurrence of a taxon, named by its number (`base_id`), never by its name."""
    return {"base_id": f"txn:{orig_no}", "show": "coords", "order": OCCS_ORDER, "limit": OCCS_LIMIT, "vocab": "pbdb",
            "datainfo": "", "rowcount": ""}


def check_licence(where: str, answer: dict) -> None:
    """Fails unless a JSON answer states the CC0 licence and its URL."""
    if answer.get("data_license") != LICENCE or answer.get("license_url") != LICENCE_URL:
        raise FetchError(f"{where}: Data License is {answer.get('data_license')!r} and License URL "
                         f"{answer.get('license_url')!r}, expected {LICENCE!r} and {LICENCE_URL!r}; nothing was stored")


def oldest_occurrence(records: list[dict]) -> dict | None:
    """The occurrence the snapshot keeps for a taxon, or None when there is none (`OCCURRENCE_RULE`). A record with no
    coordinate or age is skipped. Raises `FetchError` for a value that is not a number."""
    rows = []
    for r in records:
        try:
            lng, lat, top, bottom = (float(r[k]) for k in ("lng", "lat", "max_ma", "min_ma"))
            number = int(r["collection_no"])
        except (KeyError, TypeError):
            continue
        except ValueError as e:
            raise FetchError(f"occurrence {r.get('occurrence_no')}: {e}") from e
        rows.append((top, bottom, number, lng, lat, r))
    if not rows:
        return None
    top = max(r[0] for r in rows)
    best = min((r for r in rows if r[0] == top), key=lambda r: (r[0] - r[1], r[2]))
    return {"collection_no": str(best[2]), "lng": best[5]["lng"], "lat": best[5]["lat"],
            "max_ma": best[5]["max_ma"], "min_ma": best[5]["min_ma"]}


def fetch_taxa(work: Path, log=print) -> tuple[list[list[str]], dict]:
    """The phylum rows then the class rows, and the licence and access time of each answer."""
    rows: list[list[str]] = []
    times = {}
    for rank in RANKS:
        path = work / f"taxa-{rank}.csv"
        log(f"PBDB {taxa_url(rank)}")
        download(taxa_url(rank), path, max_bytes=20_000_000, timeout=120)
        meta, part = parse(path, TAXA_COLUMNS)
        times[rank] = meta.get("Access Time", "")
        if any(r[2] != rank for r in part):
            raise FetchError(f"{path.name}: a row is not of the rank {rank}")
        rows += part
    return rows, times


def fetch_oldest(taxa: list[list[str]], http: PoliteClient, log=print) -> tuple[list[list[str]], list[str]]:
    """`(rows, access times)`: one `OLDEST_COLUMNS` row for each taxon with an age that has an occurrence, and the
    first and last access time stated."""
    rows, stamps = [], []
    wanted = [t for t in taxa if t[4] != ""]
    for i, t in enumerate(wanted, 1):
        body, answer = http.get_json(OCCS_API, occurrence_params(t[0]), kind=KIND, timeout=OCCS_TIMEOUT)
        check_licence(f"{OCCS_API} base_id=txn:{t[0]} ({t[1]})", answer)
        stamps.append(answer.get("access_time", ""))
        found = oldest_occurrence(answer.get("records") or [])
        if found:
            rows.append([t[0], found["collection_no"], found["lng"], found["lat"], found["max_ma"], found["min_ma"]])
        if i % 50 == 0 or i == len(wanted):
            log(f"PBDB oldest occurrences: {i} of {len(wanted)} taxa, {len(rows)} with an occurrence")
    return rows, [stamps[0], stamps[-1]] if stamps else ["", ""]


def csv_bytes(columns: tuple[str, ...], rows: list[list[str]]) -> bytes:
    out = io.StringIO(newline="")
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(columns)
    writer.writerows(rows)
    return out.getvalue().encode("utf-8")


def table_rows(path: Path) -> list[list[str]]:
    """The rows of a CSV file this module wrote, without the header."""
    with open(path, encoding="utf-8", newline="") as fh:
        reader = csv.reader(fh)
        next(reader, None)
        return [r for r in reader if r]


def fetch_extinctions(http: PoliteClient, log=print) -> bytes:
    """The query service's answer to `EXTINCTION_QUERY`, byte for byte."""
    log(f"Wikidata {sparql.ENDPOINT} (extinction events)")
    body, answer = http.get_json(sparql.ENDPOINT, {"query": EXTINCTION_QUERY, "format": "json"}, kind="sparql",
                                 accept="application/sparql-results+json", timeout=sparql.QUERY_TIMEOUT)
    if not isinstance(answer.get("results", {}).get("bindings"), list):
        raise FetchError("the extinction query answered with no results.bindings list")
    return body


def fetch(raw: Path, work: Path, wikidata: PoliteClient, pbdb: PoliteClient | None = None, log=print) -> dict[str, list[dict]]:
    """Writes the four data files and `taxa-datainfo.json` under `raw`. Returns the lock `files[]` entries of each
    source: `{"src:pbdb": [...], "src:wikidata": [...]}`."""
    pbdb = pbdb or client()
    work.mkdir(parents=True, exist_ok=True)
    taxa, taxa_times = fetch_taxa(work, log)
    oldest, occ_times = fetch_oldest(taxa, pbdb, log)
    extinctions = fetch_extinctions(wikidata, log)
    (raw / FOLDER).mkdir(parents=True, exist_ok=True)
    (raw / "wikidata").mkdir(parents=True, exist_ok=True)
    (raw / TAXA_FILE).write_bytes(csv_bytes(TAXA_COLUMNS, taxa))
    (raw / OLDEST_FILE).write_bytes(csv_bytes(OLDEST_COLUMNS, oldest))
    info = {"dataLicense": LICENCE, "licenseUrl": LICENCE_URL, "taxa": len(taxa),
            "taxaWithAge": sum(1 for t in taxa if t[4] != ""), "withOccurrence": len(oldest),
            "accessTimes": {**taxa_times, "occurrencesFirst": occ_times[0], "occurrencesLast": occ_times[1]},
            "requests": {"taxa": len(RANKS), "occurrences": pbdb.counts.get(KIND, 0)},
            "occurrenceRequest": f"{OCCS_API}?{urlencode(occurrence_params('<orig_no>'))}",
            "occurrenceRule": OCCURRENCE_RULE}
    (raw / INFO_FILE).write_text(json.dumps(info, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    (raw / EXTINCTIONS_FILE).write_bytes(extinctions)
    log(f"PBDB life: {len(taxa)} taxa, {info['taxaWithAge']} with an age, {len(oldest)} with an occurrence; "
        f"{len(json.loads(extinctions)['results']['bindings'])} extinction rows")
    return {PBDB_ID: [file_entry(raw, p) for p in PBDB_FILES], "src:wikidata": [file_entry(raw, p) for p in WIKIDATA_FILES]}


def file_entry(raw: Path, rel: str) -> dict:
    p = raw / rel
    return {"path": rel, "sha256": sha256_file(p), "bytes": p.stat().st_size}


def attach(entries: list[dict], files: dict[str, list[dict]], retrieved: str | None = None) -> list[dict]:
    """The lock entries with `files` added to the entry of each source, replacing a file of the same path. The other
    files and entries stay as they are. With `retrieved`, an entry that gains files takes that date when it is later
    than its own: a carried entry (`--carry-from`) must not date the new files with the carried date."""
    out = []
    for e in entries:
        add = files.get(e["id"])
        if add:
            keep = [f for f in e["files"] if f["path"] not in {a["path"] for a in add}]
            e = {**e, "files": [*keep, *add]}
            if retrieved and retrieved > e.get("retrieved", ""):
                e["retrieved"] = retrieved
        out.append(e)
    return out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="pipeline.fetch.life", description=__doc__.split("\n\n")[0])
    parser.add_argument("--raw", type=Path, required=True, help="folder the files are written under")
    parser.add_argument("--work", type=Path, required=True, help="folder for the downloaded lists")
    args = parser.parse_args(argv)
    try:
        wd = PoliteClient(limits={"sparql": 5})
        files = fetch(args.raw, args.work, wd)
    except FetchError as e:
        print(f"life fetch FAILED: {e}", file=sys.stderr)
        return 1
    print(json.dumps(files, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
