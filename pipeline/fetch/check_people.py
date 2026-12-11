"""Checks decision B6 on a snapshot archive itself (issue #49).

A P570 counts as a death date only as a date value (not somevalue or novalue) whose rank is not
deprecated (`events.is_death_date`). A human without a P570 that counts may appear in the archive only
as a bare QID, as a link value in item-links (`events.HUMAN_RULE`). Reads the `.tar.zst` member by
member, one body line at a time, and fails when:

- a person record (`people-v*`) has no P570 that counts;
- a linked-humans row carries a rank, time or statement field;
- a link value the refresh may not fetch has a person record or an entity record (labels,
  descriptions, sitelinks). With query shape 4 that is any value of a human-link property that the
  linked-humans rows do not list; with older shapes, a linked human whose P570 does not count;
- a link value whose human check was skipped (the manifest's `skipped` list) has an entity record;
- the manifest says query shape 4 or later and the archive has no linked-humans row. Every human-link
  value then counts as one that may not be fetched; the shape-2 rule never applies to such an archive;
- a stored redirect reply (`wikidata/redirects/*.json`, issue #69) holds a key outside the `props=info`
  allowlist (`redirect_source.INFO_KEYS`), or names a value that may not be fetched. These failures give
  counts only: the replies hold the asked QIDs.

Bodies of every query shape are read, so an older archive can be checked too.

    python -m pipeline.fetch.check_people <archive.tar.zst>
"""

import argparse
import json
import re
import sys
import tarfile
from pathlib import Path

from . import events, redirect_source, sparql

P570 = f"{sparql.ENTITY}P570"
STORE = re.compile(rf"{re.escape(events.EVENTS_DIR)}/(?P<store>[a-z-]+?)(?:-v\d+)?-\d{{4}}\.jsonl")
HUMAN_PROPS = {f"{sparql.ENTITY}{p}" for p in sparql.HUMAN_LINK_PROPERTIES}
# Fields of a P570 statement. A linked-humans row must carry none of them (shape 3 did).
STATEMENT_FIELDS = {"death", "deathRank", "deathTime", "rank", "time"}
QID_BYTES = re.compile(rb"Q[1-9][0-9]*")


def store_of(name: str) -> str | None:
    """`people`, `linked-humans`, `item-links`, `entities`, ... for a store file, else None."""
    m = STORE.fullmatch(name)
    return m["store"] if m else None


def reply_problems(reply) -> int:
    """Keys of one stored `props=info` reply outside the allowlist, counted."""
    if not isinstance(reply, dict):
        return 1
    bad = len(set(reply) - redirect_source.TOP_KEYS)
    entities = reply.get("entities")
    if not isinstance(entities, dict):
        return bad + 1
    for entity in entities.values():
        if not isinstance(entity, dict):
            bad += 1
            continue
        bad += len(set(entity) - redirect_source.INFO_KEYS)
        note = entity.get("redirects")
        if note is not None:
            bad += len(set(note) - redirect_source.NOTE_KEYS) if isinstance(note, dict) else 1
    return bad


def bodies(fh):
    for line in fh:
        yield json.loads(json.loads(line)["body"])


def check(archive: Path) -> dict:
    """Counts and failures for the archive. `failures` is empty when B6 holds."""
    people: set[str] = set()
    dated: set[str] = set()
    allowed: dict[str, bool] = {}  # shape 4: the link values the refresh may fetch -> dead human
    humans: dict[str, bool] = {}  # shapes 2 and 3: linked human -> P570 counts
    with_fields: set[str] = set()
    link_values: set[str] = set()
    links: list[tuple[str, str, str]] = []
    entities: set[str] = set()
    skipped: list[dict] = []
    shape = None  # the manifest's `queryShape`; None for an archive without one
    replies, reply_bad, reply_qids = 0, 0, set()
    with tarfile.open(archive, "r:zst") as tar:
        for member in tar:
            if not member.isreg():
                continue
            store = store_of(member.name)
            if member.name.startswith(f"{redirect_source.FOLDER}/"):
                with tar.extractfile(member) as fh:
                    raw = fh.read()
                replies += 1
                reply_bad += reply_problems(json.loads(raw))
                reply_qids |= {m.group().decode() for m in QID_BYTES.finditer(raw)}
                continue
            if member.name == events.MANIFEST_FILE:
                with tar.extractfile(member) as fh:
                    manifest = json.load(fh)
                skipped, shape = manifest.get("skipped", []), manifest.get("queryShape")
                continue
            if store not in ("people", "linked-humans", "entities", "item-links"):
                continue
            with tar.extractfile(member) as fh:
                for body in bodies(fh):
                    if store == "entities":
                        entities |= set(body.get("entities", {}))
                        continue
                    for row in sparql.rows(body):
                        if store == "people":
                            q = sparql.qid(row["person"])
                            people.add(q)
                            if row["prop"] == P570 and events.is_death_date(row.get("rank"), row.get("time")):
                                dated.add(q)
                        elif store == "item-links":
                            if row["prop"] in HUMAN_PROPS and (v := sparql.qid(row.get("value", ""))):
                                link_values.add(v)
                                links.append((sparql.qid(row["item"]), row["prop"].removeprefix(sparql.ENTITY), v))
                        elif q := sparql.qid(row["value"]):
                            if STATEMENT_FIELDS & set(row):
                                with_fields.add(q)
                            if "deadHuman" in row:
                                allowed[q] = allowed.get(q, False) or row["deadHuman"] == "true"
                            else:
                                dead = (row["died"] == "true" if "died" in row  # shape 2
                                        else events.is_death_date(row.get("deathRank"), row.get("deathTime")))
                                humans[q] = humans.get(q, False) or dead
    unchecked = {(s["qid"], s["property"]) for s in skipped if s["stage"].startswith("linked-humans")}
    unchecked_values = {v for q, p, v in links if (q, p) in unchecked}
    # Values that may not be fetched. Shape 4: every human-link value the linked-humans rows leave out.
    # An archive without a manifest shape is read by its rows: shape 4 rows set `allowed`.
    shape4 = shape is not None and shape >= 4
    barred = (link_values - set(allowed)) if allowed or shape4 else {q for q, dead in humans.items() if not dead}
    failures = []
    if shape4 and not allowed:
        failures.append(f"query shape {shape} archive without linked-humans rows: the allowlist is empty")
    failures += [f"{q}: person record without a P570 that counts" for q in sparql.sorted_qids(people - dated)]
    failures += [f"{q}: linked-humans row with a rank, time or statement field"
                 for q in sparql.sorted_qids(with_fields)]
    failures += [f"{q}: link value that may not be fetched, with a person record"
                 for q in sparql.sorted_qids(barred & people)]
    failures += [f"{q}: link value that may not be fetched, with an entity record"
                 for q in sparql.sorted_qids(barred & entities)]
    failures += [f"{q}: link value whose human check was skipped, with an entity record"
                 for q in sparql.sorted_qids(unchecked_values & entities)]
    if reply_bad:
        failures.append(f"{redirect_source.FOLDER}: {reply_bad} keys outside the props=info allowlist")
    if reply_qids & barred:  # the count only: the replies hold the asked QIDs
        failures.append(f"{redirect_source.FOLDER}: {len(reply_qids & barred)} values that may not be fetched")
    return {"people": len(people), "peopleWithDeathDate": len(people & dated), "linkValues": len(link_values),
            "barredValues": len(barred), "uncheckedValues": len(unchecked_values), "entities": len(entities),
            "redirectReplies": replies,
            "failures": failures}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("archive", type=Path)
    args = ap.parse_args(argv)
    r = check(args.archive)
    print(f"Archive: {args.archive.name}")
    print(f"Person records: {r['people']}; with a P570 that counts: {r['peopleWithDeathDate']}")
    print(f"Human-link values: {r['linkValues']}; not fetchable: {r['barredValues']}")
    print(f"Link values whose human check was skipped: {r['uncheckedValues']}")
    print(f"Entity records: {r['entities']}")
    print(f"Redirect replies: {r['redirectReplies']}")
    for f in r["failures"][:50]:
        print(f"FAIL {f}")
    print("B6 holds: every person record has a P570 that counts, linked-humans rows carry no rank, time or "
          "statement, and no value that may not be fetched has a record."
          if not r["failures"] else f"B6 broken: {len(r['failures'])} failures.")
    return 1 if r["failures"] else 0


if __name__ == "__main__":
    sys.exit(main())
