"""Polity era archives (design 3.6): BCE years, the era cut (AC-22, INV-9), tiles, label points, change years."""

import json
from collections import defaultdict
from pathlib import Path

import pytest
import shapely

from pipeline import build, canonical, life, paleo, pbdb
from pipeline.events import noaa
from pipeline.fetch.sources import CLIOPATRIA_FILE, FIXTURES, read_geojson
from pipeline.polities import colour, era
from pipeline.polities.years import astronomical, validity
from pipeline.publish import reference
from pipeline.schema import geo_key, is_geo_id, is_id, normalize_text, validate_document
from pipeline.tests.test_determinism import decoded


@pytest.fixture(scope="module")
def out(fixture_build) -> Path:
    return fixture_build[0]


@pytest.fixture(scope="module")
def source_rows() -> list[dict]:
    return [f["properties"] for f in read_geojson(FIXTURES / CLIOPATRIA_FILE)["features"]]


@pytest.fixture(scope="module")
def tile_props(out, index) -> dict[tuple[int, int], list[dict]]:
    """Every era's decoded tile features' properties, every zoom, per era."""
    return {(e["start"], e["end"]): [json.loads(f)["p"] for t in decoded(out / e["tiles"]).values() for f in t[era.LAYER]]
            for e in index["eras"] if "tiles" in e}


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


def dropped_ids() -> set[str]:
    """The `geo:` keys of the fixture rows `settle_aggregates` leaves out."""
    rows = era.read_rows(FIXTURES / CLIOPATRIA_FILE)
    return {r.id for r in rows} - {r.id for r in era.settle_aggregates(rows)[0]}


# --- The era cut on the fixture build (AC-22, pipeline part) ---

def test_every_year_matches_exactly_one_copy_of_each_valid_row(source_rows, labels):
    """AC-22: for every year the fixtures cover, each row has one matching copy if valid, else none."""
    copies = defaultdict(list)
    for (start, end), features in labels.items():
        for feature in features:
            p = feature["properties"]
            assert start <= p["f"] < p["t"] <= end, p
            copies[p["id"]].append((p["f"], p["t"]))
    # A RELATION row has no label point (#108); its tile copies are checked below. A duplicate aggregate row is
    # not published (#39), so it has no copy either.
    polity_rows = [r for r in source_rows if not era.is_relation(r)]
    dropped = dropped_ids()
    rows = {geo_key("cliopatria", r["Name"], r["FromYear"], r["ToYear"]): validity(r["FromYear"], r["ToYear"])
            for r in polity_rows}
    rows = {k: v for k, v in rows.items() if k not in dropped}
    assert copies.keys() == rows.keys() and len(rows) == len(polity_rows) - len(dropped)
    lo, hi = min(f for f, _ in rows.values()), max(t for _, t in rows.values())
    assert lo <= 1400 and hi >= 1601
    for key, (f, t) in rows.items():
        for year in range(lo - 1, hi + 1):
            matches = sum(a <= year < b for a, b in copies[key])
            assert matches == (1 if f <= year < t else 0), (key, year, copies[key])
    # The fixtures cross the 1500 boundary, so some rows really were split.
    assert sum(len(c) == 2 for c in copies.values()) > 100


def relation_copies(rows: list[era.Row], start: int, end: int, slots: dict[str, int]) -> set[tuple[int, int, int]]:
    """`(f, t, c)` of the RELATION rows' copies in era `[start, end)`. Their tile rows have no `i` (#107) and
    no `e` (#108), so these are all that tells them apart."""
    i = era.eras().index((start, end))
    return {(f, t, slots[r.entity]) for r in rows if r.relation for j, f, t in era.cut(r.f, r.t) if j == i}


def row_of(p: dict, features: list[dict]) -> dict:
    """The label point properties a tile row's `i` points at (#107)."""
    assert type(p["i"]) is int and 0 <= p["i"] < len(features), p
    return features[p["i"]]["properties"]


def test_tiles_hold_the_label_points_copies_and_the_relation_rows(out, index, labels):
    rows = era.read_rows(FIXTURES / CLIOPATRIA_FILE)
    slots = colour.assign(rows).slots
    for e in index["eras"]:
        features = labels[(e["start"], e["end"])]
        relations = relation_copies(rows, e["start"], e["end"], slots)
        here = era.eras().index((e["start"], e["end"]))
        # `rows` counts tile rows: the label points' rows and the RELATION copies.
        assert e["rows"] == len(features) + sum(j == here for r in rows if r.relation for j, _, _ in era.cut(r.f, r.t))
        if not e["rows"]:
            assert "tiles" not in e  # GDAL cannot write an archive without features
            continue
        tiles = decoded(out / e["tiles"])

        def drawn(zoom=None) -> tuple[set, set]:
            """`(label positions, relation (f, t, c))` of the rows in the tiles, at one zoom or all."""
            props = [json.loads(f)["p"] for (z, _, _), t in tiles.items() if zoom is None or z == zoom
                     for f in t[era.LAYER]]
            return {p["i"] for p in props if "i" in p}, {(p["f"], p["t"], p["c"]) for p in props if "i" not in p}

        assert drawn() == (set(range(len(features))), relations)
        assert drawn(era.MAXZOOM) == drawn()  # no row lost at the deepest zoom
        # Nor at the world view, where GDAL's default tile-size cap dropped rows. (On the full snapshot two
        # sub-pixel rows of 167 and 308 km² vanish there by simplification; the fixtures have none.)
        assert drawn(0) == drawn()


def test_tile_rows_carry_only_the_drawn_fields_and_point_at_their_own_label_row(out, index, labels, tile_props):
    """Fails before #107: every tile row carried `id`, `n`, `status`, `ds`, `v` and `rk`, which only the panel
    reads, in every tile it touches. Now a POLITY row carries exactly `i`, `e`, `f`, `t`, `agg` and `c`, and the
    label point at position `i` is the same row: the same `e`, `f`, `t`, `agg` and `c`. A RELATION row carries
    neither `i` nor `e`. The fields every row shares are in `index.json` once."""
    assert era.TILE_FIELDS == ("i", "e", "f", "t", "agg", "c")
    assert index["row"] == {"status": "approximate", "ds": "cliopatria", "v": "v0.2.2"}
    polity = relation = 0
    for key, props in tile_props.items():
        features = labels[key]
        for p in props:
            if "i" not in p:
                assert set(p) == {"f", "t", "agg", "c"} and p["agg"] == 1, p
                relation += 1
                continue
            assert set(p) == set(era.TILE_FIELDS), p
            row = row_of(p, features)
            assert (p["e"], p["f"], p["t"], p["agg"], p["c"]) == (row["e"], row["f"], row["t"], row["agg"], row["c"])
            assert is_id(p["e"]) and is_geo_id(row["id"])
            assert row["rk"].startswith(row["n"] + "|")
            assert row["agg"] == int(row["n"].startswith("(") and row["n"].endswith(")"))
            polity += 1
    assert polity > 1000 and relation > 0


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
    assert index["row"] == era.ROW_FIELDS
    for e in index["eras"]:
        for key in ("labels", "tiles"):
            if key in e:
                assert (out / e[key]).is_file()
    assert sum(e["rows"] > 0 for e in index["eras"]) >= 2


def test_sources_credit_exactly_the_steps_the_polity_build_ran(out, fixture_report):
    # Issue #34, condition 1: the codes in sources.json are the ones `publish` recorded as it ran each step.
    # The fixtures drop duplicate aggregates but have no aggregate to dissolve, so only the first is credited (#39).
    assert fixture_report["aggregates"]["dropped"] > 0 and fixture_report["aggregates"]["dissolved"] == 0
    assert fixture_report["changes"] == [c for c in era.CHANGES if c != "aggregates_dissolved"]
    doc = json.loads((out / "sources.json").read_text(encoding="utf-8"))
    assert validate_document(doc) == []
    changes = {r["id"]: r.get("changes") for r in doc["records"]}
    assert changes == {"src:cliopatria": ["fixture_cut", *fixture_report["changes"]],
                       "src:naturalearth": ["fixture_cut", "generalised"], "src:wikidata": ["fixture_cut", "event_date_from_ics"], "src:commons": ["fixture_cut", "photo_resized"],
                       "src:noaa-ncei-earthquakes": ["fixture_cut", "titles_recased"],
                       "src:gplates-muller2019": ["fixture_cut", "plate_reconstructed", "paleo_simplified"],
                       "src:gplates-merdith2021": ["fixture_cut", "plate_reconstructed", "paleo_simplified"],
                       # The cosmology snapshot (#196) is real data with its own codes, not a fixture cut.
                       "src:planck-2018-vi": ["cosmic_time_derived"], "src:img-hudf-2004": ["image_resized"],
                       "src:wikidata-expeditions": ["great_circle_arc", "points_rounded"],  # the flows snapshot (#270): real data too
                       "src:wikidata-mother-houses": ["great_circle_arc", "points_rounded"],
                       "src:das-voyages": ["voyages_grouped", "great_circle_arc"], "src:globalise-places": ["points_rounded"], "src:wikidata-harbours": ["points_rounded"],
                       "src:itinere": ["bce_to_astronomical", "lines_rounded", "lines_simplified", "dated_by_span"],  # the roads snapshot (#270 PR 3)
                       "src:ics-chart": None, "src:macrostrat-intervals": None,
                       "src:pbdb": ["fixture_cut", "occurrences_binned", "first_appearance_derived"],
                       # The clothing test shard of `fixtures/dress/` (#280), a fixture cut of the two museums' records.
                       "src:met-open-access": ["fixture_cut", "object_images_resized"],
                       "src:cleveland-open-access": ["fixture_cut", "object_images_resized"]}
    assert all("modified" not in r for r in doc["records"])


def test_every_polity_change_code_is_in_the_schema():
    schema = json.loads((Path(__file__).resolve().parents[2] / "packages" / "schema" / "json" / "Source.schema.json")
                        .read_text(encoding="utf-8"))
    codes = schema["properties"]["changes"]["items"]["enum"]
    cosmic = ("cosmic_time_derived", "image_resized", "object_images_resized")
    from pipeline.events import photos
    from pipeline.fetch import voc
    assert [c for c in codes if c not in ("fixture_cut", *noaa.CHANGES, *paleo.CHANGES, *pbdb.CHANGES, *photos.CHANGES, *cosmic,
                                          *build.NATURAL_EARTH_CHANGES, *build.flows.CHANGES, *(c for s in voc.SOURCES for c in s["changes"]), *(c for c in build.roads.CHANGES if c not in era.CHANGES), *life.CHANGES_PBDB, *life.CHANGES_WIKIDATA, *reference.CHANGES)] == list(era.CHANGES)
    assert set(build.NATURAL_EARTH_CHANGES) <= set(codes)
    assert set(noaa.CHANGES) <= set(codes) and set(paleo.CHANGES) <= set(codes) and set(pbdb.CHANGES) <= set(codes)
    assert set(photos.CHANGES) <= set(codes) and set(reference.CHANGES) <= set(codes)
    assert set(cosmic) <= set(codes) and set(build.flows.CHANGES) <= set(codes) and set(build.roads.CHANGES) <= set(codes)


# --- Aggregate rows (#39) ---

def box(x0, y0, x1, y1):
    return shapely.box(x0, y0, x1, y1)


def agg_row(name, entity="wd:Q1", f=1400, t=1500, parts=(box(0, 0, 1, 1),), agg=None, relation=False):
    """A synthetic `Row`; a parenthesised name is an aggregate (`agg`)."""
    return era.Row(geo_key("cliopatria", name, f, t - 1), entity, entity[3:], name, f, t,
                   int(name.startswith("(")) if agg is None else agg, f"{name}|{f}|{t - 1}", 1,
                   shapely.MultiPolygon(list(parts)), relation=relation)


def test_an_aggregate_with_the_same_entity_validity_and_shape_as_a_member_row_is_dropped():
    member, twin = agg_row("Kalmar Union"), agg_row("(Kalmar Union)")
    kept, counts = era.settle_aggregates([member, twin])
    assert kept == [member]
    assert counts == {"aggregateRows": 1, "dropped": 1, "dissolved": 0, "partsMerged": 0, "published": 0}


def test_the_shape_tolerance_absorbs_noise_and_nothing_larger():
    member = agg_row("Kalmar Union", parts=(box(0, 0, 10, 10),))
    noisy = agg_row("(Kalmar Union)", parts=(box(0, 0, 10, 10 + 1e-9),))
    assert [r.name for r in era.settle_aggregates([member, noisy])[0]] == ["Kalmar Union"]
    # A shape that differs by 1% of its area is a real grouping, not a duplicate.
    bigger = agg_row("(Kalmar Union)", parts=(box(0, 0, 10, 10.1),))
    assert [r.name for r in era.settle_aggregates([member, bigger])[0]] == ["Kalmar Union", "(Kalmar Union)"]


@pytest.mark.parametrize("other", [
    {"entity": "wd:Q2"},                 # another entity
    {"f": 1400, "t": 1499},              # another validity
    {"f": 1401, "t": 1500},
    {"parts": (box(0, 0, 1, 1), box(5, 5, 6, 6))},  # another shape
], ids=["entity", "validity-end", "validity-start", "shape"])
def test_an_aggregate_that_differs_from_the_member_row_is_kept(other):
    member = agg_row("Kalmar Union")
    twin = agg_row("(Kalmar Union)", **other)
    kept, counts = era.settle_aggregates([member, twin])
    assert [r.name for r in kept] == ["Kalmar Union", "(Kalmar Union)"] and counts["dropped"] == 0


def test_two_aggregates_or_a_relation_row_are_never_matched_with_each_other():
    twin_a, twin_b = agg_row("(Kalmar Union)"), agg_row("(Kalmar Union II)")
    assert len(era.settle_aggregates([twin_a, twin_b])[0]) == 2
    # A RELATION row carries one polity's QID but is not that polity (#108): it stays, and no polity row matches it.
    relation = agg_row("(Alliance between X and Y)", relation=True)
    assert era.settle_aggregates([agg_row("X"), relation])[0] == [agg_row("X"), relation]


def test_an_aggregate_whose_parts_share_a_border_is_dissolved_without_changing_its_area():
    parts = (box(0, 0, 1, 1), box(1, 0, 2, 1), box(5, 5, 6, 6))
    row = agg_row("(Holy Roman Empire)", parts=parts)
    kept, counts = era.settle_aggregates([row])
    [out] = kept
    assert len(out.geometry.geoms) == 2 and out.geometry.area == pytest.approx(3.0, abs=1e-9)
    assert counts == {"aggregateRows": 1, "dropped": 0, "dissolved": 1, "partsMerged": 1, "published": 1}
    # The merged part has no inner border: it is one ring.
    assert sorted(len(p.interiors) for p in out.geometry.geoms) == [0, 0]
    assert shapely.symmetric_difference(out.geometry, row.geometry).area < 1e-9


def test_a_border_that_differs_by_less_than_the_grid_still_dissolves():
    row = agg_row("(Holy Roman Empire)", parts=(box(0, 0, 1, 1), box(1 + 4e-8, 0, 2, 1)))
    assert len(era.settle_aggregates([row])[0][0].geometry.geoms) == 1


def test_a_non_aggregate_row_and_a_disjoint_aggregate_keep_their_shape_object():
    plain = agg_row("Kalmar Union", parts=(box(0, 0, 1, 1), box(1, 0, 2, 1)))  # not an aggregate: untouched
    apart = agg_row("(Apart)", entity="wd:Q2", parts=(box(0, 0, 1, 1), box(3, 3, 4, 4)))
    kept, counts = era.settle_aggregates([plain, apart])
    assert kept[0] is plain and kept[1] is apart and counts["dissolved"] == 0


def test_settling_is_deterministic_and_keeps_the_order_of_the_rows():
    rows = [agg_row("Kalmar Union"), agg_row("(Kalmar Union)"),
            agg_row("(Holy Roman Empire)", entity="wd:Q2", parts=(box(0, 0, 1, 1), box(1, 0, 2, 1))),
            agg_row("(Apart)", entity="wd:Q3", parts=(box(0, 0, 1, 1), box(3, 3, 4, 4)))]
    first, again = era.settle_aggregates(rows), era.settle_aggregates(list(rows))
    assert [shapely.to_wkb(r.geometry) for r in first[0]] == [shapely.to_wkb(r.geometry) for r in again[0]]
    assert first[1] == again[1] and [r.name for r in first[0]] == ["Kalmar Union", "(Holy Roman Empire)", "(Apart)"]


def test_the_fixture_build_drops_the_duplicate_aggregates_and_keeps_the_rest(fixture_report, labels):
    counts = fixture_report["aggregates"]
    assert counts == {"aggregateRows": 294, "dropped": 66, "dissolved": 0, "partsMerged": 0, "published": 228}
    rows = {r.id: r for r in era.read_rows(FIXTURES / CLIOPATRIA_FILE)}
    published = {f["properties"]["id"] for fs in labels.values() for f in fs}
    # "(Kalmar Union)" 1459 to 1467 has the shape of "Kalmar Union" in the same years (PR 37 review): only the member stays.
    kalmar = {r.name for r in rows.values() if r.entity == "wd:Q62623" and r.f == 1459 and r.t == 1468}
    assert kalmar == {"Kalmar Union", "(Kalmar Union)"}
    assert {rows[i].name for i in published if rows[i].entity == "wd:Q62623" and rows[i].f <= 1459 < rows[i].t} == {"Kalmar Union"}
    # Entity records still read every row, so MemberOf and Components names keep resolving.
    assert fixture_report["rows"] == len(rows)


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


def notched() -> shapely.Polygon:
    """Valid in degrees. Its notch ends just above the long edge from (0, 40) to (40, 60). In Mercator that edge runs
    north of the notch's tip, so the shape crosses itself, as 106 Cliopatria rows do (#390)."""
    return shapely.Polygon([(0, 40), (40, 60), (21, 70), (20, 50.01), (19, 70)])


def test_a_shape_that_crosses_itself_only_in_mercator_is_in_every_tile_it_covers(tmp_path):
    row = agg_row("Notched Empire", parts=(notched(),))
    assert row.geometry.is_valid and not shapely.transform(row.geometry, era.mercator).is_valid
    era.write_tiles(tmp_path / "x.pmtiles", [(row, row.f, row.t)])  # `check_tiles` runs inside
    tiles = decoded(tmp_path / "x.pmtiles")
    # The whole shape fits only in 0/0/0. The other tiles hold a part of it, so GDAL has to clip.
    assert {(0, 0, 0), (2, 2, 1), (5, 16, 10), (5, 18, 9)} <= tiles.keys()


def test_a_shape_that_is_valid_in_mercator_is_projected_and_not_changed():
    row = agg_row("Square", parts=(box(0, 0, 90, 45),))
    x, y = shapely.get_coordinates(era.projected([row])[0]).max(axis=0) / era.EARTH_RADIUS
    assert (x, y) == pytest.approx((1.5707963, 0.8813736))  # π/2 and ln(1 + √2)


def test_a_row_missing_from_a_tile_it_covers_fails_the_build(tmp_path, monkeypatch):
    whole, lost = agg_row("Whole", parts=(box(0, 0, 20, 20),)), agg_row("Lost", entity="wd:Q2", parts=(box(0, 0, 30, 30),))
    write = era.write
    # GDAL gets an empty shape for the second row, as if it had left the row out.
    monkeypatch.setattr(era, "write", lambda path, shapes, *args, **kwargs: write(
        path, [shapes[0], shapely.to_wkb(shapely.MultiPolygon())], *args, **kwargs))
    with pytest.raises(era.PolityError, match=r"1 rows are missing from zoom 0 tiles they cover, the first is Lost.* in tile 0/0/0"):
        era.write_tiles(tmp_path / "x.pmtiles", [(r, r.f, r.t) for r in (whole, lost)])


def test_a_row_that_fails_to_convert_is_named(tmp_path):
    rows = [{"Name": "Duchy of Test", "FromYear": 1400, "ToYear": 1450, "Wikidata": "not-a-qid"}]
    with pytest.raises(era.PolityError, match=r"Duchy of Test 1400\.\.1450: ValueError: not a QID"):
        era.read_rows(write_rows(tmp_path / "c.geojson", rows))


# --- Colours (design 3.6, INV-6; the colouring itself is tested in test_colour.py) ---

def test_every_copy_of_a_polity_carries_its_one_slot_in_tiles_and_labels(tile_props, labels):
    slots = defaultdict(set)
    for features in labels.values():
        for f in features:
            slots[f["properties"]["e"]].add(f["properties"]["c"])
    assert all(len(s) == 1 for s in slots.values()), {e: s for e, s in slots.items() if len(s) > 1}
    slot = {e: next(iter(s)) for e, s in slots.items()}
    assert set(slot.values()) <= set(range(12)) and len(set(slot.values())) > 1
    for props in tile_props.values():
        for p in props:
            if "e" in p:  # RELATION rows have no `e`; their slot is checked in the #108 tests below
                assert p["c"] == slot[p["e"]], p["id"]


def test_tile_rows_validate_as_temporal_geometry_records(out, index, labels):
    """Tile rows, joined to their label row by `i` and to the era fields of `index.json` (#107), are a
    projection of `TemporalGeometry` (design 3.3) without `resolution` or `license`.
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
                    if "e" not in p:  # a RELATION row: not a geometry of any entity (#108)
                        continue
                    row, common = row_of(p, labels[(e["start"], e["end"])]), index["row"]
                    records[row["id"]] = {
                        "id": row["id"], "entityId": p["e"], "validity": {"start": p["f"], "end": p["t"]},
                        "status": common["status"], "resolution": 0, "license": licence, "colour": p["c"],
                        "provenance": {"dataset": common["ds"], "version": common["v"], "rowKey": row["rk"]},
                    }
            doc = {"schemaVersion": 1, "kind": "TemporalGeometry", "records": [records[k] for k in sorted(records)]}
            assert validate_document(doc) == [], e["tiles"]
            checked += len(records)
    assert checked > 1000


# --- RELATION rows (#108): an outline, with no entity ID, label point or click target ---

def test_relation_rows_have_no_entity_id_in_the_tiles_and_no_label_point(tile_props, labels):
    """Fails before #108: every relation row carried its polity's QID as `e` and had a label point (94 on
    the fixtures), so "(Joseon nominally subject to Ming Dynasty)" showed under Joseon's ID. The `e` key
    must be absent, not an empty string or null, so the app never reads it as an ID."""
    rows = era.read_rows(FIXTURES / CLIOPATRIA_FILE)
    relations = {r.row_key: r for r in rows if r.relation}
    slots = colour.assign(rows).slots
    assert len(relations) == 90
    assert sum(len(era.cut(r.f, r.t)) for r in relations.values()) == 94  # four rows cross an era boundary
    for (start, end), props in tile_props.items():
        # A tile row without `i` is a RELATION row (#107), and it has no `e` either. Each relation copy is
        # still drawn as a dashed unfilled outline, as aggregates are, and keeps `c` (AC-29 unchanged).
        expected = relation_copies(rows, start, end, slots)
        outlines = [p for p in props if "i" not in p]
        assert all("e" not in p and p["agg"] == 1 for p in outlines)
        assert {(p["f"], p["t"], p["c"]) for p in outlines} == expected
    relation_ids = {r.id for r in relations.values()}
    points = [f["properties"] for fs in labels.values() for f in fs]
    assert not [p for p in points if p["id"] in relation_ids]
    assert not [p for p in points if p["n"] in {r.name for r in relations.values()}]


def test_polity_rows_keep_their_tile_fields_colour_and_label_point(tile_props, labels):
    """POLITY rows are unchanged by #108, parenthesised aggregates such as "(Holy Roman Empire)" included:
    each copy's tile `e`, `c` and `agg`, and the `n` and `rk` of the label point its `i` names (#107), and its
    one label point per era are what `read_rows`, `settle_aggregates` (#39) and `colour.assign` give. Joseon
    keeps its rows beside the relation rows that carried its QID."""
    rows = era.read_rows(FIXTURES / CLIOPATRIA_FILE)
    slots = colour.assign(rows).slots  # the colouring runs on every row, before duplicate aggregates go (AC-29)
    polities = {r.id: r for r in era.settle_aggregates(rows)[0] if not r.relation}
    expected = {(r.id, f, t) for r in polities.values() for _, f, t in era.cut(r.f, r.t)}
    tiled, pointed = set(), set()
    for key, props in tile_props.items():
        for p in props:
            if "i" in p:
                row = row_of(p, labels[key])
                r = polities[row["id"]]
                assert (p["e"], p["c"], row["n"], row["rk"], p["agg"]) == (r.entity, slots[r.entity], r.name, r.row_key, r.agg)
                tiled.add((row["id"], p["f"], p["t"]))
    for fs in labels.values():
        for f in fs:
            p, r = f["properties"], polities[f["properties"]["id"]]
            assert (p["e"], p["c"], p["n"], p["rk"], p["agg"]) == (r.entity, slots[r.entity], r.name, r.row_key, r.agg)
            pointed.add((p["id"], p["f"], p["t"]))
    assert tiled == expected and pointed == expected
    parenthesised = {i for i, r in polities.items() if r.agg}
    assert len(parenthesised) == 204 - 66 and parenthesised <= {i for i, _, _ in pointed}
    joseon = {p["n"] for fs in labels.values() for f in fs if (p := f["properties"])["e"] == "wd:Q28179"}
    assert joseon == {"Joseon"}


def test_the_report_counts_the_relation_rows_left_without_an_id(fixture_report):
    """The fixtures' numbers; the snapshot's (377 rows, 383 label points, 35 polities with 337 relation rows
    and 341 label points) are in the #108 pull request."""
    rows = era.read_rows(FIXTURES / CLIOPATRIA_FILE)
    polity_entities = {r.entity for r in rows if not r.relation}
    mixed = [r for r in rows if r.relation and r.entity in polity_entities]
    assert fixture_report["relations"] == {
        "rows": 90, "labelPointsLeftOut": 94, "mixedEntities": 10, "mixedRows": len(mixed),
        "mixedLabelPointsLeftOut": sum(len(era.cut(r.f, r.t)) for r in mixed)}
    assert any(line.startswith("  RELATION rows: 90 drawn as outlines") for line in era.report_lines(fixture_report))
