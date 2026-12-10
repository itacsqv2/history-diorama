"""The Python time model equals `packages/time` on the shared fixtures (design 3.2, AC-8, INV-2).

The TypeScript tests (`packages/time/src/time.test.ts`) read the same three files.
"""

import json
from pathlib import Path

import pytest

from pipeline.calendar import from_calendar
from pipeline.time_model import PRECISION, bucket_of, precision_from_wikidata

TIME_FIXTURES = Path(__file__).resolve().parents[2] / "packages" / "time" / "fixtures"


def fixture(name: str):
    return json.loads((TIME_FIXTURES / name).read_text(encoding="utf-8"))


def test_the_precision_table_equals_the_shared_fixture():
    """precisions.json is written from `PRECISION` in TypeScript; the floats must be identical."""
    shared = fixture("precisions.json")
    assert list(shared) == list(PRECISION)
    for name, years in shared.items():
        assert PRECISION[name] == years, name


@pytest.mark.parametrize("case", fixture("precision.json"), ids=lambda c: str(c["wikidata"]))
def test_wikidata_precision_maps_to_a_span_in_years(case):
    assert precision_from_wikidata(case["wikidata"]) == PRECISION[case["precision"]]


@pytest.mark.parametrize("bad", [15, -1, 1.5, True])
def test_a_wikidata_precision_out_of_range_fails(bad):
    with pytest.raises(ValueError):
        precision_from_wikidata(bad)


def _ymd(case: dict, key: str):
    return from_calendar(*case[f"{key}Date"]) if f"{key}Date" in case else case[key]


@pytest.mark.parametrize("case", fixture("buckets.json"),
                         ids=lambda c: f"{c.get('value', c.get('date'))}-{c['precision']}")
def test_coarse_values_cover_their_whole_bucket(case):
    """AC-8: the bucket of every shared case, ordinal centuries and millennia included."""
    value = from_calendar(*case["date"]) if "date" in case else case["value"]
    assert bucket_of(value, PRECISION[case["precision"]]) == (_ymd(case, "start"), _ymd(case, "end"))


def test_a_millennium_before_the_first_year_starts_below_it():
    """The bucket the −3399 drop tests (issue #50, plan section 6): −3000 at millennium precision."""
    assert bucket_of(-3000, PRECISION["millennium"]) == (-3999, -2999)
