"""Polity era archives (design 3.6): BCE years, the era cut (AC-22, INV-9), tiles, label points, change years."""

import json
from collections import defaultdict
from pathlib import Path

import pytest

from pipeline import canonical
from pipeline.events import noaa
from pipeline.fetch.sources import CLIOPATRIA_FILE, FIXTURES, read_geojson
from pipeline.polities import era
from pipeline.polities.years import astronomical, validity
from pipeline.schema import geo_key, is_geo_id, is_id, normalize_text, validate_document
from pipeline.tests.test_determinism import decoded


@pytest.fixture(scope="module")
def out(fixture_build) -> Path:
    return fixture_build[0]


@pytest.fixture(scope="module")
def source_rows() -> list[dict]:
    return [f["properties"] for f in read_geojson(FIXTURES / CLIOPATRIA_FILE)["features"]]


@pytest.fixture(scope="module")
def index(out) -> dict:
    return json.loads((out / "polities" / "index.json").read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def labels(out, index) -> dict[tuple[int, int], list[dict]]:
    return {(e["start"], e["end"]): json.loads((out / e["labels"]).read_text(encoding="utf-8"))["features"]
            for e in index["eras"]}


# --- Years (design 3.2; Cliopatria's convention in design 3.6) ---

def test_cliopatria_bce_years_become_astronomical():
    assert astronomical(-3400) == -3399      # 3400 BCE
    assert astronomical(-100) == -99         # 100 BCE, as in design 3.2
    assert astronomical(-1) == 0             # 1 BCE
    assert astronomical(0) == 0              # Cliopatria's "year before 1 CE", only ever a ToYear
    assert astronomical(1) == 1 and astronomical(1500) == 1500
    with pytest.raises(TypeError):
        astronomical(1500.0)


def test_inclusive_source_years_become_half_open_and_rows_stay_contiguous_across_1_ce():
    # Real Cliopatria v0.2.2 rows: Roman Empire -14..0, then 1..5.
    assert validity(-14, 0) == (-13, 1)
    assert validity(1, 5) == (1, 6)
    assert validity(1494, 1559) == (1494, 1560)
    with pytest.raises(ValueError, match="FromYear 0"):
        validity(0, 5)
    with pytest.raises(ValueError, match="before FromYear"):
        validity(1500, 1499)


def test_era_boundaries_are_design_3_6_in_astronomical_years():
    assert era.BOUNDARIES == (-3399, 0, 1000, 1500, 1800, 2025)
    assert era.cut(1400, 1600) == [(2, 1400, 1500), (3, 1500, 1600)]
    assert era.cut(1500, 1501) == [(3, 1500, 1501)]
    assert era.cut(-13, 1) == [(0, -13, 0), (1, 0, 1)]
    assert era.cut(-3399, 2025) == [(0, -3399, 0), (1, 0, 1000), (2, 1000, 1500), (3, 1500, 1800), (4, 1800, 2025)]


# --- The era cut on the fixture build (AC-22, pipeline part) ---

def test_every_year_matches_exactly_one_copy_of_each_valid_row(source_rows, labels):
    """AC-22: for every year the fixtures cover, each row has one matching copy if valid, else none."""
    copies = defaultdict(list)
    for (start, end), features in labels.items():
        for feature in features:
            p = feature["properties"]
            assert start <= p["f"] < p["t"] <= end, p
            copies[p["id"]].append((p["f"], p["t"]))
    rows = {geo_key("cliopatria", r["Name"], r["FromYear"], r["ToYear"]): validity(r["FromYear"], r["ToYear"])
            for r in source_rows}
    assert copies.keys() == rows.keys() and len(rows) == len(source_rows)
    lo, hi = min(f for f, _ in rows.values()), max(t for _, t in rows.values())
    assert lo <= 1400 and hi >= 1601
    for key, (f, t) in rows.items():
        for year in range(lo - 1, hi + 1):
            matches = sum(a <= year < b for a, b in copies[key])
            assert matches == (1 if f <= year < t else 0), (key, year, copies[key])
    # The fixtures cross the 1500 boundary, so some rows really were split.
    assert sum(len(c) == 2 for c in copies.values()) > 100


def test_tiles_hold_the_same_copies_as_the_label_points_with_every_row_field(out, index, labels):
    for e in index["eras"]:
        features = labels[(e["start"], e["end"])]
        assert e["rows"] == len(features)
        if not features:
            assert "tiles" not in e  # GDAL cannot write an archive without features
            continue
        tiles = decoded(out / e["tiles"])
        props = [json.loads(f)["p"] for t in tiles.values() for f in t[era.LAYER]]
        at_maxzoom = {json.loads(f)["p"]["id"] for (z, _, _), t in tiles.items() if z == era.MAXZOOM
                      for f in t[era.LAYER]}
        expected = {(f["properties"]["id"], f["properties"]["f"], f["properties"]["t"]) for f in features}
        assert {(p["id"], p["f"], p["t"]) for p in props} == expected
        assert at_maxzoom == {k for k, _, _ in expected}  # no row lost at the deepest zoom
        at_zoom_0 = {json.loads(f)["p"]["id"] for (z, _, _), t in tiles.items() if z == 0 for f in t[era.LAYER]}
        # Nor at the world view, where GDAL's default tile-size cap dropped rows. (On the full snapshot two
        # sub-pixel rows of 167 and 308 km² vanish there by simplification; the fixtures have none.)
        assert at_zoom_0 == at_maxzoom
        for p in props:
            assert set(p) == set(era.TILE_FIELDS)
            assert is_geo_id(p["id"]) and is_id(p["e"])
            assert p["status"] == "approximate" and p["ds"] == "cliopatria" and p["v"] == "v0.2.2"
            assert p["rk"].startswith(p["n"] + "|")
            assert p["agg"] == int(p["n"].startswith("(") and p["n"].endswith(")"))


# --- Label points (design 3.6, 3.10) ---

@pytest.fixture(scope="module")
def italian() -> dict[str, str]:
    """`{QID: Italian label}` read straight from the Wikidata fixture files."""
    found = {}
    for path in sorted((FIXTURES / "wikidata").glob("wbgetentities-*.json")):
        for qid, entity in json.loads(path.read_text(encoding="utf-8"))["entities"].items():
            label = ((entity.get("labels") or {}).get("it") or {}).get("value")
            if label is not None:
                found[qid] = label
    return found


def test_label_points_carry_the_source_name_the_wikidata_italian_label_and_the_area(source_rows, labels, italian):
    by_key = {geo_key("cliopatria", r["Name"], r["FromYear"], r["ToYear"]): r for r in source_rows}
    features = [f for fs in labels.values() for f in fs]
    with_it = 0
    for feature in features:
        p, row = feature["properties"], by_key[feature["properties"]["id"]]
        assert p["n"] == normalize_text(row["Name"])
        assert p["a"] == round(row["Area"]) and type(p["a"]) is int
        assert p["e"] == (f"wd:{row['Wikidata']}" if row["Wikidata"] else p["e"])
        expected_it = italian.get(row["Wikidata"])
        assert p.get("n_it") == expected_it  # only Wikidata's own label, never filled in
        with_it += "n_it" in p
        lon, lat = feature["geometry"]["coordinates"]
        assert -180 <= lon <= 180 and -90 <= lat <= 90
    assert 0 < with_it < len(features)
    # Largest first, so the map places large polities' labels first.
    for fs in labels.values():
        areas = [f["properties"]["a"] for f in fs]
        assert areas == sorted(areas, reverse=True)


def test_milan_and_venice_have_labels_in_1500(labels):
    names = {f["properties"]["n"]: f["properties"] for f in labels[(1500, 1800)]
             if f["properties"]["f"] <= 1500 < f["properties"]["t"]}
    assert "Duchy of Milan" in names and "Republic of Venice" in names
    assert names["Republic of Venice"].get("n_it") == "Repubblica di Venezia"


# --- Change years, index, sources ---

def test_change_years_are_every_row_start_and_end_ascending(out, source_rows):
    years = json.loads((out / "polities.changes.json").read_text(encoding="utf-8"))
    expected = sorted({y for r in source_rows for y in validity(r["FromYear"], r["ToYear"])})
    assert years == expected
    assert all(type(y) is int for y in years) and all(a < b for a, b in zip(years, years[1:]))


def test_index_lists_every_era_with_its_files(out, index):
    assert [(e["start"], e["end"]) for e in index["eras"]] == list(zip(era.BOUNDARIES, era.BOUNDARIES[1:]))
    assert index["layer"] == "polities" and index["maxzoom"] == era.MAXZOOM and index["source"] == "src:cliopatria"
    for e in index["eras"]:
        for key in ("labels", "tiles"):
            if key in e:
                assert (out / e[key]).is_file()
    assert sum(e["rows"] > 0 for e in index["eras"]) >= 2


def test_sources_credit_exactly_the_steps_the_polity_build_ran(out, fixture_report):
    # Issue #34, condition 1: the codes in sources.json are the ones `publish` recorded as it ran each step.
    assert fixture_report["changes"] == list(era.CHANGES)
    doc = json.loads((out / "sources.json").read_text(encoding="utf-8"))
    assert validate_document(doc) == []
    changes = {r["id"]: r.get("changes") for r in doc["records"]}
    assert changes == {"src:cliopatria": ["fixture_cut", *fixture_report["changes"]],
                       "src:naturalearth": ["fixture_cut"], "src:wikidata": ["fixture_cut"],
                       "src:noaa-ncei-earthquakes": ["fixture_cut", "titles_recased"]}
    assert all("modified" not in r for r in doc["records"])


def test_every_polity_change_code_is_in_the_schema():
    schema = json.loads((Path(__file__).resolve().parents[2] / "packages" / "schema" / "json" / "Source.schema.json")
                        .read_text(encoding="utf-8"))
    codes = schema["properties"]["changes"]["items"]["enum"]
    assert [c for c in codes if c not in ("fixture_cut", *noaa.CHANGES)] == list(era.CHANGES)
    assert set(noaa.CHANGES) <= set(codes)


# --- Failure paths ---

def write_rows(path: Path, rows: list[dict]) -> Path:
    square = {"type": "Polygon", "coordinates": [[[9, 45], [10, 45], [10, 46], [9, 46], [9, 45]]]}
    features = [{"type": "Feature", "properties": {"Wikidata": "Q1", "Area": 100.0, **r}, "geometry": square}
                for r in rows]
    path.write_bytes(canonical.feature_lines(features))
    return path


def test_rows_sharing_a_geo_key_fail_the_build(tmp_path):
    rows = [{"Name": "Duchy of Test", "FromYear": 1400, "ToYear": 1450}] * 2
    with pytest.raises(era.PolityError, match="also belongs to"):
        era.read_rows(write_rows(tmp_path / "c.geojson", rows))


def test_a_from_year_0_fails_instead_of_being_guessed(tmp_path):
    with pytest.raises(era.PolityError, match="FromYear 0"):
        era.read_rows(write_rows(tmp_path / "c.geojson", [{"Name": "X", "FromYear": 0, "ToYear": 5}]))


def test_rows_outside_the_eras_fail(tmp_path):
    with pytest.raises(era.PolityError, match="outside the eras"):
        era.read_rows(write_rows(tmp_path / "c.geojson", [{"Name": "X", "FromYear": 2000, "ToYear": 2030}]))


def test_a_step_that_does_not_run_is_not_credited(tmp_path, monkeypatch, stub_tiles):
    # Issue #34, condition 1: when no row lands in any era, no label point is written and no tile is cut,
    # so `rounded`, `tiled` and `simplified` stay out of the report that sources.json is written from.
    source = write_rows(tmp_path / "c.geojson", [{"Name": "Duchy of Test", "FromYear": 1400, "ToYear": 1450}])
    monkeypatch.setattr(era, "find_file", lambda raw, rel: source)
    monkeypatch.setattr(era, "cut", lambda f, t: [])
    report = era.publish(tmp_path, {"sources": [{"id": "src:wikidata", "files": []}]}, tmp_path / "out")
    assert report["changes"] == ["bce_to_astronomical", "make_valid", "label_points", "clipped_to_eras"]


def test_make_valid_repairs_a_bow_tie_and_keeps_only_polygons():
    from shapely.geometry import Polygon
    bow_tie = Polygon([(0, 0), (1, 1), (1, 0), (0, 1), (0, 0)])
    assert not bow_tie.is_valid
    fixed = era.polygonal(bow_tie)
    assert fixed.is_valid and fixed.geom_type == "MultiPolygon" and len(fixed.geoms) == 2
    assert era.polygonal(Polygon([(0, 0), (1, 1), (2, 2), (0, 0)])) is None


def test_a_tile_over_the_margin_below_the_size_cap_fails_the_build(tmp_path, monkeypatch):
    rows = era.read_rows(FIXTURES / CLIOPATRIA_FILE)[:200]
    monkeypatch.setattr(era, "TILE_LIMIT", 1000)
    with pytest.raises(era.PolityError, match="margin below the 5,000,000-byte cap"):
        era.write_tiles(tmp_path / "x.pmtiles", [(r, r.f, r.t) for r in rows])


def test_a_row_that_fails_to_convert_is_named(tmp_path):
    rows = [{"Name": "Duchy of Test", "FromYear": 1400, "ToYear": 1450, "Wikidata": "not-a-qid"}]
    with pytest.raises(era.PolityError, match=r"Duchy of Test 1400\.\.1450: ValueError: not a QID"):
        era.read_rows(write_rows(tmp_path / "c.geojson", rows))


# --- Colours (design 3.6, INV-6; the colouring itself is tested in test_colour.py) ---

def test_every_copy_of_a_polity_carries_its_one_slot_in_tiles_and_labels(out, index, labels):
    slots = defaultdict(set)
    for features in labels.values():
        for f in features:
            slots[f["properties"]["e"]].add(f["properties"]["c"])
    assert all(len(s) == 1 for s in slots.values()), {e: s for e, s in slots.items() if len(s) > 1}
    slot = {e: next(iter(s)) for e, s in slots.items()}
    assert set(slot.values()) <= set(range(12)) and len(set(slot.values())) > 1
    for e in index["eras"]:
        if "tiles" in e:
            for t in decoded(out / e["tiles"]).values():
                for f in t[era.LAYER]:
                    p = json.loads(f)["p"]
                    assert p["c"] == slot[p["e"]], p["id"]


def test_tile_rows_validate_as_temporal_geometry_records(out, index):
    """Tile rows are a projection of `TemporalGeometry` (design 3.3) without `resolution` or `license`.
    The record takes the source's licence and a placeholder `resolution` of 0: tile geometry is snapped
    to the grid and simplified below zoom 7, so it has no single tolerance. This checks the other fields."""
    sources = json.loads((out / "sources.json").read_text(encoding="utf-8"))["records"]
    licence = next(r["license"] for r in sources if r["id"] == era.SOURCE_ID)
    checked = 0
    for e in index["eras"]:
        if "tiles" in e:
            # One document per era: a row split at an era boundary keeps its ID in both archives.
            records = {}
            for t in decoded(out / e["tiles"]).values():
                for f in t[era.LAYER]:
                    p = json.loads(f)["p"]
                    records[p["id"]] = {
                        "id": p["id"], "entityId": p["e"], "validity": {"start": p["f"], "end": p["t"]},
                        "status": p["status"], "resolution": 0, "license": licence, "colour": p["c"],
                        "provenance": {"dataset": p["ds"], "version": p["v"], "rowKey": p["rk"]},
                    }
            doc = {"schemaVersion": 1, "kind": "TemporalGeometry", "records": [records[k] for k in sorted(records)]}
            assert validate_document(doc) == [], e["tiles"]
            checked += len(records)
    assert checked > 1000
