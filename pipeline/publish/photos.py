"""Photos in the detail panel (issue #130): which events and places get one, and the files that ship.

**Input.** `commons/photos.json` of the snapshot (`pipeline.fetch.commons`): the pool of free, credited images of each
item, up to four, each as a 960 px and a 320 px WebP. A lock with no `src:commons` has no pool, and nothing here runs. The build makes no request.

**Who is eligible** (owner's decision on #130; entities added in #279, persons in #291). A place with at least one event to publish, an
entity (polity or culture, every one is published), and an event with an item of its own: its ID is a bare `wd:Q…`. A `#P571`, `#P580` or `#P585` record is a point in time of a place or an
entity, and its picture shows that item, not the event; a NOAA record has no item. Neither gets a photo.

**Which ones** (`choose`). Each kind is ranked by the stage's selection score (`events.relevance`; a place takes the best score of its events, ties by
ID). The kinds share the budget in proportion to their number of eligible records, by taking the next one from the
kind furthest below its share, and a kind that runs out gives its share to the other. An item whose files (all its
images, both sizes) do not fit what is left of `budget.PHOTO_BUDGET` (1.5 GB) is skipped for a smaller one behind it. The choice is made on the events
that survive the cap's first cut (`kept`), before the search for K, so the detail shards the search measures
already hold the `photo` fields; a chosen subject that the cap then drops loses its photo, and its thumbnail is not
copied (`write`).

**What ships.** On the event, place, entity or person detail record: `photo`, the hero, as before (its `file` is the 320 px
`media/<QID>.webp`, so the app of #130 keeps working) plus `large`, the 960 px file and its size; and, only when the
item has two or more images, `photos`, the list of all of them (2 to 4, the hero first, each in the shape of `photo`).
Each image has its own author, licence, licence URL, Commons page and title. The files are `media/<stem>.webp` and
`media/<stem>.960.webp` (`pipeline.events.photos.file_name`).
"""

import json
from pathlib import Path

from pipeline.events import photos as rules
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


def image_of(qid: str, index: int, image: dict) -> dict:
    """The `photo` object of one image of a pool entry: the hero is index 0."""
    out = {"file": f"{FOLDER}/{rules.file_name(qid, index, False)}", "width": image["width"], "height": image["height"],
           "author": rules.credit(image["author"]),  # a snapshot keeps the text it was fetched with
           "license": image["license"], "licenseName": image["licenseName"],
           "licenseUrl": image["licenseUrl"], "page": image["page"], "title": image["title"]}
    if "large" in image:
        out["large"] = {"file": f"{FOLDER}/{rules.file_name(qid, index, True)}", "width": image["large"]["width"],
                        "height": image["large"]["height"]}
    if "role" in image:
        out["role"] = image["role"]
    if image.get("restrictions"):
        out["restrictions"] = list(image["restrictions"])
    return out


def images_of(entry: dict) -> list[dict]:
    """The images of a pool entry, hero first."""
    return [entry, *entry.get("more", ())]


def credited(pool: dict[str, dict]) -> tuple[dict[str, dict], list[dict]]:
    """The pool without the images the build may not credit (`rules.uncredited`), and the list of those, for the report.

    As at the fetch, the next image of the item takes the place of a hero left out, with its own role, and an item with no
    other image has no photo."""
    out, left = {}, []
    for qid, entry in pool.items():
        images = images_of(entry)
        good = [m for m in images if not rules.uncredited(m["author"], m["license"])]
        left += [{"qid": qid, "title": m["title"], "license": m["license"], "hero": m is entry} for m in images if m not in good]
        if len(good) == len(images):
            out[qid] = entry
        elif good:
            item = {k: entry[k] for k in ("qid", "sitelinks", "dir") if k in entry}
            out[qid] = {**{k: v for k, v in good[0].items() if k != "more"}, **item, **({"more": good[1:]} if good[1:] else {})}
    return out, left


def photo_of(entry: dict) -> dict:
    """The `photo` object of the detail record, from a pool entry: its hero."""
    return image_of(entry["qid"], 0, entry)


def eligible(kept: list[dict], places: list[dict], score: dict[str, float], entities: list[dict] = (),
             people: list[dict] = ()) -> dict[str, list[tuple[float, str]]]:
    """`{"event": [(score, id)], "place": [...], "entity": [...], "person": [...]}` of the records that may have a photo.

    A person takes the best score of the kept events that list them in `personIds` (a person no kept event lists is not
    published, so has no photo)."""
    score = {e["id"]: score[e["id"]] for e in kept}
    places_out = []
    for p in places:
        scores = [score[i] for i in p["eventIds"] if i in score]
        if scores:
            places_out.append((max(scores), p["id"]))
    cited: dict[str, float] = {}
    by_person: dict[str, float] = {}
    for e in kept:
        for i in e.get("entityIds", ()):
            cited[i] = max(cited.get(i, 0.0), score[e["id"]])
        for i in e.get("personIds", ()):
            by_person[i] = max(by_person.get(i, 0.0), score[e["id"]])
    return {"event": [(score[i], i) for i in score if own_item(i)], "place": places_out,
            "entity": [(cited.get(ent["id"], 0.0), ent["id"]) for ent in entities],
            "person": [(by_person[p["id"]], p["id"]) for p in people if p["id"] in by_person]}


def choose(pool: dict[str, dict], kept: list[dict], places: list[dict], score: dict[str, float], limit: int = budget.PHOTO_BUDGET,
           entities: list[dict] = (), people: list[dict] = ()) -> dict:
    """`{record ID: pool entry}` of the records that get a photo, and the report.

    Returns `{"chosen": {...}, "report": {...}}`."""
    by_kind = eligible(kept, places, score, entities, people)
    totals = {k: len(v) for k, v in by_kind.items()}
    pool, left = credited(pool)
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
        # The best of this kind that still fits; an item with more files than what is left is passed over.
        fitting = next((x for x in queues[kind] if commons.entry_bytes(pool[x[1].removeprefix("wd:")]) <= limit - spent), None)
        if fitting is None:
            queues[kind] = []
            continue
        queues[kind].remove(fitting)
        entry = {**pool[fitting[1].removeprefix("wd:")], "kind": kind}
        chosen[fitting[1]] = entry
        taken[kind] += 1
        spent += commons.entry_bytes(entry)
    return {"chosen": chosen, "report": {
        "pool": len(pool), "eligible": totals, "withPhoto": {k: sum(x[1].removeprefix("wd:") in pool for x in v)
                                                              for k, v in by_kind.items()},
        "chosen": dict(taken), "bytes": spent, "budget": limit, "uncredited": left}}


def write(out: Path, chosen: dict[str, dict], published: set[str]) -> dict:
    """Copies the files of the published subjects to `out/media/`. Returns `{"files", "bytes", "byKind"}`
    (`byKind` counts subjects; `files` and `bytes` count every image in both sizes)."""
    files = bytes_ = 0
    kinds = {"event": 0, "place": 0, "entity": 0, "person": 0}
    for record_id, entry in sorted(chosen.items(), key=lambda kv: id_key(kv[0])):
        if record_id not in published:
            continue
        for index, image in enumerate(images_of(entry)):
            wanted = [(image["thumb"], image["bytes"], rules.file_name(entry["qid"], index, False))]
            if "large" in image:
                wanted.append((image["large"]["file"], image["large"]["bytes"], rules.file_name(entry["qid"], index, True)))
            for source, size, name in wanted:
                data = (Path(entry["dir"]) / source).read_bytes()
                if len(data) != size:
                    raise PhotoError(f"{source} of {entry['qid']} is {len(data):,} B, not the {size:,} B the snapshot lists")
                target = out / FOLDER / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
                files += 1
                bytes_ += len(data)
        kinds[entry["kind"]] += 1
    return {"files": files, "bytes": bytes_, "byKind": kinds}


def attach(chosen: dict[str, dict]) -> dict[str, dict]:
    """`{record ID: fields}` for `shards.Details`: `photo`, and `photos` when the item has two or more images."""
    out = {}
    for i, e in chosen.items():
        images = images_of(e)
        fields = {"photo": photo_of(e)}
        if len(images) > 1:
            fields["photos"] = [image_of(e["qid"], n, img) for n, img in enumerate(images)]
        out[i] = fields
    return out


def report_line(rep: dict) -> str:
    c, w, e = rep["chosen"], rep["written"], rep["eligible"]
    left = "".join(f"\nphotos: left out {i['title']} of {i['qid']}{', its first image' if i['hero'] else ''}: {i['license']} requires "
                   "the author, and the stored text names none" for i in rep["uncredited"])
    return (f"photos: {sum(w['byKind'].values())} of {rep['pool']} items in the pool published ({w['byKind']['place']} places, "
            f"{w['byKind']['event']} events, {w['byKind']['entity']} entities, {w['byKind']['person']} persons), {w['files']} files, "
            f"{w['bytes']:,} of {rep['budget']:,} B; eligible {e['place']:,} places, {e['event']:,} events, {e['entity']:,} "
            f"entities and {e['person']:,} persons, chosen {c['place']}, {c['event']}, {c['entity']} and {c['person']} before the cap{left}")
