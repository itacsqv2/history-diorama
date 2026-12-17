"""Python side of the shared schema contract (design 3.3, AC-21, AC-25, INV-7).

Reads the same fixtures as `packages/schema/src/schema.test.ts` and must report the same error kinds.
"""

import copy
import json
import math
from pathlib import Path

import pytest

from pipeline.schema import (
    find_duplicate_ids, geo_key, open_key_redirects, vanished_open_keys, has_forbidden_chars, interval_end, intervals_intersect, is_geo_id, is_id,
    local_id, normalize_text, shard_key, validate_document, validate_place_tile_properties, wd_id, wd_property_id,
)
from pipeline.schema.validate import SCHEMA_DIR

FIXTURES = Path(__file__).resolve().parents[2] / "packages" / "schema" / "fixtures"


def load(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


VALID = sorted((FIXTURES / "valid").glob("*.json"))
INVALID = sorted((FIXTURES / "invalid").glob("*.json"))


def test_fixture_sets_are_not_empty():
    assert len(VALID) >= 9 and len(INVALID) >= 10


def test_every_kind_has_a_valid_fixture():
    kinds = load(SCHEMA_DIR / "Envelope.schema.json")["properties"]["kind"]["enum"]
    assert {load(p)["kind"] for p in VALID} == set(kinds)


@pytest.mark.parametrize("path", VALID, ids=lambda p: p.stem)
def test_valid_fixture_passes(path):
    assert validate_document(load(path)) == []


@pytest.mark.parametrize("path", INVALID, ids=lambda p: p.stem)
def test_invalid_fixture_fails_with_the_expected_kinds(path):
    case = load(path)
    kinds = sorted({e["kind"] for e in validate_document(case["document"])})
    assert kinds == sorted(case["expect"])


def test_code_check_paths_point_at_the_field():
    case = load(FIXTURES / "invalid" / "url-http.json")
    assert [(e["kind"], e["path"]) for e in validate_document(case["document"])] == [("url-not-https", "/records/0/url")]


def test_detail_id_mismatch_points_at_the_record_id():
    case = load(FIXTURES / "invalid" / "detail-id-mismatch.json")
    assert [(e["kind"], e["path"]) for e in validate_document(case["document"])] == [("detail-id-mismatch", "/records/0/record/id")]


SHARDS = load(FIXTURES / "shards.json")


@pytest.mark.parametrize("case", SHARDS["keys"], ids=lambda c: c["id"][:40])
def test_shard_key_matches_the_shared_fixture(case):
    # Design 3.5: a percent-encoded ID is hashed as written, encoded.
    assert shard_key(case["id"]) == case["key"]


def test_shard_key_fixture_covers_the_named_ids():
    assert {"wd:Q244952#P571", "test:Caf%C3%A9"} <= {c["id"] for c in SHARDS["keys"]}


@pytest.mark.parametrize("value", SHARDS["invalid"])
def test_shard_key_rejects_a_non_id(value):
    with pytest.raises(ValueError):
        shard_key(value)


@pytest.mark.parametrize("case", load(FIXTURES / "tiles" / "places.json"), ids=lambda c: c["note"])
def test_tile_fixtures_give_the_expected_error_kinds(case):
    # Decision B4: the place archive's feature properties.
    assert sorted({e["kind"] for e in validate_place_tile_properties(case["properties"])}) == sorted(case["expect"])


@pytest.mark.parametrize("bad", [math.nan, math.inf], ids=["nan", "inf"])
def test_non_finite_tile_year_is_an_interval_order_error(bad):
    props = {"id": "test:place-dated", "n": "Dated place (fixture)", "type": "fixture-place", "f": bad}
    assert "interval-order" in {e["kind"] for e in validate_place_tile_properties(props)}


@pytest.mark.parametrize("case", load(FIXTURES / "text.json"), ids=lambda c: c["note"])
def test_text_normalisation_matches_the_shared_cases(case):
    # AC-25: an apostrophe and accented text round-trip unchanged; nothing is HTML-escaped.
    assert normalize_text(case["input"]) == case["output"]
    assert has_forbidden_chars(case["input"]) is case["forbidden"]
    assert normalize_text(case["output"]) == case["output"]


IDS = load(FIXTURES / "ids.json")


@pytest.mark.parametrize("case", IDS["geo"], ids=lambda c: c["key"])
def test_geometry_keys_are_pinned(case):
    # INV-7: the key depends only on dataset, Name, FromYear and ToYear, never a row number.
    key = geo_key(case["dataset"], case["name"], case["fromYear"], case["toYear"])
    assert key == case["key"]
    assert is_geo_id(key) and is_id(key)


@pytest.mark.parametrize("pair", IDS["geoSameKey"], ids=lambda p: p[0])
def test_geometry_key_hashes_the_normalised_name(pair):
    # NFC and forbidden-character removal: two spellings of one stored name give one key.
    assert geo_key("test-dataset", pair[0], 1, 2) == geo_key("test-dataset", pair[1], 1, 2)


@pytest.mark.parametrize("dataset", IDS["geoInvalidDataset"])
def test_geometry_key_requires_a_slug_dataset(dataset):
    with pytest.raises(ValueError):
        geo_key(dataset, "Polity A (fixture)", 1400, 1500)


def test_geometry_key_rejects_non_integer_years():
    with pytest.raises(TypeError):
        geo_key("cliopatria", "Polity A (fixture)", 1400.0, 1500)
    with pytest.raises(TypeError):
        geo_key("cliopatria", "Polity A (fixture)", True, 1500)


def test_wikidata_ids():
    for case in IDS["wd"]:
        made = wd_property_id(case["qid"], case["property"]) if "property" in case else wd_id(case["qid"])
        assert made == case["id"]
    for case in IDS["wdInvalid"]:
        with pytest.raises(ValueError):
            wd_property_id(case["qid"], case["property"]) if "property" in case else wd_id(case["qid"])


@pytest.mark.parametrize("value", IDS["validIds"])
def test_valid_id_shapes(value):
    assert is_id(value)


@pytest.mark.parametrize("value", IDS["invalidIds"])
def test_invalid_id_shapes(value):
    assert not is_id(value)


@pytest.mark.parametrize("case", IDS["local"], ids=lambda c: c["id"])
def test_local_ids_are_percent_encoded(case):
    made = local_id(case["source"], case["raw"])
    assert made == case["id"]
    assert is_id(made)


@pytest.mark.parametrize("case", IDS["localInvalid"], ids=lambda c: f"{c['source']}:{c['raw']!r}")
def test_local_id_rejects_reserved_or_bad_keys_and_empty_ids(case):
    with pytest.raises(ValueError):
        local_id(case["source"], case["raw"])


def test_cliopatria_status_needs_a_cited_source_to_leave_approximate():
    # D1 and design 3.3: Cliopatria rows are approximate unless a curated override cites a source.
    rows = load(FIXTURES / "valid" / "TemporalGeometry.json")["records"]
    override = next(r for r in rows if r["provenance"]["dataset"] == "cliopatria" and r["status"] != "approximate")
    assert validate_document({"schemaVersion": 1, "kind": "TemporalGeometry", "records": [override]}) == []
    del override["statusSource"]
    kinds = {e["kind"] for e in validate_document({"schemaVersion": 1, "kind": "TemporalGeometry", "records": [override]})}
    assert kinds == {"schema"}


def test_a_missing_end_is_ongoing():
    # Design 3.3: a missing end means "ongoing as of the snapshot" and counts as +inf.
    assert interval_end({"start": 1463}) == math.inf
    assert interval_end({"start": 1463, "end": 1464}) == 1464
    assert intervals_intersect({"start": 1463}, {"start": 3000, "end": 3001})
    assert intervals_intersect({"start": 1463}, {"start": 1000})
    assert not intervals_intersect({"start": 1463}, {"start": 1000, "end": 1463})
    assert intervals_intersect({"start": 1401, "end": 1501}, {"start": 1500, "end": 1501})
    assert not intervals_intersect({"start": 1401, "end": 1501}, {"start": 1501})


EVENT = load(FIXTURES / "valid" / "HistoricalEvent.json")["records"][0]


def _kinds_with(**changes) -> set[str]:
    record = copy.deepcopy(EVENT)
    record.update(changes)
    return {e["kind"] for e in validate_document({"schemaVersion": 1, "kind": "HistoricalEvent", "records": [record]})}


@pytest.mark.parametrize("bad", [math.nan, math.inf, -math.inf], ids=["nan", "inf", "-inf"])
def test_non_finite_numbers_are_rejected_with_the_field_kind(bad):
    # Python's json reads NaN and Infinity; the publish step writes with allow_nan=False.
    assert _kinds_with(geometry={"type": "Point", "coordinates": [bad, 45.0]}) == {"coordinate-range"}
    assert _kinds_with(interval={"start": bad, "end": 1464}) == {"interval-order"}
    assert _kinds_with(interval={"start": 1463, "end": bad}) == {"interval-order"}
    assert "schema" in _kinds_with(minZoom=bad)
    assert "schema" in _kinds_with(relevance={"score": bad, "signals": {"language-breadth": 0.5}})


def test_non_finite_numbers_from_json_text_are_rejected():
    text = json.dumps({"schemaVersion": 1, "kind": "HistoricalEvent", "records": [EVENT]})
    text = text.replace('"coordinates": [9.1709, 45.4659]', '"coordinates": [NaN, Infinity]')
    doc = json.loads(text)
    assert {e["kind"] for e in validate_document(doc)} == {"coordinate-range"}
    with pytest.raises(ValueError):
        json.dumps(doc, allow_nan=False)


def test_duplicate_ids_report_every_colliding_pair():
    # AC-21: the pipeline fails if two rows produce the same key.
    records = [{"id": "a:1"}, {"id": "a:2"}, {"id": "a:1"}, {}, {"id": "a:1"}, {"id": "a:2"}]
    assert find_duplicate_ids(records) == [
        {"id": "a:1", "first": 0, "second": 2},
        {"id": "a:1", "first": 0, "second": 4},
        {"id": "a:1", "first": 2, "second": 4},
        {"id": "a:2", "first": 1, "second": 5},
    ]
    assert find_duplicate_ids([{"id": "a:1"}, {"id": "a:2"}]) == []


# --- Open geometry keys (#23, design 3.3) ---

def _hash(text):
    import hashlib
    return "geo:" + hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def test_closed_cliopatria_keys_are_byte_identical():
    # Pinned literals, written before the open form existed: the closed form must never move.
    assert geo_key("cliopatria", "Polity A (fixture)", 1400, 1500) == "geo:2f31886bfc96c11e"
    assert geo_key("cliopatria", "Polity B (fixture)", 1500, 1600) == "geo:bb609ae1eeb2fb3c"
    assert geo_key("test-dataset", "Città (fixture)", -2334, -2154) == "geo:3d0121577b5c6205"


@pytest.mark.parametrize("case", IDS["geoOpen"], ids=lambda c: c["key"])
def test_open_geometry_keys_are_pinned(case):
    key = geo_key(case["dataset"], case["name"], case["fromYear"], None)
    assert key == case["key"]
    assert key == _hash(f"{case['dataset']}|{normalize_text(case['name'])}|{case['fromYear']}|open")
    assert is_geo_id(key) and is_id(key)


def test_open_key_differs_from_every_closed_key_of_the_same_row():
    open_key = geo_key("cliopatria", "Polity A (fixture)", 1400, None)
    assert open_key != geo_key("cliopatria", "Polity A (fixture)", 1400, 1500)
    assert open_key != geo_key("cliopatria", "Polity A (fixture)", 1400, 9999)


def test_open_key_normalises_the_name():
    assert geo_key("test-dataset", "Bidi (fixture)", 1, None) == geo_key("test-dataset", "Bidi\u202e (fixture)", 1, None)


@pytest.mark.parametrize("args", [
    ("cliopatria", "A", 1400, 1500.0), ("cliopatria", "A", 1400, True), ("cliopatria", "A", 1400, "open"),
    ("cliopatria", "A", 1400.0, None), ("cliopatria", "A", True, None), ("cliopatria", "A", None, None),
    ("cliopatria", "A", None, 1500),
])
def test_geometry_key_rejects_bad_years(args):
    with pytest.raises(TypeError):
        geo_key(*args)


def _prev(name, year, dataset="ohm"):
    return {"key": geo_key(dataset, name, year, None), "dataset": dataset, "name": name, "fromYear": year}


def _row(name, year, end=None, dataset="ohm"):
    return {"dataset": dataset, "name": name, "fromYear": year, "toYear": end}


def test_a_row_that_gained_an_end_year_redirects_to_its_closed_key():
    out = open_key_redirects([_prev("Realm", 1200)], [_row("Realm", 1200, 1300)])
    assert out == [{"from": geo_key("ohm", "Realm", 1200, None), "to": geo_key("ohm", "Realm", 1200, 1300)}]


def test_a_row_still_open_or_gone_gives_no_redirect():
    prev = [_prev("Realm", 1200), _prev("Gone", 1000)]
    rows = [_row("Realm", 1200)]
    assert open_key_redirects(prev, rows) == []
    assert vanished_open_keys(prev, rows) == [geo_key("ohm", "Gone", 1000, None)]
    assert vanished_open_keys(prev, rows + [_row("Gone", 1000, 1100)]) == []


def test_earlier_redirects_are_flattened():
    k1 = geo_key("ohm", "Realm", 1200, None)
    k2 = "geo:" + "0" * 16
    k3 = geo_key("ohm", "Realm", 1200, 1300)
    out = open_key_redirects([_prev("Realm", 1200)], [_row("Realm", 1200, 1300)], earlier=[{"from": k2, "to": k1}])
    assert out == sorted([{"from": k1, "to": k3}, {"from": k2, "to": k3}], key=lambda r: r["from"])


def test_redirects_are_sorted_deterministic_and_valid():
    prev = [_prev(n, 1000 + i) for i, n in enumerate("DCBA")]
    rows = [_row(n, 1000 + i, 1500) for i, n in enumerate("DCBA")]
    out = open_key_redirects(prev, rows)
    assert out == open_key_redirects(list(reversed(prev)), list(reversed(rows)))
    assert [r["from"] for r in out] == sorted(r["from"] for r in out) and len(out) == 4
    doc = {"schemaVersion": 1, "kind": "Redirect", "records": out}
    assert validate_document(doc) == []
