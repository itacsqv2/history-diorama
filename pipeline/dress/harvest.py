"""The harvest: Met CSV and Cleveland API to per-cell shards and images (issue #280).

    python -m pipeline.dress.harvest [--out data/dress-out] [--cache data/cache/dress] [--date YYYY-MM-DD]
        [--cells region/era,...] [--cap N] [--max-rows N] [--report docs/dress-coverage.md]

Steps:

1. Read the candidates: every Met CSV row and every Cleveland record of the dress types, each through
   `classify.classify`. A record that is not CC0 or public domain, not dress, has no single region, or has no usable
   date is dropped and counted by reason and source.
2. Per cell (region and era), order the candidates so that certainty types and sources take turns, each group in a
   fixed hash order. Take them in that order until `--cap` have an image: the Met object API confirms the licence and
   gives the image URL, Cleveland's record has it. A candidate whose image cannot be had is skipped and counted.
3. Write `dress/<region>-<era>.json` for each cell with `MIN_CELL` or more objects, the images in `dress/img/`, the
   Source records in `dress/sources.json`, and `dress/coverage.json`. A cell with fewer is hidden: no shard, no images.
4. Fail when the images pass `IMAGE_CAP_BYTES`.

The raw cache in `--cache` holds the Met CSV (resumable), each Cleveland page, and each Met object record, so a run
that stops resumes where it was. Images already in `--out` are reused. Requests carry `http.USER_AGENT`, one at a time,
`INTERVAL` seconds apart. The output is deterministic for the same input: sorted keys, hash-ordered selection.
"""

import argparse
import hashlib
import json
import re
import sys
import time
from collections import Counter, defaultdict
from datetime import date as Date
from pathlib import Path

from PIL import Image

from pipeline import atomic, canonical
from pipeline.fetch import sources as fetch_sources
from pipeline.fetch.http import FetchError, PoliteClient, RequestCap, download
from pipeline.publish import budget
from pipeline.schema import validate_document, validate_file

from . import cleveland, met, report
from .classify import classify
from .images import DOWNLOAD_MAX_BYTES, FULL_PX, THUMB_PX, webp_sizes

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / "data" / "cache" / "dress"
OUT = ROOT / "data" / "dress-out"
MIN_CELL = 3
CAP_PER_CELL = 16
IMAGE_CAP_BYTES = budget.DRESS_IMAGE_CAP  # the build checks the same cap (pipeline/publish/budget.py)
INTERVAL = 0.2
SOURCE_ID = {"met": fetch_sources.MET_ID, "cleveland": fetch_sources.CLEVELAND_ID}
MUSEUM_OF = {"met": met.MUSEUM, "cleveland": cleveland.MUSEUM}
GROUPS = [(c, s) for c in ("artefact", "depiction", "reconstruction") for s in ("met", "cleveland")]
KNOWN_GAPS = (
    "Customs beyond clothing (food, dwellings, rituals): no dated, licensed, structured source exists, so none is shown.",
    "Sub-Saharan Africa, Oceania and Northern America before 1800, and anywhere before 1000 outside the Near East and "
    "the Mediterranean: few objects per cell. A cell under three objects is hidden, never filled with modern drawings.",
    "Rijksmuseum, Smithsonian and Europeana are not read yet (issue #280, PR 3).",
)


class DressError(FetchError):
    pass


def cell_name(region: str, era: str) -> str:
    return f"{region}-{era}"


def order_key(rec: dict) -> str:
    return hashlib.sha256(f"{rec['source']}:{rec['sourceId']}".encode()).hexdigest()


def interleave(cands: list[tuple[dict, dict]]) -> list[tuple[dict, dict]]:
    """The candidates of one cell with certainty types and sources taking turns, each group in hash order."""
    groups = {g: sorted((c for c in cands if (c[1]["certainty"], c[0]["source"]) == g), key=lambda c: order_key(c[0]))
              for g in GROUPS}
    out = []
    for i in range(max((len(v) for v in groups.values()), default=0)):
        out += [groups[g][i] for g in GROUPS if i < len(groups[g])]
    return out


def file_stem(rec: dict) -> str:
    return f"{rec['source']}-{rec['sourceId']}"


def image_paths(out: Path, rec: dict) -> tuple[Path, Path]:
    stem = file_stem(rec)
    return out / "img" / f"{stem}-{THUMB_PX}.webp", out / "img" / f"{stem}-{FULL_PX}.webp"


def met_cache_path(cache: Path, rec: dict) -> Path:
    return cache / "met" / "objects" / f"{rec['sourceId']}.json"


def apply_api_title(rec: dict, cache: Path) -> None:
    """A Met record whose CSV title is empty takes the cached object API title, if any, before the object name. The cache is
    the source of truth, so a second run gives the same title as the first."""
    path = met_cache_path(cache, rec)
    if rec["source"] == "met" and rec.get("titleEmpty") and path.is_file():
        title = met.title_of({"Title": json.loads(path.read_text(encoding="utf-8")).get("title") or "", "Object Name": rec["title"]})
        rec["title"] = title or rec["title"]


def met_image_url(rec: dict, cache: Path, client: PoliteClient) -> str | None:
    """The Met object API's `primaryImage` for a record whose API record still says public domain, else None."""
    path = met_cache_path(cache, rec)
    if path.is_file():
        data = json.loads(path.read_text(encoding="utf-8"))
    else:
        try:
            body, data = client.get_json(met.API + rec["sourceId"], {})
        except RequestCap:
            raise
        except FetchError:
            return None
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".part")
        tmp.write_bytes(body)
        atomic.replace(tmp, path)
    if str(data.get("isPublicDomain")).casefold() != "true":
        return None
    url = data.get("primaryImage") or ""
    return url if met.IMAGE_URL.match(url) else None


def cleveland_image_url(rec: dict) -> str | None:
    for key in ("print", "web"):
        url = (rec.get("images") or {}).get(key) or ""
        if cleveland.IMAGE_URL.match(url):
            return url
    return None


def make_images(rec: dict, out: Path, cache: Path, client: PoliteClient, get_file) -> tuple[int, int] | str:
    """Writes the two WebP files of a record and returns the 960 px size `(width, height)`, or the drop reason
    (`no_image`, `image_failed`). Files already there are reused."""
    thumb, full = image_paths(out, rec)
    if thumb.is_file() and full.is_file():
        with Image.open(full) as im:
            return im.size
    url = met_image_url(rec, cache, client) if rec["source"] == "met" else cleveland_image_url(rec)
    if not url:
        return "no_image"
    src = out / "img" / f"{file_stem(rec)}.src"
    src.parent.mkdir(parents=True, exist_ok=True)
    try:
        client.wait_turn()
        get_file(url, src)
        sizes = webp_sizes(src.read_bytes())
    except RequestCap:
        raise
    except (FetchError, OSError, ValueError, Image.DecompressionBombError):
        return "image_failed"
    finally:
        src.unlink(missing_ok=True)
    for path, px in ((full, FULL_PX), (thumb, THUMB_PX)):
        tmp = path.with_name(path.name + ".part")
        tmp.write_bytes(sizes[px][0])
        atomic.replace(tmp, path)
    return sizes[FULL_PX][1], sizes[FULL_PX][2]


def place_text(rec: dict) -> str:
    """The first place field the record has, as shown: country, else culture, else region."""
    return next((p.strip() for p in rec["place"] if p and p.strip()), "")


def item_of(rec: dict, cls: dict, size: tuple[int, int]) -> dict:
    stem = file_stem(rec)
    item = {
        "id": f"{rec['source']}:{rec['sourceId']}", "source": SOURCE_ID[rec["source"]], "title": rec["title"],
        "certainty": cls["certainty"], "kind": rec["classification"] or rec["department"],
        "date": {"text": rec["dateText"], "begin": min(rec["begin"], rec["end"]), "end": max(rec["begin"], rec["end"])},
        "place": place_text(rec), "museum": MUSEUM_OF[rec["source"]], "credit": rec["credit"],
        "objectUrl": rec["objectUrl"], "license": cls["license"], "licenseUrl": cls["licenseUrl"],
        "thumb": f"img/{stem}-{THUMB_PX}.webp", "image": f"img/{stem}-{FULL_PX}.webp",
        "width": size[0], "height": size[1],
    }
    if rec.get("maker"):
        item["maker"] = rec["maker"]
    if rec.get("wikidata"):
        item["wikidata"] = rec["wikidata"]
    return item


def source_records(retrieved: str, counts: Counter) -> list[dict]:
    versions = {fetch_sources.MET_ID: f"MetObjects.csv and object API, retrieved {retrieved}",
                fetch_sources.CLEVELAND_ID: f"open-access API v4, retrieved {retrieved}"}
    records = []
    for sid in fetch_sources.DRESS_IDS:
        if counts[sid]:
            entry = {**fetch_sources.SOURCES[sid], "id": sid, "retrieved": retrieved, "version": versions[sid],
                     "changes": ["object_images_resized"]}
            records.append(fetch_sources.source_record(entry))
    return sorted(records, key=lambda r: r["id"])


def read_candidates(csv_path: Path | None, cache: Path, client: PoliteClient | None, log, *, max_rows: int | None,
                    only: set[str] | None):
    """`(candidates, drops)`: `{(region, era): [(record, classification)]}` and a Counter of `(source, reason)`.
    With `csv_path` or `client` None that source is not read."""
    cands: dict[tuple[str, str], list] = defaultdict(list)
    drops: Counter = Counter()
    seen: Counter = Counter()

    def add(rec):
        seen[rec["source"]] += 1
        cls = classify(rec)
        if "drop" in cls:
            drops[(rec["source"], cls["drop"])] += 1
        elif only is None or cell_name(cls["region"], cls["era"]) in only:
            cands[(cls["region"], cls["era"])].append((rec, cls))
        else:
            drops[(rec["source"], "outside_slice")] += 1

    if csv_path is not None:
        for i, rec in enumerate(met.read_csv(csv_path)):
            if max_rows is not None and i >= max_rows:
                break
            add(rec)
    if client is not None:
        for raw in cleveland.fetch_pages(cache, client, log):
            add(cleveland.normalise(raw))
    return cands, drops, seen


def run(out: Path, cache: Path, retrieved: str, *, cap: int = CAP_PER_CELL, only: set[str] | None = None,
        max_rows: int | None = None, client: PoliteClient | None = None, csv_path: Path | None = None,
        get_file=None, log=print, use_cleveland: bool = True, report_path: Path | None = None) -> dict:
    """The whole harvest. Returns the coverage document it wrote."""
    client = client or PoliteClient(interval=INTERVAL, limits={"api": 200_000})
    get_file = get_file or (lambda url, dest: download(url, dest, max_bytes=DOWNLOAD_MAX_BYTES, timeout=120))
    started = time.monotonic()
    if csv_path is None:
        csv_path = met.download_csv(cache, log)
    cands, drops, seen = read_candidates(csv_path, cache, client if use_cleveland else None, log, max_rows=max_rows, only=only)
    log(f"read {sum(seen.values())} records, {sum(len(v) for v in cands.values())} candidates in {len(cands)} cells")
    dress = out / "dress"
    dress.mkdir(parents=True, exist_ok=True)
    shards: dict[str, dict] = {}
    cells = []
    skipped: Counter = Counter()
    kept_files: set[str] = set()
    for (region, era) in sorted(cands):
        pool = interleave(cands[(region, era)])
        items, per_source = [], Counter()
        for rec, cls in (pool if len(pool) >= MIN_CELL else []):  # a cell that cannot reach the minimum gets no downloads
            if len(items) >= cap:
                break
            size = make_images(rec, dress, cache, client, get_file)
            if isinstance(size, str):
                skipped[(rec["source"], size)] += 1
                continue
            apply_api_title(rec, cache)
            items.append(item_of(rec, cls, size))
        eligible = Counter(c["certainty"] for _, c in cands[(region, era)])
        name = cell_name(region, era)
        shown = len(items) >= MIN_CELL
        cells.append({"region": region, "era": era, "eligible": len(cands[(region, era)]), "eligibleByCertainty": dict(sorted(eligible.items())),
                      "kept": len(items) if shown else 0, "shown": shown,
                      "keptByCertainty": dict(sorted(Counter(i["certainty"] for i in items).items())) if shown else {},
                      "keptBySource": dict(sorted(Counter(i["source"] for i in items).items())) if shown else {}})
        if shown:
            items.sort(key=lambda i: i["id"])
            for i in items:
                per_source[i["source"]] += 1
            shards[name] = {"schemaVersion": 1, "kind": "DressShard", "region": region, "era": era, "retrieved": retrieved,
                            "sources": sorted(per_source), "eligible": len(cands[(region, era)]), "items": items}
            kept_files.update(i[k].split("/", 1)[1] for i in items for k in ("thumb", "image"))
    total_bytes = sum((dress / "img" / n).stat().st_size for n in kept_files)
    if total_bytes > IMAGE_CAP_BYTES:
        raise DressError(f"the images are {total_bytes:,} bytes, over the {IMAGE_CAP_BYTES:,} cap")
    # What is on disk is exactly the shown cells: remove images and shards of anything else.
    (dress / "img").mkdir(exist_ok=True)
    for f in (dress / "img").iterdir():
        if f.name not in kept_files:
            f.unlink()
    for f in dress.glob("*.json"):
        if f.stem not in shards and f.name not in ("coverage.json", "sources.json"):
            f.unlink()
    for name, doc in shards.items():
        errors = validate_file("DressShard", doc)
        if errors:
            raise DressError(f"{name}.json is invalid: {errors[:3]}")
        canonical.write(dress / f"{name}.json", doc)
    shard_bytes = sum(p.stat().st_size for p in dress.glob("*-*.json") if p.stem in shards)
    counts = Counter(i["source"] for d in shards.values() for i in d["items"])
    records = source_records(retrieved, counts)
    sdoc = {"schemaVersion": 1, "kind": "Source", "records": records}
    errors = validate_document(sdoc)
    if errors:
        raise DressError(f"dress/sources.json is invalid: {errors[:3]}")
    canonical.write(dress / "sources.json", sdoc)
    coverage = {
        "retrieved": retrieved, "minCell": MIN_CELL, "capPerCell": cap, "imageCapBytes": IMAGE_CAP_BYTES,
        "records": dict(sorted(seen.items())),
        "drops": {f"{s}/{r}": n for (s, r), n in sorted(drops.items())},
        "imageSkips": {f"{s}/{r}": n for (s, r), n in sorted(skipped.items())},
        "cells": cells, "shards": len(shards), "objects": sum(len(d["items"]) for d in shards.values()),
        "objectsBySource": dict(sorted(counts.items())), "imageBytes": total_bytes, "shardBytes": shard_bytes,
        "knownGaps": list(KNOWN_GAPS), "slice": sorted(only) if only else None,
    }
    canonical.write(dress / "coverage.json", coverage)
    if report_path:
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(report.markdown(coverage), encoding="utf-8", newline="\n")
    log(f"{coverage['shards']} shards, {coverage['objects']} objects, images {total_bytes:,} B, shards {shard_bytes:,} B, "
        f"{time.monotonic() - started:.0f} s")
    return coverage


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", type=Path, default=OUT)
    ap.add_argument("--cache", type=Path, default=CACHE)
    ap.add_argument("--date", default=Date.today().isoformat())
    ap.add_argument("--cells", help="only these cells, comma separated, for example europe-1500-1800")
    ap.add_argument("--cap", type=int, default=CAP_PER_CELL)
    ap.add_argument("--max-rows", type=int, help="read only this many Met CSV rows (a slice)")
    ap.add_argument("--no-cleveland", action="store_true")
    ap.add_argument("--report", type=Path)
    args = ap.parse_args(argv)
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", args.date):
        ap.error("--date must be YYYY-MM-DD")
    only = set(args.cells.split(",")) if args.cells else None
    try:
        run(args.out, args.cache, args.date, cap=args.cap, only=only, max_rows=args.max_rows,
            use_cleveland=not args.no_cleveland, report_path=args.report)
    except FetchError as e:
        print(f"dress FAILED: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
