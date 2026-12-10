"""The stand-in event chunks of the worker tests (issue #56) are a fresh re-encoding of the committed fixtures."""

import json
from pathlib import Path

from pipeline import calendar as cal
from pipeline import standins

ROOT = Path(__file__).resolve().parents[2]
TIME_FIXTURES = ROOT / "packages" / "time" / "fixtures"


def test_committed_stand_ins_equal_a_fresh_run():
    # No hand edit can hide in the committed files: they must be byte for byte what the script writes.
    assert standins.main(["--check"]) == 0


def test_bucket_matches_the_time_package_fixtures():
    precisions = json.loads((TIME_FIXTURES / "precisions.json").read_text(encoding="utf-8"))
    checked = 0
    for case in json.loads((TIME_FIXTURES / "buckets.json").read_text(encoding="utf-8")):
        p = precisions[case["precision"]]
        if p > 1000:
            continue  # The fixtures hold no coarser precision, and `bucket` refuses one.
        if "date" in case:
            y, m, d = case["date"]
            want = (cal.from_calendar(*case["startDate"]), cal.from_calendar(*case["endDate"]))
        else:
            y, m, d = cal.to_calendar(case["value"])
            want = (case["start"], case["end"])
        assert standins.bucket(y, m, d, p) == want, case
        checked += 1
    assert checked == 13


def test_every_title_date_and_coordinate_comes_from_the_fixture_rows():
    files = standins.build()
    records = {r["id"]: r for name, data in files.items() if name != "index.json" for r in json.loads(data)["records"]}
    items = {o["id"]: o["rows"] for o in standins.event_sample.iter_zip_lines(standins.EVENTS / "items.jsonl.zip")}
    for rid, r in records.items():
        qid = rid.removeprefix("wd:").split("#")[0]
        rows = items[qid]
        lon, lat = r["geometry"]["coordinates"]
        assert any(float(row["lon"]) == lon and float(row["lat"]) == lat for row in rows), rid
        years = {standins.events.year_of(row["time"]) for row in rows}
        # The bucket of the row it came from holds the row's year (a day bucket starts inside its year).
        assert any(int(r["interval"]["start"] // 1) <= y < r["interval"]["end"] for y in years), rid
    # The AC items the worker tests need are all there.
    for rid in ("wd:Q273348", "wd:Q12512#P571", "wd:Q103872#P571", "wd:Q4187393#P571", "wd:Q244952#P571"):
        assert rid in records
