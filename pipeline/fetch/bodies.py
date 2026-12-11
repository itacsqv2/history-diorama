"""Raw response bodies on disk, 100 to a `.jsonl` file (issue #49).

Each line is one request: `{"body": <the response text>, "key": <request key>, "url": <request URL>}`
in canonical JSON. The body is the response's UTF-8 text unchanged, so the bytes the service sent
can be recovered exactly. Lines are appended and flushed one at a time, so memory holds one body at
most and an interrupted refresh keeps every finished request.

`load()` reads what an earlier run left: the keys already done, and a last line cut short by a crash,
which it removes. That is what `--resume` relies on.

A resumed run can find bodies it no longer wants, for example batches of an item set that has since
changed. The fetch stages put every key they ask for in the store's plan (`want()`), and `files()`
first rewrites the store to hold only planned keys, so a stale body never enters the archive.
"""

import json
import os
from pathlib import Path

from pipeline import atomic, canonical

PER_FILE = 100


class BodyStore:
    def __init__(self, root: Path, rel_dir: str, name: str, per_file: int = PER_FILE, log=None):
        self.root, self.rel_dir, self.name, self.per_file = root, rel_dir, name, per_file
        self.log = log or (lambda *a: None)
        self.keys: set[str] = set()
        self.planned: set[str] = set()
        self._paths: list[Path] = []
        self._in_last = 0
        self._lines = 0  # stored lines; more than `len(keys)` when a key is stored twice

    def _path(self, n: int) -> Path:
        return self.root / self.rel_dir / f"{self.name}-{n:04d}.jsonl"

    def load(self) -> "BodyStore":
        n = 1
        while self._path(n).is_file():
            path = self._path(n)
            good, count = 0, 0
            with open(path, "rb") as fh:
                for line in fh:
                    if not line.endswith(b"\n"):
                        break
                    try:
                        key = json.loads(line)["key"]
                    except (ValueError, KeyError, TypeError):
                        break
                    self.keys.add(key)
                    good += len(line)
                    count += 1
                    self._lines += 1
            if good != path.stat().st_size:
                with open(path, "r+b") as fh:
                    fh.truncate(good)
            self._paths.append(path)
            self._in_last = count
            n += 1
        return self

    def done(self, key: str) -> bool:
        return key in self.keys

    def want(self, key: str) -> bool:
        """Puts `key` in this run's plan. True when its body still has to be fetched."""
        self.planned.add(key)
        return key not in self.keys

    def add(self, key: str, url: str, body: bytes) -> None:
        if not self._paths or self._in_last >= self.per_file:
            self._paths.append(self._path(len(self._paths) + 1))
            self._paths[-1].parent.mkdir(parents=True, exist_ok=True)
            self._in_last = 0
        line = canonical.dumps({"body": body.decode("utf-8"), "key": key, "url": url}) + "\n"
        with open(self._paths[-1], "ab") as fh:
            fh.write(line.encode("utf-8"))
            fh.flush()
            os.fsync(fh.fileno())
        self._in_last += 1
        self._lines += 1
        self.keys.add(key)
        self.planned.add(key)

    def planned_bodies(self):
        """`(key, url, parsed body)` for the planned keys as stored, without rewriting the files.

        For reads while a stage still plans: `files()` would drop bodies a later step of the stage wants.
        """
        return ((k, u, b) for k, u, b in iter_bodies(self._paths) if k in self.planned)

    def files(self) -> list[str]:
        """Archive paths of the store's files, relative to the snapshot root, holding only planned keys.

        Call it once the store's plan is complete. When the store holds a key outside the plan, or a key
        twice, it first rewrites the store's files with the first line of each planned key, in stored
        order, `per_file` lines to a file. A stale body is dropped from disk too.
        """
        if self.keys - self.planned or self._lines != len(self.keys):
            self._compact()
        return [p.relative_to(self.root).as_posix() for p in self._paths if p.stat().st_size > 0]

    def _compact(self) -> None:
        # The kept lines go to temporary files first. Each then replaces the old file of the same number,
        # and the old files past the new count are removed last. A crash at any point leaves a store that
        # `load()` reads, at worst with a key twice, which the next `files()` call removes.
        tmp: list[Path] = []
        kept: set[str] = set()
        out = None

        def close(fh) -> None:
            fh.flush()
            os.fsync(fh.fileno())
            fh.close()

        try:
            for path in self._paths:
                with open(path, "rb") as fh:
                    for line in fh:
                        key = json.loads(line)["key"]
                        if key not in self.planned or key in kept:
                            continue
                        if out is None or len(kept) % self.per_file == 0:
                            if out is not None:
                                close(out)
                            tmp.append(self._path(len(tmp) + 1).with_suffix(".jsonl.compact"))
                            out = open(tmp[-1], "wb")
                        out.write(line)
                        kept.add(key)
        finally:
            if out is not None and not out.closed:
                close(out)
        old = self._paths
        self._paths = [self._path(n) for n in range(1, len(tmp) + 1)]
        for src, dest in zip(tmp, self._paths):
            atomic.replace(src, dest)
        for path in reversed(old[len(tmp):]):
            path.unlink()
        self.log(f"  {self.name}: dropped {self._lines - len(kept)} stored bodies the plan does not ask for")
        self.keys = kept
        self._lines = len(kept)
        self._in_last = len(kept) - (len(tmp) - 1) * self.per_file if tmp else 0


def iter_bodies(paths):
    """`(key, url, parsed body)` for every line of the given `.jsonl` files, one line in memory at a time."""
    for path in paths:
        with open(path, "rb") as fh:
            for line in fh:
                record = json.loads(line)
                yield record["key"], record["url"], json.loads(record["body"])
