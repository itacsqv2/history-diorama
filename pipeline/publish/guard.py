"""Checks the publish step runs on the temporary output before it replaces the old one (issue #53).

- **Label cut** (design 3.10, #50's amendment 2). Every `title`, `description` and `names` map holds
  `it`, `en` and `mul` when present plus at most one chain language (`fr` … `ar`), or else exactly one
  earliest-edition label. The event stage makes the cut; this re-checks it on what is published.
- **Event files** (design 3.5, "What the schemas cannot check"). Each file under `events/` passes the
  schema validator; index keys match paths, are unique and are never `index`, `density`, `density-regions` or `region-links`; each entry's
  `era` is an era of `polities/index.json`; chunks of one kind do not overlap; every listed chunk exists
  with `count` records and no chunk file is unlisted; histogram buckets are contiguous; the region density lists the ten regions in order, in ascending cells of
  the histogram, and counts the same events as the histogram, cell by cell, and is at most 300,000 B; the pins and links file equals what the
  published chunks give.
- **Detail shards** (design 3.5). All 256 shards exist and pass the validator; each detail sits in its
  `shard_key` shard; `relatedEvents` never repeats an ID and cites only listed chunks. An entity's
  `spatialEvents` (#125) also cite only listed chunks, never repeat an ID or one of `relatedEvents`, are in
  ID order, name only events a chunk holds, and give each sorted, disjoint `years` inside its event's interval.
- **Photos** (#130, #279, #291). Every `photo` is on a place, an entity, a person or an event with an item of its own, names a licence
  `photos.spdx_allowed` accepts, a Commons file page and a creativecommons.org licence page, and a `media/<stem>.webp` (and its `.960.webp` when the photo has a `large`)
  that exists and is a WebP; no file in `media/` is left without a record. Counts only. The size is `budget.check`'s.
- **Redirect map** (#190). Every redirect target is a published detail.
- **Places archive** (decision B4). `places.pmtiles` exists, has tiles at zoom 11 only and one layer,
  `places`, of points whose properties pass the tile validator, and holds every published place.
- **Search index** (#150). The 28 bucket files exist, no other file sits in `search/`, each passes the
  validator and the bucket limit, records are in `id_key` order, each entry sits in exactly the buckets its
  names give (`search.entry_buckets`) and is the same in each, and the index IDs equal the detail IDs.
- **B6 allowlist.** Every person record, every person search entry and every `personIds` entry is in the
  stage's `people.json`, and every relationship `toId` is a published record or an allowed person.
- **B6 byte scan.** No file holds a barred QID (a human-link value without a linked-humans row) as text.
  The scan is recursive. For a `.pmtiles` archive it reads the metadata and every tile decompressed, and
  it fails on a compression other than none or gzip, which it could not read. Messages give counts and
  file names, never a QID.
"""

import gzip
import json
from pathlib import Path

import mapbox_vector_tile
from pmtiles.reader import MmapSource, Reader, all_tiles
from pmtiles.tile import Compression

from pipeline.events import labels
from pipeline.events import photos as photo_rules
from pipeline.events.records import id_key
from pipeline.events.stage import QID_TEXT
from pipeline.schema import interval_end, shard_key, validate_document, validate_place_tile_properties

from . import photos as published_photos, places, redirects, search, shards
from .chunks import DENSITY_PATH, INDEX_PATH, REGION_DENSITY_PATH, REGION_LINKS_PATH
from .histogram import REGIONS
from .region_links import region_links

LABEL_FIELDS = ("title", "description", "names")
REGION_DENSITY_MAX_BYTES = 300_000  # the owner's cap on `events/density-regions.json`, measured on the full build (#272)
RESERVED_KEYS = {"index", "density", "density-regions", "region-links"}


class GuardError(Exception):
    pass


# --- Label cut ------------------------------------------------------------------------------------


def label_problem(texts: dict) -> str | None:
    """Why a label map breaks the cut, or None."""
    extra = [k for k in texts if k not in labels.PRIMARY]
    if len(extra) > 1:
        return f"{len(extra)} labels outside it, en and mul ({', '.join(sorted(extra))})"
    if extra and extra[0] not in labels.CHAIN and len(texts) > 1:
        return f"an earliest-edition label ({extra[0]}) next to it, en, mul or a chain label"
    return None


def check_labels(records: list[dict], where: str) -> None:
    """Fails when a record breaks the label cut. The message gives the count, the field and the first problem,
    never an ID: the records may hold people (decision B6)."""
    problems = [(name, problem) for r in records for name in LABEL_FIELDS
                if isinstance(r.get(name), dict) and (problem := label_problem(r[name]))]
    if problems:
        name, problem = problems[0]
        raise GuardError(f"{where}: {len(problems)} label maps break the label cut, the first a {name}: {problem}")


# --- Event files ----------------------------------------------------------------------------------


def read_json(folder: Path, path: str):
    return json.loads((folder / path).read_text(encoding="utf-8"))


def overlapping(intervals: list[tuple[float, float]]) -> bool:
    ordered = sorted(intervals)
    return any(b[0] < a[1] for a, b in zip(ordered, ordered[1:]))


def check_events(folder: Path) -> None:
    """The checks the schemas cannot make, on `events/` under `folder`."""
    names = sorted(p.relative_to(folder).as_posix() for p in (folder / "events").glob("*.json"))
    for name in names:
        errors = validate_document(read_json(folder, name))
        if errors:
            raise GuardError(f"{name} is invalid: {errors[:3]}")
    eras = {(e["start"], e["end"]) for e in read_json(folder, "polities/index.json")["eras"]}
    index = read_json(folder, INDEX_PATH)["records"]
    keys = [r["key"] for r in index]
    paths = [r["path"] for r in index]
    if len(set(keys)) != len(keys) or len(set(paths)) != len(paths):
        raise GuardError(f"{INDEX_PATH} repeats a key or a path")
    for r in index:
        if r["path"] != f"events/{r['key']}.json":
            raise GuardError(f"{INDEX_PATH}: key {r['key']} does not match path {r['path']}")
        if r["key"] in RESERVED_KEYS:
            raise GuardError(f"{INDEX_PATH}: key {r['key']} is reserved")
        if (r["era"]["start"], r["era"]["end"]) not in eras:
            raise GuardError(f"{INDEX_PATH}: {r['key']} names era {r['era']}, which polities/index.json lacks")
        if not (folder / r["path"]).is_file():
            raise GuardError(f"{INDEX_PATH}: {r['path']} is missing")
        if len(read_json(folder, r["path"])["records"]) != r["count"]:
            raise GuardError(f"{r['path']} does not hold the {r['count']} records the index says")
        check_labels(read_json(folder, r["path"])["records"], r["path"])
    for long in (False, True):
        if overlapping([(r["interval"]["start"], r["interval"]["end"]) for r in index if r["long"] is long]):
            raise GuardError(f"{INDEX_PATH}: two {'long-items' if long else 'regular'} chunks overlap")
    unlisted = set(names) - set(paths) - {INDEX_PATH, DENSITY_PATH, REGION_DENSITY_PATH, REGION_LINKS_PATH}
    if unlisted:
        raise GuardError(f"events/ holds {len(unlisted)} chunk files the index does not list: {sorted(unlisted)[:3]}")
    buckets = read_json(folder, DENSITY_PATH)["records"]
    if any(b["start"] != a["start"] + a["years"] for a, b in zip(buckets, buckets[1:])):
        raise GuardError(f"{DENSITY_PATH}: the buckets are not contiguous")
    check_region_density(folder, buckets)
    check_region_links(folder, index)


def check_region_links(folder: Path, index: list[dict]) -> None:
    """The pins and links file is what the published chunks give (#272): recomputed from them and compared. Counts only."""
    events = {}
    for r in index:
        for e in read_json(folder, r["path"])["records"]:
            events[e["id"]] = e
    expected = region_links(list(events.values()))
    if read_json(folder, REGION_LINKS_PATH) != expected:
        raise GuardError(f"{REGION_LINKS_PATH} is not what the {len(events)} published events give")


def check_region_density(folder: Path, buckets: list[dict]) -> None:
    """The region density is the histogram split by region: same cells, same events (#272). Counts only."""
    size = (folder / REGION_DENSITY_PATH).stat().st_size
    if size > REGION_DENSITY_MAX_BYTES:
        raise GuardError(f"{REGION_DENSITY_PATH} is {size:,} B, over its {REGION_DENSITY_MAX_BYTES:,} B cap")
    records = read_json(folder, REGION_DENSITY_PATH)["records"]
    if [r["region"] for r in records] != list(REGIONS):
        raise GuardError(f"{REGION_DENSITY_PATH}: the records are not the ten regions in order")
    cells = {b["start"]: b for b in buckets}
    sums: dict[int, int] = {}
    for r in records:
        starts = [c[0] for c in r["buckets"]]
        if starts != sorted(set(starts)):
            raise GuardError(f"{REGION_DENSITY_PATH}: a region's cells are not in ascending order")
        for start, years, certain, estimate in r["buckets"]:
            if start not in cells or cells[start]["years"] != years:
                raise GuardError(f"{REGION_DENSITY_PATH}: a cell is not a cell of {DENSITY_PATH}")
            if certain + estimate == 0:
                raise GuardError(f"{REGION_DENSITY_PATH}: an empty cell is listed")
            sums[start] = sums.get(start, 0) + certain + estimate
    wrong = [s for s, b in cells.items() if sums.get(s, 0) != sum(b["counts"])]
    if wrong:
        raise GuardError(f"{REGION_DENSITY_PATH}: {len(wrong)} cells count other events than {DENSITY_PATH}")


def check_details(folder: Path) -> None:
    """The detail-shard checks the schemas cannot make (design 3.5): all 256 shards exist and no other file;
    each passes the validator and the label cut; each detail sits in the shard `shard_key(id)` names; a
    detail's `relatedEvents` never repeats an ID and cites only chunk keys of `events/index.json`; and an
    entity's `spatialEvents` pass `spatial_problem` (#125)."""
    expected = {shards.path_of(k) for k in shards.SHARD_KEYS}
    found = {p.relative_to(folder).as_posix() for p in (folder / shards.FOLDER).glob("*") if p.is_file()}
    if found != expected:
        raise GuardError(f"{shards.FOLDER}/ lacks {len(expected - found)} of the 256 shards and holds "
                         f"{len(found - expected)} other files: {sorted((expected - found) | (found - expected))[:3]}")
    keys = {r["key"] for r in read_json(folder, INDEX_PATH)["records"]}
    intervals: dict[str, dict] = {}  # read once, at the first spatialEvents
    for key in shards.SHARD_KEYS:  # counts and file names only, never an ID (decision B6)
        name = shards.path_of(key)
        doc = read_json(folder, name)
        errors = validate_document(doc)
        if errors:
            raise GuardError(f"{name} is invalid: {len(errors)} errors, the first {errors[0]['kind']} at {errors[0]['path']}")
        misplaced = sum(shard_key(d["id"]) != key for d in doc["records"])
        if misplaced:
            raise GuardError(f"{name} holds {misplaced} details that belong in another shard")
        repeated = sum(len({r["id"] for r in d["relatedEvents"]}) != len(d["relatedEvents"]) for d in doc["records"])
        if repeated:
            raise GuardError(f"{name}: the relatedEvents of {repeated} details repeat an ID")
        unlisted = sum(any(c not in keys for r in d["relatedEvents"] for c in r["chunks"]) for d in doc["records"])
        if unlisted:
            raise GuardError(f"{name}: {unlisted} details cite a chunk that {INDEX_PATH} does not list")
        check_labels([d["record"] for d in doc["records"]], name)
        spatial = [d for d in doc["records"] if "spatialEvents" in d]
        if spatial:
            intervals = intervals or event_intervals(folder)
            problem = next((p for d in spatial if (p := spatial_problem(d, keys, intervals))), None)
            if problem:
                raise GuardError(f"{name}: spatialEvents {problem}")


def published_ids(folder: Path) -> set[str]:
    """The ID of every detail in the 256 shards: what the app's loader can open (#190)."""
    return {d["id"] for key in shards.SHARD_KEYS for d in read_json(folder, shards.path_of(key))["records"]}


def check_redirects(folder: Path) -> None:
    """Every redirect target is a published detail (#190): an old link never maps to a record the data lacks.
    Counts only (decision B6)."""
    ids = published_ids(folder)
    items = {i.partition("#")[0] for i in ids}
    pairs = read_json(folder, redirects.PATH)["records"]
    missing = sum(not redirects.target_published(r["to"], ids, items) for r in pairs)
    if missing:
        raise GuardError(f"{redirects.PATH}: {missing} of {len(pairs)} redirects point at a record that is not published")


def webp_ok(path: Path) -> bool:
    if not path.is_file():
        return False
    head = path.read_bytes()[:12]
    return head[:4] == b"RIFF" and head[8:12] == b"WEBP"


def check_photos(folder: Path) -> int:
    """The photo checks (module docstring, #130, #279). Returns the number of images (each counted once, in both sizes)."""
    media = (folder / published_photos.FOLDER)
    files = {p.name for p in media.glob("*") if p.is_file()} if media.is_dir() else set()
    used: set[str] = set()
    images = 0
    bad = {"subject": 0, "licence": 0, "link": 0, "file": 0, "list": 0, "role": 0}
    for key in shards.SHARD_KEYS:
        for d in read_json(folder, shards.path_of(key))["records"]:
            record = d["record"]
            photo = record.get("photo") if d["kind"] in ("event", "place", "entity", "person") else None
            if photo is None:
                continue
            qid = d["id"].removeprefix("wd:")
            bad["subject"] += not (d["kind"] in ("place", "entity", "person") or published_photos.own_item(d["id"]))
            listed = record.get("photos")
            if listed is not None:
                bad["list"] += not (2 <= len(listed) <= photo_rules.MAX_IMAGES and listed[0] == photo)
            for index, image in enumerate(listed if listed is not None else [photo]):
                images += 1
                # A person's image is a P18 (a coat of arms or a map says nothing about a person) and never names personality rights (#291).
                bad["role"] += d["kind"] == "person" and (image.get("role") != "p18" or "personality" in image.get("restrictions", ()))
                facts = photo_rules.licence_facts(image["license"])
                bad["licence"] += facts is None or (image["licenseName"], image["licenseUrl"]) != facts
                bad["link"] += not (image["page"].startswith("https://commons.wikimedia.org/wiki/File:")
                                    and image["licenseUrl"].startswith("https://creativecommons.org/"))
                wanted = [(image["file"], photo_rules.file_name(qid, index, False))]
                if "large" in image:
                    wanted.append((image["large"]["file"], photo_rules.file_name(qid, index, True)))
                for file, name in wanted:
                    ok = file == f"{published_photos.FOLDER}/{name}" and webp_ok(folder / file)
                    if ok:
                        used.add(name)
                    bad["file"] += not ok
    orphans = len(files - used)
    if any(bad.values()) or orphans:
        raise GuardError(f"photos: {bad['subject']} on a record that may not have one, {bad['licence']} with a licence "
                         f"that is not allowed, {bad['link']} with a bad Commons or licence link, {bad['file']} without "
                         f"a WebP file or with a name that breaks the naming rule, {bad['list']} with a bad `photos` list, {bad['role']} person images that are not a P18 or name personality rights, "
                         f"{orphans} files in {published_photos.FOLDER}/ that no record uses")
    return images


def event_intervals(folder: Path) -> dict[str, dict]:
    """`{event ID: interval}` of every event in the chunks `events/index.json` lists."""
    return {r["id"]: r["interval"] for c in read_json(folder, INDEX_PATH)["records"]
            for r in read_json(folder, c["path"])["records"]}


def spatial_problem(detail: dict, keys: set[str], intervals: dict[str, dict]) -> str | None:
    """What is wrong with one detail's `spatialEvents` (#125), or None. Never names an ID (decision B6)."""
    entries = detail["spatialEvents"]
    ids = [s["id"] for s in entries]
    if len(set(ids)) != len(ids):
        return "repeat an ID"
    if ids != sorted(ids, key=id_key):
        return "are not in ID order"
    if set(ids) & {r["id"] for r in detail["relatedEvents"]}:
        return "repeat an ID of relatedEvents"
    if any(c not in keys for s in entries for c in s["chunks"]):
        return f"cite a chunk that {INDEX_PATH} does not list"
    if any(i not in intervals for i in ids):
        return "name an event no chunk holds"
    for s in entries:
        years, interval = s["years"], intervals[s["id"]]
        if any(not y["start"] < y["end"] for y in years) or any(b["start"] <= a["end"] for a, b in zip(years, years[1:])):
            return "hold years that are empty, unsorted or not merged"
        if years[0]["start"] < interval["start"] or years[-1]["end"] > interval_end(interval):
            return "hold years outside their event's interval"
    return None


# --- Places archive -------------------------------------------------------------------------------


def check_places(folder: Path, expected: int | None = None) -> int:
    """Decodes `places.pmtiles` under `folder` and fails unless every tile is at zoom 11 with one `places` layer
    of points whose properties pass `validate_place_tile_properties`, and, with `expected`, unless it holds
    that many distinct places. Returns the number of distinct places. Counts only, never an ID (decision B6)."""
    path = folder / places.PATH
    if not path.is_file():
        raise GuardError(f"{places.PATH} is missing: no place has a published event")
    if path.stat().st_size == 0:  # tests of build plumbing stub this check along with GDAL (conftest.stub_tiles)
        raise GuardError(f"{places.PATH} is empty")
    ids, bad, first = set(), 0, None
    with open(path, "rb") as fh:
        source = MmapSource(fh)
        header = Reader(source).header()
        if (header["min_zoom"], header["max_zoom"]) != (places.ZOOM, places.ZOOM):
            raise GuardError(f"{places.PATH} spans zoom {header['min_zoom']} to {header['max_zoom']}, not {places.ZOOM} only")
        for (z, _, _), data in all_tiles(source):
            if z != places.ZOOM:
                raise GuardError(f"{places.PATH} holds a tile at zoom {z}, not only {places.ZOOM}")
            layers = mapbox_vector_tile.decode(decompress(data, header["tile_compression"], f"{places.PATH} tile"))
            if set(layers) != {places.LAYER}:
                raise GuardError(f"{places.PATH}: a tile holds the layers {sorted(layers)}, not only {places.LAYER}")
            for f in layers[places.LAYER]["features"]:
                errors = validate_place_tile_properties(f["properties"])
                if f["geometry"]["type"] != "Point":
                    errors.append({"kind": "schema", "path": "/geometry"})
                if errors:
                    bad += 1
                    first = first or errors[0]
                ids.add(f["properties"].get("id"))
    if bad:
        raise GuardError(f"{places.PATH}: {bad} features fail the tile checks, the first {first['kind']} at "
                         f"'{first['path'] or '/'}'")
    if expected is not None and len(ids) != expected:
        raise GuardError(f"{places.PATH} holds {len(ids)} places, not the {expected} published")
    return len(ids)


# --- B6 -------------------------------------------------------------------------------------------


def check_search(folder: Path) -> int:
    """The search index against the published details (#150). Returns the number of indexed records. Messages
    give counts, bucket files and error kinds, never a record ID (the #118 rule, for decision B6)."""
    expected = {search.path_of(b) for b in search.BUCKETS}
    found = {p.relative_to(folder).as_posix() for p in (folder / search.FOLDER).glob("*") if p.is_file()}
    if found != expected:
        raise GuardError(f"{search.FOLDER}/: missing {sorted(expected - found)[:5]}, unexpected {sorted(found - expected)[:5]}")
    where: dict[str, list[str]] = {}
    entries: dict[str, dict] = {}
    for bucket in search.BUCKETS:
        path = search.path_of(bucket)
        data = (folder / path).read_bytes()
        if search.gz_bytes(data) > search.MAX_GZ_BYTES:
            raise GuardError(f"{path} is over the {search.MAX_GZ_BYTES:,} B gzipped bucket limit")
        doc = json.loads(data)
        errors = validate_document(doc)
        if errors or doc["kind"] != "SearchEntry":
            kinds = sorted({e["kind"] for e in errors}) or ["kind"]
            raise GuardError(f"{path} is not a valid SearchEntry file: {len(errors)} errors of kinds {kinds}")
        ids = [r["id"] for r in doc["records"]]
        if ids != sorted(ids, key=id_key):
            raise GuardError(f"{path}: records are not in ID order")
        for r in doc["records"]:
            if entries.setdefault(r["id"], r) != r:
                raise GuardError(f"{path}: an entry differs from its copy in another bucket")
            where.setdefault(r["id"], []).append(bucket)
    misplaced = sorted(i for i, b in where.items() if sorted(b) != search.entry_buckets(entries[i]))
    if misplaced:
        raise GuardError(f"{len(misplaced)} search entries are not in exactly the buckets of their names")
    details = {d["id"]: d["kind"] for d in search.read_details(folder)}
    if set(where) != set(details):
        raise GuardError(f"the search index and the details differ: {len(set(details) - set(where))} published records "
                         f"not indexed, {len(set(where) - set(details))} indexed records not published")
    wrong_kind = sorted(i for i, e in entries.items() if search.KINDS[e["k"]] != details[i])
    if wrong_kind:
        raise GuardError(f"{len(wrong_kind)} search entries carry another kind than their detail")
    return len(entries)


# Kinds that are build inputs, never published: the review file (#152).
UNPUBLISHED_KINDS = ("ReviewEntry",)


def check_unpublished(folder: Path) -> None:
    """Fails when the output holds an envelope of a kind that is never published, such as the review file."""
    found = [name for name, doc in envelopes(folder) if doc["kind"] in UNPUBLISHED_KINDS]
    if found:
        raise GuardError(f"{len(found)} files hold a kind that is never published: {', '.join(found[:3])}")


def envelopes(folder: Path):
    """`(relative path, envelope)` for every JSON envelope under `folder`."""
    for path in sorted(folder.rglob("*.json")):
        doc = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(doc, dict) and "kind" in doc and isinstance(doc.get("records"), list):
            yield path.relative_to(folder).as_posix(), doc


def flatten(doc: dict) -> list[tuple[str, dict]]:
    """`(kind, record)` pairs, a detail shard's records and relationships unpacked."""
    kinds = {"event": "HistoricalEvent", "person": "HistoricalPerson", "place": "HistoricalPlace",
             "entity": "HistoricalEntity"}
    if doc["kind"] == "SearchEntry":  # a person entry is checked like a person record
        return [("HistoricalPerson" if r.get("k") == search.KINDS.index("person") else "SearchEntry", r)
                for r in doc["records"]]
    if doc["kind"] != "DetailShard":
        return [(doc["kind"], r) for r in doc["records"]]
    out = []
    for d in doc["records"]:
        out.append((kinds[d["kind"]], d["record"]))
        out += [("HistoricalRelationship", r) for r in d.get("relationships", [])]
    return out


def check_allowlist(folder: Path, allowed_people: set[str], published: set[str] = frozenset()) -> None:
    """Decision B6 on the published records. `published` adds IDs published outside JSON envelopes, such as
    entities in polity tiles."""
    records = [(name, kind, r) for name, doc in envelopes(folder) for kind, r in flatten(doc)]
    ids = {r["id"] for _, _, r in records if "id" in r} | set(published)
    bad: dict[str, int] = {}
    for name, kind, r in records:
        if kind == "HistoricalPerson":
            wrong = int(r["id"] not in allowed_people)
        elif kind == "HistoricalRelationship":
            wrong = int(r["toId"] not in ids and r["toId"] not in allowed_people)
        else:
            wrong = sum(p not in allowed_people for p in r.get("personIds", []))
        if wrong:
            bad[name] = bad.get(name, 0) + wrong
    if bad:  # counts only: naming the IDs would publish them
        files = ", ".join(f"{n} ({c})" for n, c in sorted(bad.items()))
        raise GuardError(f"people outside the allowed set, or relationships to unpublished records (decision B6): {files}")


def decompress(data: bytes, compression, what: str) -> bytes:
    """`data` decompressed by a PMTiles compression code. Anything but none or gzip fails, because the scan
    could not read it."""
    if compression == Compression.NONE:
        return data
    if compression == Compression.GZIP:
        return gzip.decompress(data)
    raise GuardError(f"{what} uses {compression.name} compression, which the B6 scan cannot read")


def file_texts(path: Path):
    """The bytes to scan in one file: for a `.pmtiles` archive its decompressed metadata and each decompressed
    tile, else the file itself."""
    if path.suffix != ".pmtiles":
        yield path.read_bytes()
        return
    if path.stat().st_size == 0:  # tests stub GDAL with empty archives
        return
    name = path.name
    with open(path, "rb") as fh:
        source = MmapSource(fh)
        header = Reader(source).header()
        tiles = header["tile_compression"]
        if tiles not in (Compression.NONE, Compression.GZIP):
            raise GuardError(f"{name}: tiles use {tiles.name} compression, which the B6 scan cannot read")
        yield decompress(source(header["metadata_offset"], header["metadata_length"]),
                         header["internal_compression"], f"{name} metadata")
        for _, data in all_tiles(source):
            yield decompress(data, tiles, f"{name} tile")


def scan_barred(folder: Path, barred: set[str]) -> int:
    """Fails when a file under `folder` holds a barred QID. Returns the number of files scanned."""
    scanned = 0
    media = folder / published_photos.FOLDER
    dress_images = folder / "dress" / "img"
    # The photo thumbnails of `media/` and the clothing images of `dress/img/` are pixels, not text (#130, #280); every other
    # file, a `.webp` elsewhere included, is scanned.
    for path in sorted(p for p in folder.rglob("*") if p.is_file() and not (p.suffix == ".webp" and p.parent in (media, dress_images))):
        found = set()
        for data in file_texts(path):
            found |= {m.group().decode() for m in QID_TEXT.finditer(data)} & barred
        scanned += 1
        if found:  # the count only: naming the QID would publish it
            raise GuardError(f"{path.relative_to(folder).as_posix()} holds {len(found)} link values without a "
                             "linked-humans row (decision B6)")
    return scanned
