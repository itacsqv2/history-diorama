"""NOAA NCEI earthquakes in the snapshot (issue #52, PR A): fetch, caps, lock entry and `--carry-from`.

No test reaches NOAA. The pages are served by `loopback.py`. Their rows are real HazEL rows: the
recorded answers in `fixtures/raw/calendar/noaa/` (issue #5), regrouped into pages where a test needs
more than one page.
"""

import json
import shutil

import pytest

from pipeline.fetch import archive, noaa, refresh
from pipeline.fetch.http import USER_AGENT, FetchError, RequestCap, sha256_file
from pipeline.fetch.sources import (
    FIXTURES, NOAA_CITATION, NOAA_ID, SOURCES, LockError, locked_files, noaa_citation, read_lock, snapshot_names,
    write_json,
)
from pipeline.tests.loopback import Loopback

CALENDAR = FIXTURES / "calendar" / "noaa"
PATH = "/hazel/hazard-service/api/v1/earthquakes"


def recorded_rows() -> list[dict]:
    """The real rows of the three recorded answers (1498, 1580, 1692), in file order."""
    return [row for year in (1498, 1580, 1692)
            for row in json.loads((CALENDAR / f"earthquakes-{year}.json").read_bytes())["items"]]


def page(items: list[dict], n: int, pages: int, total: int) -> bytes:
    return json.dumps({"items": items, "page": n, "totalPages": pages, "itemsPerPage": 200,
                       "totalItems": total}, separators=(",", ":")).encode()


def two_pages(rows: list[dict] | None = None) -> list[bytes]:
    rows = rows or recorded_rows()
    half = len(rows) // 2
    return [page(rows[:half], 1, 2, len(rows)), page(rows[half:], 2, 2, len(rows))]


def ok(body: bytes) -> tuple:
    return (200, {"Content-Type": "application/json"}, body)


class Pages:
    """Answers by `page` query value, each a list served in order (the last repeats)."""

    def __init__(self, answers: dict[int, list]):
        self.answers = answers
        self.server = Loopback({})
        outer = self
        handler = self.server.server.RequestHandlerClass

        def do_GET(h):
            path, _, query = h.path.partition("?")
            params = dict(p.split("=", 1) for p in query.split("&") if p)
            outer.server.requests.append({"path": path, "query": query, "headers": dict(h.headers)})
            queue = outer.answers.get(int(params.get("page", 0)))
            if path != PATH or not queue:
                h.send_error(404)
                return
            status, headers, body = queue.pop(0) if len(queue) > 1 else queue[0]
            h.send_response(status)
            for k, v in headers.items():
                h.send_header(k, v)
            h.send_header("Content-Length", str(len(body)))
            h.end_headers()
            h.wfile.write(body)

        handler.do_GET = do_GET

    @property
    def api(self) -> str:
        return self.server.url + PATH

    @property
    def requests(self) -> list[dict]:
        return self.server.requests

    def __enter__(self):
        self.server.__enter__()
        return self

    def __exit__(self, *exc):
        self.server.__exit__(*exc)


def quiet_client(**options):
    sleeps: list[float] = []
    client = noaa.client(sleep=sleeps.append, **options)
    return client, sleeps


def test_every_page_is_stored_byte_for_byte_with_its_url(tmp_path):
    bodies = two_pages()
    client, _ = quiet_client()
    with Pages({1: [ok(bodies[0])], 2: [ok(bodies[1])]}) as server:
        files, summary = noaa.fetch(tmp_path, client, 2026, log=lambda *_: None, api=server.api)
    assert summary == {"pages": 2, "rows": len(recorded_rows())}
    assert [f["path"] for f in files] == ["noaa/earthquakes-p001.json", "noaa/earthquakes-p002.json"]
    for f, body in zip(files, bodies):
        assert (tmp_path / f["path"]).read_bytes() == body
        assert f["bytes"] == len(body) and f["sha256"] == sha256_file(tmp_path / f["path"])
    assert files[1]["url"] == f"{server.api}?minYear=-2150&maxYear=2026&page=2"
    assert [r["query"] for r in server.requests] == [f"minYear=-2150&maxYear=2026&page={n}" for n in (1, 2)]
    assert client.counts["noaa"] == 2


def test_requests_are_2_s_apart_with_a_generic_user_agent(tmp_path):
    """Issue #52 (b): 2 s between requests, at most 100, and a User-Agent with no person or email."""
    assert noaa.INTERVAL == 2.0 and noaa.REQUEST_CAP == 100
    assert "@" not in USER_AGENT and USER_AGENT.startswith("DIORAMA-data-refresh/")
    now = [0.0]
    sleeps: list[float] = []
    client = noaa.client(sleep=lambda s: (sleeps.append(s), now.__setitem__(0, now[0] + s)), clock=lambda: now[0])
    bodies = two_pages()
    with Pages({1: [ok(bodies[0])], 2: [ok(bodies[1])]}) as server:
        noaa.fetch(tmp_path, client, 2026, log=lambda *_: None, api=server.api)
    assert sleeps == [2.0]
    assert [r["headers"]["User-Agent"] for r in server.requests] == [USER_AGENT, USER_AGENT]


def test_an_edit_mid_run_restarts_once_from_page_1(tmp_path):
    rows = recorded_rows()
    bodies = two_pages()
    edited = page(rows[len(rows) // 2:], 2, 2, len(rows) + 1)  # NCEI added a row after page 1 was read
    client, _ = quiet_client()
    log: list[str] = []
    with Pages({1: [ok(bodies[0])], 2: [ok(edited), ok(bodies[1])]}) as server:
        files, summary = noaa.fetch(tmp_path, client, 2026, log=log.append, api=server.api)
    assert [r["query"][-6:] for r in server.requests] == ["page=1", "page=2", "page=1", "page=2"]
    assert any("restarting from page 1" in line for line in log)
    assert (tmp_path / files[1]["path"]).read_bytes() == bodies[1]
    assert summary["rows"] == len(rows)


def test_a_second_inconsistent_run_fails(tmp_path):
    rows = recorded_rows()
    bodies = two_pages()
    edited = page(rows[len(rows) // 2:], 2, 2, len(rows) + 1)
    client, _ = quiet_client()
    with Pages({1: [ok(bodies[0])], 2: [ok(edited)]}) as server:
        with pytest.raises(FetchError, match=r"totalItems 9 .*\(after one restart from page 1\)"):
            noaa.fetch(tmp_path, client, 2026, log=lambda *_: None, api=server.api)
    assert len(server.requests) == 4


def test_a_duplicate_id_across_pages_fails(tmp_path):
    rows = recorded_rows()
    dup = [page(rows[:3], 1, 2, 6), page(rows[2:5], 2, 2, 6)]  # row 3 on both pages
    client, _ = quiet_client()
    with Pages({1: [ok(dup[0])], 2: [ok(dup[1])]}) as server:
        with pytest.raises(FetchError, match=f"id {rows[2]['id']} appears twice"):
            noaa.fetch(tmp_path, client, 2026, log=lambda *_: None, api=server.api)


@pytest.mark.parametrize("body, message", [
    (page([], 1, 1, 0), "totalItems is 0"),
    (page(recorded_rows()[:3], 1, 1, 4), "3 distinct ids, totalItems says 4"),
], ids=["empty", "short"])
def test_an_empty_or_short_set_fails(tmp_path, body, message):
    client, _ = quiet_client()
    with Pages({1: [ok(body)]}) as server:
        with pytest.raises(FetchError, match=message):
            noaa.fetch(tmp_path, client, 2026, log=lambda *_: None, api=server.api)


def test_the_request_cap_stops_the_fetch_before_sending(tmp_path):
    client, _ = quiet_client(counts={"noaa": noaa.REQUEST_CAP})
    with Pages({1: [ok(two_pages()[0])]}) as server:
        with pytest.raises(RequestCap):
            noaa.fetch(tmp_path, client, 2026, log=lambda *_: None, api=server.api)
    assert server.requests == []


def test_more_pages_than_the_cap_allows_stop_after_page_1(tmp_path):
    rows = recorded_rows()
    client, _ = quiet_client()
    with Pages({1: [ok(page(rows, 1, noaa.REQUEST_CAP + 1, len(rows)))]}) as server:
        with pytest.raises(RequestCap, match="over the cap of 100"):
            noaa.fetch(tmp_path, client, 2026, log=lambda *_: None, api=server.api)
    assert len(server.requests) == 1


def test_a_page_over_5_mb_fails(tmp_path, monkeypatch):
    monkeypatch.setattr(noaa, "PAGE_CAP", 100)
    client, _ = quiet_client()
    with Pages({1: [ok(two_pages()[0])]}) as server:
        with pytest.raises(FetchError, match="over the 100 byte cap"):
            noaa.fetch(tmp_path, client, 2026, log=lambda *_: None, api=server.api)
    assert noaa.TOTAL_CAP == 50_000_000


def test_pages_over_50_mb_in_all_fail_before_the_next_request(tmp_path, monkeypatch):
    bodies = two_pages()
    monkeypatch.setattr(noaa, "TOTAL_CAP", len(bodies[0]) + len(bodies[1]) - 1)
    client, _ = quiet_client()
    with Pages({1: [ok(bodies[0])], 2: [ok(bodies[1])]}) as server:
        with pytest.raises(FetchError, match=r"over the \d+ byte cap"):
            noaa.fetch(tmp_path, client, 2026, log=lambda *_: None, api=server.api)
    assert len(server.requests) == 2  # no restart after a cap


def test_a_429_with_retry_after_is_honoured(tmp_path):
    bodies = two_pages()
    client, sleeps = quiet_client()
    with Pages({1: [(429, {"Retry-After": "7"}, b"slow down"), ok(bodies[0])], 2: [ok(bodies[1])]}) as server:
        noaa.fetch(tmp_path, client, 2026, log=lambda *_: None, api=server.api)
    assert 7.0 in sleeps
    assert client.counts["noaa"] == 3


def test_resume_reuses_stored_pages_and_still_checks_the_set(tmp_path):
    bodies = two_pages()
    (tmp_path / "noaa").mkdir()
    (tmp_path / noaa.page_file(1)).write_bytes(bodies[0])
    client, _ = quiet_client()
    with Pages({2: [ok(bodies[1])]}) as server:
        files, _ = noaa.fetch(tmp_path, client, 2026, log=lambda *_: None, resume=True, api=server.api)
    assert [r["query"][-6:] for r in server.requests] == ["page=2"]
    assert len(files) == 2


def test_the_lock_entry_carries_licence_citation_and_version(tmp_path, monkeypatch):
    bodies = two_pages()
    with Pages({1: [ok(bodies[0])], 2: [ok(bodies[1])]}) as server:
        monkeypatch.setattr(noaa, "API", server.api)
        client, _ = quiet_client()
        entry = refresh.fetch_noaa(tmp_path, client, "2026-12-31", log=lambda *_: None)
    assert entry["id"] == NOAA_ID
    assert entry["license"] == "LicenseRef-PublicDomain"
    assert entry["retrieved"] == "2026-12-31"
    assert entry["version"] == "HazEL API v1, retrieved 2026-12-31"
    assert entry["citation"] == NOAA_CITATION.replace("[access date]", "(accessed 2026-12-31)")
    assert entry["citation"].startswith("National Geophysical Data Center / World Data Service (NGDC/WDS): "
                                        "NCEI/WDS Global Significant Earthquake Database.")
    assert "NOAA makes no warranty, expressed or implied" in entry["attribution"]
    assert SOURCES[NOAA_ID]["licenseUrl"].startswith("https://www.ncei.noaa.gov/")
    assert len(entry["files"]) == 2


# --- --carry-from (decision 6) ----------------------------------------------------------------------


CARRIED_DATE = "2026-12-30"


@pytest.fixture
def carried(tmp_path):
    """A small carried snapshot: the fixtures' Cliopatria, Natural Earth and Wikidata files, archived and locked."""
    entries = [e for e in json.loads((FIXTURES / "fixtures.lock.json").read_text(encoding="utf-8"))["sources"]
               if e["id"] != NOAA_ID]
    raw = tmp_path / "carried-raw"
    for e in entries:
        for f in e["files"]:
            (raw / f["path"]).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(FIXTURES / f["path"], raw / f["path"])
    (raw / "LICENSES").mkdir()
    (raw / "LICENSES" / "ATTRIBUTION.md").write_bytes(b"carried notice\n")
    (raw / "wikidata" / "events" / "manifest.json").write_bytes(b'{"skipped":[]}\n')
    for e in entries:
        if e["id"] == "src:wikidata":
            e["files"].append(refresh.file_entry(raw, "wikidata/events/manifest.json"))
    names = snapshot_names(CARRIED_DATE)
    cache = tmp_path / "cache"
    asset = cache / names["asset"]
    archive.create(raw, [f["path"] for e in entries for f in e["files"]] + ["LICENSES/ATTRIBUTION.md"], asset)
    lock = {"lockVersion": 1, "sources": entries,
            "snapshot": {**names, "sha256": sha256_file(asset), "bytes": asset.stat().st_size,
                         "files": [refresh.file_entry(raw, "LICENSES/ATTRIBUTION.md")]}}
    path = tmp_path / "carried.lock.json"
    write_json(path, lock)
    return path, cache


@pytest.fixture
def noaa_server(monkeypatch):
    bodies = two_pages()
    with Pages({1: [ok(bodies[0])], 2: [ok(bodies[1])]}) as server:
        monkeypatch.setattr(noaa, "API", server.api)
        monkeypatch.setattr(noaa, "INTERVAL", 0.0)
        yield server


def carry_run(tmp_path, carried_lock, cache, new_lock, date="2026-12-31", *extra):
    return refresh.main(["--carry-from", str(carried_lock), "--date", date, "--lock", str(new_lock),
                         "--cache", str(cache), *extra])


def test_carry_from_keeps_three_entries_and_their_bytes_and_fetches_noaa_only(tmp_path, carried, noaa_server, capsys):
    carried_lock, cache = carried
    new_lock = tmp_path / "sources.lock.json"
    assert carry_run(tmp_path, carried_lock, cache, new_lock) == 0
    old = json.loads(carried_lock.read_text(encoding="utf-8"))
    lock = read_lock(new_lock)
    by_id = {e["id"]: e for e in lock["sources"]}
    # The carried entries are kept as they were, with their own retrieval date.
    for e in old["sources"]:
        assert by_id[e["id"]] == e
    assert by_id[NOAA_ID]["retrieved"] == "2026-12-31"
    assert by_id[NOAA_ID]["citation"] == noaa_citation("2026-12-31")
    assert lock["snapshot"]["id"] == "diorama-raw-2026-12-31"
    # The new archive holds the carried files byte for byte, the NOAA pages and a new notice.
    asset = cache / "refresh-2026-12-31" / "diorama-raw-2026-12-31.tar.zst"
    out = tmp_path / "out"
    archive.extract(asset, locked_files(lock), out)
    for e in old["sources"]:
        for f in e["files"]:
            assert (out / f["path"]).read_bytes() == (tmp_path / "carried-raw" / f["path"]).read_bytes(), f["path"]
    notice = (out / "LICENSES" / "ATTRIBUTION.md").read_text(encoding="utf-8")
    assert "from four sources" in notice and "NCEI/WDS Global Significant Earthquake Database" in notice
    assert all(r["path"] == PATH for r in noaa_server.requests) and len(noaa_server.requests) == 2
    notes = (cache / "refresh-2026-12-31" / "release-notes.md").read_text(encoding="utf-8")
    assert f"carried unchanged from diorama-raw-{CARRIED_DATE}" in notes
    out_text = capsys.readouterr().out
    assert "0 query service (cap 6000), 0 API (cap 15000), 2 NOAA (cap 100)" in out_text
    assert "NOAA: 2 pages, 8 rows" in out_text


def test_carry_from_refuses_the_carried_date(tmp_path, carried, noaa_server, capsys):
    carried_lock, cache = carried
    new_lock = tmp_path / "sources.lock.json"
    assert carry_run(tmp_path, carried_lock, cache, new_lock, CARRIED_DATE) == 1
    assert not new_lock.exists() and noaa_server.requests == []
    assert "the same date as this refresh" in capsys.readouterr().err


def test_carry_from_checks_the_archive_sha256(tmp_path, carried, noaa_server, capsys):
    """A cached archive that does not match is downloaded again from the lock's URL; wrong bytes stop the refresh."""
    carried_lock, cache = carried
    lock = json.loads(carried_lock.read_text(encoding="utf-8"))
    asset = cache / lock["snapshot"]["asset"]
    damaged = bytearray(asset.read_bytes())
    damaged[-1] ^= 1  # same size, other bytes
    asset.write_bytes(bytes(damaged))
    new_lock = tmp_path / "sources.lock.json"
    new_lock.write_bytes(b'{"previous": true}\n')
    with Loopback({"/asset": [(200, {}, asset.read_bytes())]}) as release:
        lock["snapshot"]["url"] = release.url + "/asset"
        write_json(carried_lock, lock)
        assert carry_run(tmp_path, carried_lock, cache, new_lock) == 1
    assert new_lock.read_bytes() == b'{"previous": true}\n'
    assert "does not match the locked" in capsys.readouterr().err
    assert noaa_server.requests == []


def test_carry_from_needs_exactly_the_three_carried_sources(tmp_path, carried):
    carried_lock, _ = carried
    lock = json.loads(carried_lock.read_text(encoding="utf-8"))
    lock["sources"] = lock["sources"][:2]
    write_json(carried_lock, lock)
    with pytest.raises(LockError, match="expected"):
        refresh.read_carried(carried_lock)


def test_a_failed_noaa_fetch_keeps_the_old_lock(tmp_path, carried, monkeypatch, capsys):
    carried_lock, cache = carried
    new_lock = tmp_path / "sources.lock.json"
    new_lock.write_bytes(b'{"previous": true}\n')
    rows = recorded_rows()
    with Pages({1: [ok(two_pages()[0])], 2: [ok(page(rows[4:], 2, 2, 9))]}) as server:
        monkeypatch.setattr(noaa, "API", server.api)
        monkeypatch.setattr(noaa, "INTERVAL", 0.0)
        assert carry_run(tmp_path, carried_lock, cache, new_lock) == 1
    assert new_lock.read_bytes() == b'{"previous": true}\n'
    assert "after one restart from page 1" in capsys.readouterr().err
