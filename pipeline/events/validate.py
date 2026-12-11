"""Stage 7 of the event build: validate every record (issue #50, plan section 1; AC-21, AC-25).

Places, people and relationships are checked by `pipeline.schema.validate_document`, the published
schemas. Events are checked against the `HistoricalEvent` schema with `region`, `relevance` and
`minZoom` removed from `required`, because #51 fills them; every other rule is the published one, and
the code checks (`check_records`: forbidden characters, finite numbers, interval order, coordinate
range, https URLs) run unchanged. No new kind enters `packages/schema`.

AC-21: no two records share an ID across events, places, people and the Cliopatria entity IDs.
"""

from pipeline.schema import find_duplicate_ids, validate_document

EVENT_KIND = "HistoricalEvent"
FILLED_LATER = ("region", "relevance", "minZoom")  # #51
MAX_LISTED = 20


class StageValidationError(Exception):
    pass


def validate_envelope(doc: dict) -> list[dict]:
    """`validate_document`, except that events may lack the fields #51 fills."""
    return validate_document(doc, FILLED_LATER if doc.get("kind") == EVENT_KIND else ())


def duplicate_ids(groups: dict[str, list[str]]) -> list[str]:
    """AC-21: every ID that two records share, across the named groups (`{group: [IDs]}`), as text."""
    flat = [(name, i) for name, ids in groups.items() for i in ids]
    return [f"{d['id']} is both {flat[d['first']][0]} and {flat[d['second']][0]}"
            for d in find_duplicate_ids({"id": i} for _, i in flat)]


def check(envelopes: dict[str, dict], entity_ids: list[str]) -> None:
    """Raises `StageValidationError` naming the first problems when any envelope or ID fails."""
    problems = [f"{name}: {e['kind']} at {e['path']}: {e['message']}"
                for name, doc in envelopes.items() for e in validate_envelope(doc)]
    groups = {name: [r["id"] for r in doc["records"] if "id" in r] for name, doc in envelopes.items()}
    problems += duplicate_ids({**groups, "cliopatria entities": entity_ids})
    if problems:
        listed = "; ".join(problems[:MAX_LISTED])
        more = f" (and {len(problems) - MAX_LISTED} more)" if len(problems) > MAX_LISTED else ""
        raise StageValidationError(f"the event stage is invalid: {listed}{more}")
