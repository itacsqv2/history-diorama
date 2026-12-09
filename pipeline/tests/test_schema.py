"""Python side of the shared schema contract (design 3.3, AC-21, AC-25, INV-7).

Reads the same fixtures as `packages/schema/src/schema.test.ts` and must report the same error kinds.
"""

import json
from pathlib import Path

import pytest

from pipeline.schema import (
    find_duplicate_ids, geo_key, has_forbidden_chars, is_geo_id, is_id, normalize_text,
    validate_document, wd_id, wd_property_id,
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


def test_geometry_key_uses_nfc_so_both_spellings_agree():
    decomposed = next(c for c in IDS["geo"] if c["name"] == "Vénice")
    assert geo_key("cliopatria", "Vénice", 1400, 1500) == decomposed["key"]


def test_geometry_key_rejects_non_integer_years():
    with pytest.raises(TypeError):
        geo_key("cliopatria", "Venice", 1400.0, 1500)
    with pytest.raises(TypeError):
        geo_key("cliopatria", "Venice", True, 1500)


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
