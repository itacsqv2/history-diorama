"""The clothing data in the published folder: `dress/<region>-<era>.json` and `dress/img/*.webp` (issue #280, PR 3).

`python -m pipeline.dress.harvest` writes the shards, the 240 px and 960 px images and `sources.json` to `data/dress-out/dress/`
(git-ignored: it is a local run, like the raw caches). A snapshot build copies that folder into the published data when it
exists, after checking it, so a bad or half-written harvest fails the build and never reaches the host. A snapshot build with no
harvest fails too, unless it is run with `--no-dress`, which publishes no clothing (the app then shows no section); a folder with
files but no shard is a failure, not an absence. A fixtures build publishes the small test shard of `fixtures/dress/` (four
invented-title objects with synthetic images, for South Asia 1000 to 1500), so the credits and budget checks see the folder.
`build(..., dress_dir=...)` names another folder.

**The check.** Each file that breaks one of these fails the build, with the file and the rule:

- every shard is a valid `DressShard` (`validate_file`, which also holds the code checks: item order, the museum, link host and
  licence of each source, the image names, the era of the date) and is named `<region>-<era>.json` after its own fields;
- every item's two images exist, are WebP files, the 960 px one has the item's `width` and `height`, and the 240 px one is the
  same shape with its longer side at most 240 px;
- no image is left without an item, and every file in the folder is a shard, `sources.json`, `coverage.json` or an image;
- `sources.json` is a valid `Source` document and lists every source a shard names.

**Where the bytes count.** The shards are a few hundred KB and count in the total cap with the other files that are not events. The
images, like `media/`, are served from R2 and have a budget of their own, `budget.DRESS_IMAGE_CAP` (200 MB), outside the total cap
(`budget.check`). The harvest checks the same cap before it writes a shard.

The Met and Cleveland records of `sources.json` go into the published `sources.json` through `source_records`, so the credits
dialog names both museums and what was changed (the scaled copies).
"""

import json
import shutil
from pathlib import Path

from PIL import Image, UnidentifiedImageError

from pipeline import canonical
from pipeline.fetch.sources import DRESS_IDS, ROOT
from pipeline.schema import validate_document, validate_file

from . import budget

FOLDER = "dress"
IMG_FOLDER = f"{FOLDER}/img"
SOURCE_DIR = ROOT / "data" / "dress-out" / "dress"
FIXTURES_DIR = ROOT / "fixtures" / "dress"
SOURCES_FILE = "sources.json"
COVERAGE_FILE = "coverage.json"
THUMB_PX = 240
ERRORS_SHOWN = 5


class DressError(Exception):
    pass


def source_dir(snapshot: bool) -> Path:
    """The harvest folder a build reads: the local harvest for a snapshot build (it may not exist), the committed test shard of
    `fixtures/dress/` otherwise."""
    return SOURCE_DIR if snapshot else FIXTURES_DIR


def _shard_files(src: Path) -> list[Path]:
    return [p for p in sorted(src.glob("*.json")) if p.name not in (SOURCES_FILE, COVERAGE_FILE)]


def present(src: Path | None) -> bool:
    """True when `src` holds a harvest with at least one shard. A folder with files but no shard is an error, not an absence:
    it is a harvest that went wrong, and publishing nothing would hide it."""
    if src is None or not src.is_dir():
        return False
    if _shard_files(src):
        return True
    if any(src.iterdir()):
        raise DressError(f"{src} holds files but no shard: a half-written or broken harvest (remove the folder or run "
                         "`python -m pipeline.dress.harvest` again)")
    return False


def locate(snapshot: bool, dress_dir: Path | None = None, skip: bool = False) -> Path | None:
    """The harvest folder a build reads. A snapshot build must have one: with none it fails, unless `skip` (`--no-dress`) says
    the build goes without clothing on purpose. A fixtures build reads the committed test shard. `dress_dir` names another."""
    src = dress_dir if dress_dir is not None else source_dir(snapshot)
    if skip:
        return None
    if snapshot and not present(src):
        raise DressError(f"no clothing harvest at {src}: run `python -m pipeline.dress.harvest`, or build with --no-dress to "
                         "publish no clothing section")
    return src


def source_records(src: Path | None) -> list[dict]:
    """The finished `Source` records of the harvest in `src` (the Met and Cleveland), or none when there is no harvest."""
    if not present(src):
        return []
    path = src / SOURCES_FILE
    if not path.is_file():
        raise DressError(f"{path} is missing: a harvest writes it with the shards")
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise DressError(f"{path} is not UTF-8 JSON ({e})") from None
    errors = validate_document(doc)
    if errors:
        raise DressError(f"{path} is not a valid Source document: {errors[:3]}")
    return _checked_records(doc["records"], path, src == FIXTURES_DIR)


def _checked_records(records: list[dict], path: Path, fixtures: bool) -> list[dict]:
    """The records a harvest may credit: the two museums (the schema already refuses an id twice), under CC0 1.0, with the code that says the images were scaled
    (and `fixture_cut` before it in the test shard only)."""
    want = ["fixture_cut", "object_images_resized"] if fixtures else ["object_images_resized"]
    problems = []
    for r in records:
        if r["id"] not in DRESS_IDS:
            problems.append(f"{r['id']} is not the Met or Cleveland")
        if r.get("license") != "CC0-1.0":
            problems.append(f"{r['id']} is {r.get('license')}, not CC0-1.0")
        if r.get("changes") != want:
            problems.append(f"{r['id']} changes are {r.get('changes')}, not {want}")
    if problems:
        raise DressError(f"{path}: {'; '.join(problems)} (an old harvest wrote photo_resized: run it again)")
    return records


def thumb_size(width: int, height: int) -> tuple[int, int]:
    """The size of a thumbnail file: the 960 px image's shape, its longer side 240, but never larger than the image (the harvest
    does not scale a small picture up; 162x192 stays 162x192). The app's `thumbSize` (`panels/dress/shard.ts`) draws the same shape
    at a longer side of 240, so the box has the file's shape either way."""
    k = min(1.0, THUMB_PX / max(width, height))
    return max(1, round(width * k)), max(1, round(height * k))


def _image_problems(path: Path, want: tuple[int, int] | None, thumb: bool) -> list[str]:
    try:
        with Image.open(path) as im:
            if im.format != "WEBP":
                return [f"{path.name} is {im.format}, not WebP"]
            size = im.size
    except (OSError, UnidentifiedImageError):
        return [f"{path.name} is not an image"]
    if thumb:
        if max(size) > THUMB_PX:
            return [f"{path.name} is {size[0]}x{size[1]}, over {THUMB_PX} px"]
        if want is not None and any(abs(a - b) > 1 for a, b in zip(size, want)):
            return [f"{path.name} is {size[0]}x{size[1]}, but the shape of its item makes {want[0]}x{want[1]} (within 1 px)"]
    elif want is not None and size != want:
        return [f"{path.name} is {size[0]}x{size[1]}, but its item says {want[0]}x{want[1]}"]
    return []


def check(src: Path) -> dict:
    """Fails with every problem of the harvest in `src`. Returns `{"shards", "items", "images", "imageBytes", "jsonBytes"}`."""
    problems: list[str] = []
    records = source_records(src)
    known = {r["id"] for r in records}
    used: set[str] = set()
    items = 0
    shards = _shard_files(src)
    for path in shards:
        try:
            doc = json.loads(path.read_text(encoding="utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            problems.append(f"{path.name} is not UTF-8 JSON")
            continue
        errors = validate_file("DressShard", doc)
        if errors:
            problems += [f"{path.name}: {e['kind']} at {e['path'] or '/'}: {e['message']}" for e in errors[:ERRORS_SHOWN]]
            continue
        if path.name != f"{doc['region']}-{doc['era']}.json":
            problems.append(f"{path.name} is named after another cell than its own, {doc['region']}-{doc['era']}")
        missing = [s for s in doc["sources"] if s not in known]
        if missing:
            problems.append(f"{path.name} names {', '.join(missing)}, which sources.json does not list")
        for item in doc["items"]:
            items += 1
            for key, thumb in (("thumb", True), ("image", False)):
                file = src / item[key]
                if not file.is_file():
                    problems.append(f"{path.name}: {item['id']} has no file {item[key]}")
                    continue
                used.add(item[key])
                want = thumb_size(item["width"], item["height"]) if thumb else (item["width"], item["height"])
                problems += [f"{path.name}: {p}" for p in _image_problems(file, want, thumb)]
    img = src / "img"
    entries = sorted(img.iterdir()) if img.is_dir() else []
    for p in entries:
        if p.is_symlink() or not p.is_file():
            problems.append(f"img/{p.name} is {'a link' if p.is_symlink() else 'a folder'}: only plain image files may be in img/")
    files = [p for p in entries if p.is_file() and not p.is_symlink()]
    for p in files:
        if f"img/{p.name}" not in used:
            problems.append(f"img/{p.name} belongs to no item")
    for p in sorted(src.iterdir()):
        if p.is_symlink():
            problems.append(f"{p.name} is a link: only plain files may be in a harvest")
        elif p.is_dir() and p.name != "img":
            problems.append(f"{p.name}/ is not part of a harvest")
        elif p.is_file() and p.suffix != ".json":
            problems.append(f"{p.name} is not a shard or a record file")
    image_bytes = sum(p.stat().st_size for p in files)
    if image_bytes > budget.DRESS_IMAGE_CAP:
        problems.append(f"the images are {image_bytes:,} B, over the {budget.DRESS_IMAGE_CAP:,} B cap (budget.DRESS_IMAGE_CAP)")
    if problems:
        shown = "; ".join(problems[:ERRORS_SHOWN]) + (f"; and {len(problems) - ERRORS_SHOWN} more" if len(problems) > ERRORS_SHOWN else "")
        raise DressError(f"{len(problems)} clothing data problems: {shown}")
    return {"shards": len(shards), "items": items, "images": len(files), "imageBytes": image_bytes,
            "jsonBytes": sum(p.stat().st_size for p in shards)}


def publish(out: Path, src: Path | None) -> dict:
    """Checks the harvest in `src`, then copies its shards and images into `out/dress/`. With no harvest it writes nothing and
    returns zero counts. Raises `DressError` with every problem found."""
    if not present(src):
        return {"shards": 0, "items": 0, "images": 0, "imageBytes": 0, "jsonBytes": 0}
    counts = check(src)
    for path in _shard_files(src):
        canonical.write(out / FOLDER / path.name, json.loads(path.read_text(encoding="utf-8")))
    (out / IMG_FOLDER).mkdir(parents=True, exist_ok=True)
    for path in sorted((src / "img").iterdir()):
        shutil.copyfile(path, out / IMG_FOLDER / path.name)
    counts["jsonBytes"] = sum(p.stat().st_size for p in (out / FOLDER).glob("*.json"))
    return counts


def report_line(counts: dict) -> str:
    if not counts["shards"]:
        return f"{FOLDER}/: no clothing harvest in this build"
    return (f"{FOLDER}/: {counts['shards']} shards with {counts['items']} objects, {counts['jsonBytes']:,} B; {counts['images']} images, "
            f"{counts['imageBytes']:,} B of the {budget.DRESS_IMAGE_CAP:,} B image budget, outside the total cap")
