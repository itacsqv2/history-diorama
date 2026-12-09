"""The data build (design 3.5): canonical output, schema-valid sources, and a failed build keeps the old output."""

import json
import math
import shutil

import pytest

from pipeline import build, canonical
from pipeline.fetch.sources import FIXTURES, SOURCES, LockError, read_fixtures_lock, sha256_file, write_json
from pipeline.schema import validate_document


def test_canonical_json_rejects_nan_and_infinity():
    for bad in (math.nan, math.inf, -math.inf):
        with pytest.raises(ValueError):
            canonical.dumps({"x": bad})


def test_canonical_json_keeps_text_unescaped_and_keys_sorted():
    text = canonical.dumps({"b": "Đại Việt", "a": "l'Italia"})
    assert text == '{"a":"l\'Italia","b":"Đại Việt"}'
    assert "Đại Việt".encode() in text.encode("utf-8")


def test_coordinates_round_and_negative_zero_becomes_zero():
    geometry = {"type": "LineString", "coordinates": [[-0.000001, 45.123456789], [9, -0.0]]}
    assert canonical.round_geometry(geometry, 5) == {"type": "LineString", "coordinates": [[0.0, 45.12346], [9.0, 0.0]]}
    assert canonical.dumps(canonical.round_geometry(geometry, 5)) == '{"coordinates":[[0.0,45.12346],[9.0,0.0]],"type":"LineString"}'


def test_the_fixture_build_writes_the_basemap_and_valid_sources(tmp_path):
    written = build.build(read_fixtures_lock(), FIXTURES, tmp_path / "data")
    eras = ["era_-3399_0", "era_0_1000", "era_1000_1500", "era_1500_1800", "era_1800_2025"]
    polities = sorted([f"polities/{e}.labels.json" for e in eras]
                      + [f"polities/{e}.pmtiles" for e in eras if e != "era_-3399_0"] + ["polities/index.json"])
    assert [p.as_posix() for p in written] == [
        "basemap/lakes.geojson", "basemap/land.geojson", "basemap/rivers.geojson", *polities,
        "polities.changes.json", "sources.json"]
    out = tmp_path / "data"
    sources = json.loads((out / "sources.json").read_text(encoding="utf-8"))
    assert validate_document(sources) == []
    assert [r["id"] for r in sources["records"]] == ["src:cliopatria", "src:naturalearth", "src:wikidata"]
    land = json.loads((out / "basemap" / "land.geojson").read_text(encoding="utf-8"))
    assert len(land["features"]) > 1000
    assert all(set(f["properties"]) <= set(build.BASEMAP_PROPERTIES) for f in land["features"])
    for p in out.rglob("*.json*"):
        raw = p.read_bytes()
        assert b"\r" not in raw and raw.endswith(b"\n") and b"NaN" not in raw


def test_sources_json_cites_cliopatria_from_code_and_no_other_source(tmp_path):
    # Issue #29: the lock has no `citation`, so the build takes Cliopatria's from SOURCES.
    lock = read_fixtures_lock()
    assert all("citation" not in e for e in lock["sources"])
    build.build(lock, FIXTURES, tmp_path / "data")
    records = json.loads((tmp_path / "data" / "sources.json").read_text(encoding="utf-8"))["records"]
    citations = {r["id"]: r["citation"] for r in records if "citation" in r}
    assert citations == {"src:cliopatria": SOURCES["src:cliopatria"]["citation"]}


def test_an_unsafe_citation_stops_the_build_before_sources_json(tmp_path, monkeypatch):
    # A bidi control in a citation fails validation; the old output stays (design 3.5).
    raw, lock = copy_fixtures(tmp_path)
    out = previous_output(tmp_path)
    monkeypatch.setitem(SOURCES["src:cliopatria"], "citation", "Bennett \u202e(fixture)")
    with pytest.raises(build.BuildError, match="forbidden-character"):
        build.build(lock, raw, out)
    assert_untouched(tmp_path, out)


def copy_fixtures(tmp_path):
    raw = tmp_path / "raw"
    shutil.copytree(FIXTURES, raw)
    return raw, read_fixtures_lock()


def previous_output(tmp_path):
    out = tmp_path / "data"
    (out / "basemap").mkdir(parents=True)
    (out / "basemap" / "land.geojson").write_text("previous", encoding="utf-8")
    return out


def assert_untouched(tmp_path, out):
    assert (out / "basemap" / "land.geojson").read_text(encoding="utf-8") == "previous"
    assert sorted(p.name for p in tmp_path.iterdir()) == ["data", "raw"]


def test_an_input_that_differs_from_its_lock_fails_and_keeps_the_old_output(tmp_path):
    raw, lock = copy_fixtures(tmp_path)
    out = previous_output(tmp_path)
    target = raw / "wikidata" / "first-revisions.json"
    target.write_bytes(b'{"Q1":{}}\n')
    with pytest.raises(LockError, match="does not match its lock entry"):
        build.build(lock, raw, out)
    assert_untouched(tmp_path, out)


def test_a_failure_while_writing_keeps_the_old_output(tmp_path):
    raw, lock = copy_fixtures(tmp_path)
    out = previous_output(tmp_path)
    # A locked file that is not GeoJSON: the checksum matches, the build fails mid-way.
    bad = raw / "naturalearth" / "ne_50m_rivers_lake_centerlines.geojson.zip"
    canonical.write_zip(bad, "ne_50m_rivers_lake_centerlines.geojson", b"not json")
    entry = next(e for e in lock["sources"] if e["id"] == "src:naturalearth")
    f = next(f for f in entry["files"] if f["path"].endswith("rivers_lake_centerlines.geojson.zip"))
    f.update(sha256=sha256_file(bad), bytes=bad.stat().st_size)
    with pytest.raises(ValueError):
        build.build(lock, raw, out)
    assert_untouched(tmp_path, out)


def test_a_build_removes_what_an_interrupted_run_left(tmp_path):
    out = tmp_path / "data"
    for leftover in (tmp_path / ".data.build", tmp_path / ".data.old"):
        (leftover / "basemap").mkdir(parents=True)
        (leftover / "basemap" / "land.geojson").write_text("stale", encoding="utf-8")
    raw_root = tmp_path / "raw"
    (raw_root / "snap.part" / "cliopatria").mkdir(parents=True)
    (raw_root / "loose.part").write_text("stale", encoding="utf-8")
    (raw_root / "kept").mkdir()
    build.clean_leftovers(out, raw_root)
    assert sorted(p.name for p in tmp_path.iterdir()) == ["raw"]
    assert sorted(p.name for p in raw_root.iterdir()) == ["kept"]
    assert build.main(["--fixtures", "--out", str(out)]) == 0
    assert sorted(p.name for p in tmp_path.iterdir()) == ["data", "raw"]


def test_main_exits_1_with_the_cause(tmp_path, capsys):
    raw, lock = copy_fixtures(tmp_path)
    lock["sources"][0]["files"][0]["sha256"] = "0" * 64
    write_json(raw / "fixtures.lock.json", lock)
    code = build.main(["--fixtures", "--lock", str(raw / "fixtures.lock.json"), "--out", str(tmp_path / "data")])
    assert code == 1
    assert "data:fixtures FAILED" in capsys.readouterr().err
