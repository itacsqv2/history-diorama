"""The redirect map, `redirects.json` (issue #53, PR 3; design 3.3, 3.5; AC-21; #48 `Redirect`).

The map sends a merged ID to the ID that replaced it, so old links keep working. It has two parts.

Wikidata merges. Their source is `pipeline/fetch/redirect_source.py` (#69): the snapshot's `wbgetentities` replies for the QIDs a previous
snapshot may have published and the new one lacks, stored under `wikidata/redirects/*.json`. A merged QID
comes back under its own key with a `redirects: {from, to}` note. This writer reads those notes. Without
the folder it writes an empty map, so `redirects.json` always exists.

Before writing, the notes are resolved against the records of this build (`resolve`, #69 plan Q3, Q4):

1. A chain collapses: A -> B plus B -> C becomes A -> C. A cycle, a self redirect included, is dropped.
2. A pair is kept only when its target is a record of this build (a staged event, place or person, or a
   Cliopatria entity) and its source is not one. A merge into an item this build lacks, a barred value
   among them (decision B6), is dropped.

The report gives the dropped and collapsed pairs as counts.

The events cap then drops events, so a pair can point at a staged event that is not published. `prune`
(#190) runs after the selection and drops those pairs: the old ID is then unknown, as the app already
shows for an ID the data lacks. It runs after, not before, because the cap reads the size of the files
already written, `redirects.json` included, and a smaller map written first would change the selection.

NOAA merges (#118). When `dedupe` merges a NOAA row into a Wikidata earthquake, the row's own ID
`noaa-eq:<id>` is not staged, but an earlier build may have shipped it alone. `noaa_pairs` reads this
build's staged events: every event that is not a NOAA record and carries a NOAA source gives
`noaa-eq:<locator>` -> the event's full ID (`wd:Q1` or `wd:Q1#P585`). It needs no stored state: the pair
is emitted for every merged row, shipped before or not. A row that stops matching ships alone again and
gets no pair. The writer fails, with counts only, when an event carries two NOAA sources, a locator is not
a NOAA row number, two events carry one NOAA ID, or a NOAA ID is both a staged record and merged.

Records are `{from, to}`, in `from` order, each pair once. The writer fails, with counts
and never an ID, when a source has two targets or the map breaks a rule the validators check.
"""

import json
from collections import Counter
from pathlib import Path

from pipeline import canonical
from pipeline.events import noaa
from pipeline.events.records import id_key
from pipeline.fetch.sources import NOAA_ID
from pipeline.schema import validate_document, wd_id

PATH = "redirects.json"
# The path #69's redirect source must write its replies to, under the snapshot root (design 3.5).
SOURCE = Path("wikidata") / "redirects"


class RedirectError(Exception):
    pass


def read_replies(raw: Path) -> list[dict]:
    """`{from, to}` for every redirect note in the stored replies under `raw`, or [] without the folder."""
    folder = raw / SOURCE
    if not folder.is_dir():
        return []
    out, bad = [], 0
    for path in sorted(folder.glob("*.json")):
        entities = json.loads(path.read_text(encoding="utf-8")).get("entities") or {}
        for key in sorted(entities):
            note = entities[key].get("redirects") if isinstance(entities[key], dict) else None
            if not note:
                continue
            try:
                out.append({"from": wd_id(note["from"]), "to": wd_id(note["to"])})
            except (KeyError, TypeError, ValueError):
                bad += 1
    if bad:
        raise RedirectError(f"{SOURCE.as_posix()}: {bad} redirect notes lack a from or to QID")
    return out


def resolve(pairs: list[dict], targets: set[str]) -> tuple[list[dict], dict]:
    """The pairs with chains collapsed and only targets in `targets`, and the counts of what changed.

    `targets` holds the item-level IDs of this build's records (`wd:Q1`, never `wd:Q1#P580`)."""
    mapping: dict[str, str] = {}
    conflicts = set()
    for r in pairs:
        if mapping.setdefault(r["from"], r["to"]) != r["to"]:
            conflicts.add(r["from"])
    if conflicts:
        raise RedirectError(f"{PATH}: {len(conflicts)} merged IDs have two targets")
    counts = {"notes": len(mapping), "collapsed": 0, "cycles": 0, "sourceIsRecord": 0, "targetNotRecord": 0,
              "targetNotPublished": 0}
    out = []
    for source in sorted(mapping, key=id_key):
        seen, target = {source}, mapping[source]
        while target in mapping and target not in seen:
            seen.add(target)
            target = mapping[target]
        if target in seen:
            counts["cycles"] += 1
            continue
        if source in targets:
            counts["sourceIsRecord"] += 1
            continue
        if target not in targets:
            counts["targetNotRecord"] += 1
            continue
        counts["collapsed"] += target != mapping[source]
        out.append({"from": source, "to": target})
    return out, counts


def noaa_pairs(events: list[dict]) -> list[dict]:
    """`{from: noaa-eq:<id>, to: <event ID>}` for every staged event a NOAA row merged into. Fails with counts,
    never an ID, on two NOAA sources on one event, a locator that is not a row number, one NOAA ID merged into
    two events, or a NOAA ID that is both merged and staged as its own record."""
    staged = {e["id"] for e in events}
    out, mapping = [], {}
    twice = bad = 0
    for e in events:
        if e["id"].startswith(f"{noaa.SOURCE_KEY}:"):
            continue
        locators = [s["locator"] for s in e["sources"] if s["sourceId"] == NOAA_ID]
        if not locators:
            continue
        if len(locators) > 1:
            twice += 1
            continue
        if not (isinstance(locators[0], str) and locators[0].isascii() and locators[0].isdigit()):
            bad += 1
            continue
        source = noaa.event_id(int(locators[0]))
        mapping.setdefault(source, []).append(e["id"])
    collisions = sum(len(targets) > 1 for targets in mapping.values())
    unmerged = sum(source in staged for source in mapping)
    problems = [f"{n} {what}" for n, what in ((twice, "merged events with two NOAA sources"),
                                              (bad, "NOAA locators that are not a row number"),
                                              (collisions, "NOAA IDs merged into two events"),
                                              (unmerged, "NOAA IDs both merged and staged alone")) if n]
    if problems:
        raise RedirectError(f"{PATH}: {'; '.join(problems)}")
    for source in sorted(mapping, key=id_key):
        out.append({"from": source, "to": mapping[source][0]})
    return out


def document(redirects: list[dict]) -> dict:
    """The `Redirect` envelope: each pair once, in `from` then `to` order. Fails on any validator error,
    naming the counts per error kind only (decision B6)."""
    pairs = sorted({(r["from"], r["to"]) for r in redirects}, key=lambda p: (id_key(p[0]), id_key(p[1])))
    doc = {"schemaVersion": 1, "kind": "Redirect", "records": [{"from": a, "to": b} for a, b in pairs]}
    errors = validate_document(doc)
    if errors:
        kinds = ", ".join(f"{k} {n}" for k, n in sorted(Counter(e["kind"] for e in errors).items()))
        raise RedirectError(f"{PATH} breaks the redirect rules: {kinds}")
    return doc


def publish(raw: Path, out: Path, targets: set[str], events: list[dict]) -> dict:
    """Writes `out/redirects.json` from the replies under `raw`, resolved against `targets`, and the NOAA
    merges of the staged `events`. Returns the counts of `resolve` with `noaa`, the NOAA pairs, and
    `redirects`, the number written. `document` fails the whole map on a chain or a repeated source."""
    records, counts = resolve(read_replies(raw), targets)
    merged = noaa_pairs(events)
    doc = document(records + merged)
    canonical.write(out / PATH, doc)
    return {**counts, "noaa": len(merged), "redirects": len(doc["records"])}


def target_published(target: str, ids: set[str], items: set[str]) -> bool:
    """Whether `target` is a published detail. `ids` holds the IDs of the detail shards and `items` their item
    parts (before `#`). A target with a `#<property>` suffix must be that exact record; an item-level target
    is published when any record of the item is."""
    return target in ids if "#" in target else target in items


def prune(out: Path, ids: set[str]) -> int:
    """Drops from `out/redirects.json` every pair whose target is not a published detail, after the events
    cap chose what to publish (#190). `ids` are the detail IDs of `guard.published_ids`. Returns the number
    of pairs dropped; the file is rewritten only when it is not zero."""
    path = out / PATH
    items = {i.partition("#")[0] for i in ids}
    records = json.loads(path.read_text(encoding="utf-8"))["records"]
    kept = [r for r in records if target_published(r["to"], ids, items)]
    if len(kept) != len(records):
        canonical.write(path, document(kept))
    return len(records) - len(kept)


def report_line(counts: dict) -> str:
    """The redirect counts for the build log: never an ID."""
    return (f"{PATH}: {counts['redirects']:,} redirects from {counts['notes']:,} notes; {counts['collapsed']:,} chains "
            f"collapsed; dropped {counts['cycles']:,} in cycles, {counts['sourceIsRecord']:,} whose source is a record, "
            f"{counts['targetNotRecord']:,} whose target is not staged and {counts['targetNotPublished']:,} whose "
            f"target is not published; {counts['noaa']:,} from NOAA merges")
