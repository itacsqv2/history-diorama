"""`npm run data`, snapshot step: download through a loopback server, check, extract (design 3.5).

The real release asset is not used here: every case serves a small archive from 127.0.0.1.
"""

import hashlib
import io
import tarfile
from pathlib import Path

import pytest

from pipeline import build
from pipeline.fetch import archive, snapshot
from pipeline.fetch.http import FetchError, download
from pipeline.fetch.sources import FIXTURES, NOTICE_FILE, read_fixtures_lock, write_json
from pipeline.tests.loopback import Loopback

NO_SLEEP = {"sleep": lambda s: None}


def make_files(root: Path, files: dict[str, bytes]) -> dict[str, dict]:
    out = {}
    for rel, data in files.items():
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_bytes(data)
        out[rel] = {"path": rel, "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}
    return out


def raw_tar(members: dict[str, bytes]) -> bytes:
    """An archive written member by member, without the checks of `archive.create`."""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:zst") as tar:
        for name, data in members.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    return buf.getvalue()


def lock_for(url: str, data: bytes, files: dict[str, dict]) -> dict:
    return {
        "lockVersion": 1,
        "snapshot": {"id": "test-snap", "tag": "data-test", "asset": "test.tar.zst", "url": url,
                     "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data), "files": []},
        "sources": [{"id": "src:test", "files": list(files.values())}],
    }


def test_download_and_extract_a_good_archive(tmp_path):
    files = make_files(tmp_path / "src", {"a/one.json": b'{"x":1}\n', "b/two.txt": "Đại Việt\n".encode()})
    archive.create(tmp_path / "src", list(files), tmp_path / "made.tar.zst")
    data = (tmp_path / "made.tar.zst").read_bytes()
    with Loopback({"/snap.tar.zst": [(200, {}, data)]}) as server:
        lock = lock_for(f"{server.url}/snap.tar.zst", data, files)
        path = snapshot.fetch(lock, tmp_path / "cache", **NO_SLEEP)
        out = snapshot.extract(lock, path, tmp_path / "raw")
        assert (out / "b" / "two.txt").read_text(encoding="utf-8") == "Đại Việt\n"
        # A cached archive with the locked sha256 is reused, not downloaded again.
        snapshot.fetch(lock, tmp_path / "cache", **NO_SLEEP)
        assert len(server.requests) == 1
        assert server.requests[0]["headers"]["User-Agent"].startswith("DIORAMA-data-refresh/")


def test_archive_bytes_do_not_depend_on_file_times(tmp_path):
    files = make_files(tmp_path / "src", {"z.txt": b"z", "a.txt": b"a"})
    archive.create(tmp_path / "src", list(files), tmp_path / "one.tar.zst")
    (tmp_path / "src" / "a.txt").touch()
    archive.create(tmp_path / "src", list(reversed(list(files))), tmp_path / "two.tar.zst")
    assert (tmp_path / "one.tar.zst").read_bytes() == (tmp_path / "two.tar.zst").read_bytes()


def test_checksum_mismatch_deletes_the_file_and_is_not_retried(tmp_path):
    with Loopback({"/snap": [(200, {}, b"the lockeD bytes")]}) as server:
        lock = lock_for(f"{server.url}/snap", b"the locked bytes", {})
        with pytest.raises(FetchError, match="does not match the locked"):
            snapshot.fetch(lock, tmp_path, **NO_SLEEP)
        assert len(server.requests) == 1
    assert list(tmp_path.iterdir()) == []


def test_a_missing_asset_names_the_url_and_the_refresh_command(tmp_path):
    with Loopback({}) as server:
        lock = lock_for(f"{server.url}/gone.tar.zst", b"x", {})
        with pytest.raises(FetchError) as e:
            snapshot.fetch(lock, tmp_path, **NO_SLEEP)
    assert f"{server.url}/gone.tar.zst" in str(e.value) and "npm run data:refresh" in str(e.value)


def test_a_truncated_download_is_retried_three_times_then_fails(tmp_path):
    with Loopback({"/snap": [(200, {}, b"half", 100)]}) as server:
        with pytest.raises(FetchError, match="gave up after 3 tries"):
            download(f"{server.url}/snap", tmp_path / "snap", **NO_SLEEP)
        assert len(server.requests) == 3
    assert list(tmp_path.iterdir()) == []


def test_a_truncated_download_that_recovers_succeeds(tmp_path):
    body = b"0123456789"
    with Loopback({"/snap": [(200, {}, body[:4], 10), (200, {}, body)]}) as server:
        got = download(f"{server.url}/snap", tmp_path / "snap", hashlib.sha256(body).hexdigest(), **NO_SLEEP)
        assert len(server.requests) == 2
    assert got["bytes"] == 10 and (tmp_path / "snap").read_bytes() == body


def test_a_body_past_the_locked_size_is_aborted_and_not_retried(tmp_path):
    # No Content-Length: the stream itself is cut off at the cap. With one over the cap: refused at once.
    with Loopback({"/big": [(200, {}, b"x" * 50, None)], "/declared": [(200, {}, b"x" * 50)]}) as server:
        with pytest.raises(FetchError, match="more than the locked 10 bytes"):
            download(f"{server.url}/big", tmp_path / "big", max_bytes=10, **NO_SLEEP)
        with pytest.raises(FetchError, match="Content-Length 50 is over the locked 10 bytes"):
            download(f"{server.url}/declared", tmp_path / "declared", max_bytes=10, **NO_SLEEP)
        assert len(server.requests) == 2
    assert list(tmp_path.iterdir()) == []


def test_a_non_numeric_content_length_fails_at_once_and_leaves_no_part_file(tmp_path):
    with Loopback({"/odd": [(200, {"Content-Length": "abc"}, b"x" * 8, None)]}) as server:
        with pytest.raises(FetchError, match="Content-Length 'abc' is not a number"):
            download(f"{server.url}/odd", tmp_path / "odd", **NO_SLEEP)
        assert len(server.requests) == 1
    assert list(tmp_path.iterdir()) == []


def test_the_snapshot_download_is_capped_at_the_locked_size(tmp_path):
    with Loopback({"/snap": [(200, {}, b"y" * 64)]}) as server:
        lock = lock_for(f"{server.url}/snap", b"z" * 16, {})
        with pytest.raises(FetchError, match="over the locked 16 bytes"):
            snapshot.fetch(lock, tmp_path, **NO_SLEEP)
    assert list(tmp_path.iterdir()) == []


def test_an_unexpected_member_fails_extraction(tmp_path):
    files = make_files(tmp_path / "src", {"a.txt": b"a"})
    (tmp_path / "x.tar.zst").write_bytes(raw_tar({"a.txt": b"a", "extra.txt": b"e"}))
    with pytest.raises(archive.ArchiveError, match="unexpected member 'extra.txt'"):
        archive.extract(tmp_path / "x.tar.zst", files, tmp_path / "out")
    assert not (tmp_path / "out").exists()


@pytest.mark.parametrize("name", ["../evil.txt", "/abs.txt", "a/../../evil.txt", "C:/evil.txt", "a\\..\\evil.txt"])
def test_path_traversal_fails_extraction(tmp_path, name):
    (tmp_path / "x.tar.zst").write_bytes(raw_tar({name: b"evil"}))
    with pytest.raises(archive.ArchiveError, match="unsafe member path"):
        archive.extract(tmp_path / "x.tar.zst", {name: {"sha256": "0" * 64, "bytes": 4}}, tmp_path / "deep" / "out")
    assert not (tmp_path / "evil.txt").exists() and not (tmp_path / "deep" / "evil.txt").exists()


def test_a_member_that_differs_from_the_lock_fails_extraction(tmp_path):
    files = make_files(tmp_path / "src", {"a.txt": b"a"})
    (tmp_path / "x.tar.zst").write_bytes(raw_tar({"a.txt": b"b"}))
    with pytest.raises(archive.ArchiveError, match="does not match the lock"):
        archive.extract(tmp_path / "x.tar.zst", files, tmp_path / "out")


def test_a_missing_member_fails_extraction(tmp_path):
    files = make_files(tmp_path / "src", {"a.txt": b"a", "b.txt": b"b"})
    (tmp_path / "x.tar.zst").write_bytes(raw_tar({"a.txt": b"a"}))
    with pytest.raises(archive.ArchiveError, match="archive lacks b.txt"):
        archive.extract(tmp_path / "x.tar.zst", files, tmp_path / "out")


def test_a_truncated_archive_fails_extraction(tmp_path):
    files = make_files(tmp_path / "src", {"a.txt": b"a" * 100_000})
    archive.create(tmp_path / "src", list(files), tmp_path / "x.tar.zst")
    data = (tmp_path / "x.tar.zst").read_bytes()
    (tmp_path / "x.tar.zst").write_bytes(data[: len(data) // 2])
    with pytest.raises(archive.ArchiveError):
        archive.extract(tmp_path / "x.tar.zst", files, tmp_path / "out")


def test_npm_run_data_builds_from_a_served_snapshot(tmp_path, stub_tiles):
    # The `npm run data` path end to end, with the committed fixtures packed as the snapshot.
    fixtures = read_fixtures_lock()
    members = [f["path"] for e in fixtures["sources"] for f in e["files"]] + [NOTICE_FILE]
    archive.create(FIXTURES, members, tmp_path / "snap.tar.zst")
    data = (tmp_path / "snap.tar.zst").read_bytes()
    with Loopback({"/snap.tar.zst": [(200, {}, data)]}) as server:
        lock = {
            "lockVersion": 1,
            "snapshot": {"id": "test-snap", "tag": "data-test", "asset": "snap.tar.zst",
                         "url": f"{server.url}/snap.tar.zst", "sha256": hashlib.sha256(data).hexdigest(),
                         "bytes": len(data), "files": fixtures["snapshot"]["files"]},
            "sources": fixtures["sources"],
        }
        write_json(tmp_path / "sources.lock.json", lock)
        args = ["--snapshot", "--lock", str(tmp_path / "sources.lock.json"), "--cache", str(tmp_path / "cache"),
                "--raw", str(tmp_path / "raw"), "--out", str(tmp_path / "out"), "--no-dress"]
        assert build.main(args) == 0
    assert (tmp_path / "raw" / "test-snap" / "cliopatria" / "cliopatria.geojson.zip").is_file()
    assert (tmp_path / "out" / "basemap" / "land.geojson").is_file()


def test_npm_run_data_without_a_lock_names_the_refresh_command(tmp_path, capsys):
    assert build.main(["--snapshot", "--lock", str(tmp_path / "none.json"), "--out", str(tmp_path / "out")]) == 1
    assert "npm run data:refresh" in capsys.readouterr().err


# --- extract(only=True): a subset of a snapshot (#69's redirect source) --------------------------------


@pytest.mark.parametrize("name", ["../evil.txt", "/abs.txt", "C:/evil.txt", "a\\..\\evil.txt"])
def test_only_still_fails_on_an_unsafe_member_it_does_not_want(tmp_path, name):
    files = make_files(tmp_path / "src", {"a.txt": b"a"})
    (tmp_path / "x.tar.zst").write_bytes(raw_tar({"a.txt": b"a", name: b"evil"}))
    with pytest.raises(archive.ArchiveError, match="unsafe member path"):
        archive.extract(tmp_path / "x.tar.zst", files, tmp_path / "deep" / "out", only=True)
    assert not (tmp_path / "deep" / "out").exists() and not (tmp_path / "evil.txt").exists()


def symlink_tar(name: str, target: str) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:zst") as tar:
        info = tarfile.TarInfo(name)
        info.type, info.linkname = tarfile.SYMTYPE, target
        tar.addfile(info)
    return buf.getvalue()


@pytest.mark.parametrize("case, data, match", [
    ("symlink", None, "is not a regular file"),
    ("size", {"a.txt": b"ab", "other.txt": b"o"}, "2 bytes, the lock says 1"),
    ("sha256", {"a.txt": b"b", "other.txt": b"o"}, "does not match the lock"),
])
def test_only_fails_on_a_wanted_member_that_is_a_link_or_differs_from_the_lock(tmp_path, case, data, match):
    files = make_files(tmp_path / "src", {"a.txt": b"a"})
    (tmp_path / "x.tar.zst").write_bytes(symlink_tar("a.txt", "/etc/passwd") if data is None else raw_tar(data))
    with pytest.raises(archive.ArchiveError, match=match):
        archive.extract(tmp_path / "x.tar.zst", files, tmp_path / "out", only=True)
    assert not (tmp_path / "out").exists()


def test_only_fails_when_a_wanted_member_is_missing_and_skips_the_rest(tmp_path):
    files = make_files(tmp_path / "src", {"a.txt": b"a", "b.txt": b"b"})
    (tmp_path / "x.tar.zst").write_bytes(raw_tar({"a.txt": b"a", "other.txt": b"o"}))
    with pytest.raises(archive.ArchiveError, match="archive lacks b.txt"):
        archive.extract(tmp_path / "x.tar.zst", files, tmp_path / "out", only=True)
    assert not (tmp_path / "out").exists()
    del files["b.txt"]
    archive.extract(tmp_path / "x.tar.zst", files, tmp_path / "out", only=True)
    assert sorted(p.name for p in (tmp_path / "out").iterdir()) == ["a.txt"]


# --- The committed fixtures match their lock ---------------------------------------------------------

def test_every_fixture_file_matches_its_fixtures_lock_entry():
    # Twice a PR changed a fixture file (`LICENSES/ATTRIBUTION.md`, the photos) and left its lock entry stale, and only the
    # slow snapshot test noticed, after the merge. This is the cheap check, on every file the lock lists.
    lock = read_fixtures_lock()
    entries = [(e["id"], f) for e in lock["sources"] for f in e["files"]] + [("snapshot", f) for f in lock["snapshot"]["files"]]
    stale = []
    for owner, f in entries:
        path = FIXTURES / f["path"]
        if not path.is_file():
            stale.append(f"{f['path']} ({owner}): missing")
            continue
        data = path.read_bytes()
        if len(data) != f["bytes"] or hashlib.sha256(data).hexdigest() != f["sha256"]:
            stale.append(f"{f['path']} ({owner}): {len(data)} bytes, sha256 {hashlib.sha256(data).hexdigest()}; the lock says "
                         f"{f['bytes']} bytes, {f['sha256']}")
    assert not stale, (
        "fixtures/raw differs from fixtures/raw/fixtures.lock.json. Cut the fixtures again with "
        "`python -m pipeline.fetch.cut_fixtures`, or, for a file you changed by hand, write its new size and sha256 into the lock "
        "entry. Stale: " + "; ".join(stale)
    )
