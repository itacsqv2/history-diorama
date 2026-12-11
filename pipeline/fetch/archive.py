"""The snapshot archive: a `.tar.zst` built and read with the Python 3.14 standard library.

Members are regular files only, sorted by path, with mtime 0, mode 0644 and no owner, so the same
files always give the same archive bytes. Extraction trusts nothing in the archive: every member
must be a regular file the lock names, at a safe relative path, with the locked size and sha256.
"""

import hashlib
import os
import shutil
import tarfile
from compression.zstd import ZstdError
from pathlib import Path, PurePosixPath

from pipeline import atomic

ZSTD_LEVEL = 10
CHUNK = 1 << 20


class ArchiveError(Exception):
    pass


def create(root: Path, paths: list[str], dest: Path) -> None:
    """Writes the files at `root/<path>` into `dest`, in sorted path order."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + ".part")
    with tarfile.open(tmp, "w:zst", level=ZSTD_LEVEL, format=tarfile.PAX_FORMAT) as tar:
        for rel in sorted(paths):
            # Streamed from disk: a snapshot member can be larger than free memory.
            with open(root / rel, "rb") as fh:
                info = tarfile.TarInfo(rel)
                info.size, info.mtime, info.mode = os.fstat(fh.fileno()).st_size, 0, 0o644
                info.uid = info.gid = 0
                info.uname = info.gname = ""
                tar.addfile(info, fh)
    atomic.replace(tmp, dest)


def safe_member_path(name: str) -> PurePosixPath:
    p = PurePosixPath(name)
    if not name or "\\" in name or p.is_absolute() or ".." in p.parts or ":" in name or str(p) != name:
        raise ArchiveError(f"unsafe member path {name!r}")
    return p


def extract(archive: Path, expected: dict[str, dict], dest: Path, *, only: bool = False) -> None:
    """Extracts `archive` into a fresh `dest`, checking each member against `expected[path]`.

    `expected` maps a relative path to `{"sha256", "bytes"}`. Any other member, a link, a directory,
    an unsafe path, a duplicate, a size or checksum mismatch, or a missing file fails the extraction
    and leaves `dest` untouched. With `only`, a member `expected` does not name is skipped instead of
    failing, so a caller can take a few locked members out of a whole snapshot (#69's redirect source).
    """
    tmp = dest.with_name(dest.name + ".part")
    shutil.rmtree(tmp, ignore_errors=True)
    seen: set[str] = set()
    try:
        with tarfile.open(archive, "r:zst") as tar:
            for member in tar:
                rel = safe_member_path(member.name)
                if only and member.name not in expected:
                    continue
                if not member.isreg():
                    raise ArchiveError(f"member {member.name!r} is not a regular file")
                if member.name not in expected:
                    raise ArchiveError(f"unexpected member {member.name!r}: the lock does not name it")
                if member.name in seen:
                    raise ArchiveError(f"member {member.name!r} appears twice")
                seen.add(member.name)
                want = expected[member.name]
                if member.size != want["bytes"]:
                    raise ArchiveError(f"{member.name}: {member.size} bytes, the lock says {want['bytes']}")
                out = tmp.joinpath(*rel.parts)
                out.parent.mkdir(parents=True, exist_ok=True)
                h = hashlib.sha256()
                with tar.extractfile(member) as src, open(out, "wb") as dst:
                    while chunk := src.read(CHUNK):
                        h.update(chunk)
                        dst.write(chunk)
                digest = h.hexdigest()
                if digest != want["sha256"]:
                    raise ArchiveError(f"{member.name}: sha256 {digest} does not match the lock")
        missing = sorted(set(expected) - seen)
        if missing:
            raise ArchiveError(f"archive lacks {', '.join(missing)}")
    except (tarfile.TarError, ZstdError, EOFError, OSError) as e:
        shutil.rmtree(tmp, ignore_errors=True)
        raise ArchiveError(f"{archive}: {type(e).__name__}: {e}") from e
    except ArchiveError:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    shutil.rmtree(dest, ignore_errors=True)
    atomic.replace(tmp, dest)
