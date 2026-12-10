"""Wikidata events, places and people for the snapshot (issue #49; decisions B3 and B6; design 3.5).

The refresh runs these stages in order. Each stores its raw response bodies under
`wikidata/events/` (`bodies.BodyStore`) and skips requests an earlier run already stored, so
`--resume` continues where a run stopped.

1. `items`: dated, geolocated items (`sparql.items_query`), per kind and time slice. A slice the
   service times out on is split in half, down to one month; the split is remembered in the state.
2. `links`: the link properties of every item (`sparql.links_query`), 100 items per query.
3. `people`: dates and places of linked people with a recorded death date (`sparql.people_query`).
   Linked humans without one are never queried, and no request names them (decision B6).
4. `classes`: P279 superclasses of every P31 class, to depth 4.
5. `entities`: labels and descriptions in the label chain of design 3.10, and sitelinks, from
   `wbgetentities`, 50 QIDs per request, for every item and every entity a row names, except living
   people.
6. `fallback`: for entities with no label in the chain, every label and the sitelink URLs, then the
   first-revision timestamp of each Wikipedia sitelink, within the snapshot's 500-lookup cap. Over
   the cap the refresh stops and reports (issue #49: a design question).

Before a stage starts, the refresh checks that its known number of requests fits under the caps,
so it stops early with the numbers instead of mid-stage.
"""

from datetime import date, timedelta
from pathlib import Path
from urllib.parse import urlencode, urlparse

from pipeline import canonical

from . import sparql, wikidata
from .bodies import BodyStore, iter_bodies
from .http import FetchError, PoliteClient, QueryTimeout, RequestCap

EVENTS_DIR = "wikidata/events"
REVISIONS_FILE = f"{EVENTS_DIR}/first-revisions.json"
ENTITY_PROPS = "labels|descriptions|sitelinks"
FALLBACK_PROPS = "labels|sitelinks/urls"
ENTITY_BATCH = wikidata.BATCH
PROGRESS_EVERY = 50


class Run:
    """One refresh's event stages: the snapshot root, the client, and the resumable state."""

    def __init__(self, raw: Path, client: PoliteClient, snapshot_date: str, state: dict, save, log=print):
        self.raw, self.client, self.date, self.state, self._save, self.log = raw, client, snapshot_date, state, save, log
        self.state.setdefault("split", [])
        self._since_log = 0

    def save(self) -> None:
        self.state["counts"] = dict(self.client.counts)
        self._save(self.state)

    def store(self, name: str) -> BodyStore:
        return BodyStore(self.raw, EVENTS_DIR, name).load()

    def progress(self, stage: str, done: int, total: int | str) -> None:
        self._since_log += 1
        if self._since_log >= PROGRESS_EVERY:
            self._since_log = 0
            self.log(f"  {stage}: {done}/{total}; requests sparql {self.client.counts['sparql']}, "
                     f"api {self.client.counts['api']}")

    def check_room(self, kind: str, needed: int, stage: str) -> None:
        limit = self.client.limits.get(kind)
        if limit is None:
            return
        left = limit - self.client.counts[kind]
        if needed > left:
            raise RequestCap(f"{stage} needs at least {needed} {kind} requests, but only {left} of the cap "
                             f"of {limit} are left ({self.client.counts[kind]} used)")

    def sparql(self, store: BodyStore, key: str, query: str) -> None:
        body, data = self.client.get_json(sparql.ENDPOINT, sparql.params(query), kind="sparql",
                                          accept="application/sparql-results+json", split_on_timeout=True,
                                          timeout=sparql.QUERY_TIMEOUT)
        if not isinstance(data, dict) or "results" not in data:
            raise FetchError(f"{key}: the query service answered without results")
        store.add(key, f"{sparql.ENDPOINT}?{urlencode(sparql.params(query))}", body)
        self.save()


def until_literal(snapshot_date: str) -> str:
    """The first instant after the snapshot date: the exclusive end of decision B3's range."""
    return (date.fromisoformat(snapshot_date) + timedelta(days=1)).isoformat() + "T00:00:00Z"


def fetch_items(run: Run) -> BodyStore:
    store = run.store("items")
    snap = date.fromisoformat(run.date)
    until = until_literal(run.date)
    split = set(run.state["split"])
    plan = [(kind, s) for kind in sparql.ITEM_KINDS for s in sparql.slices(snap.year, snap.month)]
    run.check_room("sparql", sum(1 for kind, (m0, m1) in plan if not store.done(f"items:{kind}:{m0}:{m1}")
                                 and f"items:{kind}:{m0}:{m1}" not in split), "items")

    def one(kind: str, m0: int, m1: int) -> None:
        key = f"items:{kind}:{m0}:{m1}"
        if key in split:
            for a, b in sparql.halves(m0, m1):
                one(kind, a, b)
            return
        if store.done(key):
            return
        try:
            run.sparql(store, key, sparql.items_query(kind, m0, m1, until))
        except QueryTimeout:
            if m1 - m0 <= 1:
                raise FetchError(f"{key} ({sparql.iso(m0)}): a one-month slice still times out")
            run.log(f"  {key} timed out; splitting it at {sparql.iso(sparql.halves(m0, m1)[1][0])}")
            split.add(key)
            run.state["split"] = sorted(split)
            run.save()
            one(kind, m0, m1)
        run.progress("items", len(store.keys), f"{len(plan)}+ slices")

    for kind, (m0, m1) in plan:
        one(kind, m0, m1)
    return store


def fetch_batches(run: Run, store: BodyStore, stage: str, qids: list[str], make_query) -> None:
    """One query per 100 QIDs, in numeric order. A batch that times out is halved, down to one QID."""
    batches = sparql.qid_batches(qids)

    def key(batch: list[str]) -> str:
        return f"{stage}:{batch[0]}:{batch[-1]}:{len(batch)}"

    split = set(run.state["split"])
    run.check_room("sparql", sum(1 for b in batches if not store.done(key(b)) and key(b) not in split), stage)

    def one(batch: list[str]) -> None:
        k = key(batch)
        if k in split:
            mid = len(batch) // 2
            one(batch[:mid])
            one(batch[mid:])
            return
        if store.done(k):
            return
        try:
            run.sparql(store, k, make_query(batch))
        except QueryTimeout:
            if len(batch) == 1:
                raise FetchError(f"{k}: a query for one QID still times out")
            split.add(k)
            run.state["split"] = sorted(split)
            run.save()
            one(batch)
        run.progress(stage, len(store.keys), f"{len(batches)}+ batches")

    for batch in batches:
        one(batch)


def store_rows(store_or_paths, subject: str):
    """Every row of every stored SPARQL body, as `{variable: value}`."""
    paths = ([store_or_paths.root / f for f in store_or_paths.files()] if isinstance(store_or_paths, BodyStore)
             else store_or_paths)
    for _, _, data in iter_bodies(paths):
        yield from sparql.rows(data)


def scan_items(store: BodyStore) -> tuple[set[str], set[str]]:
    """Item QIDs and the QIDs of the P276 places their coordinates came through."""
    items, places = set(), set()
    for row in store_rows(store, "item"):
        q = sparql.qid(row["item"])
        if q:
            items.add(q)
        if "via" in row and (v := sparql.qid(row["via"])):
            places.add(v)
    return items, places


def scan_claims(store_or_paths, subject: str) -> dict[str, set[str]]:
    """Entity values of stored claim rows, sorted into `classes`, `dead`, `living` and `other` QIDs."""
    out = {"classes": set(), "dead": set(), "living": set(), "other": set()}
    for row in store_rows(store_or_paths, subject):
        v = sparql.qid(row.get("value", ""))
        if v is None:
            continue
        if row.get("human") == "true":
            out["dead" if row.get("died") == "true" else "living"].add(v)
        elif row["prop"] == f"{sparql.ENTITY}P31":
            out["classes"].add(v)
        else:
            out["other"].add(v)
    return out


def fetch_superclasses(run: Run, classes: set[str]) -> tuple[BodyStore, set[str]]:
    store = run.store("classes")
    seen, frontier = set(classes), set(classes)
    for depth in range(1, sparql.SUPERCLASS_DEPTH + 1):
        if not frontier:
            break
        fetch_batches(run, store, f"classes{depth}", sorted(frontier), sparql.superclass_query)
        found = set()
        for row in store_rows(store, "class"):
            if sparql.qid(row["class"]) in frontier and (s := sparql.qid(row["superclass"])):
                found.add(s)
        frontier = found - seen
        seen |= found
    return store, seen - classes


def entity_params(ids: list[str], props: str, languages: bool) -> dict:
    p = wikidata.entity_params(ids, props)
    if languages:
        p["languages"] = "|".join(wikidata.LABEL_LANGUAGES)
    return p


def fetch_entities(run: Run, name: str, qids: list[str], props: str, languages: bool):
    """`wbgetentities` for `qids`, 50 at a time, stored raw. Returns the store."""
    store = run.store(name)
    batches = wikidata.batches(qids)
    keys = [f"{name}:{b[0]}:{b[-1]}:{len(b)}" for b in batches]
    run.check_room("api", sum(1 for k in keys if not store.done(k)), name)
    for i, (batch, key) in enumerate(zip(batches, keys), 1):
        if store.done(key):
            continue
        params = entity_params(batch, props, languages)
        body, data = run.client.get_json(wikidata.API, params)
        entities = data.get("entities")
        if not isinstance(entities, dict):
            raise FetchError(f"wbgetentities answered without entities for {batch[0]}..{batch[-1]}")
        absent = [q for q in batch if q not in entities]
        if absent:
            raise FetchError(f"wbgetentities left out {', '.join(absent)}")
        store.add(key, f"{wikidata.API}?{urlencode(params)}", body)
        run.save()
        run.progress(name, i, len(batches))
    return store


def iter_entities(paths):
    """Every stored `wbgetentities` entity, one batch in memory at a time."""
    for _, _, data in iter_bodies(paths):
        yield from data["entities"].items()


def wikipedia_targets(entities) -> list[tuple[str, str, str, str]]:
    """`(qid, site, title, api)` for every Wikipedia sitelink, from `sitelinks/urls` entities."""
    targets = []
    for q, e in entities:
        for site, link in sorted((e.get("sitelinks") or {}).items()):
            host = urlparse(link.get("url", "")).hostname or ""
            if host.endswith(".wikipedia.org"):
                targets.append((q, site, link["title"], f"https://{host}/w/api.php"))
    return targets


def fetch_fallback(run: Run, entity_store: BodyStore, limit: int) -> tuple[list[str], dict]:
    """Design 3.10's earliest-edition fallback for entities with no chain label, within `limit` lookups."""
    fallback = wikidata.sorted_qids(q for q, e in iter_entities(entity_store.root / f for f in entity_store.files())
                                    if wikidata.needs_fallback(e))
    run.log(f"  fallback: {len(fallback)} entities have no label in {', '.join(wikidata.LABEL_LANGUAGES)}")
    files: list[str] = []
    if not fallback:
        canonical.write(run.raw / REVISIONS_FILE, {})
        return [REVISIONS_FILE], {}
    store = fetch_entities(run, "fallback", fallback, FALLBACK_PROPS, languages=False)
    files += store.files()
    targets = wikipedia_targets(iter_entities(store.root / f for f in store.files()))
    if len(targets) > limit:
        raise FetchError(f"{len(fallback)} entities need the earliest-edition fallback, which takes {len(targets)} "
                         f"lookups; {limit} are left of the snapshot's {wikidata.FALLBACK_LIMIT}. Stopped: a design "
                         f"question (issue #49). Rerun with --resume after the decision.")
    revisions_store = run.store("revisions")
    revisions: dict[str, dict[str, str]] = {}
    run.check_room("api", sum(1 for q, site, _, _ in targets if not revisions_store.done(f"rev:{q}:{site}")), "revisions")
    for q, site, title, api in targets:
        key = f"rev:{q}:{site}"
        if not revisions_store.done(key):
            params = {"action": "query", "prop": "revisions", "titles": title, "rvlimit": "1", "rvdir": "newer",
                      "rvprop": "timestamp", "format": "json", "formatversion": "2", "maxlag": "5"}
            body, _ = run.client.get_json(api, params)
            revisions_store.add(key, f"{api}?{urlencode(params)}", body)
            run.save()
    for key, _, data in iter_bodies(revisions_store.root / f for f in revisions_store.files()):
        _, q, site = key.split(":")
        pages = data.get("query", {}).get("pages", [])
        revs = pages[0].get("revisions") if pages else None
        if revs:
            revisions.setdefault(q, {})[site] = revs[0]["timestamp"]
    canonical.write(run.raw / REVISIONS_FILE, revisions)
    return files + revisions_store.files() + [REVISIONS_FILE], {"entities": len(fallback), "lookups": len(targets)}


def fetch_events(run: Run, fallback_left: int) -> tuple[list[str], dict]:
    """Runs every stage. Returns the snapshot paths of the stored files and a summary for the log."""
    run.log("Wikidata events: items")
    items_store = fetch_items(run)
    items, via = scan_items(items_store)
    run.log(f"Wikidata events: {len(items)} items; links")
    links_store = run.store("links")
    fetch_batches(run, links_store, "links", sorted(items), sparql.links_query)
    linked = scan_claims(links_store, "item")
    run.log(f"Wikidata events: {len(linked['dead'])} linked people with a death date, {len(linked['living'])} "
            f"linked people without one (not fetched); people")
    people_store = run.store("people")
    fetch_batches(run, people_store, "people", sorted(linked["dead"]), sparql.people_query)
    people = scan_claims(people_store, "person")
    people_dead = {sparql.qid(r["person"]) for r in store_rows(people_store, "person")}
    run.log(f"Wikidata events: {len(linked['classes'])} classes; superclasses")
    classes_store, superclasses = fetch_superclasses(run, linked["classes"])
    # Decision B6: a linked human enters the snapshot only when the people query returned them.
    humans_not_fetched = (linked["living"] | linked["dead"]) - people_dead
    wanted = (items | via | linked["classes"] | linked["other"] | people_dead | people["other"] | people["classes"]
              | superclasses) - humans_not_fetched
    run.log(f"Wikidata events: {len(wanted)} entities; labels")
    entity_store = fetch_entities(run, "entities", sorted(wanted, key=sparql.qid_key), ENTITY_PROPS, languages=True)
    fallback_files, fallback = fetch_fallback(run, entity_store, fallback_left)
    files = (items_store.files() + links_store.files() + people_store.files() + classes_store.files()
             + entity_store.files() + fallback_files)
    summary = {"items": len(items), "entities": len(wanted), "people": len(people_dead),
               "humansNotFetched": len(humans_not_fetched), "classes": len(linked["classes"]),
               "superclasses": len(superclasses), "fallback": fallback}
    return files, summary
