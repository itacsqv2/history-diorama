"""`npm run data:refresh` failure paths (design 3.5): a failed refresh exits 1 and leaves the lock unchanged.

No test here reaches a source: `fetch_all` and `publish` are replaced.
"""

import shutil

import pytest

from pipeline.fetch import refresh
from pipeline.fetch.http import FetchError
from pipeline.fetch.sources import FIXTURES, read_fixtures_lock


@pytest.fixture
def old_lock(tmp_path):
    path = tmp_path / "sources.lock.json"
    path.write_bytes(b'{"lockVersion": 1, "previous": true}\n')
    return path


def run(tmp_path, lock):
    return refresh.main(["--date", "2026-12-31", "--lock", str(lock), "--cache", str(tmp_path / "cache")])


def test_a_failed_fetch_exits_1_and_leaves_the_lock_unchanged(tmp_path, old_lock, monkeypatch, capsys):
    before = old_lock.read_bytes()

    def failing_fetch(*args, **kwargs):
        raise FetchError("https://www.wikidata.org/w/api.php: HTTP 503 (gave up after 5 tries)")

    monkeypatch.setattr(refresh, "fetch_all", failing_fetch)
    assert run(tmp_path, old_lock) == 1
    assert old_lock.read_bytes() == before
    assert "data:refresh FAILED: https://www.wikidata.org/w/api.php: HTTP 503" in capsys.readouterr().err


def test_a_failed_publish_exits_1_and_leaves_the_lock_unchanged(tmp_path, old_lock, monkeypatch, capsys):
    before = old_lock.read_bytes()
    entries = read_fixtures_lock()["sources"]

    def fixture_fetch(raw, *args, **kwargs):
        # Real files with real lock entries, so the archive step runs for real.
        shutil.copytree(FIXTURES, raw)
        return entries

    def failing_publish(cmd, snap, check_dir):
        assert "--prerelease" in cmd
        raise FetchError(f"{snap['url']}: sha256 differs from the locked {snap['sha256']}")

    monkeypatch.setattr(refresh, "fetch_all", fixture_fetch)
    monkeypatch.setattr(refresh, "publish", failing_publish)
    code = refresh.main(["--publish", "--date", "2026-12-31", "--lock", str(old_lock), "--cache", str(tmp_path / "cache")])
    assert code == 1
    assert old_lock.read_bytes() == before
    assert "data:refresh FAILED" in capsys.readouterr().err
    assert (tmp_path / "cache" / "refresh-2026-12-31" / "diorama-raw-2026-12-31.tar.zst").is_file()


def test_without_publish_the_lock_is_written_last(tmp_path, old_lock, monkeypatch):
    entries = read_fixtures_lock()["sources"]
    monkeypatch.setattr(refresh, "fetch_all", lambda raw, *a, **k: (shutil.copytree(FIXTURES, raw), entries)[1])
    monkeypatch.setattr(refresh, "publish", lambda *a: pytest.fail("published without --publish"))
    assert run(tmp_path, old_lock) == 0
    assert '"id": "diorama-raw-2026-12-31"' in old_lock.read_text(encoding="utf-8")
