"""Shared test setup.

Every Python test runs with the network blocked except loopback (design 3.5; `pipeline/offline.py`).
One real fixture build is shared by the tests that read its output (`fixture_build`), because GDAL's
tile writing takes about a minute. Tests that check only build plumbing stub the tiles (`stub_tiles`).
The determinism test keeps its own two real builds.
"""

from pathlib import Path

import pytest

from pipeline import build, offline
from pipeline.fetch.sources import FIXTURES, read_fixtures_lock
from pipeline.polities import era


@pytest.fixture(autouse=True)
def _offline():
    offline.install()
    yield


@pytest.fixture(scope="session")
def fixture_build(tmp_path_factory) -> tuple[Path, list[str]]:
    """`(out, written files)` of one real fixture build. Read it; never write into it."""
    out = tmp_path_factory.mktemp("fixture-build") / "data"
    offline.install()
    written = build.build(read_fixtures_lock(), FIXTURES, out)
    return out, [p.as_posix() for p in written]


@pytest.fixture
def stub_tiles(monkeypatch):
    """Replaces GDAL's tile writing with an empty file, for tests of build plumbing only."""
    def write_tiles(path: Path, copies) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"")
    monkeypatch.setattr(era, "write_tiles", write_tiles)
