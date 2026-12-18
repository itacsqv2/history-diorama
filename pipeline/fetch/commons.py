"""Photos for the snapshot (issue #130): the Wikidata P18 image of the best-known items, its Commons licence and a thumbnail.

The refresh runs this after the Wikidata events (`refresh.fetch_commons`). It is the only network code for photos:
the build reads the files below from the snapshot and makes no request.

1. **Candidates.** The `CANDIDATES` items of the stored items with the most sitelinks. Sitelinks stand in for
   importance here, because the build's relevance score does not exist at refresh time; the build then picks by
   its own score within the byte budget.
2. **P18.** The query service gives each candidate's P18 statements with their rank (`P18_BATCH` items a query).
   The preferred statements win, else the normal ones, deprecated ones are ignored, and the first file name
   (sorted) breaks a tie.
3. **Licence.** The Commons API gives each file's type, size, `extmetadata` and a `THUMB_PX` px thumbnail URL
   (`TITLES_BATCH` files a request). `pipeline.events.photos.classify` keeps or drops each file, and the
   drops are counted by reason.
4. **Pool.** The first `POOL` kept items by sitelinks. Each thumbnail is downloaded and made a WebP (`to_webp`).

Files in the snapshot: `commons/photos.json` (the counts and the pool, canonical JSON) and
`commons/thumbs/<QID>.webp`. The requests carry `http.USER_AGENT` and the `PoliteClient` rate limit.
"""

import io
import json
from pathlib import Path
from urllib.parse import quote, unquote

from PIL import Image, ImageOps

from pipeline import canonical
from pipeline.events import photos

from . import sparql
from .http import FetchError, PoliteClient, RequestCap, download, sha256_file

DIR = "commons"
PHOTOS_FILE = f"{DIR}/photos.json"
THUMBS_DIR = f"{DIR}/thumbs"
API = "https://commons.wikimedia.org/w/api.php"
PAGE = "https://commons.wikimedia.org/wiki/File:"
CANDIDATES = 3000
POOL = 600
P18_BATCH = 100
TITLES_BATCH = 50
# The Commons API is asked by GET, and Wikimedia answers 414 above about 8 KB of URL: a batch of 50 long non-Latin
# file names is over it. A batch stops at 50 titles or `TITLES_URL_CHARS` characters of encoded titles.
TITLES_URL_CHARS = 5000
THUMB_PX = 320
# A 320 px thumbnail is 5 to 40 KB; Commons never serves one over this. The download stops at it.
THUMB_MAX_BYTES = 200_000
# Pillow refuses to open an image over twice this many pixels and warns over it; the thumbnails Commons serves are
# 320 px wide, so this is far above any real one.
MAX_PIXELS = 50_000_000
# A file that cannot become a thumbnail is dropped under this reason, beside the licence reasons of `photos.REASONS`.
THUMBNAIL_FAILED = "thumbnail"
WEBP_QUALITY = 65
RANKS = {"http://wikiba.se/ontology#PreferredRank": 0, "http://wikiba.se/ontology#NormalRank": 1}


def candidates(sitelinks: dict[str, int], n: int = CANDIDATES) -> list[str]:
    """The `n` QIDs with the most sitelinks, ties by QID number."""
    return sorted(sitelinks, key=lambda q: (-sitelinks[q], sparql.qid_key(q)))[:n]


def p18_query(qids: list[str]) -> str:
    values = " ".join(f"wd:{q}" for q in qids)
    return (f"SELECT ?item ?file ?rank WHERE {{ VALUES ?item {{ {values} }} "
            f"?item p:P18 ?st . ?st ps:P18 ?file ; wikibase:rank ?rank }}")


def file_name(uri: str) -> str:
    """The Commons file name (spaces, no `File:`) of a `Special:FilePath` IRI."""
    return unquote(uri.rsplit("/", 1)[1]).replace("_", " ")


def pick(statements: list[tuple[int, str]]) -> str | None:
    """The file of the best-ranked statements, the first by name; deprecated statements are not here."""
    if not statements:
        return None
    best = min(rank for rank, _ in statements)
    return min(name for rank, name in statements if rank == best)


def p18_files(qids: list[str], client: PoliteClient) -> dict[str, str]:
    """`{QID: file name}` for the candidates that have a usable P18."""
    found: dict[str, list[tuple[int, str]]] = {}
    for batch in sparql.qid_batches(qids, P18_BATCH):
        _, data = client.get_json(sparql.ENDPOINT, sparql.params(p18_query(batch)), kind="sparql")
        for row in sparql.rows(data):
            q, rank = sparql.qid(row["item"]), RANKS.get(row["rank"])
            if q and rank is not None:
                found.setdefault(q, []).append((rank, file_name(row["file"])))
    return {q: name for q in sorted(found, key=sparql.qid_key) if (name := pick(found[q]))}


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
                  "iiprop": "extmetadata|size|mime|url", "iiurlwidth": str(THUMB_PX),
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


def to_webp(data: bytes) -> tuple[bytes, int, int]:
    """One WebP whose long side is at most `THUMB_PX` px, from any raster Pillow reads, and its size."""
    Image.MAX_IMAGE_PIXELS = MAX_PIXELS  # over twice this, `open` raises DecompressionBombError
    with Image.open(io.BytesIO(data)) as im:
        im.draft(im.mode, (THUMB_PX * 2, THUMB_PX * 2))  # a JPEG decodes at a reduced size; other formats ignore it
        im = ImageOps.exif_transpose(im)
        im.thumbnail((THUMB_PX, THUMB_PX), Image.Resampling.LANCZOS)
        im = im.convert("RGBA" if "A" in im.getbands() or im.mode == "P" else "RGB")
        out = io.BytesIO()
        # No EXIF, ICC profile or XMP: the thumbnail keeps pixels only, so no GPS position or camera data is published.
        im.save(out, "WEBP", quality=WEBP_QUALITY, method=6, exif=b"", icc_profile=None, xmp=b"")
        return out.getvalue(), im.width, im.height


def thumbnail_of(url: str | None, source: Path, client: PoliteClient, get_thumb) -> tuple[bytes, int, int]:
    """Downloads one thumbnail and makes it a WebP. Raises `ValueError` or `OSError` or `FetchError` for a file that
    cannot be used; the caller drops that file and goes on."""
    if not url:
        raise ValueError("the API gave no thumbnail URL")
    client.wait_turn()
    try:
        get_thumb(url, source)
        return to_webp(source.read_bytes())
    finally:
        source.unlink(missing_ok=True)


def fetch(raw: Path, sitelinks: dict[str, int], client: PoliteClient, log=print, *, pool: int = POOL,
          candidate_count: int = CANDIDATES, get_thumb=None) -> dict:
    """Writes `commons/photos.json` and the thumbnails under `raw`, and returns the summary the refresh logs.

    A file whose thumbnail cannot be fetched or decoded (no URL, a failed or oversized download, a damaged or huge
    image) is counted under `thumbnail` in `dropped`, and the next kept item takes its place in the pool. A request cap
    still stops the refresh."""
    get_thumb = get_thumb or (lambda url, dest: download(url, dest, max_bytes=THUMB_MAX_BYTES))
    qids = candidates(sitelinks, candidate_count)
    files = p18_files(qids, client)
    log(f"Commons: {len(qids)} candidates, {len(files)} with a P18")
    info = imageinfo(sorted(set(files.values())), client)
    dropped = {r: 0 for r in (*photos.REASONS, THUMBNAIL_FAILED)}
    kept = []
    for q in sorted(files, key=lambda q: (-sitelinks[q], sparql.qid_key(q))):
        name = files[q]
        got = photos.classify(info.get(name))
        if got["ok"] and photos.has_email(name):  # a file name that reads as an address is not shown either (#210)
            got = {"ok": False, "reason": "authorEmail"}
        if not got["ok"]:
            dropped[got["reason"]] += 1
            continue
        kept.append((q, name, got))
    thumbs_dir = raw / THUMBS_DIR
    thumbs_dir.mkdir(parents=True, exist_ok=True)
    entries = []
    for q, name, got in kept:
        if len(entries) >= pool:
            break
        try:
            webp, w, h = thumbnail_of(info[name].get("thumburl"), thumbs_dir / f"{q}.src", client, get_thumb)
        except RequestCap:
            raise
        except (FetchError, OSError, ValueError, Image.DecompressionBombError) as e:
            log(f"Commons: {q}: no thumbnail ({type(e).__name__})")
            dropped[THUMBNAIL_FAILED] += 1
            continue
        (thumbs_dir / f"{q}.webp").write_bytes(webp)
        entries.append({
            "qid": q, "sitelinks": sitelinks[q], "title": name, "page": PAGE + quote(name.replace(" ", "_"), safe="()_,.-"),
            "author": got["author"], "license": got["license"], "licenseName": got["licenseName"],
            "licenseUrl": got["licenseUrl"], "width": w, "height": h, "thumb": f"{THUMBS_DIR}/{q}.webp",
            "bytes": len(webp), "sha256": sha256_file(thumbs_dir / f"{q}.webp"),
        })
    summary = {"candidates": len(qids), "withP18": len(files), "dropped": dropped, "kept": len(kept),
               "pool": len(entries), "poolBytes": sum(e["bytes"] for e in entries), "thumbPx": THUMB_PX}
    leaks = [f"{e['qid']}.{k}" for e in entries for k, v in e.items() if photos.has_email(str(v))]
    if leaks:  # the guard: no e-mail address enters the snapshot (#210); it names the entry and field, never the address
        raise FetchError(f"commons/photos.json would hold an e-mail address in {', '.join(leaks[:10])}; the refresh cuts "
                         "them from authors")
    canonical.write(raw / PHOTOS_FILE, {"summary": summary, "photos": entries})
    log(f"Commons: kept {len(kept)}, dropped {sum(dropped.values())} ({dropped}); pool {len(entries)} thumbnails, "
        f"{summary['poolBytes']:,} B")
    return summary


def file_paths(raw: Path) -> list[str]:
    """The snapshot-relative paths of the pool in `photos.json`, sorted. A thumbnail left in the folder by an earlier
    or resumed run, and not in the pool, is not listed, so it never enters the lock or the archive."""
    pool = json.loads((raw / PHOTOS_FILE).read_text(encoding="utf-8"))["photos"]
    return sorted([PHOTOS_FILE, *(p["thumb"] for p in pool)])
