"""The committed fixtures (design 3.5): a real, measured subset of the locked snapshot."""

import json

import pytest

from pipeline.fetch import wikidata
from pipeline.fetch.cut_fixtures import CALENDAR_DIR, FROM_YEAR_MAX, MAX_BYTES, TO_YEAR_MIN, swap_in
from pipeline.fetch.http import FetchError, sha256_file
from pipeline.fetch.refresh import cliopatria_qids
from pipeline.fetch.sources import (
    CLIOPATRIA_FILE, FIXTURES, LOCK, locked_files, read_fixtures_lock, read_geojson, read_lock, verify_files,
)


@pytest.fixture(scope="module")
def flock():
    return read_fixtures_lock()


@pytest.fixture(scope="module")
def rows():
    return read_geojson(FIXTURES / CLIOPATRIA_FILE)["features"]


def test_all_fixtures_together_stay_under_5_mb():
    total = sum(p.stat().st_size for p in FIXTURES.rglob("*") if p.is_file())
    assert total < MAX_BYTES, f"fixtures measure {total} bytes"


def test_fixture_checksums_match_the_fixtures_lock(flock):
    verify_files(FIXTURES, flock["sources"])
    on_disk = sorted(p.relative_to(FIXTURES).as_posix() for p in FIXTURES.rglob("*")
                     if p.is_file() and p.relative_to(FIXTURES).parts[0] != CALENDAR_DIR)
    assert on_disk == sorted([*locked_files(flock), "fixtures.lock.json"])


def test_calendar_fixtures_match_their_own_lock():
    """`fixtures/raw/calendar/` is evidence for design 3.2, locked by `calendar.lock.json`, not cut from the snapshot."""
    root = FIXTURES / CALENDAR_DIR
    lock = json.loads((root / "calendar.lock.json").read_text(encoding="utf-8"))
    files = {f["path"]: f for s in lock["sources"] for f in s["files"]}
    on_disk = sorted(p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file())
    assert on_disk == sorted([*files, "calendar.lock.json"])
    for rel, f in files.items():
        assert (root / rel).stat().st_size == f["bytes"], rel
        assert sha256_file(root / rel) == f["sha256"], rel
    for s in lock["sources"]:
        assert s["retrieved"] == "2026-12-09" and s["attribution"] and s["url"].startswith("https://")
        assert s["license"] in ("CC0-1.0", "LicenseRef-PublicDomain") and s["licenseUrl"].startswith("https://"), s["id"]
    noaa = next(s for s in lock["sources"] if s["id"] == "src:noaa-ncei-earthquakes")
    assert any("public domain" in e["quote"] for e in noaa["licenseEvidence"])


def make_trees(tmp_path):
    """An existing fixtures tree with calendar evidence and a stale file, and a new cut beside it."""
    out, tmp = tmp_path / "raw", tmp_path / "raw.part"
    (out / CALENDAR_DIR / "noaa").mkdir(parents=True)
    (out / CALENDAR_DIR / "noaa" / "x.json").write_bytes(b"{}\r\n")
    (out / "stale.json").write_bytes(b"old")
    (tmp / "wikidata").mkdir(parents=True)
    (tmp / "wikidata" / "new.json").write_bytes(b"new")
    return out, tmp


def test_a_new_cut_replaces_the_tree_but_keeps_the_calendar_fixtures(tmp_path):
    """The last step of `cut()`: the new tree replaces the old one, and `calendar/` survives byte for byte."""
    out, tmp = make_trees(tmp_path)
    swap_in(tmp, out)
    assert not tmp.exists()
    files = sorted(p.relative_to(out).as_posix() for p in out.rglob("*") if p.is_file())
    assert files == ["calendar/noaa/x.json", "wikidata/new.json"]
    assert (out / CALENDAR_DIR / "noaa" / "x.json").read_bytes() == b"{}\r\n"


def test_a_cut_over_the_cap_counts_the_calendar_fixtures_and_leaves_the_tree(tmp_path, monkeypatch):
    out, tmp = make_trees(tmp_path)
    monkeypatch.setattr("pipeline.fetch.cut_fixtures.MAX_BYTES", 4)  # "new" is 3 bytes; calendar adds 4
    with pytest.raises(FetchError):
        swap_in(tmp, out)
    assert (out / "stale.json").exists() and (out / CALENDAR_DIR / "noaa" / "x.json").exists()


def test_fixtures_were_cut_from_the_locked_snapshot(flock):
    lock = read_lock(LOCK)
    assert flock["snapshot"]["id"] == lock["snapshot"]["id"]
    assert flock["snapshot"]["sha256"] == lock["snapshot"]["sha256"]
    for fe, se in zip(sorted(flock["sources"], key=lambda e: e["id"]), sorted(lock["sources"], key=lambda e: e["id"])):
        same = ("id", "title", "url", "license", "attribution", "retrieved", "version")
        assert {k: fe[k] for k in same} == {k: se[k] for k in same}
        assert fe["changes"] == ["fixture_cut"] and "modified" not in fe  # issue #34


def test_every_polity_row_overlaps_1400_to_1600(flock, rows):
    assert len(rows) == flock["cut"]["cliopatria"]["rows"] > 1000
    for f in rows:
        p = f["properties"]
        assert p["FromYear"] <= FROM_YEAR_MAX and p["ToYear"] >= TO_YEAR_MIN, p["Name"]
    # The cut spans the 1500 era boundary (design 3.6), so both archives have rows.
    assert any(f["properties"]["FromYear"] < 1500 for f in rows)
    assert any(f["properties"]["ToYear"] >= 1500 for f in rows)


def test_polity_rows_keep_every_cliopatria_column(rows):
    expected = {"Name", "FromYear", "ToYear", "Area", "Type", "Wikipedia", "Wikidata", "SeshatID", "Components", "MemberOf"}
    assert all(set(f["properties"]) == expected for f in rows)


def test_every_fixture_qid_has_its_wikidata_entity(rows):
    entities = {}
    for p in sorted((FIXTURES / "wikidata").glob("wbgetentities-*.json")):
        entities.update(json.loads(p.read_text(encoding="utf-8"))["entities"])
    qids = cliopatria_qids({"features": rows})
    assert sorted(entities, key=wikidata.qid_key) == qids
    for e in entities.values():
        if "missing" in e or wikidata.needs_fallback(e):
            continue
        assert set(e["labels"]) <= set(wikidata.LABEL_LANGUAGES)
