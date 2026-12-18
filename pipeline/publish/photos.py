"""Photos in the detail panel (issue #130): which events and places get one, and the files that ship.

**Input.** `commons/photos.json` of the snapshot (`pipeline.fetch.commons`): the pool of free, credited photos with
their thumbnails. A lock with no `src:commons` has no pool, and nothing here runs. The build makes no request.

**Who is eligible** (owner's decision on #130). A place with at least one event to publish, and an event with an item
of its own: its ID is a bare `wd:Q…`. A `#P571`, `#P580` or `#P585` record is a point in time of a place or an
entity, and its picture shows that item, not the event; a NOAA record has no item. Neither gets a photo.

**Which ones** (`choose`). Each kind is ranked by relevance (a place takes the best score of its events, ties by
ID). The kinds share the budget in proportion to their number of eligible records, by taking the next one from the
kind furthest below its share, and a kind that runs out gives its share to the other. A photo whose thumbnail does
not fit what is left of `budget.PHOTO_BUDGET` is skipped for a smaller one behind it. The choice is made on the events
that survive the cap's first cut (`kept`), before the search for K, so the detail shards the search measures
already hold the `photo` fields; a chosen subject that the cap then drops loses its photo, and its thumbnail is not
copied (`write`).

**What ships.** `photo` on the event or place detail record (schema `photo`) and `media/<QID>.webp`.
"""

import json
from pathlib import Path

from pipeline.events.photos import has_email
from pipeline.events.records import id_key
from pipeline.fetch import commons

from . import budget

FOLDER = "media"


class PhotoError(Exception):
    pass


def read_pool(raw: Path | None) -> dict[str, dict]:
    """`{QID: pool entry}` of the snapshot, or `{}` when it has no photos."""
    if raw is None or not (raw / commons.PHOTOS_FILE).is_file():
        return {}
    text = (raw / commons.PHOTOS_FILE).read_text(encoding="utf-8")
    if has_email(text):
        raise PhotoError(f"{commons.PHOTOS_FILE} holds an e-mail address; a snapshot must not carry one (#210)")
    doc = json.loads(text)
    return {p["qid"]: {**p, "dir": str(raw)} for p in doc["photos"]}


def own_item(record_id: str) -> bool:
    """An event whose ID is a bare QID: the item is the event itself."""
    return record_id.startswith("wd:Q") and "#" not in record_id


def photo_of(entry: dict) -> dict:
    """The `photo` object of the detail record, from a pool entry."""
    return {"file": f"{FOLDER}/{entry['qid']}.webp", "width": entry["width"], "height": entry["height"],
            "author": entry["author"], "license": entry["license"], "licenseName": entry["licenseName"],
            "licenseUrl": entry["licenseUrl"], "page": entry["page"], "title": entry["title"]}


def eligible(kept: list[dict], places: list[dict]) -> dict[str, list[tuple[float, str]]]:
    """`{"event": [(score, id)], "place": [(score, id)]}` of the records that may have a photo."""
    score = {e["id"]: e["relevance"]["score"] for e in kept}
    places_out = []
    for p in places:
        scores = [score[i] for i in p["eventIds"] if i in score]
        if scores:
            places_out.append((max(scores), p["id"]))
    return {"event": [(score[i], i) for i in score if own_item(i)], "place": places_out}


def choose(pool: dict[str, dict], kept: list[dict], places: list[dict], limit: int = budget.PHOTO_BUDGET) -> dict:
    """`{record ID: pool entry}` of the records that get a photo, and the report.

    Returns `{"chosen": {...}, "report": {...}}`."""
    by_kind = eligible(kept, places)
    totals = {k: len(v) for k, v in by_kind.items()}
    queues = {k: sorted((x for x in v if x[1].removeprefix("wd:") in pool), key=lambda x: (-x[0], id_key(x[1])))
              for k, v in by_kind.items()}
    share = {k: totals[k] / max(1, sum(totals.values())) for k in totals}
    chosen: dict[str, dict] = {}
    taken = {k: 0 for k in totals}
    spent = 0
    while True:
        live = [k for k in queues if queues[k] and share[k] > 0]
        if not live:
            break
        kind = min(live, key=lambda k: (taken[k] / share[k], k))
        # The best of this kind that still fits; a thumbnail too big for what is left is passed over.
        fitting = next((x for x in queues[kind] if pool[x[1].removeprefix("wd:")]["bytes"] <= limit - spent), None)
        if fitting is None:
            queues[kind] = []
            continue
        queues[kind].remove(fitting)
        entry = {**pool[fitting[1].removeprefix("wd:")], "kind": kind}
        chosen[fitting[1]] = entry
        taken[kind] += 1
        spent += entry["bytes"]
    return {"chosen": chosen, "report": {
        "pool": len(pool), "eligible": totals, "withPhoto": {k: sum(x[1].removeprefix("wd:") in pool for x in v)
                                                              for k, v in by_kind.items()},
        "chosen": dict(taken), "bytes": spent, "budget": limit}}


def write(out: Path, chosen: dict[str, dict], published: set[str]) -> dict:
    """Copies the thumbnails of the published subjects to `out/media/`. Returns `{"files", "bytes", "byKind"}`."""
    files = bytes_ = 0
    kinds = {"event": 0, "place": 0}
    for record_id, entry in sorted(chosen.items(), key=lambda kv: id_key(kv[0])):
        if record_id not in published:
            continue
        data = (Path(entry["dir"]) / entry["thumb"]).read_bytes()
        if len(data) != entry["bytes"]:
            raise PhotoError(f"the thumbnail of {entry['qid']} is {len(data):,} B, not the {entry['bytes']:,} B the snapshot lists")
        target = out / FOLDER / f"{entry['qid']}.webp"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        files += 1
        bytes_ += len(data)
        kinds[entry["kind"]] += 1
    return {"files": files, "bytes": bytes_, "byKind": kinds}


def attach(chosen: dict[str, dict]) -> dict[str, dict]:
    """`{record ID: photo object}` for `shards.Details`."""
    return {i: photo_of(e) for i, e in chosen.items()}


def report_line(rep: dict) -> str:
    c = rep["chosen"]
    return (f"photos: {rep['written']['files']} of {rep['pool']} in the pool published, {rep['written']['byKind']['place']} places and "
            f"{rep['written']['byKind']['event']} events, {rep['written']['bytes']:,} of {rep['budget']:,} B; "
            f"eligible {rep['eligible']['place']:,} places and {rep['eligible']['event']:,} events, chosen {c['place']} and {c['event']} "
            f"before the cap")
