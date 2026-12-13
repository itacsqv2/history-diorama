"""The static search index, `search/<bucket>.json` (issue #150; design 3.5; PRD-SRC-01, SRC-02).

The app searches offline: it loads the one bucket of the query's first word, `search/<bucket>.json`, and
matches in the browser. This writer publishes the 28 buckets (`SEARCH_BUCKETS` in `packages/schema`):
`a` to `z`, `0` for a word starting with an ASCII digit, `_` for any other first character. All are always
written, an empty one with `records: []`.

**What is indexed.** Every published record, read from the detail shards the build has written: events,
places, people and polities, so the index holds exactly the published IDs (`guard.check_search`). Each is
one `SearchEntry` (packages/schema):

- `n`: the `it`, `en` and `mul` names (an event's `title`), `mul` left out when it equals `en`. A record
  with none of the three keeps its one published label (decision D1 of the #150 plan).
- `alt`: an entity's other Cliopatria POLITY-row names, without those whose words equal a name's (D2).
- `f`, `t`, `p`: an event's interval and `precisionYears`; a place's interval; an entity's interval; a
  person's birth (when known and before the death) and death, with the death's precision.
- `x`: an event's Point; a place's point; a person's death place, else birth place, when the stage has
  that place (D3); an entity's label point with the largest area, ties to the longer `t - f`, then the
  label's `id` (D4).

Numbers are rounded to `DIGITS` decimals, and a rounding that breaks `f < t` fails the build.

**Buckets.** A record goes into the buckets of every name's first word, its first word that is not a
stopword, and every later word that is not a stopword and has two or more characters
(`name_buckets`). Folding, words and stopwords are `packages/schema/src/search.ts`; this module repeats
them, and `fixtures/search-fold.json` (`--write-table`) holds the cases both must agree on. A bucket
over `SEARCH_MAX_GZ_BYTES` gzipped fails the build. Records in a bucket are in `id_key` order.

    python -m pipeline.publish.search --write-table [public/data folder]

rewrites `packages/schema/fixtures/search-fold.json` from the fixed cases and every distinct character of
the names in a build's `search/` (default `app/public/data`, the fixture build of `npm run data:fixtures`).
"""

import argparse
import gzip
import json
import unicodedata
from pathlib import Path

from pipeline import canonical
from pipeline.events.records import id_key
from pipeline.fetch.sources import ROOT
from pipeline.schema import validate_document

from . import shards

FOLDER = "search"
SOURCE_ORDER = ("it", "en", "mul")
KINDS = ("event", "entity", "place", "person")  # DETAIL_KINDS: `k` is the index
BUCKETS = (*"abcdefghijklmnopqrstuvwxyz", "0", "_")  # SEARCH_BUCKETS
MAX_GZ_BYTES = 300_000  # SEARCH_MAX_GZ_BYTES
DIGITS = 4  # about 11 m and under an hour
FOLD_MAP = {"ß": "ss", "æ": "ae", "œ": "oe", "ø": "o", "đ": "d", "ð": "d", "ł": "l", "ı": "i", "þ": "th", "ħ": "h",
            "ς": "σ"}  # SEARCH_FOLD_MAP
STOPWORDS = (  # SEARCH_STOPWORDS
    "il", "lo", "la", "i", "gli", "le", "l", "un", "uno", "una", "di", "del", "dello", "della", "dei", "degli", "delle",
    "da", "dal", "dalla", "dai", "dalle", "a", "al", "alla", "ai", "alle", "in", "nel", "nella", "e", "ed",
    "the", "an", "of", "and", "at", "on",
    "de", "du", "des", "d", "von", "van", "der", "den", "y", "el", "los", "las", "et",
)
STOP = frozenset(STOPWORDS)
# SEARCH_APOSTROPHES: modifier letters (category Lm, no NFKD decomposition) used as apostrophes, primes and
# stress marks in transliterations, U+02B9 to U+02BF and U+02C8. They would stay inside a word ("ʿOrābī",
# "Adolʹfovich"), so folding deletes them: "orabi" finds "Aḥmad ʿOrābī" (#150 review).
APOSTROPHES = frozenset([*map(chr, range(0x02B9, 0x02C0)), "\u02c8"])

TABLE = ROOT / "packages" / "schema" / "fixtures" / "search-fold.json"
FIXED_CASES = [
    "Firenze", "FIRENZE", "Città di Castello", "Repubblica di Firenze", "Ducato di Milano", "L'Aquila", "L’Aquila",
    "Saint-Denis", "St. Peter's Basilica", "La Scala", "Le Havre", "The Hague", "la la", "Straße", "STRASSE",
    "Łódź", "Ærø", "Œuvre", "Søren", "Đại Việt", "Þingvellir", "Ħamrun", "İstanbul", "ΣΟΦΟΚΛΗΣ", "Σοφοκλής",
    "東京", "Москва", "القاهرة", "1556 Shaanxi earthquake", "Ⅻ", "ﬁnale", "Ŀlívia", "ǅemal", "ŋ", "J. S. Bach",
    "  ", "-", "",
    "Aḥmad ʿOrābī", "ʿAyn Temūshent", "Adolʹfovich", "Adolʼfovich", "ˈstress", "ʻOkina", "ʾAlif",
    "ð", "Ð", "ẞ", "æ", "Æ", "ĳ", "a\u0300", "\u00e0", "٣", "١٩٤٥",
]


class SearchError(Exception):
    """A search index the build must not publish. Messages give counts, kinds and buckets, never a record ID
    (the #118 rule, for decision B6)."""


def fold(text: str) -> str:
    """`foldSearch`: NFKD, every mark and `APOSTROPHES` character removed, lower case, then `FOLD_MAP`."""
    text = "".join(c for c in unicodedata.normalize("NFKD", text)
                   if unicodedata.category(c)[0] != "M" and c not in APOSTROPHES).lower()
    return "".join(FOLD_MAP.get(c, c) for c in text)


def tokens(text: str) -> list[str]:
    """`searchTokens`: the maximal runs of letters and digits of the folded text."""
    out, word = [], []
    for c in fold(text):
        if unicodedata.category(c)[0] in "LN":
            word.append(c)
        elif word:
            out.append("".join(word))
            word = []
    if word:
        out.append("".join(word))
    return out


def token_bucket(token: str) -> str:
    """`searchTokenBucket`."""
    c = token[0]
    if "a" <= c <= "z":
        return c
    return "0" if "0" <= c <= "9" else "_"


def _lead(words: list[str]) -> int:
    return next((i for i, w in enumerate(words) if w not in STOP), 0)


def query_tokens(query: str) -> list[str]:
    """`searchQueryTokens`: the query's words without the leading stopwords, unless every word is one."""
    words = tokens(query)
    return words[_lead(words):]


def query_bucket(query: str) -> str | None:
    """`searchQueryBucket`."""
    words = query_tokens(query)
    return token_bucket(words[0]) if words else None


def name_buckets(name: str) -> list[str]:
    """`searchNameBuckets`: the first word, the first word that is not a stopword, and every later word that
    is not a stopword and has two or more characters."""
    words = tokens(name)
    if not words:
        return []
    chosen = [words[0], words[_lead(words)], *(w for w in words[1:] if w not in STOP and len(w) > 1)]
    return sorted({token_bucket(w) for w in chosen})


def matches(entry: dict, query: str) -> bool:
    """The reference match the tests use to define "findable": some name has a run of words where every
    query word but the last is equal and the last is a prefix. The app's matcher and ranking are #155's."""
    q = query_tokens(query)
    if not q:
        return False
    for name in (*entry["n"].values(), *entry.get("alt", ())):
        words = tokens(name)
        for i in range(len(words) - len(q) + 1):
            if words[i:i + len(q) - 1] == q[:-1] and words[i + len(q) - 1].startswith(q[-1]):
                return True
    return False


def _number(v):
    """`v` rounded to `DIGITS`, with -0.0 written as 0."""
    if isinstance(v, int):
        return v
    v = round(v, DIGITS)
    return 0.0 if v == 0 else v


def _point(coordinates) -> list:
    return [_number(coordinates[0]), _number(coordinates[1])]


def names_of(labels: dict) -> dict:
    """D1: `it`, `en` and `mul`, `mul` left out when it equals `en`; else every published label (one)."""
    kept = {k: labels[k] for k in SOURCE_ORDER if k in labels}
    if "mul" in kept and kept["mul"] == kept.get("en"):
        del kept["mul"]
    return kept or dict(labels)


def entity_points(out: Path) -> dict[str, list]:
    """D4: each entity's label point with the largest area `a`, ties to the longer `t - f`, then the label `id`."""
    best: dict[str, tuple] = {}
    for path in sorted((out / "polities").glob("*.labels.json")):
        for feature in json.loads(path.read_text(encoding="utf-8"))["features"]:
            p = feature["properties"]
            entity = p.get("e")
            if not entity:
                continue
            key = (-p.get("a", 0), -(p["t"] - p["f"]), p["id"])
            if entity not in best or key < best[entity][0]:
                best[entity] = (key, feature["geometry"]["coordinates"])
    return {e: _point(c) for e, (_, c) in best.items()}


def alt_names(rows, names: dict[str, dict]) -> dict[str, list[str]]:
    """D2: per entity, its POLITY-row names whose words equal no name's in `names` nor an earlier alt's, sorted."""
    by_entity: dict[str, set[str]] = {}
    for r in rows:
        if not r.relation and r.entity in names:
            by_entity.setdefault(r.entity, set()).add(r.name)
    out = {}
    for entity, row_names in by_entity.items():
        seen = {tuple(tokens(n)) for n in names[entity].values()}
        alts = []
        for name in sorted(row_names):
            words = tuple(tokens(name))
            if words and words not in seen:
                seen.add(words)
                alts.append(name)
        if alts:
            out[entity] = alts
    return out


def read_details(out: Path) -> list[dict]:
    """Every published detail of the build in `out`, from all 256 shards."""
    details = []
    for key in shards.SHARD_KEYS:
        details += json.loads((out / shards.path_of(key)).read_text(encoding="utf-8"))["records"]
    return details


def entry(detail: dict, place_points: dict[str, list], polity_points: dict[str, list],
          alts: dict[str, list[str]]) -> dict:
    """The `SearchEntry` of one published detail."""
    kind, r = detail["kind"], detail["record"]
    e = {"id": r["id"], "k": KINDS.index(kind), "n": names_of(r["title"] if kind == "event" else r["names"])}
    interval = r.get("interval")
    if kind == "person":
        # A birth no earlier than the death is a dating at coarse precision (Postnik Yakovlev, wd:Q2106252,
        # both "1500" at century precision): `f < t` cannot hold, so only the death is kept.
        if "birth" in r and _number(r["birth"]["value"]) < _number(r["death"]["value"]):
            e["f"] = _number(r["birth"]["value"])
        e["t"], e["p"] = _number(r["death"]["value"]), _number(r["death"]["precisionYears"])
        place = next((place_points[p] for p in (r.get("deathPlaceId"), r.get("birthPlaceId")) if p in place_points), None)
        if place is not None:
            e["x"] = place
    elif interval is not None:
        e["f"] = _number(interval["start"])
        if "end" in interval:
            e["t"] = _number(interval["end"])
    if kind == "event":
        e["p"] = _number(r["precisionYears"])
        if r["geometry"]["type"] == "Point":
            e["x"] = _point(r["geometry"]["coordinates"])
    elif kind == "place":
        e["x"] = _point(r["point"]["coordinates"])
    elif kind == "entity":
        if r["id"] in alts:
            e["alt"] = alts[r["id"]]
        if r["id"] in polity_points:
            e["x"] = polity_points[r["id"]]
    if "f" in e and "t" in e and not e["f"] < e["t"]:
        raise SearchError(f"a search entry of kind {kind}: from {e['f']} is not before to {e['t']} after rounding to "
                          f"{DIGITS} decimals")
    if "p" in e and not e["p"] > 0:
        raise SearchError(f"a search entry of kind {kind}: precision {e['p']} rounds to 0 at {DIGITS} decimals")
    return e


def entry_buckets(e: dict) -> list[str]:
    """Every bucket the entry belongs to: the union of `name_buckets` over its names and `alt`."""
    return sorted({b for name in (*e["n"].values(), *e.get("alt", ())) for b in name_buckets(name)})


def gz_bytes(data: bytes) -> int:
    return len(gzip.compress(data, compresslevel=9, mtime=0))


def documents(entries: list[dict]) -> dict[str, dict]:
    """`{bucket: SearchEntry envelope}` for all 28 buckets. Fails on an entry without a word to index."""
    buckets: dict[str, list[dict]] = {b: [] for b in BUCKETS}
    nameless = []
    for e in sorted(entries, key=lambda e: id_key(e["id"])):
        found = entry_buckets(e)
        if not found:
            nameless.append(e["id"])
        for b in found:
            buckets[b].append(e)
    if nameless:
        raise SearchError(f"{len(nameless)} published records have no name with a letter or digit to index")
    return {b: {"schemaVersion": 1, "kind": "SearchEntry", "records": records} for b, records in buckets.items()}


def path_of(bucket: str) -> str:
    return f"{FOLDER}/{bucket}.json"


def publish(out: Path, stage_places: list[dict], rows=()) -> dict:
    """Writes `out/search/*.json` from the detail shards in `out`, the label points under `out/polities`, the
    stage's places (`stage_places`, for people) and the Cliopatria `rows`. Returns the counts."""
    details = read_details(out)
    place_points = {p["id"]: _point(p["point"]["coordinates"]) for p in stage_places}
    entity_names = {d["id"]: names_of(d["record"]["names"]) for d in details if d["kind"] == "entity"}
    alts = alt_names(rows, entity_names)
    polity_points = entity_points(out)
    entries = [entry(d, place_points, polity_points, alts) for d in details]
    sizes = {}
    for bucket, doc in documents(entries).items():
        errors = validate_document(doc)
        if errors:
            raise SearchError(f"{path_of(bucket)} is invalid: {len(errors)} errors of kinds "
                              f"{sorted({x['kind'] for x in errors})}")
        data = (canonical.dumps(doc) + "\n").encode("utf-8")
        gz = gz_bytes(data)
        if gz > MAX_GZ_BYTES:
            raise SearchError(f"{path_of(bucket)} is {gz:,} B gzipped, over the {MAX_GZ_BYTES:,} B bucket limit")
        target = out / path_of(bucket)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        sizes[bucket] = {"entries": len(doc["records"]), "bytes": len(data), "gzBytes": gz}
    kinds = {k: sum(1 for e in entries if e["k"] == i) for i, k in enumerate(KINDS)}
    return {"records": len(entries), "kinds": kinds, "alt": sum(len(a) for a in alts.values()),
            "withPoint": {k: sum(1 for e in entries if e["k"] == i and "x" in e) for i, k in enumerate(KINDS)},
            "buckets": sizes}


def report_line(counts: dict) -> str:
    b = counts["buckets"]
    raw, gz = sum(v["bytes"] for v in b.values()), sum(v["gzBytes"] for v in b.values())
    top = max(b, key=lambda k: (b[k]["bytes"], k))
    return (f"{FOLDER}/: {raw:,} B ({gz:,} B gzipped) in {len(b)} buckets, {sum(v['entries'] for v in b.values()):,} "
            f"entries for {counts['records']:,} records ({', '.join(f'{n:,} {k}' for k, n in counts['kinds'].items())}); "
            f"largest bucket {top} {b[top]['bytes']:,} B ({b[top]['gzBytes']:,} B gzipped)")


def table(names: list[str]) -> dict:
    """The shared fold table: for each case its fold, words, query bucket and name buckets."""
    def case(text: str) -> dict:
        return {"in": text, "fold": fold(text), "tokens": tokens(text), "queryBucket": query_bucket(text),
                "nameBuckets": name_buckets(text)}
    chars = sorted({c for n in names for c in n if ord(c) > 127})
    return {
        "note": "Written by `python -m pipeline.publish.search --write-table` (#150): fixed cases, then every "
                "distinct non-ASCII character of the fixture build's indexed names.",
        "buckets": list(BUCKETS), "stopwords": list(STOPWORDS), "foldMap": FOLD_MAP,
        "apostrophes": "".join(sorted(APOSTROPHES)), "maxGzBytes": MAX_GZ_BYTES,
        "cases": [case(t) for t in FIXED_CASES] + [case(c) for c in chars],
    }


def indexed_names(out: Path) -> list[str]:
    """Every name and alt name in a build's `search/`."""
    names = set()
    for bucket in BUCKETS:
        for e in json.loads((out / path_of(bucket)).read_text(encoding="utf-8"))["records"]:
            names |= {*e["n"].values(), *e.get("alt", ())}
    return sorted(names)


def table_text(t: dict) -> str:
    """The table as JSON with one case per line, so a diff shows the cases that changed."""
    head = {k: v for k, v in t.items() if k != "cases"}
    lines = ",\n".join(f"    {json.dumps(c, ensure_ascii=False)}" for c in t["cases"])
    body = ",\n".join(f"  {json.dumps(k)}: {json.dumps(v, ensure_ascii=False)}" for k, v in head.items())
    return f'{{\n{body},\n  "cases": [\n{lines}\n  ]\n}}\n'


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="pipeline.publish.search", description=__doc__.split("\n\n")[0])
    parser.add_argument("--write-table", action="store_true", required=True,
                        help=f"rewrite {TABLE.relative_to(ROOT).as_posix()}")
    parser.add_argument("data", nargs="?", type=Path, default=ROOT / "app" / "public" / "data",
                        help="a fixture build's public/data folder")
    args = parser.parse_args(argv)
    TABLE.write_bytes(table_text(table(indexed_names(args.data))).encode("utf-8"))
    print(f"wrote {TABLE}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
