"""The stand-in event chunks of the worker tests (issue #56) are a fresh re-encoding of the committed fixtures."""

import json
from pathlib import Path

from pipeline import calendar as cal
from pipeline import standins
from pipeline.schema.text import normalize_text

ROOT = Path(__file__).resolve().parents[2]
TIME_FIXTURES = ROOT / "packages" / "time" / "fixtures"


def test_committed_stand_ins_equal_a_fresh_run():
    # No hand edit can hide in the committed files: they must be byte for byte what the script writes, except
    # `gzBytes`, which depends on the zlib of the Python build.
    assert standins.main(["--check"]) == 0


def test_the_check_tolerates_only_a_small_gz_size_change_in_the_index():
    fresh = (standins.OUT / "index.json").read_bytes()

    def edited(**change) -> bytes:
        doc = json.loads(fresh)
        doc["records"][1].update(change)
        return (standins.canonical.dumps(doc) + "\n").encode("utf-8")

    size, count = (json.loads(fresh)["records"][1][k] for k in ("gzBytes", "count"))
    assert standins.same("index.json", edited(gzBytes=size + 6), fresh)
    assert not standins.same("index.json", edited(gzBytes=size * 2), fresh)
    assert not standins.same("index.json", edited(count=count + 1), fresh)
    assert not standins.same("index.json", fresh.rstrip(b"\n"), fresh)
    assert not standins.same("index.json", None, fresh)
    assert not standins.same("1400-1450.json", edited(gzBytes=size + 6), fresh)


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
    assert checked == 19  # 13 cases, plus the 6 BCE cases of issue #50


def test_every_title_date_and_coordinate_comes_from_the_fixture_rows():
    files = standins.build()
    records = {r["id"]: r for name, data in files.items() if name != "index.json" for r in json.loads(data)["records"]}
    zipped = lambda name: standins.event_sample.iter_zip_lines(standins.EVENTS / name)  # noqa: E731
    items = {o["id"]: o["rows"] for o in zipped("items.jsonl.zip")}
    links = {o["id"]: o["rows"] for o in zipped("links.jsonl.zip")}
    entities = {o["id"]: o for o in zipped("entities.jsonl.zip") if o.get("id") in items}
    for rid, r in records.items():
        qid = rid.removeprefix("wd:").split("#")[0]
        rows = items[qid]
        # The title is the item's labels as the cut kept them, normalized as the build normalizes text.
        labels = {lang: normalize_text(v["value"]) for lang, v in entities[qid]["labels"].items() if v.get("value")}
        assert r["title"] == labels, rid
        lon, lat = r["geometry"]["coordinates"]
        assert any(float(row["lon"]) == lon and float(row["lat"]) == lat for row in rows), rid
        # The start lies in the precision bucket of a date row: that row's year is at most one bucket after it
        # (a day bucket starts inside its year, a century bucket such as [1401, 1501) holds the year 1500).
        start, end, precision = r["interval"]["start"], r["interval"]["end"], r["precisionYears"]
        years = {standins.events.year_of(row["time"]) for row in rows}
        assert any(int(start // 1) <= y < start + max(precision, 1) for y in years), rid
        # An end past the start's bucket comes from a P582 row: the end of that row's bucket.
        if end > start + max(precision, 1):
            stops = {standins.row_date(x)[2][1] for x in links.get(qid, []) if x.get("prop", "").endswith("/P582") and "time" in x}
            assert end in stops, rid
    # The AC items the worker tests need are all there.
    for rid in ("wd:Q273348", "wd:Q12512#P571", "wd:Q103872#P571", "wd:Q4187393#P571", "wd:Q244952#P571"):
        assert rid in records
