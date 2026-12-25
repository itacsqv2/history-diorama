"""`npm run data:refresh` failure paths (design 3.5): a failed refresh exits 1 and leaves the lock unchanged.

No test here reaches a source: `fetch_all` and `publish` are replaced.
"""

import json
import shutil
import tarfile

import pytest

from pipeline.fetch import events, noaa, osm, redirect_source, refresh
from pipeline.fetch.http import FetchError, RequestCap
from pipeline.fetch.sources import (
    FIXTURES, NATURAL_EARTH_LAYERS, NATURAL_EARTH_LOOKUP_LAYERS, read_fixtures_lock, read_lock,
)
from pipeline.tests.test_noaa import carried, carry_run, noaa_server  # noqa: F401  (fixtures)

# The real step, taken before `conftest.py` replaces it for each test.
FETCH_OSM = refresh.fetch_osm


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


# Issue #49: the event snapshot in the lock, the caps, and --resume. No source is reached: downloads,
# the polity labels and the event stages are replaced by local files.

EVENT_FILES = ["wikidata/events/items-0001.jsonl", "wikidata/events/entities-0001.jsonl",
               "wikidata/events/first-revisions.json"]


@pytest.fixture
def offline_sources(monkeypatch):
    """Downloads write a small real file; the polity labels and the event stages write their files. The
    redirect source (#69, `test_redirect_source.py`) is replaced and records the lock it was given."""
    calls = {"events": 0, "clients": [], "found": [], "previous": [], "commons": 0}

    def fake_commons(raw, client, retrieved, log=print, **kw):
        # The photo step (#130, `test_commons.py`) reads real stored items; the stages here write `{}` lines.
        calls["commons"] += 1
        return None

    def fake_redirects(raw, previous_lock, cache, client, log, **kw):
        calls["previous"].append(previous_lock)
        return []

    def fake_download(url, dest, *a, **k):
        dest.parent.mkdir(parents=True, exist_ok=True)
        if dest.name.endswith(".zip"):
            shutil.copy(FIXTURES / "cliopatria" / "cliopatria.geojson.zip", dest)
        else:
            dest.write_bytes(b'{"type":"FeatureCollection","features":[]}\n')

    def fake_polity(raw, client, log, state, save):
        (raw / "wikidata").mkdir(parents=True, exist_ok=True)
        (raw / "wikidata" / "wbgetentities-001.json").write_bytes(b'{"entities":{}}')
        state["polity"] = {"files": [{"path": "wikidata/wbgetentities-001.json"}], "lookups": 0, "revisions": False}
        return [refresh.file_entry(raw, "wikidata/wbgetentities-001.json")], 0

    def fake_events(run, fallback_left):
        calls["events"] += 1
        calls["clients"].append(dict(run.client.counts))
        found = run.raw / EVENT_FILES[0]
        calls["found"].append(found.read_bytes() if found.is_file() else None)
        assert fallback_left == 500
        for rel in EVENT_FILES:
            (run.raw / rel).parent.mkdir(parents=True, exist_ok=True)
            (run.raw / rel).write_bytes(b"{}\n")
        run.client.counts["sparql"] += 7
        run.save()
        return list(EVENT_FILES), {"items": 1, "fallback": {}}

    def fake_noaa(raw, client, max_year, log, resume=False):
        # One recorded HazEL answer (issue #5) as the only page; test_noaa.py covers the real fetch.
        rel = noaa.page_file(1)
        (raw / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(FIXTURES / "calendar" / "noaa" / "earthquakes-1498.json", raw / rel)
        return [refresh.file_entry(raw, rel, noaa.page_url(max_year, 1))], {"pages": 1, "rows": 4}

    monkeypatch.setattr(refresh, "download", fake_download)
    monkeypatch.setattr(refresh, "fetch_polity_labels", fake_polity)
    monkeypatch.setattr(events, "fetch_events", fake_events)
    monkeypatch.setattr(refresh, "fetch_commons", fake_commons)
    monkeypatch.setattr(noaa, "fetch", fake_noaa)
    monkeypatch.setattr(redirect_source, "fetch", fake_redirects)
    return calls


def test_events_locked_under_src_wikidata(tmp_path, old_lock, offline_sources, capsys):
    assert run(tmp_path, old_lock) == 0
    assert offline_sources["commons"] == 1  # the photo step runs once; no photo passed, so the lock has no src:commons
    assert "src:commons" not in {e["id"] for e in read_lock(old_lock)["sources"]}
    assert offline_sources["previous"] == [old_lock]  # the lock this refresh replaces, read before it is written
    lock = read_lock(old_lock)
    by_id = {e["id"]: [f["path"] for f in e["files"]] for e in lock["sources"]}
    assert set(EVENT_FILES) <= set(by_id["src:wikidata"])
    assert by_id["src:noaa-ncei-earthquakes"] == ["noaa/earthquakes-p001.json"]
    assert by_id["src:naturalearth"] == [f"naturalearth/{n}.geojson" for n in (*NATURAL_EARTH_LAYERS, *NATURAL_EARTH_LOOKUP_LAYERS)]
    assert "naturalearth/ne_110m_admin_0_countries.geojson" in by_id["src:naturalearth"]
    # The archive holds them, and the notice names the new files.
    asset = tmp_path / "cache" / "refresh-2026-12-31" / "diorama-raw-2026-12-31.tar.zst"
    with tarfile.open(asset, "r:zst") as tar:
        names = tar.getnames()
        notice = tar.extractfile("LICENSES/ATTRIBUTION.md").read().decode()
    assert set(EVENT_FILES) <= set(names)
    assert "ne_110m_admin_0_countries" in notice and "Wikidata events, places and people" in notice
    out = capsys.readouterr().out
    assert "Requests: 7 query service (cap 6000), 0 API (cap 15000), 0 NOAA (cap 100)" in out
    assert "NOAA: 1 pages, 4 rows" in out
    assert "gh release create data-2026-12-31" in out and "--prerelease --latest=false" in out


def test_failure_keeps_old_lock(tmp_path, old_lock, offline_sources, monkeypatch, capsys):
    before = old_lock.read_bytes()

    def capped(run, fallback_left):
        raise RequestCap("the sparql request cap of 6000 is reached")

    monkeypatch.setattr(events, "fetch_events", capped)
    assert run(tmp_path, old_lock) == 1
    assert old_lock.read_bytes() == before
    assert "data:refresh FAILED: the sparql request cap of 6000 is reached" in capsys.readouterr().err


def test_an_archive_over_the_cap_keeps_the_old_lock(tmp_path, old_lock, offline_sources, monkeypatch, capsys):
    before = old_lock.read_bytes()
    monkeypatch.setattr(refresh, "ARCHIVE_CAP", 100)
    assert run(tmp_path, old_lock) == 1
    assert old_lock.read_bytes() == before
    assert "over the 100 byte cap" in capsys.readouterr().err


def test_resume_keeps_the_stored_work_and_the_request_counts(tmp_path, old_lock, offline_sources):
    work = tmp_path / "cache" / "refresh-2026-12-31"
    (work / "raw" / "wikidata" / "events").mkdir(parents=True)
    (work / "raw" / "wikidata" / "events" / "items-0001.jsonl").write_bytes(b"kept\n")
    (work / "state.json").write_text(json.dumps({"counts": {"sparql": 40, "api": 31}}), encoding="utf-8")
    argv = ["--date", "2026-12-31", "--lock", str(old_lock), "--cache", str(tmp_path / "cache")]
    assert refresh.main([*argv, "--resume"]) == 0
    assert offline_sources["clients"] == [{"sparql": 40, "api": 31}]
    assert offline_sources["found"] == [b"kept\n"]
    assert json.loads((work / "state.json").read_text(encoding="utf-8"))["counts"] == {"sparql": 47, "api": 31, "noaa": 0}
    # Without --resume the work directory starts empty.
    (work / "raw" / "marker").write_bytes(b"x")
    assert refresh.main(argv) == 0
    assert not (work / "raw" / "marker").exists()
    assert offline_sources["clients"][-1] == {"sparql": 0, "api": 0}


# Issue #61: the OpenStreetMap extract. `conftest.py` gives the other tests none; here a local file stands for it.


def fake_osm(calls):
    def fetch(raw, work, cache, build, retrieved, log=print):
        calls.append(build)
        (raw / "osm").mkdir(parents=True, exist_ok=True)
        (raw / "osm" / "milan.pmtiles").write_bytes(b"not OpenStreetMap data")
        return refresh.source_entry("src:osm-protomaps", retrieved, [refresh.file_entry(raw, "osm/milan.pmtiles")],
                                    "Protomaps daily build " + build)
    return fetch


def test_the_extract_is_locked_archived_and_carried(tmp_path, old_lock, offline_sources, monkeypatch):
    calls = []
    monkeypatch.setattr(refresh, "fetch_osm", fake_osm(calls))
    assert run(tmp_path, old_lock) == 0
    assert calls == ["20261231"]  # the build of --date
    assert "src:osm-protomaps" in {e["id"] for e in read_lock(old_lock)["sources"]}
    with tarfile.open(tmp_path / "cache" / "refresh-2026-12-31" / "diorama-raw-2026-12-31.tar.zst", "r:zst") as tar:
        assert "osm/milan.pmtiles" in tar.getnames()
    # --osm-build names another build.
    assert refresh.main(["--date", "2026-12-31", "--osm-build", "20261230", "--lock", str(old_lock),
                         "--cache", str(tmp_path / "cache")]) == 0
    assert calls[-1] == "20261230"


def test_a_failed_extract_keeps_the_old_lock(tmp_path, old_lock, offline_sources, monkeypatch, capsys):
    before = old_lock.read_bytes()

    def failing(*args, **kwargs):
        raise FetchError("https://build.protomaps.com/20261231.pmtiles: the extract is over the limit")

    monkeypatch.setattr(refresh, "fetch_osm", failing)
    assert run(tmp_path, old_lock) == 1
    assert old_lock.read_bytes() == before
    assert "data:refresh FAILED: https://build.protomaps.com/20261231.pmtiles" in capsys.readouterr().err


def test_a_wrong_osm_build_is_a_usage_error():
    with pytest.raises(SystemExit):
        refresh.main(["--osm-build", "2026-12-25"])


# The carried refresh and the extract, with the real `fetch_osm`: only the go-pmtiles cut is replaced.


@pytest.fixture
def cuts(monkeypatch):
    """Each call of the cut writes another body, and records its build."""
    calls = []

    def cut(raw, work, cache, build, log=print):
        calls.append(build)
        (raw / "osm").mkdir(parents=True, exist_ok=True)
        (raw / osm.PATH).write_bytes(f"cut {len(calls)}, not OpenStreetMap data".encode())
        return osm.build_url(build)

    monkeypatch.setattr(refresh, "fetch_osm", FETCH_OSM)
    monkeypatch.setattr(osm, "fetch", cut)
    return calls


def osm_entry(lock_path):
    return next(e for e in read_lock(lock_path)["sources"] if e["id"] == "src:osm-protomaps")


def archived_osm(cache, date):
    with tarfile.open(cache / f"refresh-{date}" / f"diorama-raw-{date}.tar.zst", "r:zst") as tar:
        return tar.extractfile(osm.PATH).read()


def test_a_carried_refresh_cuts_the_extract_the_carried_lock_lacks_then_keeps_it(tmp_path, carried, noaa_server, cuts):
    carried_lock, cache = carried
    first, second = tmp_path / "first.lock.json", tmp_path / "second.lock.json"
    assert carry_run(tmp_path, carried_lock, cache, first, "2026-12-31") == 0
    assert cuts == ["20261231"] and osm_entry(first)["extract"] == osm.extract_facts()
    # The next refresh carries from that lock: the same facts, so the entry and its bytes stay.
    (cache / "diorama-raw-2026-12-31.tar.zst").write_bytes((cache / "refresh-2026-12-31" / "diorama-raw-2026-12-31.tar.zst").read_bytes())
    assert carry_run(tmp_path, first, cache, second, "2027-01-02") == 0
    assert cuts == ["20261231"] and osm_entry(second) == osm_entry(first)
    assert archived_osm(cache, "2027-01-02") == archived_osm(cache, "2026-12-31")


@pytest.mark.parametrize("change", ["build asked", "another area", "another zoom"])
def test_a_carried_extract_is_cut_again_for_osm_build_or_other_facts(tmp_path, carried, noaa_server, cuts, monkeypatch, change):
    carried_lock, cache = carried
    first, second = tmp_path / "first.lock.json", tmp_path / "second.lock.json"
    assert carry_run(tmp_path, carried_lock, cache, first, "2026-12-31") == 0
    (cache / "diorama-raw-2026-12-31.tar.zst").write_bytes((cache / "refresh-2026-12-31" / "diorama-raw-2026-12-31.tar.zst").read_bytes())
    extra = []
    if change == "build asked":
        extra = ["--osm-build", "20270101"]
    elif change == "another area":
        monkeypatch.setattr(osm, "BBOX", (9.0, 45.0, 9.5, 45.6))
    else:
        monkeypatch.setattr(osm, "MAX_ZOOM", 13)
    assert carry_run(tmp_path, first, cache, second, "2027-01-02", *extra) == 0
    assert cuts[1:] == ["20270101" if extra else "20270102"]
    entry = osm_entry(second)
    assert entry["extract"] == osm.extract_facts() and entry["retrieved"] == "2027-01-02"
    assert archived_osm(cache, "2027-01-02").startswith(b"cut 2,")
    # A resumed run does not check the carried extract it replaces.
    assert carry_run(tmp_path, first, cache, second, "2027-01-02", *extra, "--resume") == 0
