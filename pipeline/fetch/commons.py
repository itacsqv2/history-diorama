"""Photos for the snapshot (issues #130, #279): the images Wikidata names for the best-known items, their Commons licences,
a 960 px and a 320 px WebP of each.

The refresh runs this after the Wikidata events (`refresh.fetch_commons`). It is the only network code for photos:
the build reads the files below from the snapshot and makes no request.

1. **Candidates.** The `CANDIDATES` items with the most sitelinks: the stored event and place items and every
   Cliopatria entity. Sitelinks stand in for importance here, because the build's relevance score does not exist at
   refresh time; the build then picks by its own score within the byte budget.
2. **Images.** The query service gives each candidate's P18 (photo), P94 (coat of arms) and P242 (locator map)
   statements with their rank (`P18_BATCH` items a query). Deprecated statements are ignored. `photos.pick_images` keeps
   at most `photos.MAX_IMAGES` (4) per item: P18 first, then one P94, then one P242.
3. **Licence.** The Commons API gives each file's type, size, `extmetadata` and a `LARGE_PX` px thumbnail URL
   (`TITLES_BATCH` files a request). `pipeline.events.photos.classify` keeps or drops each file, and the drops are
   counted by reason. NC and ND licences, a missing author and a non-free file are dropped there.
4. **Pool.** The first `POOL` items with at least one kept image, by sitelinks, and never more than
   `photos.MEDIA_CAP` bytes (1.5 GB) of files together. Each image is downloaded once, at `LARGE_PX`; both WebP files
   come from that one download (`to_webps`): the 960 px file, then the 320 px file scaled from it. Naming:
   `pipeline.events.photos.file_name`.

5. **Persons** (#291). A person has no sitelink count at the items stage, so the stored persons (`people_sitelinks`) are
   ranked by the `sitelinks` map of their entity record. The `PERSON_CANDIDATES` best are asked for their P18 only, under
   the same licence and credit rules, and the first `PERSON_POOL` with a kept portrait follow the items in the pool
   (`PERSON_POOL` is separate, so persons never take an event's or a place's room). The media cap counts both.

Resume. A finished image leaves its two WebP files and a `<stem>.json` beside them in `commons/thumbs/`. A rerun that
finds both files and the same Commons file name in the `.json` makes no download for it, so a stopped run goes on where it
stopped (`refresh --resume` keeps the folder).

Files in the snapshot: `commons/photos.json` (the counts and the pool, canonical JSON) and `commons/thumbs/<stem>.webp`,
`<stem>.960.webp`. A pool entry is the hero image (the fields `#130` defined, plus `role` and `large`) and `more`, the
other images in the same shape. The requests carry `http.USER_AGENT` (a generic client name and the repository URL) and the
`PoliteClient` rate limit (one request a second, `maxlag` on the Wikidata API, 429 and 503 waited out).
"""

import io
import json
import threading
from collections.abc import Iterable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import quote, unquote

from PIL import Image, ImageOps

from pipeline import canonical
from pipeline.events import photos
from pipeline.events.photos import LARGE_PX, THUMB_PX

from . import events, redirect_source, sparql
from .http import FetchError, PoliteClient, RequestCap, download, sha256_file

DIR = "commons"
PHOTOS_FILE = f"{DIR}/photos.json"
THUMBS_DIR = f"{DIR}/thumbs"
API = "https://commons.wikimedia.org/w/api.php"
PAGE = "https://commons.wikimedia.org/wiki/File:"
CANDIDATES = 12000
POOL = 3000
# Persons (#291) are candidates and a pool of their own, so the best-known persons never push an event or a place out of
# `POOL`. They are ranked by the sitelinks of their entity record (`people_sitelinks`), and only their P18 portraits count.
PERSON_CANDIDATES = 4000
PERSON_POOL = 1500
# Privacy rules for person portraits (the coordinator's decision for the owner, #291): a person is a candidate only with
# at least `PERSON_MIN_SITELINKS` sitelinks and only if they died at least `PERSON_MIN_YEARS_DEAD` years before the
# snapshot (the latest year their death date allows counts); an image whose Commons `restrictions` name personality
# rights is never kept for a person.
PERSON_MIN_SITELINKS = 20
PERSON_MIN_YEARS_DEAD = 25
PERSONALITY = "personality"
# The span in years a Wikidata date precision covers, from its first year: decade 9, century 99, millennium 999.
PRECISION_SPAN = {8: 9, 7: 99, 6: 999, 5: 9_999, 4: 99_999}
# Commons limits concurrent thumbnail renders per client (wikitech, Thumbor): two downloads at once, no more. The pace
# of one request a second still holds across both (`PoliteClient.wait_turn`). Items are downloaded in groups of
# `GROUP` so the pool or the cap stops the run within a few items.
DOWNLOADS = 2
GROUP = 8
P18_BATCH = 100
TITLES_BATCH = 50
# The Commons API is asked by GET, and Wikimedia answers 414 above about 8 KB of URL: a batch of 50 long non-Latin
# file names is over it. A batch stops at 50 titles or `TITLES_URL_CHARS` characters of encoded titles.
TITLES_URL_CHARS = 5000
# A 960 px image is 50 to 300 KB as a JPEG, up to about 1.5 MB as a PNG; Commons never serves one over this. The download stops at it.
LARGE_MAX_BYTES = 3_000_000
# Pillow refuses to open an image over twice this many pixels and warns over it; the images Commons serves are
# 960 px wide, so this is far above any real one.
MAX_PIXELS = 50_000_000
# A file that cannot become a thumbnail is dropped under this reason, beside the licence reasons of `photos.REASONS`.
THUMBNAIL_FAILED = "thumbnail"
WEBP_QUALITY = 65
LARGE_QUALITY = 72
THUMB_HOSTS = ("https://upload.wikimedia.org/", "https://thumb.wikimedia.org/")
PROPS = {"P18": "p18", "P94": "p94", "P242": "p242"}
RANKS = {"http://wikiba.se/ontology#PreferredRank": 0, "http://wikiba.se/ontology#NormalRank": 1}


def latest_death_year(rows) -> int | None:
    """The last year a person's death date allows, from their P570 rows (deprecated ones ignored): the year of the
    value plus the span of its precision (a date known to the decade 1570 may be 1579). The latest of several statements
    counts, so a doubt keeps the person out. None when no P570 counts."""
    years = []
    for r in rows:
        if r["prop"] == f"{sparql.ENTITY}P570" and events.is_death_date(r.get("rank"), r.get("time")):
            years.append(events.year_of(r["time"]) + PRECISION_SPAN.get(int(r.get("precision") or 11), 0))
    return max(years) if years else None


def people_sitelinks(raw: Path, snapshot_year: int | None = None) -> dict[str, int]:
    """`{QID: sitelinks}` of the people the snapshot stores (the linked people with a death date that decision B6 lets in).

    With `snapshot_year`, a person whose death may be within `PERSON_MIN_YEARS_DEAD` years of it is left out.

    The people query carries no sitelink count, so the count is the size of the `sitelinks` map of the person's entity
    record, which the events stage fetched for every stored person (`events.ENTITY_PROPS`). The map is keyed by the QID
    the stage asked for, also when Wikidata answers a merged item with its target's record (`id` then names the target), so
    a redirected person counts. A person with no entity record, or no sitelinks, counts 0 and ranks last (and the
    `PERSON_MIN_SITELINKS` floor of `fetch` then drops them)."""
    stored = redirect_source.store_paths(raw, events.PEOPLE_STORE)
    rows = events.store_rows(stored, "person")
    people = set()
    for q, r in sparql.group_rows(rows, "person").items():
        latest = latest_death_year(r)
        if latest is not None and (snapshot_year is None or latest <= snapshot_year - PERSON_MIN_YEARS_DEAD):
            people.add(q)
    counts: dict[str, int] = {}
    for q, entity in events.iter_entities(redirect_source.store_paths(raw, events.ENTITIES_STORE)):
        if q in people and "missing" not in entity:
            counts[q] = len(entity.get("sitelinks") or {})
    return {q: counts.get(q, 0) for q in sorted(people, key=sparql.qid_key)}


def candidates(sitelinks: dict[str, int], n: int = CANDIDATES, required: Iterable[str] = ()) -> list[str]:
    """The `n` QIDs with the most sitelinks, ties by QID number, then every `required` QID that is in `sitelinks` and not
    already listed (the Cliopatria entities: each has a panel, whatever its rank)."""
    top = sorted(sitelinks, key=lambda q: (-sitelinks[q], sparql.qid_key(q)))[:n]
    have = set(top)
    return top + sorted((q for q in set(required) if q in sitelinks and q not in have), key=sparql.qid_key)


def image_query(qids: list[str]) -> str:
    values = " ".join(f"wd:{q}" for q in qids)
    branches = " UNION ".join(
        f'{{ ?item p:{prop} ?st . ?st ps:{prop} ?file ; wikibase:rank ?rank . BIND("{prop}" AS ?prop) }}' for prop in PROPS)
    return f"SELECT ?item ?prop ?file ?rank WHERE {{ VALUES ?item {{ {values} }} {branches} }}"


def file_name(uri: str) -> str:
    """The Commons file name (spaces, no `File:`) of a `Special:FilePath` IRI."""
    return unquote(uri.rsplit("/", 1)[1]).replace("_", " ")


def image_files(qids: list[str], client: PoliteClient) -> dict[str, dict[str, list[tuple[int, str]]]]:
    """`{QID: {role: [(rank, file name)]}}` for the candidates that have a P18, P94 or P242 statement.

    Deprecated statements are not in the answer's `RANKS`, so they never appear."""
    found: dict[str, dict[str, list[tuple[int, str]]]] = {}
    for batch in sparql.qid_batches(qids, P18_BATCH):
        _, data = client.get_json(sparql.ENDPOINT, sparql.params(image_query(batch)), kind="sparql")
        for row in sparql.rows(data):
            q, rank, role = sparql.qid(row["item"]), RANKS.get(row["rank"]), PROPS.get(row["prop"])
            if q and rank is not None and role:
                found.setdefault(q, {}).setdefault(role, []).append((rank, file_name(row["file"])))
    return {q: found[q] for q in sorted(found, key=sparql.qid_key)}


def title_batches(names: list[str]) -> list[list[str]]:
    """`names` in order, in batches of at most `TITLES_BATCH` names and `TITLES_URL_CHARS` encoded characters."""
    batches: list[list[str]] = [[]]
    size = 0
    for name in names:
        cost = len(quote("File:" + name + "|", safe=""))
        if batches[-1] and (len(batches[-1]) >= TITLES_BATCH or size + cost > TITLES_URL_CHARS):
            batches.append([])
            size = 0
        batches[-1].append(name)
        size += cost
    return [b for b in batches if b]


def imageinfo(names: list[str], client: PoliteClient) -> dict[str, dict]:
    """`{file name: imageinfo}` from the Commons API, following redirects; a file the API does not know is absent."""
    out: dict[str, dict] = {}
    for batch in title_batches(names):
        params = {"action": "query", "format": "json", "formatversion": "2", "redirects": "1", "prop": "imageinfo",
                  "iiprop": "extmetadata|size|mime|url", "iiurlwidth": str(LARGE_PX), "maxlag": "5",
                  "titles": "|".join(f"File:{n}" for n in batch)}
        _, data = client.get_json(API, params)
        query = data.get("query", {})
        origin = {x["to"]: x["from"] for x in query.get("normalized", []) + query.get("redirects", [])}
        for page in query.get("pages", []):
            if page.get("missing") or not page.get("imageinfo"):
                continue
            title = page["title"]
            while title in origin:
                title = origin[title]
            out[title.removeprefix("File:").replace("_", " ")] = page["imageinfo"][0]
    return out


def encode(im: Image.Image, px: int, quality: int) -> tuple[bytes, Image.Image]:
    """`im` scaled to at most `px` on the long side (never enlarged) as a WebP, and the scaled image."""
    im = im.copy()
    im.thumbnail((px, px), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    # No EXIF, ICC profile or XMP: the file keeps pixels only, so no GPS position or camera data is published.
    im.save(out, "WEBP", quality=quality, method=6, exif=b"", icc_profile=None, xmp=b"")
    return out.getvalue(), im


def open_image(data: bytes) -> Image.Image:
    Image.MAX_IMAGE_PIXELS = MAX_PIXELS  # over twice this, `open` raises DecompressionBombError
    with Image.open(io.BytesIO(data)) as im:
        im.draft(im.mode, (LARGE_PX * 2, LARGE_PX * 2))  # a JPEG decodes at a reduced size; other formats ignore it
        im = ImageOps.exif_transpose(im)
        return im.convert("RGBA" if "A" in im.getbands() or im.mode == "P" else "RGB")


def to_webp(data: bytes, px: int = THUMB_PX) -> tuple[bytes, int, int]:
    """One WebP whose long side is at most `px`, from any raster Pillow reads, and its size."""
    webp, im = encode(open_image(data), px, WEBP_QUALITY)
    return webp, im.width, im.height


def to_webps(data: bytes) -> tuple[tuple[bytes, int, int], tuple[bytes, int, int]]:
    """`(large, small)` WebP files of one source, each `(bytes, width, height)`: the `LARGE_PX` file, then the
    `THUMB_PX` file scaled from the decoded large one (a single download serves both)."""
    large, im = encode(open_image(data), LARGE_PX, LARGE_QUALITY)
    small, small_im = encode(im, THUMB_PX, WEBP_QUALITY)
    return (large, im.width, im.height), (small, small_im.width, small_im.height)


def written(path: Path, data: bytes) -> dict:
    path.write_bytes(data)
    return {"bytes": len(data), "sha256": sha256_file(path)}


def webp_size(path: Path) -> tuple[int, int]:
    with Image.open(path) as im:
        return im.width, im.height


def image_files_of(directory: Path, stem: str, name: str) -> dict | None:
    """The finished files of an earlier run for this stem and Commons file name, or None.

    `<stem>.json` is written last, so a run stopped between the two WebP files leaves nothing a rerun trusts."""
    meta, small, large = directory / f"{stem}.json", directory / f"{stem}.webp", directory / f"{stem}.{LARGE_PX}.webp"
    if not (meta.is_file() and small.is_file() and large.is_file()):
        return None
    try:
        if json.loads(meta.read_text(encoding="utf-8")).get("title") != name:
            return None
        return {"small": {"bytes": small.stat().st_size, "sha256": sha256_file(small), "size": webp_size(small)},
                "large": {"bytes": large.stat().st_size, "sha256": sha256_file(large), "size": webp_size(large)}}
    except (OSError, ValueError):
        return None


def make_image(url: str | None, directory: Path, stem: str, name: str, client: PoliteClient, get_thumb) -> dict:
    """The 320 px and 960 px WebP files of one image under `directory`, from a cache or one download. Returns
    `{"small": {bytes, sha256, size}, "large": {...}}`. Raises `ValueError`, `OSError` or `FetchError` for a file that
    cannot be used; the caller drops that file and goes on."""
    got = image_files_of(directory, stem, name)
    if got:
        return got
    if not url:
        raise ValueError("the API gave no thumbnail URL")
    if not url.startswith(THUMB_HOSTS):  # a URL from the API's answer is fetched only from Wikimedia, over https
        raise ValueError("the thumbnail URL is not on a Wikimedia upload host")
    client.wait_turn()
    source = directory / f"{stem}.src"
    try:
        get_thumb(url, source)
        (large, lw, lh), (small, sw, sh) = to_webps(source.read_bytes())
    finally:
        source.unlink(missing_ok=True)
    (directory / f"{stem}.json").unlink(missing_ok=True)
    big = written(directory / f"{stem}.{LARGE_PX}.webp", large)
    little = written(directory / f"{stem}.webp", small)
    (directory / f"{stem}.json").write_text(json.dumps({"title": name}), encoding="utf-8")
    return {"small": {**little, "size": (sw, sh)}, "large": {**big, "size": (lw, lh)}}


def image_entry(role: str, name: str, got: dict, files: dict, qid: str, index: int) -> dict:
    """The pool entry fields of one image: the credit facts of `got` (from `classify`) and its two files."""
    small, large = files["small"], files["large"]
    return {
        "role": role, "title": name, "page": PAGE + quote(name.replace(" ", "_"), safe="()_,.-"),
        "author": got["author"], "license": got["license"], "licenseName": got["licenseName"],
        "licenseUrl": got["licenseUrl"], **({"restrictions": got["restrictions"]} if "restrictions" in got else {}),
        "width": small["size"][0], "height": small["size"][1],
        "thumb": f"{THUMBS_DIR}/{photos.file_name(qid, index, False)}", "bytes": small["bytes"], "sha256": small["sha256"],
        "large": {"file": f"{THUMBS_DIR}/{photos.file_name(qid, index, True)}", "width": large["size"][0],
                  "height": large["size"][1], "bytes": large["bytes"], "sha256": large["sha256"]},
    }


def entry_bytes(entry: dict) -> int:
    """Every file of a pool entry: the hero's two and those of `more`."""
    return sum(i["bytes"] + i.get("large", {}).get("bytes", 0) for i in (entry, *entry.get("more", ())))


def entry_paths(entry: dict) -> list[str]:
    return [p for i in (entry, *entry.get("more", ())) for p in (i["thumb"], *([i["large"]["file"]] if "large" in i else []))]


def fetch(raw: Path, sitelinks: dict[str, int], client: PoliteClient, log=print, *, pool: int = POOL,
          candidate_count: int = CANDIDATES, get_thumb=None, media_cap: int = photos.MEDIA_CAP,
          required: Iterable[str] = (), people: dict[str, int] | None = None, person_candidate_count: int = PERSON_CANDIDATES,
          person_pool: int = PERSON_POOL) -> dict:
    """Writes `commons/photos.json` and the images under `raw`, and returns the summary the refresh logs.

    A file whose image cannot be fetched or decoded (no URL, a failed or oversized download, a damaged or huge
    image) is counted under `thumbnail` in `dropped`, and the item goes on with its other images. A request cap
    still stops the refresh. The pool stops growing when the next item would take its files over `media_cap` bytes
    (`capped` in the summary).

    `people` is `{QID: sitelinks}` of the stored persons (#291). The `person_candidate_count` with the most sitelinks
    are asked for their P18 only and fill a pool of their own, `person_pool` items, after the items' pool; the media cap
    counts both. An item that is also a person stays an item."""
    # A download that gets a 429 or 503 with Retry-After holds back every thread through the client's pace (`pause`).
    get_thumb = get_thumb or (lambda url, dest: download(url, dest, max_bytes=LARGE_MAX_BYTES, on_retry_after=getattr(client, "pause", None)))
    qids = candidates(sitelinks, candidate_count, required)
    # An item that is also a person stays an item, but only when it is an item candidate: an item outside the cut is not asked.
    item_candidates = set(qids)
    people = {q: n for q, n in (people or {}).items() if q not in item_candidates and n >= PERSON_MIN_SITELINKS}
    person_qids = candidates(people, person_candidate_count)
    statements = image_files(qids, client)
    person_statements = {q: {"p18": roles["p18"]} for q, roles in image_files(person_qids, client).items() if "p18" in roles}
    log(f"Commons: {len(qids)} candidates, {len(statements)} with a P18, P94 or P242; {len(person_qids)} persons, "
        f"{len(person_statements)} with a P18")
    named = {n for found in (statements, person_statements) for roles in found.values() for rows in roles.values() for _, n in rows}
    info = imageinfo(sorted(named), client)
    dropped = {r: 0 for r in (*photos.REASONS, THUMBNAIL_FAILED)}
    verdict: dict[tuple[str, str], dict] = {}

    def usable(role: str, name: str) -> bool:
        key = (role, name)
        if key not in verdict:
            got = photos.classify(info.get(name), allow_svg=role != "p18")
            if got["ok"] and photos.has_email(name):  # a file name that reads as an address is not shown either (#210)
                got = {"ok": False, "reason": "authorEmail"}
            if not got["ok"]:
                dropped[got["reason"]] += 1
            verdict[key] = got
        return verdict[key]["ok"]

    def keep(found: dict, rank: dict[str, int], ok=usable) -> list[tuple[str, list[tuple[str, str]]]]:
        out = []
        for q in sorted(found, key=lambda q: (-rank[q], sparql.qid_key(q))):
            chosen = photos.pick_images(found[q], ok)
            if chosen:
                out.append((q, chosen))
        return out

    kept = keep(statements, sitelinks)
    personality = 0

    def usable_portrait(role: str, name: str) -> bool:
        nonlocal personality
        if not usable(role, name):
            return False
        if PERSONALITY in verdict[(role, name)].get("restrictions", ()):
            personality += 1
            return False
        return True

    kept_people = keep(person_statements, people, usable_portrait)
    thumbs_dir = raw / THUMBS_DIR
    thumbs_dir.mkdir(parents=True, exist_ok=True)
    entries: list[dict] = []
    total = 0
    capped = False
    stop = threading.Event()  # set when the pool is full or the cap is reached: a worker that has not started an item skips it

    def make_item(item: tuple[str, list[tuple[str, str]]]) -> tuple[list[dict], list[str]]:
        """The images of one item and the log lines of the ones that failed. Runs in a worker thread."""
        q, chosen = item
        images: list[dict] = []
        failed: list[str] = []
        for role, name in chosen:
            if stop.is_set():
                break
            try:
                files = make_image(info[name].get("thumburl"), thumbs_dir, photos.stem(q, len(images)), name, client, get_thumb)
            except RequestCap:
                raise
            except (FetchError, OSError, ValueError, Image.DecompressionBombError) as e:
                failed.append(f"Commons: {q}: no image {name!r} ({type(e).__name__})")
                continue
            images.append(image_entry(role, name, verdict[(role, name)], files, q, len(images)))
        return images, failed

    def fill(workers, items: list, rank: dict[str, int], limit: int) -> int:
        """Downloads `items` in order into `entries` until `limit` of them are in, or the cap stops it. Returns how many went in."""
        nonlocal total, capped
        stop.clear()  # the item pool may have set it when it filled; the persons' pool starts again
        start, pos = len(entries), 0
        while pos < len(items) and len(entries) - start < limit and not capped:
            group = items[pos:pos + min(GROUP, limit - (len(entries) - start))]
            pos += len(group)
            for (q, _), (images, failed) in zip(group, workers.map(make_item, group)):
                for line in failed:
                    log(line)
                    dropped[THUMBNAIL_FAILED] += 1
                if not images or capped or len(entries) - start >= limit:
                    continue
                entry = {"qid": q, "sitelinks": rank[q], **images[0], **({"more": images[1:]} if len(images) > 1 else {})}
                if total + entry_bytes(entry) > media_cap:
                    capped = True
                    stop.set()
                    log(f"Commons: the next item ({q}) would take the media over {media_cap:,} B; the pool stops at {len(entries)} items")
                    continue
                total += entry_bytes(entry)
                entries.append(entry)
                if len(entries) - start >= limit:
                    stop.set()
        return len(entries) - start

    with ThreadPoolExecutor(max_workers=DOWNLOADS) as workers:
        fill(workers, kept, sitelinks, pool)
        person_entries = fill(workers, kept_people, people, person_pool)
    summary = {"candidates": len(qids), "withImages": len(statements), "dropped": dropped, "kept": len(kept),
               "pool": len(entries), "images": sum(1 + len(e.get("more", ())) for e in entries), "poolBytes": total,
               "mediaCap": media_cap, "capped": capped, "thumbPx": THUMB_PX, "largePx": LARGE_PX,
               "personCandidates": len(person_qids), "personsWithImages": len(person_statements),
               "personsKept": len(kept_people), "personPool": person_entries, "personalityDropped": personality}
    leaks = [f"{e['qid']}.{k}" for e in entries for i in (e, *e.get("more", ())) for k, v in i.items()
             if photos.has_email(str(v))]
    if leaks:  # the guard: no e-mail address enters the snapshot (#210); it names the entry and field, never the address
        raise FetchError(f"commons/photos.json would hold an e-mail address in {', '.join(leaks[:10])}; the refresh cuts "
                         "them from authors")
    canonical.write(raw / PHOTOS_FILE, {"summary": summary, "photos": entries})
    log(f"Commons: kept {len(kept)} items and {len(kept_people)} persons, dropped {sum(dropped.values())} images ({dropped}); pool {len(entries)} items ({person_entries} persons), "
        f"{summary['images']} images, {total:,} B")
    return summary


def file_paths(raw: Path) -> list[str]:
    """The snapshot-relative paths of the pool in `photos.json`, sorted. An image left in the folder by an earlier
    or resumed run, and not in the pool, is not listed, so it never enters the lock or the archive."""
    pool = json.loads((raw / PHOTOS_FILE).read_text(encoding="utf-8"))["photos"]
    return sorted([PHOTOS_FILE, *(p for e in pool for p in entry_paths(e))])
