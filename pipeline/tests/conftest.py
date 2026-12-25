"""Shared test setup.

Every Python test runs with the network blocked except loopback (design 3.5; `pipeline/offline.py`).
One real fixture build is shared by the tests that read its output (`fixture_build`), because GDAL's
tile writing takes about a minute. Tests that check only build plumbing stub the tiles (`stub_tiles`).
The determinism test keeps its own two real builds. Every build a test runs writes its event stage
into a temporary folder (`_event_stage`), never into the repository's `data/stage/`.
"""

import json
from pathlib import Path

import pytest

from pipeline import build, offline
from pipeline.events import stage as event_stage
from pipeline.fetch.sources import FIXTURES, read_fixtures_lock
from pipeline.polities import era
from pipeline.publish import guard, places


@pytest.fixture(autouse=True)
def _no_photo_fetch(request, monkeypatch):
    """The refresh's photo step (#130) asks Wikidata and Commons. Tests that run the refresh get none; `test_commons.py`
    tests the step itself."""
    if request.module.__name__.rsplit(".", 1)[-1] != "test_commons":
        from pipeline.fetch import refresh
        monkeypatch.setattr(refresh, "fetch_commons", lambda *a, **k: None)


@pytest.fixture(autouse=True)
def _no_osm_fetch(request, monkeypatch):
    """The refresh's OpenStreetMap step (#61) downloads a tool and reads a Protomaps build. Tests that run the refresh get
    none, and the fixtures never hold OpenStreetMap data; `test_osm.py` tests the step itself."""
    if request.module.__name__.rsplit(".", 1)[-1] != "test_osm":
        from pipeline.fetch import refresh
        monkeypatch.setattr(refresh, "fetch_osm", lambda *a, **k: None)


@pytest.fixture(autouse=True)
def _offline():
    offline.install()
    yield


@pytest.fixture(autouse=True, scope="session")
def _event_stage(tmp_path_factory):
    """Points the build's default event stage folder at a temporary one for the whole session."""
    default = event_stage.STAGE
    event_stage.STAGE = tmp_path_factory.mktemp("event-stage") / "wikidata"
    yield event_stage.STAGE
    event_stage.STAGE = default


@pytest.fixture(autouse=True)
def _paleo_offline(monkeypatch):
    """A refresh test never reaches Zenodo, Macrostrat or the Paleobiology Database (#200, #202): the plate models, the
    stage table and the fossil list come from the fixtures, with each file's own sha256. `test_paleo.py` and
    `test_pbdb.py` test the real fetches against local files."""
    import shutil
    from pipeline.fetch import refresh
    from pipeline.fetch.sources import MACROSTRAT_ID, PALEO_IDS, PBDB_ID

    def entries_of(raw, retrieved, ids):
        entries = []
        for entry in read_fixtures_lock()["sources"]:
            if entry["id"] not in ids:
                continue
            for f in entry["files"]:
                (raw / f["path"]).parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(FIXTURES / f["path"], raw / f["path"])
            entries.append(refresh.source_entry(entry["id"], retrieved, [refresh.file_entry(raw, f["path"])
                                                                         for f in entry["files"]], entry["version"]))
        return entries

    monkeypatch.setattr(refresh, "fetch_paleo", lambda raw, work, retrieved, log=print: entries_of(raw, retrieved, PALEO_IDS))
    monkeypatch.setattr(refresh, "fetch_macrostrat", lambda raw, retrieved, log=print: entries_of(raw, retrieved, (MACROSTRAT_ID,))[0])
    monkeypatch.setattr(refresh, "fetch_pbdb", lambda raw, work, retrieved, log=print: entries_of(raw, retrieved, (PBDB_ID,))[0])

    def fixture_life(raw, work, client, entries, log=print, retrieved=None):
        """The first-appearance files (#247) of the fixtures, in place of about 360 PBDB requests and one query."""
        from pipeline.fetch import life
        files = {}
        for entry in read_fixtures_lock()["sources"]:
            paths = [f["path"] for f in entry["files"] if f["path"] in life.FILES]
            for p in paths:
                (raw / p).parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(FIXTURES / p, raw / p)
            if paths:
                files[entry["id"]] = [refresh.file_entry(raw, p) for p in paths]
        return life.attach(entries, files, retrieved)

    monkeypatch.setattr(refresh, "fetch_life", fixture_life)


# The polity report of the shared fixture build, which `build.build` prints but does not return.
_REPORTS: list[dict] = []
# The publish report of the shared fixture build, read at once: later builds of the session share its folder.
_PUBLISH_REPORTS: list[dict] = []


@pytest.fixture(scope="session")
def fixture_build(tmp_path_factory) -> tuple[Path, list[str]]:
    """`(out, written files)` of one real fixture build. Read it; never write into it."""
    out = tmp_path_factory.mktemp("fixture-build") / "data"
    offline.install()
    publish = era.publish

    def recording_publish(*args, **kwargs):
        report = publish(*args, **kwargs)
        _REPORTS.append(report)
        return report

    era.publish = recording_publish
    try:
        written = build.build(read_fixtures_lock(), FIXTURES, out)
    finally:
        era.publish = publish
    report = event_stage.STAGE.parent / build.PUBLISH_REPORT_FILE
    _PUBLISH_REPORTS.append(json.loads(report.read_text(encoding="utf-8")))
    return out, [p.as_posix() for p in written]


@pytest.fixture(scope="session")
def fixture_report(fixture_build) -> dict:
    """The `era.publish` report of the shared fixture build: what the polity build ran."""
    assert len(_REPORTS) == 1
    return _REPORTS[0]


@pytest.fixture(scope="session")
def fixture_publish_report(fixture_build) -> dict:
    """`publish-report.json` of the shared fixture build."""
    assert len(_PUBLISH_REPORTS) == 1
    return _PUBLISH_REPORTS[0]


@pytest.fixture
def stub_tiles(monkeypatch):
    """Replaces GDAL's tile writing, polities and places, with an empty file, for tests of build plumbing only.
    The places-archive check, which fails on an empty archive, is replaced by one that only counts."""
    def write_tiles(path: Path, copies) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"")
    monkeypatch.setattr(era, "write_tiles", write_tiles)
    monkeypatch.setattr(places, "write_tiles", write_tiles)
    monkeypatch.setattr(guard, "check_places", lambda folder, expected=None: expected or 0)
