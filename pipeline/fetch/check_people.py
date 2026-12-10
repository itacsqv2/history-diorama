"""Checks decision B6 on a snapshot archive itself: every person record has a P570 value (issue #49).

Reads the `.tar.zst` member by member, one body line at a time, and fails when:

- a person in `wikidata/events/people-v2-*.jsonl` has no P570 row with a time value;
- a linked human with no death date (`linked-humans-v2`, `died` false) has a person record or an
  entity record (labels, descriptions, sitelinks).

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


def store_member(name: str, store: str) -> bool:
    return re.fullmatch(rf"{re.escape(events.EVENTS_DIR)}/{re.escape(store)}-\d{{4}}\.jsonl", name) is not None


def bodies(fh):
    for line in fh:
        yield json.loads(json.loads(line)["body"])


def check(archive: Path) -> dict:
    """Counts and failures for the archive. `failures` is empty when B6 holds."""
    people: set[str] = set()
    dated: set[str] = set()
    living: set[str] = set()
    entities: set[str] = set()
    with tarfile.open(archive, "r:zst") as tar:
        for member in tar:
            if not member.isreg():
                continue
            name = member.name
            if store_member(name, events.PEOPLE_STORE):
                with tar.extractfile(member) as fh:
                    for body in bodies(fh):
                        for row in sparql.rows(body):
                            q = sparql.qid(row["person"])
                            people.add(q)
                            if row["prop"] == P570 and row.get("time"):
                                dated.add(q)
            elif store_member(name, events.HUMANS_STORE):
                with tar.extractfile(member) as fh:
                    for body in bodies(fh):
                        living |= {sparql.qid(r["value"]) for r in sparql.rows(body) if r.get("died") != "true"}
            elif store_member(name, "entities"):
                with tar.extractfile(member) as fh:
                    for body in bodies(fh):
                        entities |= set(body.get("entities", {}))
    # A human with two P570-less rows in one batch and a dated row in another is still dated.
    living -= dated
    failures = [f"{q}: person record without a P570 value" for q in sparql.sorted_qids(people - dated)]
    failures += [f"{q}: living person with a person record" for q in sparql.sorted_qids(living & people)]
    failures += [f"{q}: living person with an entity record" for q in sparql.sorted_qids(living & entities)]
    return {"people": len(people), "peopleWithP570": len(people & dated), "linkedLivingHumans": len(living),
            "entities": len(entities), "failures": failures}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("archive", type=Path)
    args = ap.parse_args(argv)
    result = check(args.archive)
    print(f"Archive: {args.archive.name}")
    print(f"Person records: {result['people']}; with a P570 value: {result['peopleWithP570']}")
    print(f"Linked humans without a death date: {result['linkedLivingHumans']}; "
          f"with a person or entity record: {sum('living' in f for f in result['failures'])}")
    print(f"Entity records: {result['entities']}")
    for f in result["failures"][:50]:
        print(f"FAIL {f}")
    print("B6 holds: every person record has a P570 value." if not result["failures"]
          else f"B6 broken: {len(result['failures'])} failures.")
    return 1 if result["failures"] else 0


if __name__ == "__main__":
    sys.exit(main())
