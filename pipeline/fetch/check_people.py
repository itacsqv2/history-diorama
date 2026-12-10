"""Checks decision B6 on a snapshot archive itself (issue #49).

A P570 counts as a death date only as a date value (not somevalue or novalue) whose rank is not
deprecated (`events.is_death_date`). Reads the `.tar.zst` member by member, one body line at a time,
and fails when:

- a person record (`people-v*`) has no P570 that counts;
- a linked human (`linked-humans-v*`) with no P570 that counts has a person record or an entity
  record (labels, descriptions, sitelinks);
- a link value whose human check was skipped (the manifest's `skipped` list) has an entity record.

Bodies of every query shape are read, so an older archive can be checked too. Shape 2 linked-humans
rows carry only `?died`, which used any P570; this check trusts it, and the person records catch the
rest.

    python -m pipeline.fetch.check_people <archive.tar.zst>
"""

import argparse
import json
import re
import sys
import tarfile
from pathlib import Path

from . import events, sparql

P570 = f"{sparql.ENTITY}P570"
STORE = re.compile(rf"{re.escape(events.EVENTS_DIR)}/(?P<store>[a-z-]+?)(?:-v\d+)?-\d{{4}}\.jsonl")


def store_of(name: str) -> str | None:
    """`people`, `linked-humans`, `item-links`, `entities`, ... for a store file, else None."""
    m = STORE.fullmatch(name)
    return m["store"] if m else None


def bodies(fh):
    for line in fh:
        yield json.loads(json.loads(line)["body"])


def human_dead(row: dict) -> bool:
    if "died" in row:  # query shape 2
        return row["died"] == "true"
    return events.is_death_date(row.get("deathRank"), row.get("deathTime"))


def check(archive: Path) -> dict:
    """Counts and failures for the archive. `failures` is empty when B6 holds."""
    people: set[str] = set()
    dated: set[str] = set()
    humans: dict[str, bool] = {}
    entities: set[str] = set()
    skipped: list[dict] = []
    with tarfile.open(archive, "r:zst") as tar:
        for member in tar:
            if not member.isreg():
                continue
            store = store_of(member.name)
            if member.name == events.MANIFEST_FILE:
                with tar.extractfile(member) as fh:
                    skipped = json.load(fh).get("skipped", [])
            elif store in ("people", "linked-humans", "entities"):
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
                            elif q := sparql.qid(row["value"]):
                                humans[q] = humans.get(q, False) or human_dead(row)
    unchecked = {(s["qid"], s["property"]) for s in skipped if s["stage"].startswith("linked-humans")}
    unchecked_values: set[str] = set()
    if unchecked:  # a second pass, over the link rows, only when a human check was skipped
        with tarfile.open(archive, "r:zst") as tar:
            for member in tar:
                if member.isreg() and store_of(member.name) == "item-links":
                    with tar.extractfile(member) as fh:
                        for body in bodies(fh):
                            for row in sparql.rows(body):
                                pair = (sparql.qid(row["item"]), row["prop"].removeprefix(sparql.ENTITY))
                                if pair in unchecked and (v := sparql.qid(row.get("value", ""))):
                                    unchecked_values.add(v)
    living = {q for q, dead in humans.items() if not dead}
    failures = [f"{q}: person record without a P570 that counts" for q in sparql.sorted_qids(people - dated)]
    failures += [f"{q}: linked human without a P570 that counts, with a person record"
                 for q in sparql.sorted_qids(living & people)]
    failures += [f"{q}: linked human without a P570 that counts, with an entity record"
                 for q in sparql.sorted_qids(living & entities)]
    failures += [f"{q}: link value whose human check was skipped, with an entity record"
                 for q in sparql.sorted_qids(unchecked_values & entities)]
    return {"people": len(people), "peopleWithDeathDate": len(people & dated), "linkedHumans": len(humans),
            "linkedLivingHumans": len(living), "uncheckedValues": len(unchecked_values), "entities": len(entities),
            "failures": failures}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("archive", type=Path)
    args = ap.parse_args(argv)
    r = check(args.archive)
    print(f"Archive: {args.archive.name}")
    print(f"Person records: {r['people']}; with a P570 that counts: {r['peopleWithDeathDate']}")
    print(f"Linked humans: {r['linkedHumans']}; without a P570 that counts: {r['linkedLivingHumans']}")
    print(f"Link values whose human check was skipped: {r['uncheckedValues']}")
    print(f"Entity records: {r['entities']}")
    for f in r["failures"][:50]:
        print(f"FAIL {f}")
    print("B6 holds: every person record has a P570 that counts, and no one else has a record."
          if not r["failures"] else f"B6 broken: {len(r['failures'])} failures.")
    return 1 if r["failures"] else 0


if __name__ == "__main__":
    sys.exit(main())
