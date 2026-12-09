"""`npm run data`, first step: download the locked snapshot, check it, extract it.

The archive goes to `data/cache/<asset>`; a cached copy is reused only when its sha256 matches the
lock. The files go to `data/raw/<snapshot id>/`, each checked against the lock on the way out.
"""

from pathlib import Path

from . import archive
from .http import FetchError, NotFound, download, sha256_file
from .sources import ROOT, locked_files

CACHE = ROOT / "data" / "cache"
RAW = ROOT / "data" / "raw"


def fetch(lock: dict, cache: Path = CACHE, **download_options) -> Path:
    snap = lock["snapshot"]
    dest = cache / snap["asset"]
    if dest.is_file() and dest.stat().st_size == snap["bytes"] and sha256_file(dest) == snap["sha256"]:
        return dest
    try:
        download(snap["url"], dest, snap["sha256"], max_bytes=snap["bytes"], **download_options)
    except NotFound as e:
        raise FetchError(f"snapshot {snap['id']} is not at {snap['url']} (HTTP 404). Publish it with "
                         f"`npm run data:refresh -- --publish`, or run `npm run data:refresh` for a new lock") from e
    return dest


def extract(lock: dict, archive_path: Path, raw: Path = RAW) -> Path:
    dest = raw / lock["snapshot"]["id"]
    archive.extract(archive_path, locked_files(lock), dest)
    return dest
