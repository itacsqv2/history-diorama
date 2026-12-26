"""NOAA NCEI earthquakes (issue #52): the snapshot (PR A: fetch, caps, lock entry and `--carry-from`) and
the events (PR B: normalisation, the match to Wikidata earthquakes, and the relevance signals).

No test reaches NOAA. The pages are served by `loopback.py`. Their rows are real HazEL rows: the
recorded answers in `fixtures/raw/calendar/noaa/` (issue #5), regrouped into pages where a test needs
more than one page. The event tests read the committed 1400 to 1600 fixture rows
(`fixtures/raw/noaa/earthquakes.jsonl.zip`); a test that needs a case the fixture lacks (a BCE year,
`publish: false`, 1923) changes one field of a real row and says so.
"""

import json
import math
import random
import re
import shutil

import pytest

from pipeline import calendar
from pipeline.events import dedupe, read, relevance, stage
from pipeline.events import noaa as noaa_events
from pipeline.fetch import archive, noaa, refresh
from pipeline.fetch.event_sample import iter_zip_lines
from pipeline.publish import chunks, shards
from pipeline.schema import normalize_text
from pipeline.fetch.http import USER_AGENT, FetchError, RequestCap, sha256_file
from pipeline.fetch.sources import (
    FIXTURES, NOAA_CITATION, NOAA_ID, PALEO_IDS, SOURCES, STAGE_IDS, LockError, locked_files, noaa_citation, read_lock, snapshot_names, verify_files,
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
               if e["id"] != NOAA_ID and e["id"] not in (*PALEO_IDS, *STAGE_IDS) and e["id"] != "src:commons"]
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
        # The photo step (#130) reads real stored items and calls Commons; `test_commons.py` covers it.
        monkeypatch.setattr(refresh, "fetch_commons", lambda *args, **kw: None)
        yield server


def carry_run(tmp_path, carried_lock, cache, new_lock, date="2026-12-31", *extra):
    return refresh.main(["--carry-from", str(carried_lock), "--date", date, "--lock", str(new_lock),
                         "--cache", str(cache), *extra])


def test_carry_from_keeps_three_entries_and_their_bytes_and_fetches_the_rest(tmp_path, carried, noaa_server, capsys):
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
    assert "from eight sources" in notice and "NCEI/WDS Global Significant Earthquake Database" in notice
    assert all(r["path"] == PATH for r in noaa_server.requests) and len(noaa_server.requests) == 2
    notes = (cache / "refresh-2026-12-31" / "release-notes.md").read_text(encoding="utf-8")
    assert f"carried unchanged from diorama-raw-{CARRIED_DATE}" in notes
    out_text = capsys.readouterr().out
    assert "0 query service (cap 6000), 0 API (cap 15000), 2 NOAA (cap 100)" in out_text
    assert "NOAA: 2 pages, 8 rows" in out_text


def test_carry_from_fetches_the_photo_pool_from_the_carried_items(tmp_path, carried, noaa_server, monkeypatch):
    """#210: a carried refresh drops a carried `src:commons` and fetches the pool again from the carried items, so
    the snapshot gets the photos without a full Wikidata fetch."""
    carried_lock, cache = carried
    new_lock = tmp_path / "sources.lock.json"
    seen = []

    def fake_commons(raw, client, retrieved, log=print, **kw):
        seen.append(retrieved)
        (raw / "commons").mkdir(exist_ok=True)
        (raw / "commons" / "photos.json").write_bytes(b"{}\n")
        return refresh.source_entry("src:commons", retrieved, [refresh.file_entry(raw, "commons/photos.json")],
                                    version="test pool")

    monkeypatch.setattr(refresh, "fetch_commons", fake_commons)
    assert carry_run(tmp_path, carried_lock, cache, new_lock) == 0
    assert seen == ["2026-12-31"]
    by_id = {e["id"]: e for e in read_lock(new_lock)["sources"]}
    assert by_id["src:commons"]["retrieved"] == "2026-12-31"
    assert [f["path"] for f in by_id["src:commons"]["files"]] == ["commons/photos.json"]


def test_carry_from_refuses_the_carried_date(tmp_path, carried, noaa_server, capsys):
    carried_lock, cache = carried
    new_lock = tmp_path / "sources.lock.json"
    assert carry_run(tmp_path, carried_lock, cache, new_lock, CARRIED_DATE) == 1
    assert not new_lock.exists() and noaa_server.requests == []
    assert "the same date as this refresh" in capsys.readouterr().err


def test_carry_from_on_the_same_day_takes_a_suffix_and_records_the_true_date(tmp_path, carried, noaa_server, monkeypatch):
    """A second snapshot of the carried day is named with --suffix; every retrieval date stays the real one."""
    carried_lock, cache = carried
    new_lock = tmp_path / "sources.lock.json"
    seen = []

    def fake_commons(raw, client, retrieved, log=print, **kw):
        seen.append(retrieved)
        (raw / "commons").mkdir(exist_ok=True)
        (raw / "commons" / "photos.json").write_bytes(b"{}\n")
        return refresh.source_entry("src:commons", retrieved, [refresh.file_entry(raw, "commons/photos.json")],
                                    version="test pool")

    monkeypatch.setattr(refresh, "fetch_commons", fake_commons)
    assert carry_run(tmp_path, carried_lock, cache, new_lock, CARRIED_DATE, "--suffix", "b") == 0
    lock = read_lock(new_lock)
    snap = lock["snapshot"]
    assert (snap["id"], snap["tag"], snap["asset"]) == (f"diorama-raw-{CARRIED_DATE}b", f"data-{CARRIED_DATE}b",
                                                       f"diorama-raw-{CARRIED_DATE}b.tar.zst")
    assert snap["url"].endswith(f"/data-{CARRIED_DATE}b/diorama-raw-{CARRIED_DATE}b.tar.zst")
    assert (cache / f"refresh-{CARRIED_DATE}b" / snap["asset"]).is_file()
    assert seen == [CARRIED_DATE]
    by_id = {e["id"]: e for e in lock["sources"]}
    assert by_id["src:commons"]["retrieved"] == CARRIED_DATE and by_id[NOAA_ID]["retrieved"] == CARRIED_DATE


def test_a_suffix_that_is_not_letters_or_digits_is_refused(tmp_path, carried, noaa_server):
    carried_lock, cache = carried
    with pytest.raises(SystemExit):
        carry_run(tmp_path, carried_lock, cache, tmp_path / "x.lock.json", "2026-12-31", "--suffix", "B/../")
    with pytest.raises(SystemExit):
        carry_run(tmp_path, carried_lock, cache, tmp_path / "x.lock.json", "2026-12-31b")


def test_a_resumed_carry_does_not_check_the_photo_files_the_run_replaces(tmp_path, carried):
    """After a stopped run the carried `src:commons` files on disk are the new pool, not the carried bytes. A resumed
    carry checks the other sources and goes on."""
    carried_lock, cache = carried
    lock = refresh.read_carried(carried_lock)
    raw = tmp_path / "work" / "raw"
    state = {}
    refresh.carry(raw, lock, cache, state=state)  # the first run: extracts and checks the carried files
    (raw / "commons").mkdir()
    (raw / "commons" / "photos.json").write_bytes(b"the new pool\n")
    with_commons = {**lock, "sources": [*lock["sources"], {
        "id": "src:commons", "files": [{"path": "commons/photos.json", "bytes": 3, "sha256": "0" * 64}]}]}
    with pytest.raises(LockError, match="src:commons"):  # a check of the carried pool would stop the run
        verify_files(raw, with_commons["sources"])
    assert len(refresh.carry(raw, with_commons, cache, state=state)) == len(with_commons["sources"])  # the resume
    (raw / lock["sources"][0]["files"][0]["path"]).write_bytes(b"damaged")  # another carried file is still checked
    with pytest.raises(LockError):
        refresh.carry(raw, with_commons, cache, state=state)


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


def test_carry_from_also_reads_a_lock_with_noaa_but_without_the_plate_models(tmp_path):
    """#200: the lock of every snapshot before the plate models holds four sources, and a refresh carries all four."""
    lock = json.loads((FIXTURES / "fixtures.lock.json").read_text(encoding="utf-8"))
    path = tmp_path / "legacy.lock.json"
    lock["snapshot"] = {**snapshot_names("2026-12-11"), "sha256": "0" * 64, "bytes": 1}
    lock["sources"] = [e for e in lock["sources"] if e["id"] not in (*PALEO_IDS, *STAGE_IDS) and e["id"] != "src:commons"]
    write_json(path, lock)
    assert sorted(e["id"] for e in refresh.read_carried(path)["sources"]) == [
        "src:cliopatria", "src:naturalearth", "src:noaa-ncei-earthquakes", "src:wikidata"]


def test_carry_from_reads_the_eight_six_and_four_source_locks(tmp_path):
    """#200 review: a refresh carries from the lock before it. The lock of #202 holds eight sources, the one of #200
    six (no stage table, no fossil list) and every older one four."""
    full = json.loads((FIXTURES / "fixtures.lock.json").read_text(encoding="utf-8"))
    full["snapshot"] = {**snapshot_names("2026-12-17"), "sha256": "0" * 64, "bytes": 1}
    path = tmp_path / "six.lock.json"
    write_json(path, full)
    assert len(refresh.read_carried(path)["sources"]) == 9  # the eight and the photos (#130), which a refresh fetches again
    full = {**full, "sources": [e for e in full["sources"] if e["id"] != "src:commons"]}
    write_json(path, full)
    six = {**full, "sources": [e for e in full["sources"] if e["id"] not in STAGE_IDS]}
    write_json(path, six)
    assert len(refresh.read_carried(path)["sources"]) == 6
    four = {**full, "sources": [e for e in full["sources"] if e["id"] not in (*PALEO_IDS, *STAGE_IDS)]}
    write_json(path, four)
    assert len(refresh.read_carried(path)["sources"]) == 4
    three = {**full, "sources": [e for e in full["sources"] if e["id"] in refresh.CARRIED_SOURCES]}
    write_json(path, three)
    assert len(refresh.read_carried(path)["sources"]) == 3
    unknown = {**full, "sources": [*full["sources"], {**full["sources"][0], "id": "src:unknown"}]}
    write_json(path, unknown)
    with pytest.raises(LockError, match="expected"):
        refresh.read_carried(path)


def test_a_refresh_carries_all_eight_sources_from_the_lock_this_change_writes(tmp_path, carried, noaa_server, monkeypatch):
    """#200 review: a lock that holds every source is carried whole; nothing is fetched again."""
    carried_lock, cache = carried
    first = tmp_path / "first.lock.json"
    assert carry_run(tmp_path, carried_lock, cache, first) == 0
    six = json.loads(first.read_text(encoding="utf-8"))
    assert len(six["sources"]) == 8
    asset = cache / "refresh-2026-12-31" / "diorama-raw-2026-12-31.tar.zst"
    shutil.copyfile(asset, cache / asset.name)
    requests = len(noaa_server.requests)
    for name in ("fetch_paleo", "fetch_macrostrat", "fetch_pbdb"):
        monkeypatch.setattr(refresh, name, lambda *a, _n=name, **k: pytest.fail(f"{_n} ran again"))
    second = tmp_path / "second.lock.json"
    assert carry_run(tmp_path, first, cache, second, "2027-01-05") == 0
    assert json.loads(second.read_text(encoding="utf-8"))["sources"] == six["sources"]
    assert len(noaa_server.requests) == requests


def test_a_plate_model_without_its_static_polygons_is_fetched_again_and_the_rest_is_carried():
    """#202: the lock of #200 holds the plate models without their static polygons, so they are fetched again; the
    stage table and the fossil list are new."""
    full = json.loads((FIXTURES / "fixtures.lock.json").read_text(encoding="utf-8"))["sources"]
    old = [{**e, "files": [f for f in e["files"] if not f["path"].endswith("static.gpmlz")]} for e in full]
    kept = refresh.without_stale_plate_models(old)
    assert sorted(e["id"] for e in kept) == sorted(e["id"] for e in old if e["id"] not in PALEO_IDS)
    assert refresh.without_stale_plate_models(full) == full  # a lock that holds the static polygons is kept whole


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


# --- PR B: rows to events ------------------------------------------------------------------------------

FIXTURE_ROWS = FIXTURES / "noaa" / "earthquakes.jsonl.zip"


@pytest.fixture(scope="module")
def fixture_rows() -> list[dict]:
    return list(iter_zip_lines(FIXTURE_ROWS))


def row(rows: list[dict], rid: int) -> dict:
    return dict(next(r for r in rows if r["id"] == rid))


def calendar_row(rid: int) -> dict:
    return next(r for r in recorded_rows() if r["id"] == rid)


def test_meio_653_and_7383_become_two_events_with_every_field_the_plan_names(fixture_rows):
    found = noaa_events.normalize(fixture_rows)
    events = {e["id"]: e for e in found.events}
    gap = 9 / 365  # 1498's Julian-Gregorian gap, 9 days, in years
    assert events["noaa-eq:7383"] == {
        "id": "noaa-eq:7383",
        "title": {"en": "Japan: Enshunada Sea"},  # locationName "JAPAN:  ENSHUNADA SEA", re-cased (#117)
        "interval": {"start": calendar.from_calendar(1498, 9, 20), "end": calendar.from_calendar(1498, 9, 21)},
        "precisionYears": 1 / 365.2425,
        "calendarNote": "unstated",
        "uncertainty": gap,
        "geometry": {"type": "Point", "coordinates": [138.1, 34.0]},
        "entityIds": [], "personIds": [], "relatedIds": [], "mediaIds": [],
        "domain": "environment", "subdomain": "earthquake",
        "sources": [{"sourceId": NOAA_ID, "locator": "7383"}],
        "verification": "unreviewed",
        "earthquake": {"magnitude": 8.3, "deaths": 5000},  # eqMagnitude 8.3, deathsTotal 5000 (#120)
    }
    assert events["noaa-eq:653"]["title"] == {"en": "Japan: Nankaido"}
    assert events["noaa-eq:653"]["geometry"]["coordinates"] == [135.2, 33.5]
    assert found.signals["noaa-eq:7383"] == noaa_events.Signals(deaths=5000.0, magnitude=8.3)
    assert found.signals["noaa-eq:653"] == noaa_events.Signals(deaths=None, magnitude=7.5)


def test_653_has_a_magnitude_and_no_death_count(fixture_rows):
    """NOAA 653 has `eqMagnitude` 7.5 and no deaths: the key is left out, never 0 (#120)."""
    found = noaa_events.normalize([row(fixture_rows, 653)])
    assert found.events[0]["earthquake"] == {"magnitude": 7.5} and found.fractional_deaths == []


@pytest.mark.parametrize("change, quake", [
    ({"eqMagnitude": None, "deathsTotal": None, "deaths": None}, {}),
    ({"deathsTotal": None, "deaths": 12}, {"magnitude": 8.3, "deaths": 12}),
    ({"deathsTotal": 0}, {"magnitude": 8.3, "deaths": 0}),
    ({"deathsTotal": -3, "deaths": None}, {"magnitude": 8.3}),
    ({"eqMagnitude": 7}, {"magnitude": 7.0, "deaths": 5000}),
], ids=["neither", "deaths-only", "zero-deaths", "negative-deaths", "integer-magnitude"])
def test_the_earthquake_field_follows_the_signals(fixture_rows, change, quake):
    """Each case changes the real row 7383. `deaths` is `deathsTotal`, else `deaths`; a missing or negative
    count leaves its key out (#120)."""
    found = noaa_events.normalize([{**row(fixture_rows, 7383), **change}])
    assert found.events[0]["earthquake"] == quake
    assert type(found.events[0]["earthquake"].get("deaths", 0)) is int


def test_a_death_count_with_a_fraction_is_left_out_never_rounded(fixture_rows):
    found = noaa_events.normalize([{**row(fixture_rows, 7383), "deathsTotal": 5000.5}])
    assert found.events[0]["earthquake"] == {"magnitude": 8.3}
    assert found.fractional_deaths == ["noaa-eq:7383"]
    assert found.signals["noaa-eq:7383"].deaths == 5000.5  # the score still reads it


def test_a_year_only_row_gets_a_one_year_interval():
    """Armenia 1692 (id 1124), from the recorded 1692 answer: no month, no day."""
    armenia = calendar_row(1124)
    assert armenia.get("month") is None and armenia.get("day") is None
    (event,) = noaa_events.normalize([armenia]).events
    assert event["interval"] == {"start": 1692, "end": 1693} and event["precisionYears"] == 1


def test_a_month_only_row_gets_month_precision(fixture_rows):
    r = row(fixture_rows, 662)  # 1504-03, no day
    assert (r["year"], r.get("month"), r.get("day")) == (1504, 3, None)
    (event,) = noaa_events.normalize([r]).events
    assert event["precisionYears"] == 1 / 12
    assert event["interval"] == {"start": calendar.from_calendar(1504, 3, 1), "end": calendar.from_calendar(1504, 4, 1)}


def test_uncertainty_is_present_before_1923_and_absent_from_1923(fixture_rows):
    """Row 7383 with its year changed to 1922 and 1923: the fixture holds no row from 1923."""
    early = noaa_events.normalize([{**row(fixture_rows, 7383), "year": 1922}]).events[0]
    late = noaa_events.normalize([{**row(fixture_rows, 7383), "year": 1923}]).events[0]
    assert early["uncertainty"] == 13 / 365 and early["calendarNote"] == "unstated"
    assert "uncertainty" not in late and late["calendarNote"] == "unstated"


def test_a_bce_row_ships_on_its_astronomical_year(fixture_rows):
    """#119: NOAA's -31 is 31 BCE, the year [-30, -29) on the axis. Row 7383 with another date."""
    changed = {**row(fixture_rows, 7383), "year": -31, "month": None, "day": None}
    (event,) = noaa_events.normalize([changed]).events
    assert event["interval"] == {"start": -30, "end": -29} and event["precisionYears"] == 1


def test_a_misplaced_row_is_dropped_until_noaa_corrects_its_point(fixture_rows):
    """Row 21, "ITALY:  ROME", has a point at Crete. The entry pins that point, not the row."""
    rome = {**row(fixture_rows, 7383), "id": 21, "longitude": 25, "latitude": 35}
    assert noaa_events.normalize([rome]).dropped == [{"id": "noaa-eq:21", "reason": "noaa-misplaced"}]
    assert noaa_events.normalize([{**rome, "longitude": 12.5, "latitude": 41.9}]).dropped == []


@pytest.mark.parametrize("change, reason", [
    ({"publish": False}, "noaa-unpublished"),
    ({"year": None}, "noaa-no-year"),
    ({"year": 0}, "noaa-year-zero"),
    ({"year": -464, "month": None}, "noaa-day-without-month"),
    ({"month": None}, "noaa-day-without-month"),
    ({"month": 2, "day": 30}, "noaa-impossible-date"),
    ({"month": 13}, "noaa-impossible-date"),
    ({"latitude": None}, "noaa-no-coordinate"),
    ({"latitude": 91}, "noaa-no-coordinate"),
    ({"longitude": "138.1"}, "noaa-no-coordinate"),
    ({"locationName": "‮"}, "noaa-no-title"),
])
def test_a_row_is_dropped_with_its_reason_never_repaired(fixture_rows, change, reason):
    """Each case changes one field of the real row 7383."""
    found = noaa_events.normalize([{**row(fixture_rows, 7383), **change}])
    assert found.events == [] and found.dropped == [{"id": "noaa-eq:7383", "reason": reason}]


def test_the_fixture_rows_without_a_coordinate_are_dropped_and_ids_are_unique(fixture_rows):
    """AC-21: one `noaa-eq:<id>` per kept row, none repeated. The fixture has 10 rows with no coordinate."""
    found = noaa_events.normalize(fixture_rows)
    missing = sorted(r["id"] for r in fixture_rows if r.get("latitude") is None or r.get("longitude") is None)
    assert len(missing) == 10
    assert found.dropped == [{"id": f"noaa-eq:{i}", "reason": "noaa-no-coordinate"} for i in missing]
    ids = [e["id"] for e in found.events]
    assert len(ids) == len(set(ids)) == len(fixture_rows) - 10 == found.rows - 10
    assert all(i == f"noaa-eq:{noaa_events.id_number(i)}" for i in ids)


# --- Display titles (#117, design 3.5 stage 1): only letter case and whitespace change ---

@pytest.mark.parametrize("raw, title", [
    ("CHINA:  YUNNAN PROVINCE:  YILIANG", "China: Yunnan Province: Yiliang"),
    ("RUSSIA:  E COAST OF", "Russia: E Coast of"),
    ("IRAQ:  JAZIRAH:  NE OF THARTHAR RIVER", "Iraq: Jazirah: NE of Tharthar River"),
    ("MARTINIQUE:  FORT-DE-FRANCE, ST PIERRE; CASTRIES", "Martinique: Fort-de-France, St Pierre; Castries"),
    ("ITALY:  L'AQUILA (AQUILA)", "Italy: L'Aquila (Aquila)"),
    ("MEXICO:  SAN CRISTOBAL DE LA BARRANCA", "Mexico: San Cristobal de la Barranca"),
    ("ITALY:  CIVIDALE DEL FRUILI", "Italy: Cividale del Fruili"),  # the source's spelling stays
    ("INDONESIA:  NW SUMATRA:  GUNUNGSITOLi, BARUS", "Indonesia: NW Sumatra: Gunungsitoli, Barus"),
    ("RUSSIA:  KOSH-AGACH, UST'-ULAGAN, ONGUDAI, SHEBALINO", "Russia: Kosh-Agach, Ust'-Ulagan, Ongudai, Shebalino"),
    ("INDONESIA:  SW. SUMATRA", "Indonesia: SW. Sumatra"),
    ("GUADELOUPE:  POINTE-A-PITRE", "Guadeloupe: Pointe-a-Pitre"),
    ("HAITI: PORT-AU-PRINCE", "Haiti: Port-au-Prince"),
    ("IRAN:  DASHT-E-BAYAZ", "Iran: Dasht-e-Bayaz"),
    ("TRINIDAD; GRENADA:  ST GEORGE'S", "Trinidad; Grenada: St George's"),
    ("CHINA:  YUNNAN AND SICHUAN PROVINCES, CHAO-T'UNG", "China: Yunnan and Sichuan Provinces, Chao-T'ung"),
    ("NEW ZEALAND:  OFF WEST COAST OF SOUTH ISLAND", "New Zealand: Off West Coast of South Island"),
    ("TURKEY:  KARS,KARAKURT,KAGIZMAN,DIGOR", "Turkey: Kars,Karakurt,Kagizman,Digor"),  # no space added
    ("PERU:LIMA", "Peru:Lima"),
    # The three snapshot rows with a country acronym (ids 2413, 10092, 10725): it stays upper case.
    ("MEXICO: BAJA CALIFORNIA; USA: CALIFORNIA: SAN DIEGO", "Mexico: Baja California; USA: California: San Diego"),
    ("UK:  SCARBOROUGH, GRIMSBY", "UK: Scarborough, Grimsby"),
    ("CANADA: NEW BRUNSWICK;  USA: MAINE", "Canada: New Brunswick; USA: Maine"),
    ("USSR:  KAMCHATKA", "USSR: Kamchatka"),
    ("  JAPAN:\t NANKAIDO   ", "Japan: Nankaido"),
    ("   ", ""),
])
def test_display_title_changes_only_case_and_spacing(raw, title):
    """Rows from the full `data-2026-12-11` build and the fixtures: compass abbreviations stay upper case,
    small words and particles are lower case inside a segment, `L'` keeps its capital, and no letter,
    punctuation mark or missing space after a comma is touched."""
    assert noaa_events.display_title(raw) == title


def test_display_title_never_changes_a_letter_whose_case_is_not_one_letter():
    """`ß` upper-cases to `SS`, two letters; the rule keeps `ß` rather than add one."""
    assert noaa_events.display_title("GERMANY:  ßAD") == "Germany: ßad"


def test_a_title_of_spaces_only_is_still_dropped(fixture_rows):
    found = noaa_events.normalize([{**row(fixture_rows, 7383), "locationName": "  \t "}])
    assert found.events == [] and found.dropped == [{"id": "noaa-eq:7383", "reason": "noaa-no-title"}]


def test_every_fixture_title_is_readable(fixture_rows):
    """Fails before #117: 219 fixture rows carry a run of spaces and every row is upper case."""
    titles = [e["title"] for e in noaa_events.normalize(fixture_rows).events]
    assert titles and all(set(t) == {"en"} for t in titles)
    assert [t["en"] for t in titles if "  " in t["en"] or not re.search(r"[a-z]", t["en"])] == []


def test_every_fixture_title_keeps_every_letter_of_its_source(fixture_rows):
    """The invariant of #117: lower-casing the title gives the raw `locationName`, with its whitespace runs
    collapsed, lower-cased. So the source text stays traceable through `sources[0].locator`."""
    raws = {noaa_events.event_id(r["id"]): r["locationName"] for r in fixture_rows}
    events = noaa_events.normalize(fixture_rows).events
    assert len(events) == len(fixture_rows) - 10
    for e in events:
        raw = raws[e["id"]]
        assert e["sources"][0]["locator"] == e["id"].removeprefix("noaa-eq:")
        assert e["title"]["en"].lower() == re.sub(r"\s+", " ", normalize_text(raw)).strip().lower(), e["id"]


def test_a_repeated_id_fails(fixture_rows):
    with pytest.raises(noaa_events.NoaaError, match="id 7383 appears twice"):
        noaa_events.normalize([row(fixture_rows, 7383), row(fixture_rows, 7383)])


def test_read_rows_takes_the_fixture_zip_or_the_snapshot_pages(tmp_path, fixture_rows):
    assert noaa_events.read_rows(FIXTURES) == fixture_rows
    folder = tmp_path / "noaa"
    folder.mkdir()
    for n, body in enumerate(two_pages(), 1):
        (folder / f"earthquakes-p{n:03d}.json").write_bytes(body)
    assert [r["id"] for r in noaa_events.read_rows(tmp_path)] == [r["id"] for r in recorded_rows()]


def test_read_rows_fails_on_a_duplicate_id_across_pages_or_no_pages(tmp_path):
    with pytest.raises(noaa_events.NoaaError, match="holds no NOAA rows"):
        noaa_events.read_rows(tmp_path)
    rows = recorded_rows()
    folder = tmp_path / "noaa"
    folder.mkdir()
    (folder / "earthquakes-p001.json").write_bytes(page(rows[:3], 1, 2, 6))
    (folder / "earthquakes-p002.json").write_bytes(page(rows[2:5], 2, 2, 6))
    with pytest.raises(noaa_events.NoaaError, match="appears twice"):
        noaa_events.read_rows(tmp_path)


# --- PR B: the match to Wikidata earthquakes ---------------------------------------------------------


@pytest.fixture(scope="module")
def noaa_stage(tmp_path_factory) -> tuple[dict[str, dict], dict]:
    out = tmp_path_factory.mktemp("stage") / "wikidata"
    rep, _ = stage.run(FIXTURES, out)
    return {e["id"]: e for e in json.loads((out / "events.json").read_text(encoding="utf-8"))["records"]}, rep


def test_meio_matches_7383_and_ships_once_cross_checked(noaa_stage):
    """AC-26: `Q4549898` (1498-09-29, 138.0 E 34.0 N) and NOAA 7383 (1498-09-20, 138.1 E 34.0 N) are 9 days and
    9.2 km apart, inside the 10-day tolerance and the 19.5 km bound. The record keeps Wikidata's title, date and
    point. NOAA 653 (Nankaido, 265 km away) ships on its own and the report lists it as a near miss."""
    events, rep = noaa_stage
    meio = events["wd:Q4549898"]
    assert meio["sources"] == [{"sourceId": "src:wikidata", "locator": "Q4549898"}, {"sourceId": NOAA_ID, "locator": "7383"}]
    assert meio["verification"] == "cross-checked"
    assert meio["geometry"]["coordinates"] == [138.0, 34.0] and meio["calendarNote"] == "julian"
    assert meio["interval"]["start"] == calendar.from_calendar(1498, 9, 29) and "uncertainty" not in meio
    assert meio["title"]["en"] == "1498 Meiō earthquake"
    assert "noaa-eq:7383" not in events
    assert events["noaa-eq:653"]["verification"] == "unreviewed"
    assert meio["earthquake"] == {"magnitude": 8.3, "deaths": 5000}  # NOAA 7383's values (#120)
    assert events["noaa-eq:653"]["earthquake"] == {"magnitude": 7.5}
    assert {"wikidata": "wd:Q4549898", "noaa": "noaa-eq:7383"} in rep["noaa"]["merged"]
    assert rep["noaa"]["nearMisses"] == [
        {"wikidata": "wd:Q4549898", "noaa": "noaa-eq:653", "dayGap": 9, "km": 264.8, "boundKm": 19.5}]
    a, b = (dedupe.Dated("w", calendar.from_noaa(1498, 9, 29), 138.0, 34.0),
            dedupe.Dated("n", calendar.from_noaa(1498, 9, 20), 138.1, 34.0))
    assert round(dedupe.distance_km(a, b), 1) == 9.2 and round(dedupe.distance_bound(34.0), 1) == 19.5


def test_shaanxi_1556_and_constantinople_1509_as_the_data_shows(noaa_stage):
    """Shaanxi (`Q191293`): Wikidata 1556-02-02 at 109.7 E 34.5 N, NOAA 732 1556-01-23 at the same point: 10 days
    apart, inside 1556's 11-day tolerance, 0 km. Constantinople (`Q1188930`): Wikidata 1509-09-14 at 28.1 E 40.8 N,
    NOAA 670 (Istanbul) 1509-09-10 at the same point: 4 days, 0 km. Both merge."""
    events, rep = noaa_stage
    for qid, rid in (("Q191293", "732"), ("Q1188930", "670")):
        record = events[f"wd:{qid}"]
        assert record["sources"][1] == {"sourceId": NOAA_ID, "locator": rid}
        assert record["verification"] == "cross-checked" and f"noaa-eq:{rid}" not in events
    assert rep["noaa"]["merged"] == [{"wikidata": "wd:Q191293", "noaa": "noaa-eq:732"},
                                     {"wikidata": "wd:Q1188930", "noaa": "noaa-eq:670"},
                                     {"wikidata": "wd:Q4549898", "noaa": "noaa-eq:7383"}]
    assert rep["noaa"]["candidates"] == 3 and rep["noaa"]["ambiguous"] == []
    assert rep["noaa"]["fractionalDeaths"] == []
    assert rep["noaa"]["events"] == 268 - 10 - 3


def test_only_noaa_events_carry_the_earthquake_field(noaa_stage):
    """A Wikidata event gains `earthquake` only from a merged NOAA row; every NOAA event has it (#120)."""
    events, rep = noaa_stage
    merged = {m["wikidata"] for m in rep["noaa"]["merged"]}
    assert {i for i, e in events.items() if i.startswith("wd:") and "earthquake" in e} == merged
    assert all("earthquake" in e for i, e in events.items() if i.startswith("noaa-eq:"))


def test_the_chunk_record_omits_the_earthquake_field_and_the_shard_keeps_it(noaa_stage):
    meio = noaa_stage[0]["wd:Q4549898"]
    assert "earthquake" not in chunks.chunk_record(meio)
    assert shards.trimmed(meio)["earthquake"] == {"magnitude": 8.3, "deaths": 5000}


def test_merge_adds_no_earthquake_field_when_the_noaa_event_has_none():
    wd_event = {"id": "wd:Q1", "sources": [{"sourceId": "src:wikidata", "locator": "Q1"}]}
    noaa_event = {"id": "noaa-eq:1", "sources": [{"sourceId": NOAA_ID, "locator": "1"}]}
    assert "earthquake" not in dedupe.merge(wd_event, noaa_event)


def wd(rid: str, date, lon: float = 138.0, lat: float = 34.0) -> dedupe.Dated:
    return dedupe.Dated(rid, date, lon, lat)


def gregorian(y, m, d) -> calendar.SourceDate:
    return calendar.SourceDate(y, m, d, calendar.DAY_PRECISION)


@pytest.mark.parametrize("day, merged", [(19, True), (18, False)])
def test_the_day_tolerance_at_its_edge(day, merged):
    """1498's tolerance is 10 days: 1498-09-29 against 09-19 (10 days) matches, against 09-18 (11) does not."""
    result = dedupe.match([wd("wd:Q1", gregorian(1498, 9, 29))], [wd("noaa-eq:1", calendar.from_noaa(1498, 9, day))])
    assert (result.pairs == [("wd:Q1", "noaa-eq:1")]) is merged


@pytest.mark.parametrize("factor, merged", [(0.999, True), (1.001, False)])
def test_the_distance_at_its_edge(factor, merged):
    """A point due north, just under and just over the bound at that latitude."""
    lat = 34.0
    target = dedupe.distance_bound(lat) * factor
    dlat = math.degrees(target / dedupe.EARTH_RADIUS_KM)
    w, n = wd("wd:Q1", gregorian(1498, 9, 29), 138.0, lat), wd("noaa-eq:1", calendar.from_noaa(1498, 9, 29), 138.0, lat + dlat)
    assert (dedupe.distance_km(w, n) <= dedupe.distance_bound((w.lat + n.lat) / 2)) is merged
    assert (dedupe.match([w], [n]).pairs != []) is merged


def test_the_bound_is_at_most_20_7_km():
    assert round(dedupe.distance_bound(0), 1) == 20.7 and dedupe.distance_bound(89) < dedupe.distance_bound(0)


def test_a_year_only_row_matches_in_the_same_year_and_fails_two_years_apart():
    shaanxi = wd("wd:Q191293", gregorian(1556, 2, 2), 109.7, 34.5)
    assert dedupe.match([shaanxi], [wd("noaa-eq:1", calendar.from_noaa(1556), 109.7, 34.5)]).pairs != []
    assert dedupe.match([shaanxi], [wd("noaa-eq:1", calendar.from_noaa(1558), 109.7, 34.5)]).pairs == []


def test_two_noaa_rows_tied_for_one_item_are_ambiguous_and_merge_nothing():
    item = wd("wd:Q1", gregorian(1498, 9, 29))
    a, b = wd("noaa-eq:1", calendar.from_noaa(1498, 9, 27)), wd("noaa-eq:2", calendar.from_noaa(1498, 9, 27))
    result = dedupe.match([item], [a, b])
    assert result.pairs == [] and result.ambiguous == [{"id": "wd:Q1", "tied": ["noaa-eq:1", "noaa-eq:2"]}]
    reverse = dedupe.match([item, wd("wd:Q2", gregorian(1498, 9, 29))], [a])
    assert reverse.pairs == [] and reverse.ambiguous == [{"id": "noaa-eq:1", "tied": ["wd:Q1", "wd:Q2"]}]


def test_the_nearer_candidate_wins_and_mutual_best_is_required():
    item = wd("wd:Q1", gregorian(1498, 9, 29))
    near, far = wd("noaa-eq:1", calendar.from_noaa(1498, 9, 27)), wd("noaa-eq:2", calendar.from_noaa(1498, 9, 25))
    assert dedupe.match([item], [far, near]).pairs == [("wd:Q1", "noaa-eq:1")]


def test_a_non_earthquake_at_the_same_place_and_day_does_not_match(fixture_rows):
    """The class gate: a NOAA row moved onto a real Wikidata event that is not an earthquake, at its point and
    day, stays on its own; the same row moved onto Shaanxi still merges."""
    stores = read.read_fixtures()
    normalized = stage.dates.normalize(stores)
    clio, _ = stage.cliopatria(FIXTURES)
    classifier = stage.classify.classifier(stores.classes, clio)
    assembled = stage.records.assemble(stores, normalized, classifier, clio)
    gated = {c.id for c in stage.earthquake_candidates(assembled.events, stores, normalized, classifier)}
    assert gated == {"wd:Q191293", "wd:Q1188930", "wd:Q4549898"}
    other = next(e for e in assembled.events if e["id"] not in gated and e["precisionYears"] < 1 / 300
                 and e["id"].startswith("wd:") and "#" not in e["id"])
    y, m, d = calendar.to_calendar(other["interval"]["start"])
    lon, lat = other["geometry"]["coordinates"]
    moved = {**row(fixture_rows, 7383), "id": 1, "year": y, "month": m, "day": d, "longitude": lon, "latitude": lat}
    _, section = stage.with_noaa(assembled, stores, normalized, classifier, [moved])
    assert section["merged"] == [] and any(e["id"] == "noaa-eq:1" for e in assembled.events)
    assembled = stage.records.assemble(stores, normalized, classifier, clio)
    onto = {**moved, "year": 1556, "month": 2, "day": 2, "longitude": 109.7, "latitude": 34.5}
    _, section = stage.with_noaa(assembled, stores, normalized, classifier, [onto])
    assert section["merged"] == [{"wikidata": "wd:Q191293", "noaa": "noaa-eq:1"}]


def test_shuffled_input_gives_the_same_output(fixture_rows):
    found = noaa_events.normalize(fixture_rows)
    shuffled = list(fixture_rows)
    random.Random(52).shuffle(shuffled)
    again = noaa_events.normalize(shuffled)
    assert again.events == found.events and again.dropped == found.dropped
    noaa_dated = [dedupe.Dated(e["id"], found.dates[e["id"]], *e["geometry"]["coordinates"]) for e in found.events]
    wikidata = [wd("wd:Q4549898", gregorian(1498, 9, 29)), wd("wd:Q191293", gregorian(1556, 2, 2), 109.7, 34.5),
                wd("wd:Q1188930", gregorian(1509, 9, 14), 28.1, 40.8)]
    first = dedupe.match(wikidata, noaa_dated)
    random.Random(7).shuffle(noaa_dated)
    assert dedupe.match(list(reversed(wikidata)), noaa_dated) == first
    assert len(first.pairs) == 3


def test_the_report_lists_possible_noaa_double_listings_without_merging_them(noaa_stage):
    """Decision 3: two NOAA rows never merge. 779 and 781 (1595, 4.1 km apart) are listed and both ship."""
    events, rep = noaa_stage
    pair = next(d for d in rep["noaa"]["doubleListings"] if d["ids"] == ["noaa-eq:779", "noaa-eq:781"])
    assert pair["km"] <= 100 and "noaa-eq:779" in events and "noaa-eq:781" in events
    assert all(d["km"] <= dedupe.DOUBLE_LISTING_KM for d in rep["noaa"]["doubleListings"])
    assert any(line.startswith("  NOAA: 268 rows; 255 events on their own; 3 merged") for line in stage.report.summary_lines(rep))
    assert len(rep["noaa"]["doubleListings"]) == 8
    assert all(d["dayGap"] <= 10 for d in rep["noaa"]["doubleListings"])  # no year-only rows of neighbouring years


def test_double_listings_take_the_same_bucket_only_for_coarse_dates():
    """Two year-only rows a year apart at one point are not listed; two in the same year are."""
    a = wd("noaa-eq:1", calendar.from_noaa(1500), 10.0, 45.0)
    assert dedupe.double_listings([a, wd("noaa-eq:2", calendar.from_noaa(1501), 10.0, 45.0)]) == []
    assert dedupe.double_listings([a, wd("noaa-eq:2", calendar.from_noaa(1500, 6), 10.0, 45.0)]) == [
        {"ids": ["noaa-eq:1", "noaa-eq:2"], "dayGap": 0, "km": 0.0}]


@pytest.mark.parametrize("precision, year, noaa_year, merged", [
    (8, 1400, 1419, True),   # decade [1400, 1410) and the adjacent [1410, 1420)
    (8, 1400, 1420, False),
    (7, 1401, 1600, True),   # century [1401, 1501) and the adjacent [1501, 1601)
    (7, 1401, 1601, False),
])
def test_coarse_wikidata_dates_match_up_to_the_adjacent_bucket(precision, year, noaa_year, merged):
    """The pre-filter allows 2P + 1 years, so a pair in adjacent decades or centuries reaches the bucket test."""
    item = wd("wd:Q1", calendar.SourceDate(year, None, None, precision))
    noaa_row = wd("noaa-eq:1", calendar.from_noaa(noaa_year))
    assert dedupe.dates_match(item.date, noaa_row.date) is merged
    assert (dedupe.match([item], [noaa_row]).pairs == [("wd:Q1", "noaa-eq:1")]) is merged


def test_the_day_gap_is_between_intervals_so_the_containing_year_wins():
    """Wikidata 1498-12-30 against year-only rows 1498 and 1499 at the same point: gaps 0 and 2. It pairs with 1498."""
    item = wd("wd:Q1", gregorian(1498, 12, 30))
    y1498, y1499 = wd("noaa-eq:1", calendar.from_noaa(1498)), wd("noaa-eq:2", calendar.from_noaa(1499))
    assert dedupe.day_gap(item.date, y1498.date) == 0 and dedupe.day_gap(item.date, y1499.date) == 2
    assert dedupe.match([item], [y1499, y1498]).pairs == [("wd:Q1", "noaa-eq:1")]
    assert dedupe.day_gap(gregorian(1498, 9, 29), calendar.from_noaa(1498, 9, 20)) == 9


def test_the_gate_leaves_out_p571_events_and_area_geometries():
    stores = read.read_fixtures()
    normalized = stage.dates.normalize(stores)
    clio, _ = stage.cliopatria(FIXTURES)
    classifier = stage.classify.classifier(stores.classes, clio)
    assembled = stage.records.assemble(stores, normalized, classifier, clio)
    shaanxi = next(e for e in assembled.events if e["id"] == "wd:Q191293")
    inception = {**shaanxi, "id": "wd:Q191293#P571"}
    area = {**shaanxi, "geometry": {"type": "Area", "ref": "geo:0123456789abcdef"}}
    gate = lambda events: [c.id for c in stage.earthquake_candidates(events, stores, normalized, classifier)]
    assert gate([shaanxi]) == ["wd:Q191293"]
    assert gate([inception]) == [] and gate([area]) == []


# --- PR B: relevance signals -----------------------------------------------------------------------------


def test_noaa_signals_are_impact_and_evidence_never_page_views(noaa_stage):
    """A NOAA-only event has no curated inclusion (lead, 2026-12-11): every NOAA row is on NOAA's list, so the
    value would be a constant. Nor has it language breadth or cross-region reach: it has no Wikidata item."""
    events, rep = noaa_stage
    nankaido = events["noaa-eq:653"]["relevance"]["signals"]  # magnitude 7.5, no deaths
    assert set(nankaido) == {"physical-impact", "evidence-quality"}
    reggio = events["noaa-eq:669"]["relevance"]["signals"]  # no magnitude, no deaths: impact absent, not zero
    assert set(reggio) == {"evidence-quality"} and events["noaa-eq:669"]["relevance"]["score"] == reggio["evidence-quality"]
    assert not any("curated-inclusion" in e["relevance"]["signals"] for i, e in events.items() if i.startswith("noaa-eq:"))
    meio = events["wd:Q4549898"]["relevance"]["signals"]
    assert "physical-impact" in meio and "curated-inclusion" in meio  # merged: NOAA is a second curator
    assert {f for f in noaa_events.Signals.__dataclass_fields__} == {"deaths", "magnitude", "severe"}
    assert noaa_events.signals({"deaths": 7, "deathsTotal": 9}) == noaa_events.Signals(9.0, None)
    assert noaa_events.signals({"deaths": 7, "eqMagnitude": 6.1}) == noaa_events.Signals(7.0, 6.1)


def test_a_quake_with_known_impact_ranks_above_a_no_data_quake_where_the_data_allows(noaa_stage):
    """Ecuador 1556 (736, M7.6) and Reggio di Calabria 1509 (669, no magnitude or deaths) share the environment
    x 1500 group, day precision and one source, so their evidence quality is equal (0.5577). 736 adds a
    physical impact of 0.7346 and ranks above. It is not a rule for every pair: a low impact rank (the
    weakest quake of its group) pulls a score below the evidence quality alone, and the fixture has impact
    quakes scoring 0.0887 next to no-data quakes at 0.5577."""
    events, _ = noaa_stage
    ecuador, reggio = events["noaa-eq:736"]["relevance"], events["noaa-eq:669"]["relevance"]
    assert ecuador["signals"]["evidence-quality"] == reggio["signals"]["evidence-quality"] == 0.5577
    assert ecuador["signals"]["physical-impact"] == 0.7346 and ecuador["score"] > reggio["score"]
    noaa_1500 = [e for i, e in events.items() if i.startswith("noaa-eq:") and relevance.century(e) == 1500]
    with_impact = [e["relevance"]["score"] for e in noaa_1500 if "physical-impact" in e["relevance"]["signals"]]
    without = [e["relevance"]["score"] for e in noaa_1500 if "physical-impact" not in e["relevance"]["signals"]]
    assert min(with_impact) < max(without) and sum(with_impact) / len(with_impact) > sum(without) / len(without)


def plain_event(rid: str, sources: list[dict]) -> dict:
    return {"id": rid, "title": {"en": "x"}, "interval": {"start": 1500.0, "end": 1500.1},
            "precisionYears": 1 / 365.2425, "geometry": {"type": "Point", "coordinates": [138.0, 34.0]},
            "domain": "environment", "sources": sources}


def test_a_merged_event_has_noaa_as_a_second_curator_and_a_noaa_only_event_has_none():
    """Two Wikidata events of one group without P1343 or P1435, one merged with a NOAA row: the merged one ranks
    above on curated inclusion and on the source half of evidence quality. A NOAA-only event beside them
    has no curated inclusion."""
    wikidata = {"sourceId": "src:wikidata"}
    plain = plain_event("wd:Q1", [wikidata])
    merged = plain_event("wd:Q2", [wikidata, {"sourceId": NOAA_ID, "locator": "1"}])
    alone = plain_event("noaa-eq:1", [{"sourceId": NOAA_ID, "locator": "1"}])
    items = {q: stage.dates.ItemDates(q, {}, None, None) for q in ("Q1", "Q2")}

    class Regions:
        def of_point(self, lon, lat):
            return "east-asia"

    relevance.assign([plain, merged, alone], [], read.Stores(items={}, links={}), stage.dates.Normalized(items, [], []),
                     Regions(), {"wd:Q2": noaa_events.Signals(None, 7.0), "noaa-eq:1": noaa_events.Signals(None, None)})
    assert plain["relevance"]["signals"]["curated-inclusion"] == 0.0
    assert merged["relevance"]["signals"]["curated-inclusion"] == 1.0
    assert merged["relevance"]["signals"]["physical-impact"] == 0.5  # the only impact of its group (#360)
    assert merged["relevance"]["signals"]["evidence-quality"] > plain["relevance"]["signals"]["evidence-quality"]
    assert set(alone["relevance"]["signals"]) == {"evidence-quality"}
