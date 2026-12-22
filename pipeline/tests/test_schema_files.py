"""Python side of the deep-time file contract (#252): the same fixtures as `packages/schema/src/files.test.ts`,
and the published files of the fixtures build."""

import json
from pathlib import Path

import pytest

from pipeline.schema import validate_file
from pipeline.schema.validate import SCHEMA_DIR

FIXTURES = Path(__file__).resolve().parents[2] / "packages" / "schema" / "fixtures" / "files"
VALID = sorted((FIXTURES / "valid").glob("*.json"))
INVALID = sorted((FIXTURES / "invalid").glob("*.json"))


def load(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def test_every_file_schema_has_valid_and_invalid_fixtures():
    names = {"PaleoIndex", "PaleoSlice", "CosmosEpochs", "FossilOccurrences", "Flows", "Roads", "Journey", "JourneyIndex", "DressShard", "FirstAppearances"}
    assert all((SCHEMA_DIR / f"{n}.schema.json").is_file() for n in names)
    assert {load(p)["name"] for p in VALID} == names
    assert {load(p)["name"] for p in INVALID} == names


@pytest.mark.parametrize("path", VALID, ids=lambda p: p.stem)
def test_valid_fixture_passes(path):
    case = load(path)
    assert validate_file(case["name"], case["document"]) == []


@pytest.mark.parametrize("path", INVALID, ids=lambda p: p.stem)
def test_invalid_fixture_fails_with_the_expected_kinds(path):
    case = load(path)
    assert sorted({e["kind"] for e in validate_file(case["name"], case["document"])}) == case["expect"]


def test_a_code_check_points_at_the_field():
    case = load(FIXTURES / "invalid" / "cosmos-image-link-http.json")
    assert [(e["kind"], e["path"]) for e in validate_file(case["name"], case["document"])] == [("url-not-https", "/images/0/sourceUrl")]


def test_a_whole_number_float_is_the_same_age_as_in_javascript():
    # JSON `5.0` is the integer 5 to both validators; the path of its slice reads `5.json`, not `5.0.json`.
    doc = load(FIXTURES / "valid" / "PaleoIndex.json")["document"]
    doc["slices"][1]["ageMa"] = 5.0
    assert validate_file("PaleoIndex", doc) == []
