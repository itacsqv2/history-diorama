"""The redirect map, `redirects.json` (issue #53, PR 3; design 3.3, 3.5; AC-21; #48 `Redirect`).

The map sends a merged Wikidata ID to the ID that replaced it, so old links keep working. Its source is
`pipeline/fetch/redirect_source.py` (#69): the snapshot's `wbgetentities` replies for the QIDs a previous
snapshot may have published and the new one lacks, stored under `wikidata/redirects/*.json`. A merged QID
comes back under its own key with a `redirects: {from, to}` note. This writer reads those notes. Without
the folder it writes an empty map, so `redirects.json` always exists.

Before writing, the notes are resolved against the records of this build (`resolve`, #69 plan Q3, Q4):

1. A chain collapses: A -> B plus B -> C becomes A -> C. A cycle, a self redirect included, is dropped.
2. A pair is kept only when its target is a record of this build (a staged event, place or person, or a
   Cliopatria entity) and its source is not one. A merge into an item this build lacks, a barred value
   among them (decision B6), is dropped.

The report gives the dropped and collapsed pairs as counts.

Records are `{from, to}` with `wd:` IDs, in `from` order, each pair once. The writer fails, with counts
and never an ID, when a source has two targets or the map breaks a rule the validators check.
"""

import json
from collections import Counter
from pathlib import Path

from pipeline import canonical
from pipeline.events.records import id_key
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
    counts = {"notes": len(mapping), "collapsed": 0, "cycles": 0, "sourceIsRecord": 0, "targetNotRecord": 0}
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


def publish(raw: Path, out: Path, targets: set[str]) -> dict:
    """Writes `out/redirects.json` from the replies under `raw`, resolved against `targets`. Returns the
    counts of `resolve` with `redirects`, the number written."""
    records, counts = resolve(read_replies(raw), targets)
    doc = document(records)
    canonical.write(out / PATH, doc)
    return {**counts, "redirects": len(doc["records"])}


def report_line(counts: dict) -> str:
    """The redirect counts for the build log: never an ID."""
    return (f"{PATH}: {counts['redirects']:,} redirects from {counts['notes']:,} notes; {counts['collapsed']:,} chains "
            f"collapsed; dropped {counts['cycles']:,} in cycles, {counts['sourceIsRecord']:,} whose source is a record, "
            f"{counts['targetNotRecord']:,} whose target is not")
