"""Wikidata events, places and people for the snapshot (issue #49; decisions B3 and B6; design 3.5).

The refresh runs these stages in order. Each stores its raw response bodies under
`wikidata/events/` (`bodies.BodyStore`) and skips requests an earlier run already stored, so
`--resume` continues where a run stopped.

1. `items`: dated, geolocated items (`sparql.items_query`), per kind and time slice. A slice the
   service times out on is split in half, down to one month; the split is remembered in the state.
2. `item-links-v2`: the link properties of every kept item (`sparql.links_query`), 200 items per query.
3. `linked-humans-v2`: which link values are humans, and which of them have a recorded death date
   (`sparql.linked_humans_query`), 200 items per query. The request names only the items.
4. `people-v2`: dates and places of linked people with a recorded death date (`sparql.people_query`).
   Linked humans without one are never queried, and no request names them (decision B6).
5. `classes`: P279 superclasses of every P31 class, to depth 4.
6. `entities`: labels and descriptions in the label chain of design 3.10, and sitelinks, from
   `wbgetentities`, 50 QIDs per request, for every item and every entity a row names, except living
   people.
7. `fallback`: for entities with no label in the chain, every label and the sitelink URLs, then the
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
MANIFEST_FILE = f"{EVENTS_DIR}/manifest.json"
# Stores and stages whose bodies depend on the query shape carry the shape that last changed them in
# their name, so a resumed refresh never mixes rows of two shapes: bodies of an older shape stay on disk
# unread and are never archived. `links-*.jsonl` holds an earlier run's links of the unfiltered set.
# Shape 3 changed the P570 rule, so people and everything that follows from them (entities with their
# `mul` labels, the label fallback) were asked again. Shape 4 (`sparql.QUERY_SHAPE`) changed only the
# linked-humans query, whose answer decides the same people and entities. The links query is unchanged
# since shape 2.
LINKS_STORE = LINKS_STAGE = "item-links-v2"
HUMANS_STORE = HUMANS_STAGE = f"linked-humans-v{sparql.QUERY_SHAPE}"
PEOPLE_STORE = PEOPLE_STAGE = "people-v3"
ENTITIES_STORE = "entities-v3"
FALLBACK_STORE = "fallback-v3"
REVISIONS_STORE = "revisions-v3"
# Decision B6 (design 3.5, 3.10): what the archive may hold of a human whose P570 does not count.
HUMAN_RULE = ("A human without a P570 that counts may appear in the archive only as a bare QID, as a link value "
              "in item-links. No attribute, date, label or place of that human is stored.")
# Stages and stores of older shapes. Their split keys and skipped entries in the state no longer apply,
# and their bodies are never read.
OLD_SHAPE_STAGES = ("item-links", "people", "linked-humans-v2", "people-v2", "linked-humans-v3")
OLD_SHAPE_STORES = OLD_SHAPE_STAGES + ("entities", "fallback", "revisions")
# Items an acceptance criterion names (design section 4): kept whatever the threshold. The fixture cut
# also keeps them (`event_sample`).
# The AC-23, AC-25 and AC-32 items were chosen from the 2026-12-10 snapshot (query shape 3, with `mul`
# labels) by their properties, which
# `event_sample.AC_CHECKS` tests again on every cut.
AC_ITEMS = {
    "Q244952": "AC-6, AC-18: Santa Maria delle Grazie",
    "Q128910": "AC-6: The Last Supper",
    "Q4549898": "AC-26: 1498 Meiō earthquake",
    "Q273348": "AC-23: Italian Wars, P580 1494 and P582 1559",
    "Q12512": "AC-25: St. Peter's Basilica, an apostrophe in the English label",
    "Q4187393": "AC-32: Smaradahana, of the chain languages only an English label",
    "Q103872": "AC-32: Catanauan, no Italian or English label (mul and Chinese only)",
}
AC_QIDS = frozenset(AC_ITEMS)
ENTITY_PROPS = "labels|descriptions|sitelinks"
FALLBACK_PROPS = "labels|sitelinks/urls"
ENTITY_BATCH = wikidata.BATCH
PROGRESS_EVERY = 50


class Run:
    """One refresh's event stages: the snapshot root, the client, and the resumable state."""

    def __init__(self, raw: Path, client: PoliteClient, snapshot_date: str, state: dict, save, log=print,
                 region_index=None):
        self.raw, self.client, self.date, self.state, self._save, self.log = raw, client, snapshot_date, state, save, log
        # The region lookup for the fixture floor (design 3.5). The refresh always passes one.
        self.region_index = region_index
        self.state.setdefault("split", [])
        self._since_log = 0

    def save(self) -> None:
        self.state["counts"] = dict(self.client.counts)
        self._save(self.state)

    def store(self, name: str) -> BodyStore:
        return BodyStore(self.raw, EVENTS_DIR, name, log=self.log).load()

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
        if not store.want(key):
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


def fetch_batches(run: Run, store: BodyStore, stage: str, qids: list[str], make_query, *, size: int = sparql.BATCH,
                  per_property=None, skip_limit: int = 0) -> None:
    """One query per `size` QIDs, in numeric order. A batch that times out is halved, down to one QID.

    A single QID that still times out is asked once per property with `per_property(qid, prop)`, when
    given (`(properties, make_query)`). A property that still times out goes into `state["skipped"]`
    with its QID and the reason, the item keeps its other properties, and the stage goes on. More than
    `skip_limit` skipped QIDs stops the refresh. Without `per_property` the single QID stops it.
    """
    batches = sparql.qid_batches(qids, size)

    def key(batch: list[str]) -> str:
        return f"{stage}:{batch[0]}:{batch[-1]}:{len(batch)}"

    split = set(run.state["split"])
    run.check_room("sparql", sum(1 for b in batches if not store.done(key(b)) and key(b) not in split), stage)

    def one(batch: list[str]) -> None:
        k = key(batch)
        if k in split and len(batch) == 1:
            by_property(batch[0])
            return
        if k in split:
            mid = len(batch) // 2
            one(batch[:mid])
            one(batch[mid:])
            return
        if not store.want(k):
            return
        try:
            run.sparql(store, k, make_query(batch))
        except QueryTimeout:
            if len(batch) == 1 and per_property is None:
                raise FetchError(f"{k}: a query for one QID still times out")
            split.add(k)
            run.state["split"] = sorted(split)
            run.save()
            one(batch)
        run.progress(stage, len(store.keys), f"{len(batches)}+ batches")

    def by_property(q: str) -> None:
        props, make = per_property
        skipped = run.state.setdefault("skipped", [])
        for prop in props:
            k = f"{stage}:{q}:{prop}"
            if not store.want(k) or any(s["key"] == k for s in skipped):
                continue
            try:
                run.sparql(store, k, make(q, prop))
            except QueryTimeout as e:
                skipped.append({"key": k, "qid": q, "property": prop, "stage": stage,
                                "reason": f"the query service timed out on this one property ({e})"})
                run.log(f"  SKIPPED {q} {prop} in {stage}: the query timed out")
                run.save()
                qids_skipped = {s["qid"] for s in skipped if s["stage"] == stage}
                if len(qids_skipped) > skip_limit:
                    raise FetchError(f"{stage}: {len(qids_skipped)} QIDs have skipped properties, over the limit of "
                                     f"{skip_limit} (0.1% of the set): {sorted(qids_skipped, key=sparql.qid_key)[:20]}")

    for batch in batches:
        one(batch)


def store_rows(store_or_paths, subject: str):
    """Every row of every stored SPARQL body, as `{variable: value}`."""
    paths = ([store_or_paths.root / f for f in store_or_paths.files()] if isinstance(store_or_paths, BodyStore)
             else store_or_paths)
    for _, _, data in iter_bodies(paths):
        yield from sparql.rows(data)


RANKS = {"http://wikiba.se/ontology#PreferredRank": 0, "http://wikiba.se/ontology#NormalRank": 1,
         "http://wikiba.se/ontology#DeprecatedRank": 2}


def coordinate_key(row: dict) -> tuple:
    """Sort key of a row's coordinate: the item's own before one through a P276 place, better rank first."""
    return (row.get("via") is not None, RANKS.get(row["coordRank"], 3), float(row["lon"]), float(row["lat"]))


def year_of(time: str) -> int:
    """The year of an `xsd:dateTime` value as the service writes it (`-0043-03-13T00:00:00Z` is -43)."""
    return int(time[:time.index("-", 1)])


class Facts:
    """What the threshold and the floor need of one stored item."""

    __slots__ = ("sitelinks", "kinds", "places", "coordinate", "centuries")

    def __init__(self):
        self.sitelinks, self.kinds, self.places, self.coordinate, self.centuries = 0, set(), set(), None, set()


def item_facts(store_or_paths) -> dict[str, Facts]:
    facts: dict[str, Facts] = {}
    for row in store_rows(store_or_paths, "item"):
        q = sparql.qid(row["item"])
        if q is None:
            continue
        f = facts.get(q) or facts.setdefault(q, Facts())
        f.sitelinks = max(f.sitelinks, int(row["sitelinks"]))
        f.kinds.add(sparql.KIND_OF_PROP[row["prop"]])
        f.centuries.add(year_of(row["time"]) // 100)
        key = coordinate_key(row)
        if f.coordinate is None or key < f.coordinate:
            f.coordinate = key
        if "via" in row and (v := sparql.qid(row["via"])):
            f.places.add(v)
    return facts


def region_floor(facts: dict[str, Facts], index, k: int = sparql.FLOOR_K) -> dict[tuple[str, int], list[str]]:
    """Design 3.5, the fixture floor: for each region and century, the `k` stored items with the most
    sitelinks (ties by QID), whatever the threshold. An item belongs to every century one of its dates
    falls in (`year // 100`, astronomical years), and to the region of its best coordinate (3.7)."""
    groups: dict[tuple[str, int], list[tuple[int, tuple, str]]] = {}
    for q, f in facts.items():
        region = index.region_of(f.coordinate[2], f.coordinate[3])
        for c in f.centuries:
            groups.setdefault((region, c), []).append((-f.sitelinks, sparql.qid_key(q), q))
    return {g: [q for _, _, q in sorted(members)[:k]] for g, members in sorted(groups.items())}


def select_items(facts: dict[str, Facts], index=None) -> tuple[set[str], set[str], dict]:
    """The kept items: the amended B3 threshold, the AC items, and with a region `index` the floor.

    Returns the kept QIDs, the P276 places of their coordinates, and the floor groups.
    """
    items = {q for q, f in facts.items() if kept(q, f.sitelinks, f.kinds)}
    floor = region_floor(facts, index) if index is not None else {}
    for members in floor.values():
        items.update(members)
    places = set().union(*(facts[q].places for q in items)) if items else set()
    return items, places, floor


def scan_items(store_or_paths, index=None) -> tuple[set[str], set[str]]:
    """Item QIDs kept by `select_items`, and the P276 places their coordinates came through.

    The items stage stores every item B3's query returns; the threshold and the floor are applied here,
    on read, so the stored bodies never change and every later stage and the fixture cut see the same set.
    """
    items, places, _ = select_items(item_facts(store_or_paths), index)
    return items, places


def floor_summary(floor: dict, threshold_kept: set[str]) -> dict:
    """The floor for the manifest: the rule, its groups' items, and how many it adds below the threshold."""
    members = {q for qs in floor.values() for q in qs}
    added = members - threshold_kept
    by_region: dict[str, int] = {}
    for (region, _), qs in floor.items():
        for q in qs:
            if q in added:
                by_region[region] = by_region.get(region, 0) + 1
    return {"rule": f"for each region and century, the {sparql.FLOOR_K} stored items with the most sitelinks, "
                    "whatever the threshold (ties by QID); century = year // 100 of any of the item's dates",
            "k": sparql.FLOOR_K, "items": len(members), "addedBelowThreshold": len(added),
            "addedByRegion": dict(sorted(by_region.items())),
            "groups": {f"{region}:{c}": qs for (region, c), qs in floor.items()}}


def kept(q: str, sitelinks: int, kinds) -> bool:
    """The amended B3 threshold (design 3.5): AC items always; otherwise any kind's minimum is met."""
    return q in AC_QIDS or any(sitelinks >= sparql.KEEP_SITELINKS[k] for k in kinds)


def threshold_table(store_or_paths, thresholds=range(2, 41)) -> list[tuple[int, int, int, int]]:
    """`(N, events >= N, inceptions >= N + 2, items kept)` for each N: how the threshold was chosen."""
    facts: dict[str, list] = {}
    for row in store_rows(store_or_paths, "item"):
        f = facts.setdefault(sparql.qid(row["item"]), [0, set()])
        f[0] = max(f[0], int(row["sitelinks"]))
        f[1].add(sparql.KIND_OF_PROP[row["prop"]])
    table = []
    for n in thresholds:
        events = sum(1 for s, k in facts.values() if "events" in k and s >= n)
        inceptions = sum(1 for s, k in facts.values() if "inception" in k and s >= n + sparql.INCEPTION_EXTRA)
        both = sum(1 for s, k in facts.values()
                   if ("events" in k and s >= n) or ("inception" in k and s >= n + sparql.INCEPTION_EXTRA))
        table.append((n, events, inceptions, both))
    return table


def choose_threshold(table, limit: int = sparql.MAX_ITEMS) -> int:
    """The smallest N whose kept items number at most `limit`."""
    for n, _, _, total in table:
        if total <= limit:
            return n
    raise FetchError(f"no threshold in the table keeps at most {limit} items")


def is_death_date(rank: str | None, time: str | None) -> bool:
    """Decision B6, query shape 3: a P570 counts only as a date value (not somevalue or novalue) whose
    rank is not deprecated. A deprecated P570 is one Wikidata marks as wrong."""
    return bool(time) and rank != sparql.DEPRECATED


def has_death_date(rows) -> bool:
    """True when a person's claim rows hold a P570 that `is_death_date` accepts."""
    return any(r["prop"] == f"{sparql.ENTITY}P570" and is_death_date(r.get("rank"), r.get("time")) for r in rows)


def read_allowed(store_or_paths) -> dict[str, bool]:
    """The link values the refresh may fetch, from the `linked-humans` bodies (shape 4): QID -> is a human
    with a P570 that counts. A link value missing here is never fetched (B6)."""
    allowed: dict[str, bool] = {}
    for row in store_rows(store_or_paths, "value"):
        if q := sparql.qid(row["value"]):
            allowed[q] = allowed.get(q, False) or row.get("deadHuman") == "true"
    return allowed


def unchecked_links(skipped: list[dict]) -> set[tuple[str, str]]:
    """`(item, property)` pairs whose values were never checked for humans: the skipped linked-humans queries."""
    return {(s["qid"], s["property"]) for s in skipped if s["stage"] == HUMANS_STAGE}


def scan_claims(store_or_paths, subject: str, allowed: dict[str, bool] | None = None,
                unchecked: set[tuple[str, str]] = frozenset()) -> dict[str, set[str]]:
    """Entity values of stored claim rows, sorted into `classes`, `dead`, `excluded`, `unchecked` and `other` QIDs.

    With `allowed` (`read_allowed`, for the links), a value of a human-link property that is not in it is
    `excluded`: a human whose P570 does not count, or a value whose check was skipped (also listed in
    `unchecked`). Excluded values are never fetched (B6). Without `allowed` (the people rows, whose values
    are places) every value is a class or other.
    """
    out = {"classes": set(), "dead": set(), "excluded": set(), "unchecked": set(), "other": set()}
    for row in store_rows(store_or_paths, subject):
        v = sparql.qid(row.get("value", ""))
        if v is None:
            continue
        prop = row["prop"].removeprefix(sparql.ENTITY)
        if prop == "P31":
            out["classes"].add(v)
        elif allowed is None:
            out["other"].add(v)
        elif v in allowed:
            out["dead" if allowed[v] else "other"].add(v)
        else:
            out["excluded"].add(v)
            if (sparql.qid(row[subject]), prop) in unchecked:
                out["unchecked"].add(v)
    out["other"] -= out["excluded"]
    out["classes"] -= out["excluded"]
    return out


def forget_old_shape(run: Run) -> None:
    """Drops split keys and skipped entries of older query shapes from the state, and says what stays unread."""
    state = run.state
    split = [k for k in state.get("split", []) if k.split(":")[0] not in OLD_SHAPE_STAGES]
    skipped = [x for x in state.get("skipped", []) if x["stage"] not in OLD_SHAPE_STAGES]
    old_files = sorted(p.name for name in OLD_SHAPE_STORES for p in (run.raw / EVENTS_DIR).glob(f"{name}-[0-9]*.jsonl"))
    if len(split) == len(state.get("split", [])) and len(skipped) == len(state.get("skipped", [])) and not old_files:
        return
    state["split"], state["skipped"] = split, skipped
    run.save()
    run.log(f"Wikidata events: query shape {sparql.QUERY_SHAPE}; ignoring {len(old_files)} body files of older shapes "
            f"({', '.join(old_files) or 'none'}) and their split and skipped state")


def fetch_superclasses(run: Run, classes: set[str]) -> tuple[BodyStore, set[str]]:
    store = run.store("classes")
    seen, frontier = set(classes), set(classes)
    for depth in range(1, sparql.SUPERCLASS_DEPTH + 1):
        if not frontier:
            break
        fetch_batches(run, store, f"classes{depth}", sorted(frontier), sparql.superclass_query)
        found = set()
        # The store's plan is not complete before the last depth, so this reads the planned bodies in place.
        for row in (r for _, _, data in store.planned_bodies() for r in sparql.rows(data)):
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
        if not store.want(key):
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
    store = fetch_entities(run, FALLBACK_STORE, fallback, FALLBACK_PROPS, languages=False)
    files += store.files()
    targets = wikipedia_targets(iter_entities(store.root / f for f in store.files()))
    if len(targets) > limit:
        raise FetchError(f"{len(fallback)} entities need the earliest-edition fallback, which takes {len(targets)} "
                         f"lookups; {limit} are left of the snapshot's {wikidata.FALLBACK_LIMIT}. Stopped: a design "
                         f"question (issue #49). Rerun with --resume after the decision.")
    revisions_store = run.store(REVISIONS_STORE)
    revisions: dict[str, dict[str, str]] = {}
    run.check_room("api", sum(1 for q, site, _, _ in targets if not revisions_store.done(f"rev:{q}:{site}")), "revisions")
    for q, site, title, api in targets:
        key = f"rev:{q}:{site}"
        if revisions_store.want(key):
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
    facts = item_facts(items_store)
    items, via, floor = select_items(facts, run.region_index)
    threshold_kept = {q for q, f in facts.items() if kept(q, f.sitelinks, f.kinds)}
    floor_info = floor_summary(floor, threshold_kept) if run.region_index is not None else None
    del facts
    run.log(f"Wikidata events: {len(items)} items ({len(threshold_kept)} by the threshold and the AC items, "
            f"{len(items) - len(threshold_kept)} more by the region floor); links")
    forget_old_shape(run)
    skip_limit = len(items) // 1000
    links_store = run.store(LINKS_STORE)
    fetch_batches(run, links_store, LINKS_STAGE, sorted(items), sparql.links_query, size=sparql.LINKS_BATCH,
                  per_property=(sparql.LINK_PROPERTIES, lambda q, p: sparql.claims_query("item", [q], (p,))),
                  skip_limit=skip_limit)
    run.log("Wikidata events: linked humans")
    humans_store = run.store(HUMANS_STORE)
    fetch_batches(run, humans_store, HUMANS_STAGE, sorted(items), sparql.linked_humans_query, size=sparql.LINKS_BATCH,
                  per_property=(sparql.HUMAN_LINK_PROPERTIES, lambda q, p: sparql.linked_humans_query([q], (p,))),
                  skip_limit=skip_limit)
    linked = scan_claims(links_store, "item", read_allowed(humans_store), unchecked_links(run.state.get("skipped", [])))
    run.log(f"Wikidata events: {len(linked['dead'])} linked people with a death date; {len(linked['excluded'])} "
            f"link values not fetched (people without one, and {len(linked['unchecked'])} unchecked values); people")
    people_store = run.store(PEOPLE_STORE)
    fetch_batches(run, people_store, PEOPLE_STAGE, sorted(linked["dead"]), sparql.people_query,
                  per_property=(sparql.PERSON_PROPERTIES,
                                lambda q, p: sparql.claims_query("person", [q], (p,), only_dead_humans=True)),
                  skip_limit=max(len(linked["dead"]) // 1000, 0))
    people = scan_claims(people_store, "person")
    # The people query's guard already applies the P570 rule; the rows are checked again here (B6).
    people_dead = {q for q, rows in sparql.group_rows(store_rows(people_store, "person"), "person").items()
                   if has_death_date(rows)}
    run.log(f"Wikidata events: {len(linked['classes'])} classes; superclasses")
    classes_store, superclasses = fetch_superclasses(run, linked["classes"])
    # Decision B6: a linked human enters the snapshot only when the people query returned them.
    humans_not_fetched = (linked["dead"] | linked["excluded"]) - people_dead
    wanted = (items | via | linked["classes"] | linked["other"] | people_dead | people["other"] | people["classes"]
              | superclasses) - humans_not_fetched
    run.log(f"Wikidata events: {len(wanted)} entities; labels")
    entity_store = fetch_entities(run, ENTITIES_STORE, sorted(wanted, key=sparql.qid_key), ENTITY_PROPS, languages=True)
    fallback_files, fallback = fetch_fallback(run, entity_store, fallback_left)
    skipped = skipped_list(run.state)
    write_manifest(run.raw, len(items), skipped, floor_info)
    # Each store's plan is complete here: `files()` archives only the keys this run asked for.
    files = (items_store.files() + links_store.files() + humans_store.files() + people_store.files() + classes_store.files()
             + entity_store.files() + fallback_files + [MANIFEST_FILE])
    summary = {"items": len(items), "floor": (floor_info or {}).get("addedBelowThreshold"), "entities": len(wanted), "people": len(people_dead),
               "humansNotFetched": len(humans_not_fetched), "unchecked": len(linked["unchecked"]), "classes": len(linked["classes"]),
               "superclasses": len(superclasses), "fallback": fallback, "skipped": skipped}
    return files, summary


def skipped_list(state: dict) -> list[dict]:
    return sorted(({k: s[k] for k in ("qid", "property", "stage", "reason")} for s in state.get("skipped", [])),
                  key=lambda s: (s["stage"], sparql.qid_key(s["qid"]), s["property"]))


def manifest(kept_items: int, skipped: list[dict], floor: dict | None = None) -> dict:
    """What a reader of the raw files must know: the threshold to apply on read, and what is missing."""
    return {
        "threshold": {"rule": "keep an item when it has a P585 or P580 date and at least `events` sitelinks, or a "
                              "P571 date and at least `inception` sitelinks; the acceptanceCriteriaItems always",
                      "events": sparql.KEEP_SITELINKS["events"], "inception": sparql.KEEP_SITELINKS["inception"],
                      "acceptanceCriteriaItems": sorted(AC_QIDS, key=sparql.qid_key), "keptItems": kept_items},
        "floor": floor,
        "queryShape": sparql.QUERY_SHAPE,
        "linksStore": LINKS_STORE,
        "linkedHumansStore": HUMANS_STORE,
        "peopleStore": PEOPLE_STORE,
        "entitiesStore": ENTITIES_STORE,
        "deathDateRule": "a P570 counts only as a date value (not somevalue or novalue) whose rank is not deprecated",
        "humanRule": HUMAN_RULE,
        "skipped": skipped,
    }


def write_manifest(raw: Path, kept_items: int, skipped: list[dict], floor: dict | None = None) -> None:
    canonical.write(raw / MANIFEST_FILE, manifest(kept_items, skipped, floor))
