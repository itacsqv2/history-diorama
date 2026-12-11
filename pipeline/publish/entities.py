"""Cliopatria entity records for the detail shards (issue #53, PR 2).

**Entity records** (`HistoricalEntity`, design 3.3). Every Cliopatria entity is published (decision 5).
One record per entity ID, as `era.read_rows` makes it (`wd:<QID>`, or `cliopatria:<Name>` for a row
without a QID), built from all of the entity's rows:

- `names`: `en` is Cliopatria's name, `it` the Wikidata Italian label of the QID when one exists, as on
  the polity label points (design 3.10). An entity whose rows carry several names takes the name that
  covers the most years, ties by name.
- `interval`: from the first row's start to the last row's end.
- `type`: `polity`; Cliopatria holds polities only.
- `parentIds` and `memberIds`: for each of the entity's rows, the entities of the rows whose name
  Cliopatria lists in that row's `MemberOf` and `Components` and whose validity overlaps it (a name
  can belong to two entities at different times). A name with no such row is left out and counted, once
  per naming row; an entity never lists itself.
- `sources`: Cliopatria, located by the chosen name, and Wikidata when the record has an Italian label.

Places get no `located-at` relationship to the entities that contain them: the lead left that join to
the place view (#58), which computes it in the app from the polity tiles (2026-12-11).
"""

from dataclasses import dataclass

from pipeline.events.records import id_key
from pipeline.polities import era
from pipeline.polities.era import Row

CLIOPATRIA_SOURCE = era.SOURCE_ID
WIKIDATA_SOURCE = "src:wikidata"
TYPE = "polity"


@dataclass(frozen=True)
class Entities:
    records: list[dict]
    unresolved: int  # MemberOf and Components names, per naming row, that no overlapping row carries


def chosen_name(rows: list[Row]) -> str:
    years: dict[str, int] = {}
    for r in rows:
        years[r.name] = years.get(r.name, 0) + r.t - r.f
    return min(years, key=lambda n: (-years[n], n))


def records(rows: list[Row], italian: dict[str, str]) -> Entities:
    """One `HistoricalEntity` per entity of `rows`, sorted by ID. `italian` maps QIDs to Italian labels."""
    by_entity: dict[str, list[Row]] = {}
    for r in rows:
        by_entity.setdefault(r.entity, []).append(r)
    rows_of_name: dict[str, list[Row]] = {}
    for r in rows:
        rows_of_name.setdefault(r.name, []).append(r)
    unresolved = 0

    def resolve(entity: str, members: list[Row], column: str) -> list[str]:
        """The entities of the rows that carry a name of `column` and overlap the naming row in time."""
        nonlocal unresolved
        ids = set()
        for r in members:
            for name in getattr(r, column):
                found = {o.entity for o in rows_of_name.get(name, ()) if o.f < r.t and r.f < o.t}
                unresolved += not found
                ids |= found
        return sorted(ids - {entity}, key=id_key)

    out = []
    for entity, members in by_entity.items():
        name = chosen_name(members)
        qid = members[0].qid
        names = {"en": name, **({"it": italian[qid]} if qid in italian else {})}
        sources = [{"sourceId": CLIOPATRIA_SOURCE, "locator": name}]
        if "it" in names:
            sources.append({"sourceId": WIKIDATA_SOURCE, "locator": qid})
        out.append({
            "id": entity, "names": names, "interval": {"start": min(r.f for r in members), "end": max(r.t for r in members)},
            "type": TYPE,
            "parentIds": resolve(entity, members, "member_of"),
            "memberIds": resolve(entity, members, "components"),
            "sources": sources,
        })
    return Entities(sorted(out, key=lambda r: id_key(r["id"])), unresolved)
