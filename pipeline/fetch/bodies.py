"""Raw response bodies on disk, 100 to a `.jsonl` file (issue #49).

Each line is one request: `{"body": <the response text>, "key": <request key>, "url": <request URL>}`
in canonical JSON. The body is the response's UTF-8 text unchanged, so the bytes the service sent
can be recovered exactly. Lines are appended and flushed one at a time, so memory holds one body at
most and an interrupted refresh keeps every finished request.

`load()` reads what an earlier run left: the keys already done, and a last line cut short by a crash,
which it removes. That is what `--resume` relies on.
"""

import json
import os
from pathlib import Path

from pipeline import canonical

PER_FILE = 100


class BodyStore:
    def __init__(self, root: Path, rel_dir: str, name: str, per_file: int = PER_FILE):
        self.root, self.rel_dir, self.name, self.per_file = root, rel_dir, name, per_file
        self.keys: set[str] = set()
        self._paths: list[Path] = []
        self._in_last = 0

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
            if good != path.stat().st_size:
                with open(path, "r+b") as fh:
                    fh.truncate(good)
            self._paths.append(path)
            self._in_last = count
            n += 1
        return self

    def done(self, key: str) -> bool:
        return key in self.keys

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
        self.keys.add(key)

    def files(self) -> list[str]:
        """Archive paths of the store's files, relative to the snapshot root."""
        return [p.relative_to(self.root).as_posix() for p in self._paths if p.stat().st_size > 0]


def iter_bodies(paths):
    """`(key, url, parsed body)` for every line of the given `.jsonl` files, one line in memory at a time."""
    for path in paths:
        with open(path, "rb") as fh:
            for line in fh:
                record = json.loads(line)
                yield record["key"], record["url"], json.loads(record["body"])
