"""The data build (design 3.5): canonical output, schema-valid sources, and a failed build keeps the old output."""

import json
import math
import shutil

import pytest

from pipeline import build, canonical, cosmos, flows
from pipeline.events import stage as event_stage
from pipeline.fetch import geologic as geologic_fetch
from pipeline.fetch import roads as roads_fetch
from pipeline.fetch.sources import (
    FIXTURES, LOCK, SOURCES, LockError, noaa_citation, read_fixtures_lock, read_lock, sha256_file, write_json,
)
from pipeline.polities import era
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


def test_the_fixture_build_writes_the_basemap_and_valid_sources(fixture_build):
    out, written = fixture_build
    eras = ["era_-3399_0", "era_0_1000", "era_1000_1500", "era_1500_1800", "era_1800_2025"]
    polities = sorted([f"polities/{e}.labels.json" for e in eras]
                      + [f"polities/{e}.pmtiles" for e in eras if e != "era_-3399_0"] + ["polities/index.json"])
    assert [w for w in written if not w.startswith(("events/", "details/", "search/", "paleo/", "pbdb/", "journeys/", "life/", "dress/"))] == [
        "basemap/lakes.geojson", "basemap/land.geojson", "basemap/land.lo.geojson", "basemap/rivers.geojson", "cosmos/epochs.json",
        "cosmos/img/hudf-2004.webp", "flows/flows.json", "geologic-scale.json",  # #270: the voyages, from the committed snapshot
        # #130, #279: the fixtures' three items, two sizes of each image (Mexico City 3 images, Helsinki 2, New Mexico 1)
        *sorted(f"media/{stem}{large}.webp" for stem in ("Q1489", "Q1489-1", "Q1489-2", "Q1522", "Q1757", "Q1757-1", "Q47551") for large in (".960", "")),
        "places.pmtiles", *polities,
        "polities.changes.json", "redirects.json", "regions.json", "roads/roads.json", "sources.json"]  # #270 PR 3: the Roman roads
    # #200: the plate-model slices of the fixtures' short schedule and their index (test_paleo.py checks them).
    assert [w for w in written if w.startswith("paleo/")] == [
        "paleo/index.json", "paleo/merdith2021/260.json", "paleo/merdith2021/270.json", "paleo/muller2019/0.json",
        "paleo/muller2019/10.json", "paleo/muller2019/5.json"]
    assert [w for w in written if w.startswith("journeys/")] == ["journeys/fixture-voyage.json", "journeys/index.json"]  # #271: the fixture path; test_journeys.py
    assert len([w for w in written if w.startswith("search/")]) == 28  # #150: test_search.py checks them
    # The event files, places archive and redirect map of #53 (test_publish_events.py and test_publish_places.py
    # check their contents).
    assert {"events/index.json", "events/density.json", "events/density-regions.json", "events/region-links.json"} < {w for w in written if w.startswith("events/")}
    assert [w for w in written if w.startswith("pbdb/")] == ["pbdb/occurrences.json"]  # #202; test_pbdb.py checks it
    assert [w for w in written if w.startswith("dress/") and not w.startswith("dress/img/")] == ["dress/south-asia-1000-1500.json"]  # #280; test_publish_dress.py checks it
    assert [w for w in written if w.startswith("life/")] == ["life/first-appearances.json"]  # #247; test_life.py checks it
    assert [w for w in written if w.startswith("roads/")] == ["roads/roads.json"]  # #270 PR 3; test_roads.py checks it
    assert [w for w in written if w.startswith("details/")] == [f"details/{i:02x}.json" for i in range(256)]
    sources = json.loads((out / "sources.json").read_text(encoding="utf-8"))
    assert validate_document(sources) == []
    # The geologic sources come from their own lock (#199), the plate models from the fixtures lock (#200).
    assert [r["id"] for r in sources["records"]] == [
        "src:cleveland-open-access", "src:cliopatria", "src:commons", "src:das-voyages", "src:globalise-places", "src:gplates-merdith2021", "src:gplates-muller2019", "src:ics-chart", "src:img-hudf-2004", "src:itinere",
        "src:macrostrat-intervals", "src:met-open-access", "src:naturalearth", "src:noaa-ncei-earthquakes", "src:pbdb", "src:planck-2018-vi",
        "src:wikidata", "src:wikidata-expeditions", "src:wikidata-harbours", "src:wikidata-mother-houses"]
    land = json.loads((out / "basemap" / "land.geojson").read_text(encoding="utf-8"))
    assert len(land["features"]) > 1000
    assert all(set(f["properties"]) <= set(build.BASEMAP_PROPERTIES) for f in land["features"])
    # #240: the first frame's land is a coarse copy of the major land masses of the full land.
    preview = json.loads((out / "basemap" / "land.lo.geojson").read_text(encoding="utf-8"))
    assert 0 < len(preview["features"]) < len(land["features"])
    assert all(f["properties"].get("min_zoom", 0) <= build.PREVIEW_MAX_MIN_ZOOM for f in preview["features"])
    assert (out / "basemap" / "land.lo.geojson").stat().st_size < (out / "basemap" / "land.geojson").stat().st_size / 2
    for p in out.rglob("*.json*"):
        raw = p.read_bytes()
        assert b"\r" not in raw and raw.endswith(b"\n") and b"NaN" not in raw


def test_sources_json_cites_cliopatria_and_noaa_and_no_other_source(fixture_build):
    # Issue #29: the fixtures lock carries Cliopatria's citation, the one in SOURCES. Issue #52: NOAA's is
    # NCEI's citation dated with its retrieval date. The other sources have none.
    flock = read_fixtures_lock()
    noaa_date = next(e["retrieved"] for e in flock["sources"] if e["id"] == "src:noaa-ncei-earthquakes")
    noaa_cited = noaa_citation(noaa_date)
    by_id = {e["id"]: e.get("citation") for e in flock["sources"]}
    assert by_id == {"src:cliopatria": SOURCES["src:cliopatria"]["citation"], "src:naturalearth": None,
                     "src:wikidata": None, "src:commons": None, "src:noaa-ncei-earthquakes": noaa_cited,
                     "src:gplates-merdith2021": SOURCES["src:gplates-merdith2021"]["citation"],
                     "src:gplates-muller2019": SOURCES["src:gplates-muller2019"]["citation"],
                     "src:macrostrat-intervals": None, "src:pbdb": None}
    records = json.loads((fixture_build[0] / "sources.json").read_text(encoding="utf-8"))["records"]
    citations = {r["id"]: r["citation"] for r in records if "citation" in r}
    voc_citations = {s["id"]: s.get("citation") for lock in flows.read_locks() for s in lock["sources"]}
    # The cosmology snapshot (#196) has its own lock; its Planck record carries the paper's citation.
    assert citations == {"src:cliopatria": SOURCES["src:cliopatria"]["citation"], "src:noaa-ncei-earthquakes": noaa_cited,
                         "src:gplates-merdith2021": SOURCES["src:gplates-merdith2021"]["citation"],
                         "src:gplates-muller2019": SOURCES["src:gplates-muller2019"]["citation"],
                         "src:planck-2018-vi": next(r["citation"] for r in cosmos.source_records(cosmos.read_lock())
                                                    if r["id"] == "src:planck-2018-vi"),
                         "src:ics-chart": geologic_fetch.SOURCES["src:ics-chart"]["citation"],
                         "src:itinere": roads_fetch.SOURCE["citation"],  # #270 PR 3
                         # The Dutch East India voyages (#270): the register and the gazetteer.
                         **{i: voc_citations[i] for i in ("src:das-voyages", "src:globalise-places")}}


def test_the_build_writes_the_event_stage_beside_the_published_data(fixture_build):
    """Issue #50: the build runs the event stage after the polity build, into the stage folder (a temporary
    one under test, `conftest._event_stage`), never into the published data. Only the publish step (#53)
    writes published event files, under `events/`."""
    out, written = fixture_build
    stage_files = ["events.json", "people.json", "places.json", "relationships.json", "report.json", "selection.json"]
    assert sorted(p.name for p in event_stage.STAGE.iterdir()) == stage_files
    assert not any(w.rsplit("/", 1)[-1] in stage_files for w in written)
    # places.pmtiles is the published places archive (#53 PR 3), not the stage's places.json.
    assert not any(w.startswith(("places.json", "people", "relationships")) for w in written)


def test_an_unsafe_citation_stops_the_build_before_sources_json(tmp_path, monkeypatch):
    # A bidi control in a citation fails validation; the old output stays (design 3.5).
    raw, lock = copy_fixtures(tmp_path)
    out = previous_output(tmp_path)
    next(e for e in lock["sources"] if e["id"] == "src:cliopatria")["citation"] = "Bennett \u202e(fixture)"
    # The records are validated before the slow polity build starts (issue #34 moved the write after it).
    monkeypatch.setattr(era, "publish", lambda *a, **k: pytest.fail("publish ran"))
    with pytest.raises(build.BuildError, match="forbidden-character"):
        build.build(lock, raw, out)
    assert_untouched(tmp_path, out)


def test_the_snapshot_sources_json_credits_the_polity_steps_and_nothing_from_the_fixtures():
    # Issue #34, conditions 1, 2 and 4: the snapshot lock adds no codes of its own, so Cliopatria carries
    # exactly the polity steps (label point rounding included), and no fixture wording or code ships.
    locked = read_lock(LOCK)["sources"]
    doc = build.sources_document(locked)  # without the cosmology records (#196)
    changes = {r["id"]: r.get("changes") for r in doc["records"]}
    assert changes == {"src:cliopatria": list(era.CHANGES), "src:naturalearth": ["generalised"], "src:wikidata": None,
                       "src:noaa-ncei-earthquakes": ["titles_recased"],
                       "src:gplates-muller2019": ["plate_reconstructed", "paleo_simplified"],
                       "src:gplates-merdith2021": ["plate_reconstructed", "paleo_simplified"],
                       "src:pbdb": ["occurrences_binned"], "src:macrostrat-intervals": None,
                       "src:commons": ["photo_resized"], "src:osm-protomaps": ["area_extract"]}
    assert "rounded" in changes["src:cliopatria"]
    # Only the Commons photos (#130) carry a free-text change note, the scaling, besides their code.
    notes = {r["id"]: r["modified"] for r in doc["records"] if "modified" in r}
    # The note is the one the released snapshot's lock carries (data-2026-12-22: 960 px with a 320 px copy, #279).
    assert notes == {"src:commons": next(e["modified"] for e in locked if e["id"] == "src:commons")}
    assert notes["src:commons"].startswith("Each photo is scaled to at most ") and notes["src:commons"].endswith("and saved as WebP.")
    text = canonical.dumps(doc)
    assert "fixture" not in text.lower()


def test_sources_json_carries_only_the_codes_it_is_given():
    # A step that did not run is not credited: sources.json takes the recorded codes, not era.CHANGES.
    doc = build.sources_document(read_lock(LOCK)["sources"], ["make_valid", "tiled"])
    clio = next(r for r in doc["records"] if r["id"] == "src:cliopatria")
    assert clio["changes"] == ["make_valid", "tiled"]
    assert build.with_changes({"id": "x", "changes": ["fixture_cut", "tiled"]}, ["tiled", "rounded"])["changes"] == [
        "fixture_cut", "tiled", "rounded"]
    assert "changes" not in build.with_changes({"id": "x"}, [])


def test_noaa_credits_its_recased_titles_after_the_fixture_code():
    # Issue #117 (lead's answer 1): NOAA's record says DIORAMA re-cased its place names. A fixture build keeps
    # `fixture_cut` first; licence, URL, attribution and citation stay those of the lock entry.
    entries = read_lock(LOCK)["sources"]
    noaa = next(r for r in build.sources_document(entries)["records"] if r["id"] == "src:noaa-ncei-earthquakes")
    (plain,) = [build.source_record(e) for e in build.with_citations(entries) if e["id"] == noaa["id"]]
    assert noaa == {**plain, "changes": ["titles_recased"]}
    cut = [{**e, "changes": ["fixture_cut"]} for e in entries]
    noaa_cut = next(r for r in build.sources_document(cut)["records"] if r["id"] == noaa["id"])
    assert noaa_cut["changes"] == ["fixture_cut", "titles_recased"]


@pytest.mark.parametrize(("record_id", "start", "codes"), [
    ("noaa-eq:1", -2149, ["bce_to_astronomical", "titles_recased"]),
    ("noaa-eq:1", 0, ["bce_to_astronomical", "titles_recased"]),  # 1 BCE, which NOAA writes -1
    ("noaa-eq:1", 1, ["titles_recased"]),
    ("wd:Q1", -2149, ["titles_recased"]),  # Wikidata's date, not NOAA's
])
def test_the_build_credits_noaa_with_the_year_conversion_only_for_its_events_before_1_ce(tmp_path, monkeypatch, record_id, start, codes):
    # #119: the fixtures hold no NOAA row before 1 CE, so the stage is a stand-in; the build stops right after sources.json.
    class Stop(Exception):
        pass

    def stage(raw, stage_dir, review_path):
        canonical.write(stage_dir / "events.json", {"records": [{"id": record_id, "interval": {"start": start, "end": start + 1}}]})
        return {}, set()

    def stop(tmp):
        written.append(json.loads((tmp / "sources.json").read_text(encoding="utf-8")))
        raise Stop

    written = []
    monkeypatch.setattr(era, "publish", lambda *a, **k: {"changes": []})
    monkeypatch.setattr(event_stage, "run", stage)
    monkeypatch.setattr(build.geologic, "publish", stop)
    with pytest.raises(Stop):
        build.build(read_fixtures_lock(), FIXTURES, tmp_path / "out", stage_out=tmp_path / "stage")
    changes = {r["id"]: r.get("changes") for r in written[0]["records"]}
    assert changes["src:noaa-ncei-earthquakes"] == ["fixture_cut", *codes]


def test_an_unknown_change_code_stops_the_build_before_sources_json():
    with pytest.raises(build.BuildError, match="schema"):
        build.sources_document(read_lock(LOCK)["sources"], ["reprojected"])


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


def test_a_build_removes_what_an_interrupted_run_left(tmp_path, stub_tiles):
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


def test_land_preview_keeps_the_big_features_simplified_and_rounded():
    ring = [[0.0, 0.0], [0.04, 0.001], [0.5, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0], [0.0, 0.0]]
    big = {"type": "Feature", "properties": {"min_zoom": 1}, "geometry": {"type": "Polygon", "coordinates": [ring]}}
    islet = {"type": "Feature", "properties": {"min_zoom": 4}, "geometry": {"type": "Polygon", "coordinates": [ring]}}
    plain = {"type": "Feature", "properties": {}, "geometry": {"type": "Polygon", "coordinates": [ring]}}
    out, dropped = build.land_preview([big, islet, plain])
    assert dropped == 0
    assert len(out) == 2  # the min_zoom 4 islet is left out; a feature with no min_zoom counts as 0
    points = out[0]["geometry"]["coordinates"][0]
    assert len(points) < len(ring)  # the 0.04 and 0.5 vertices lie within 0.2 degree of the edge
    assert all(round(c, build.PREVIEW_DIGITS) == c for p in points for c in p)


def _fixture_land():
    return build.basemap_layer(build.find_file(build.FIXTURES, build.natural_earth_file("ne_50m_land")))


def test_land_preview_features_are_valid_and_non_empty_and_the_dropped_ones_are_counted():
    from shapely.geometry import shape
    out, dropped = build.land_preview(_fixture_land())
    assert out and dropped >= 0
    assert all(shape(f["geometry"]).is_valid and not shape(f["geometry"]).is_empty for f in out)
    # A ring that rounding folds into nothing is dropped and counted, not written as an empty or invalid feature.
    sliver = {"type": "Feature", "properties": {"min_zoom": 0},
              "geometry": {"type": "Polygon", "coordinates": [[[0.0, 0.0], [0.04, 0.0], [0.04, 0.03], [0.0, 0.0]]]}}
    kept, dropped = build.land_preview([sliver])
    assert (kept, dropped) == ([], 1)


def test_land_preview_gives_the_same_bytes_every_time():
    land = _fixture_land()
    first, again = build.land_preview(land), build.land_preview(list(reversed(land)))
    assert canonical.dumps({"features": first[0]}) == canonical.dumps({"features": again[0]})
    assert first[1] == again[1]


def test_main_prints_a_paleo_schema_failure_as_a_failed_line(tmp_path, capsys, monkeypatch):
    # A paleogeography file that breaks its schema (#252) ends the build like the other stages: a `FAILED:` line and exit 1, no traceback.
    def broken(*_):
        raise build.paleo.PaleoError("paleo/index.json breaks its PaleoIndex schema: /handoverMa -1 is less than the minimum of 0")
    monkeypatch.setattr(build.paleo, "publish", broken)
    assert build.main(["--fixtures", "--out", str(tmp_path / "data")]) == 1
    assert "data:fixtures FAILED: paleo/index.json breaks its PaleoIndex schema" in capsys.readouterr().err
