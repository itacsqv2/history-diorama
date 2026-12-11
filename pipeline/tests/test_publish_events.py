"""The publish step for events (issue #53, PR 1): chunks, index, histogram, selection, caps and B6 guards.

Each Done-when item of #53 PR 1 and each approved amendment item has a named test here. Most tests run
the publish step on the event stage of the committed fixtures; the cap tests lower a cap so the drop
path runs. Synthetic events use `test:` IDs, never invented Wikidata QIDs. Everything runs offline.

`gzBytes` depends on the zlib version, so no test compares it with a committed value; the determinism
test compares two runs in one process.
"""

import gzip
import json
import math
import shutil
from pathlib import Path

import pytest

from pipeline import build, canonical, publish
from pipeline.events import stage
from pipeline.fetch.sources import CLIOPATRIA_FILE, FIXTURES, read_fixtures_lock
from pipeline.polities import era
from pipeline.publish import budget, chunks, guard, histogram, select
from pipeline.schema import validate_document

ITALIAN_WARS = "wd:Q273348"  # AC-23: P580 1494, P582 1559, so [1494, 1560)
CATANAUAN = "wd:Q103872#P571"  # AC-32: inception 1686, title {mul, zh}


# --- Helpers --------------------------------------------------------------------------------------


def event(n: int, start: float, end: float | None = None, region: str = "europe", score: float = 0.5,
          title: dict | None = None, precision: float = 1, people: tuple[str, ...] = ()) -> dict:
    """A synthetic, schema-valid event with a `test:` ID."""
    interval = {"start": start, **({"end": end} if end is not None else {})}
    return {
        "id": f"test:e{n}", "title": title or {"en": f"Test event {n}"}, "interval": interval,
        "precisionYears": precision, "geometry": {"type": "Point", "coordinates": [9.19, 45.46]},
        "entityIds": [], "personIds": list(people), "domain": "war", "region": region,
        "relevance": {"score": score, "signals": {"language-breadth": score}}, "minZoom": 3, "relatedIds": [],
        "sources": [{"sourceId": "src:wikidata", "locator": f"e{n}"}], "mediaIds": [], "verification": "unreviewed",
    }


def write_stage(folder: Path, events: list[dict], people: list[dict] = ()) -> Path:
    canonical.write(folder / "events.json", {"schemaVersion": 1, "kind": "HistoricalEvent", "records": events})
    canonical.write(folder / "people.json", {"schemaVersion": 1, "kind": "HistoricalPerson", "records": list(people)})
    return folder


def write_eras(out: Path) -> None:
    """The `polities/index.json` the event-file checks read, with the build's eras."""
    canonical.write(out / "polities" / "index.json", {"eras": [{"start": a, "end": b} for a, b in era.eras()]})


def published(out: Path) -> dict[str, list[dict]]:
    """`{chunk key: records}` of every chunk under `out`."""
    index = json.loads((out / chunks.INDEX_PATH).read_text(encoding="utf-8"))["records"]
    return {r["key"]: json.loads((out / r["path"]).read_text(encoding="utf-8"))["records"] for r in index}


def index_of(out: Path) -> list[dict]:
    return json.loads((out / chunks.INDEX_PATH).read_text(encoding="utf-8"))["records"]


def ids_in(out: Path) -> set[str]:
    return {r["id"] for records in published(out).values() for r in records}


def run_publish(stage_dir: Path, out: Path, **kw) -> dict:
    write_eras(out)
    rep = publish.run(stage_dir, out, **kw)
    guard.check_events(out)
    return rep


@pytest.fixture(scope="module")
def fixture_stage(tmp_path_factory) -> tuple[Path, set[str]]:
    """`(stage folder, barred values)` of the event stage on the committed fixtures."""
    folder = tmp_path_factory.mktemp("stage") / "wikidata"
    _, barred = stage.run(FIXTURES, folder)
    return folder, barred


@pytest.fixture(scope="module")
def fixture_events(fixture_stage) -> list[dict]:
    return publish.read_records(fixture_stage[0] / "events.json")


@pytest.fixture(scope="module")
def fixture_out(fixture_stage, tmp_path_factory) -> tuple[Path, dict]:
    """`(output folder, report)` of the publish step on the fixture stage, with the real caps."""
    out = tmp_path_factory.mktemp("published")
    return out, run_publish(fixture_stage[0], out)


# --- Done when: caps ------------------------------------------------------------------------------


def test_events_over_the_cap_drop_by_region_and_century_share(fixture_stage, fixture_events, tmp_path, capsys):
    """Amendment, selection rule: over the events cap, each region x century group drops round(K x share) of
    its lowest-scored unprotected events, and the build prints the drops by region and by century."""
    cap = 1_000_000
    rep = run_publish(fixture_stage[0], tmp_path, events_cap=cap)
    written = sum(b for p, b in budget.sizes(tmp_path).items() if p.startswith("events/"))
    assert rep["eventsBytesBefore"] > cap >= rep["eventsBytes"] == written
    assert rep["k"] > 0 and rep["dropped"] > 0 and rep["kMinusOneFits"] is False
    protected = select.protected_ids(fixture_events)
    groups = select.ranked_groups(fixture_events, protected)
    expected = select.drop_ids(groups, rep["k"])
    kept = ids_in(tmp_path)
    assert {e["id"] for e in fixture_events} - kept == expected
    # The smallest K: one fewer drop does not fit.
    smaller = [e for e in fixture_events if e["id"] not in select.drop_ids(groups, rep["k"] - 1)]
    assert budget.events_bytes(chunks.build(smaller, protected).files) > cap
    # Each group drops its share, lowest scores first.
    total = sum(len(m) for m in groups.values())
    for members in groups.values():
        n = math.floor(rep["k"] * len(members) / total + 0.5)
        assert {e["id"] for e in members[:n]} <= expected and not {e["id"] for e in members[n:]} & expected
    dropped = [e for e in fixture_events if e["id"] in expected]
    by_region, by_century = {}, {}
    for e in dropped:
        by_region[e["region"]] = by_region.get(e["region"], 0) + 1
        by_century[select.century(e)] = by_century.get(select.century(e), 0) + 1
    assert rep["droppedByRegion"] == dict(sorted(by_region.items()))
    assert rep["droppedByCentury"] == dict(sorted(by_century.items()))
    assert sum(rep["droppedByRegion"].values()) == sum(rep["droppedByCentury"].values()) == rep["dropped"]
    assert len(rep["droppedByRegion"]) > 1 and len(rep["droppedByCentury"]) > 1
    lines = publish.report.summary_lines(rep)
    assert "  K search assumes the size shrinks as K grows; K - 1 fits: no" in lines
    region_line = next(line for line in lines if line.startswith("  dropped by region: "))
    century_line = next(line for line in lines if line.startswith("  dropped by century: "))
    assert all(f"{r} {n}" in region_line for r, n in by_region.items())
    assert all(f"{c} {n}" in century_line for c, n in by_century.items())


def test_protected_events_are_kept_under_the_cap(fixture_stage, fixture_events, tmp_path):
    """Amendment: the AC items and the #49 region floor are always kept."""
    protected = select.protected_ids(fixture_events)
    groups = select.ranked_groups(fixture_events, protected)
    largest = max(groups.values(), key=len)
    floor_item = largest[0]  # the lowest-scored event of the largest group: the first to go
    manifest = {"floor": {"groups": {"x:0": [select.qid_of(floor_item["id"])]}}}
    rep = run_publish(fixture_stage[0], tmp_path, manifest=manifest, events_cap=1_000_000)
    kept = ids_in(tmp_path)
    assert rep["dropped"] > 0 and rep["protected"] == {"ac": len(protected), "floor": 1}
    assert protected <= kept and floor_item["id"] in kept
    assert {ITALIAN_WARS, CATANAUAN, "wd:Q128910", "wd:Q4549898"} <= protected


def test_events_over_the_cap_with_only_protected_left_fail(fixture_stage, tmp_path):
    with pytest.raises(budget.BudgetError, match=r"over the 10,000 B cap, with only the 7 protected events left; largest: events/"):
        run_publish(fixture_stage[0], tmp_path, events_cap=10_000)
    assert not (tmp_path / "events").exists()


def test_the_total_and_events_caps_fail_and_name_the_largest_files(fixture_out):
    out, _ = fixture_out
    totals = budget.check(out)
    assert 0 < totals["events"] <= budget.EVENTS_CAP and totals["total"] <= budget.TOTAL_CAP
    assert (budget.EVENTS_CAP, budget.TOTAL_CAP) == (35_000_000, 60_000_000)
    with pytest.raises(budget.BudgetError, match=r"events are .* over the 1,000 B cap; largest: events/"):
        budget.check(out, events_cap=1_000)
    with pytest.raises(budget.BudgetError, match=r"public/data is .* over the 1,000 B cap; largest: "):
        budget.check(out, total_cap=1_000)


def test_the_events_cap_counts_detail_shards():
    """`details/**` counts against the events cap (PR 2 writes it)."""
    files = {"events/index.json": b"x" * 10, "details/00.json": b"x" * 5, "polities/index.json": b"x" * 7}
    assert budget.events_bytes(files) == 15


def test_a_build_over_the_total_cap_fails_and_keeps_the_previous_output(tmp_path, stub_tiles, monkeypatch):
    out = previous_output(tmp_path)
    monkeypatch.setattr(budget, "TOTAL_CAP", 1_000)
    with pytest.raises(budget.BudgetError, match="over the 1,000 B cap"):
        build.build(read_fixtures_lock(), FIXTURES, out, tmp_path / "stage")
    assert_previous_output(tmp_path, out)


# --- Done when: events before -3399, labels -------------------------------------------------------


def test_events_before_minus_3399_are_dropped_and_counted(tmp_path, capsys):
    events = [event(1, -3500, -3499), event(2, -3400, -3399), event(3, -3399, -3398), event(4, 1500, 1501)]
    rep = run_publish(write_stage(tmp_path / "stage", events), tmp_path / "out")
    assert rep["beforeFirstYear"] == 2 and rep["staged"] == 4 and rep["kept"] == 2
    assert ids_in(tmp_path / "out") == {"test:e3", "test:e4"}
    assert "2 before -3399 dropped" in publish.report.summary_lines(rep)[0]
    first = index_of(tmp_path / "out")[0]
    assert first["key"] == "m3399-m3375" and first["era"] == {"start": -3399, "end": 0}


@pytest.mark.parametrize("texts, problem", [
    ({"it": "a", "en": "b", "mul": "c", "fr": "d"}, None),
    ({"mul": "c", "zh": "d"}, None),
    ({"mul": "c"}, None),
    ({"zh-yue": "x"}, None),
    ({"en": "b", "fr": "d", "de": "e"}, "2 labels outside it, en and mul"),
    ({"en": "b", "zh-yue": "x"}, "an earliest-edition label (zh-yue)"),
])
def test_the_publish_step_rechecks_the_label_cut(texts, problem):
    """Design 3.10: it, en and mul when present plus the first chain label, otherwise one earliest-edition label."""
    found = guard.label_problem(texts)
    assert found == problem if problem is None else problem in found


def test_a_published_label_outside_the_cut_fails_the_publish_step(tmp_path):
    events = [event(1, 1500, 1501, title={"en": "a", "fr": "b", "de": "c"})]
    with pytest.raises(guard.GuardError, match="test:e1 title breaks the label cut"):
        run_publish(write_stage(tmp_path / "stage", events), tmp_path / "out")


def test_a_mul_only_item_keeps_its_mul_label(fixture_out, tmp_path):
    """Note from #84: a `mul`-only item keeps `mul` in the published file."""
    rep = run_publish(write_stage(tmp_path / "stage", [event(1, 1500, 1501, title={"mul": "Solo mul"})]), tmp_path / "out")
    assert rep["kept"] == 1
    (records,) = published(tmp_path / "out").values()
    assert records[0]["title"] == {"mul": "Solo mul"}
    out, _ = fixture_out  # AC-32 Catanauan ships {mul, zh} in the real chunks
    catanauan = [r for rs in published(out).values() for r in rs if r["id"] == CATANAUAN]
    assert catanauan and all(set(r["title"]) == {"mul", "zh"} for r in catanauan)


# --- Done when: chunks, index and histogram -------------------------------------------------------


def test_ac23_the_italian_wars_are_in_every_chunk_from_1494_to_1559(fixture_out):
    out, _ = fixture_out
    regular = [r for r in index_of(out) if not r["long"]]
    covering = [r for r in regular if r["interval"]["start"] < 1560 and r["interval"]["end"] > 1494]
    assert len(covering) >= 2  # the war crosses the 1500 era boundary
    chunks_ = published(out)
    for r in covering:
        assert ITALIAN_WARS in {e["id"] for e in chunks_[r["key"]]}, r["key"]
    for r in regular:
        if r not in covering:
            assert ITALIAN_WARS not in {e["id"] for e in chunks_[r["key"]]}, r["key"]


def test_every_file_passes_the_validator_and_the_contract_checks(fixture_out, fixture_events):
    out, rep = fixture_out
    names = sorted(p.name for p in (out / "events").iterdir())
    assert "index.json" in names and "density.json" in names and len(names) == len(index_of(out)) + 2
    for path in (out / "events").iterdir():
        assert validate_document(json.loads(path.read_text(encoding="utf-8"))) == [], path.name
    guard.check_events(out)
    index = index_of(out)
    for r in index:
        data = (out / r["path"]).read_bytes()
        assert r["count"] <= chunks.MAX_EVENTS and r["gzBytes"] <= chunks.MAX_GZ_BYTES
        assert r["gzBytes"] == len(gzip.compress(data, compresslevel=9, mtime=0))
        assert data == (canonical.dumps(json.loads(data)) + "\n").encode("utf-8")
    assert rep["kept"] == len(fixture_events) and rep["dropped"] == 0
    # Every published event is in some chunk, and none carries a description (decision 1).
    records = [e for rs in published(out).values() for e in rs]
    assert {e["id"] for e in records} == {e["id"] for e in fixture_events}
    assert not any("description" in e for e in records)


def test_long_items_go_to_one_chunk_per_era_and_regular_chunks_stay_in_one_era(fixture_out):
    out, _ = fixture_out
    chunks_ = published(out)
    for r in index_of(out):
        for e in chunks_[r["key"]]:
            assert chunks.is_long(e) is r["long"], (r["key"], e["id"])
        if r["long"]:
            assert r["interval"] == r["era"] and r["key"] == f"long-{chunks.slug(r['era']['start'])}-{chunks.slug(r['era']['end'])}"
        else:
            assert r["era"]["start"] <= r["interval"]["start"] and (
                r["interval"]["end"] <= r["era"]["end"] or r["era"]["end"] == era.BOUNDARIES[-1])
    longs = [r for r in index_of(out) if r["long"]]
    assert len({(r["era"]["start"], r["era"]["end"]) for r in longs}) == len(longs)


def test_an_event_after_2025_and_one_without_an_end_go_to_the_last_era(tmp_path):
    events = [event(1, 2026, 2027), event(2, 1900), event(3, 1950, 1951)]
    run_publish(write_stage(tmp_path / "stage", events), tmp_path / "out")
    index = {r["key"]: r for r in index_of(tmp_path / "out")}
    chunks_ = published(tmp_path / "out")
    regular = [k for k, r in index.items() if not r["long"]]
    assert all(index[k]["era"] == {"start": 1800, "end": 2025} for k in regular)
    assert any("test:e1" in {e["id"] for e in chunks_[k]} for k in regular)
    assert [e["id"] for e in chunks_["long-1800-2025"]] == ["test:e2"]  # no end: a long item


def test_a_cell_over_the_cap_splits_into_years_and_a_year_over_it_fails(tmp_path, monkeypatch):
    monkeypatch.setattr(chunks, "MAX_EVENTS", 3)
    events = [event(n, 1000 + n % 5, 1001 + n % 5) for n in range(10)]  # one 5-year cell, 2 events a year
    run_publish(write_stage(tmp_path / "stage", events), tmp_path / "out")
    keys = [r["key"] for r in index_of(tmp_path / "out")]
    assert keys == ["1000-1001", "1001-1002", "1002-1003", "1003-1004", "1004-1005"]
    crowded = [event(n, 1500.5, 1500.6) for n in range(4)]
    with pytest.raises(chunks.ChunkError, match=r"the year 1500, span \[1500, 1501\), alone holds 4 events and [0-9,]+ B gzipped"):
        run_publish(write_stage(tmp_path / "stage2", crowded), tmp_path / "out2")


def test_a_full_long_chunk_drops_its_lowest_items_by_share_and_fails_on_protected_ones(tmp_path, monkeypatch):
    """Decision 2: one long-items chunk per era; over a cap, its unprotected items drop by the share rule."""
    monkeypatch.setattr(chunks, "MAX_EVENTS", 4)
    events = [event(n, 1600, 1900, region=("europe", "east-asia")[n % 2], score=n / 10) for n in range(6)]
    rep = run_publish(write_stage(tmp_path / "stage", events), tmp_path / "out")
    kept = [e["id"] for e in published(tmp_path / "out")["long-1500-1800"]]
    assert kept == ["test:e2", "test:e3", "test:e4", "test:e5"]  # e0 and e1, lowest in each region, dropped
    assert rep["longDropped"] == {"long-1500-1800": 2, "long-1800-2025": 2}
    # F3 of the #98 review: e0 and e1 left every chunk, so neither the report nor the histogram counts them.
    assert rep["kept"] == 4 and rep["droppedFromLongChunks"] == 2 and rep["keptByRegion"] == {"east-asia": 2, "europe": 2}
    assert rep["minKeptScore"] == {"east-asia:16": 0.3, "europe:16": 0.2}
    density = json.loads((tmp_path / "out" / chunks.DENSITY_PATH).read_text(encoding="utf-8"))["records"]
    assert sum(sum(b["counts"]) for b in density) == 4
    monkeypatch.setattr(chunks, "MAX_EVENTS", 0)
    with pytest.raises(chunks.ChunkError, match="long-1500-1800: its protected long items alone hold 6 events"):
        chunks.build(events, {e["id"] for e in events})


@pytest.mark.parametrize("years, precision, long", [(200, 1, False), (201, 1, True), (10, 99, False), (10, 100, True)])
def test_a_long_item_lasts_over_200_years_or_has_a_precision_of_100_years(years, precision, long):
    assert chunks.is_long(event(1, 1500, 1500 + years, precision=precision)) is long


def test_the_selection_drops_the_lowest_scores_first_with_literal_ids():
    """Europe has 3 unprotected events (e4 is protected), Oceania 4; lowest score first, ties by ID."""
    events = [event(1, 1500, 1501, score=0.9), event(2, 1500, 1501, score=0.1), event(3, 1500, 1501, score=0.1),
              event(4, 1500, 1501, score=0.1), event(5, 1500, 1501, region="oceania", score=0.2),
              event(6, 1500, 1501, region="oceania", score=0.8), event(7, 1500, 1501, region="oceania", score=0.3),
              event(8, 1500, 1501, region="oceania", score=0.4)]
    groups = select.ranked_groups(events, {"test:e4"})
    assert [e["id"] for e in groups[("europe", 15)]] == ["test:e2", "test:e3", "test:e1"]
    assert select.drop_ids(groups, 2) == {"test:e2", "test:e5"}  # round(2 x 3/7) = 1, round(2 x 4/7) = 1
    assert select.drop_ids(groups, 4) == {"test:e2", "test:e3", "test:e5", "test:e7"}  # 2 and 2
    assert select.drop_ids(groups, 7) == {"test:e1", "test:e2", "test:e3", "test:e5", "test:e6", "test:e7", "test:e8"}


def test_chunk_keys_name_negative_years_with_m():
    assert [chunks.slug(y) for y in (-3399, -500, 0, 1494)] == ["m3399", "m500", "0", "1494"]


def test_the_encoded_envelope_is_the_canonical_text(fixture_events):
    enc = chunks.Encoded(fixture_events[:50])
    ids = [e["id"] for e in fixture_events[:50]][::-1]
    records = sorted((chunks.chunk_record(e) for e in fixture_events[:50]), key=lambda r: select.id_key(r["id"]))
    doc = {"schemaVersion": 1, "kind": "HistoricalEvent", "records": records}
    assert enc.envelope(ids) == (canonical.dumps(doc) + "\n").encode("utf-8")


def test_the_histogram_is_contiguous_on_the_grid_and_counts_each_event_once(fixture_out, fixture_events):
    out, _ = fixture_out
    buckets = json.loads((out / chunks.DENSITY_PATH).read_text(encoding="utf-8"))["records"]
    assert sum(sum(b["counts"]) for b in buckets) == len(fixture_events)
    for a, b in zip(buckets, buckets[1:]):
        assert b["start"] == a["start"] + a["years"]
    for b in buckets:
        expected = 25 if b["start"] < 1000 else 5 if b["start"] < 1800 else 1
        assert b["years"] == expected or b["start"] + b["years"] in era.BOUNDARIES, b
    bands = [0, 0, 0]
    for e in fixture_events:
        bands[histogram.band(e["relevance"]["score"])] += 1
    assert [sum(b["counts"][i] for b in buckets) for i in range(3)] == bands
    assert [histogram.band(s) for s in (0.0, 0.3299, 0.33, 0.6599, 0.66, 1.0)] == [0, 0, 1, 1, 2, 2]
    assert histogram.boundaries(-3374)[:3] == [-3399, -3375, -3350]


def test_the_contract_checks_catch_what_the_schemas_cannot(fixture_out, tmp_path):
    out, _ = fixture_out
    for case in ("overlap", "gap", "unlisted", "era"):
        copy = tmp_path / case
        shutil.copytree(out, copy)
        index_path = copy / chunks.INDEX_PATH
        doc = json.loads(index_path.read_text(encoding="utf-8"))
        if case == "overlap":
            regular = [r for r in doc["records"] if not r["long"]]
            regular[1]["interval"]["start"] = regular[0]["interval"]["start"]
            match = "two regular chunks overlap"
        elif case == "gap":
            density = json.loads((copy / chunks.DENSITY_PATH).read_text(encoding="utf-8"))
            density["records"].pop(1)
            canonical.write(copy / chunks.DENSITY_PATH, density)
            match = "not contiguous"
        elif case == "unlisted":
            shutil.copy(copy / doc["records"][0]["path"], copy / "events" / "extra-1-2.json")
            match = "does not list"
        else:
            doc["records"][0]["era"] = {"start": 0, "end": 1}
            match = "polities/index.json lacks"
        canonical.write(index_path, doc)
        with pytest.raises(guard.GuardError, match=match):
            guard.check_events(copy)


def test_two_publish_runs_are_byte_identical(fixture_stage, tmp_path):
    """Determinism (design 3.5): two runs in one process give the same bytes. `gzBytes` is compared between
    the two runs only, never with a committed value: it depends on the zlib version."""
    a, b = tmp_path / "a", tmp_path / "b"
    run_publish(fixture_stage[0], a, events_cap=1_000_000)
    run_publish(fixture_stage[0], b, events_cap=1_000_000)
    files = lambda root: {p.relative_to(root).as_posix(): p.read_bytes() for p in sorted(root.rglob("*")) if p.is_file()}  # noqa: E731
    assert files(a) == files(b)
    assert [r["gzBytes"] for r in index_of(a)] == [r["gzBytes"] for r in index_of(b)]


def test_the_inventory_covers_the_event_files():
    from pipeline.tests.test_credits import load_inventory, uncovered_data_files
    files = ["events/index.json", "events/density.json", "events/1494-1500.json", "events/long-m3399-0.json"]
    assert uncovered_data_files(files, load_inventory()) == []


# --- Done when: B6 on the temporary output --------------------------------------------------------


def previous_output(tmp_path: Path) -> Path:
    out = tmp_path / "data"
    out.mkdir()
    (out / "sources.json").write_text("previous", encoding="utf-8")
    return out


def assert_previous_output(tmp_path: Path, out: Path) -> None:
    assert [p.name for p in out.iterdir()] == ["sources.json"]
    assert (out / "sources.json").read_text(encoding="utf-8") == "previous"
    assert not out.with_name(f".{out.name}.build").exists()


def test_the_b6_byte_scan_runs_on_the_temporary_output_and_a_failure_keeps_the_previous_output(
        tmp_path, stub_tiles, monkeypatch):
    """A barred value that reaches a published chunk fails the build before the swap."""
    run = stage.run

    def barring_the_italian_wars(raw, out):
        report, barred = run(raw, out)  # the stage's own scan passed
        return report, barred | {"Q273348"}

    monkeypatch.setattr(stage, "run", barring_the_italian_wars)
    out = previous_output(tmp_path)
    with pytest.raises(guard.GuardError, match=r"events/.*\.json holds 1 link values without a linked-humans row") as e:
        build.build(read_fixtures_lock(), FIXTURES, out, tmp_path / "stage")
    assert "Q273348" not in str(e.value)
    assert_previous_output(tmp_path, out)


def test_the_b6_allowlist_runs_on_the_temporary_output_and_a_failure_keeps_the_previous_output(
        tmp_path, stub_tiles, monkeypatch):
    """An event naming a person outside the stage's people fails the build before the swap."""
    run = stage.run

    def without_people(raw, out):
        result = run(raw, out)
        canonical.write(out / "people.json", {"schemaVersion": 1, "kind": "HistoricalPerson", "records": []})
        return result

    monkeypatch.setattr(stage, "run", without_people)
    out = previous_output(tmp_path)
    with pytest.raises(guard.GuardError, match=r"people outside the allowed set.*events/") as e:
        build.build(read_fixtures_lock(), FIXTURES, out, tmp_path / "stage")
    assert "wd:Q" not in str(e.value)
    assert_previous_output(tmp_path, out)


def test_the_b6_allowlist_checks_people_and_relationship_targets(tmp_path):
    canonical.write(tmp_path / "events" / "a.json", {"schemaVersion": 1, "kind": "HistoricalEvent",
                                                     "records": [event(1, 1500, 1501, people=("test:p1",))]})
    guard.check_allowlist(tmp_path, {"test:p1"})
    with pytest.raises(guard.GuardError, match=r"events/a.json \(1\)"):
        guard.check_allowlist(tmp_path, set())
    canonical.write(tmp_path / "details" / "00.json", {"schemaVersion": 1, "kind": "DetailShard", "records": [
        {"id": "test:p2", "kind": "person", "record": {"id": "test:p2"},
         "relationships": [{"fromId": "test:p2", "toId": "test:gone", "type": "participant"}]}]})
    with pytest.raises(guard.GuardError, match=r"details/00.json \(2\)"):
        guard.check_allowlist(tmp_path, {"test:p1"})


def write_pmtiles(path: Path, tile: bytes, metadata: dict, compression) -> None:
    """A one-tile PMTiles archive. The writer gzips the metadata; `compression` is the header's tile code."""
    from pmtiles.tile import Compression, TileType, zxy_to_tileid
    from pmtiles.writer import Writer
    data = gzip.compress(tile, mtime=0) if compression == Compression.GZIP else tile
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "wb") as f:
        w = Writer(f)
        w.write_tile(zxy_to_tileid(0, 0, 0), data)
        w.finalize({"tile_type": TileType.MVT, "tile_compression": compression, "min_lon_e7": 0, "min_lat_e7": 0,
                    "max_lon_e7": 0, "max_lat_e7": 0, "center_zoom": 0, "center_lon_e7": 0, "center_lat_e7": 0}, metadata)


def test_the_b6_byte_scan_reads_pmtiles_metadata_and_fails_on_an_unreadable_compression(tmp_path):
    """F2 of the #98 review: the metadata is scanned decompressed, and a tile compression the scan cannot read
    fails instead of passing unread."""
    from pmtiles.tile import Compression
    write_pmtiles(tmp_path / "a.pmtiles", b"no ids", {"attribution": "wd:Q42"}, Compression.GZIP)
    assert b"Q42" not in (tmp_path / "a.pmtiles").read_bytes()
    with pytest.raises(guard.GuardError, match="a.pmtiles holds 1 link values"):
        guard.scan_barred(tmp_path, {"Q42"})
    write_pmtiles(tmp_path / "a.pmtiles", b"tile wd:Q42", {}, Compression.NONE)
    with pytest.raises(guard.GuardError, match="a.pmtiles holds 1 link values"):
        guard.scan_barred(tmp_path, {"Q42"})
    write_pmtiles(tmp_path / "a.pmtiles", b"x", {}, Compression.BROTLI)
    with pytest.raises(guard.GuardError, match="a.pmtiles: tiles use BROTLI compression"):
        guard.scan_barred(tmp_path, {"Q42"})


def test_the_byte_scan_runs_before_the_other_output_checks(tmp_path):
    """F7 of the #98 review: a barred value fails as B6 even when the event files are missing."""
    (tmp_path / "data").mkdir()
    (tmp_path / "data" / "x.json").write_text('{"id":"wd:Q42"}', encoding="utf-8")
    with pytest.raises(guard.GuardError, match="decision B6"):
        build.check_output(tmp_path / "data", write_stage(tmp_path / "stage", []), {"Q42"})


def test_the_b6_byte_scan_reads_decompressed_tiles_and_nested_files(tmp_path):
    rows = [r for r in era.read_rows(FIXTURES / CLIOPATRIA_FILE)[:40] if r.qid]
    era.write_tiles(tmp_path / "polities" / "a.pmtiles", [(r, r.f, r.t) for r in rows])
    qid = rows[0].qid
    assert qid.encode() not in (tmp_path / "polities" / "a.pmtiles").read_bytes()  # only a decoded tile shows it
    assert guard.scan_barred(tmp_path, {"Q1"}) == 1
    with pytest.raises(guard.GuardError, match=r"polities/a.pmtiles holds 1 link values") as e:
        guard.scan_barred(tmp_path, {qid})
    assert qid not in str(e.value)
    (tmp_path / "polities" / "a.pmtiles").unlink()
    (tmp_path / "deep" / "er").mkdir(parents=True)
    (tmp_path / "deep" / "er" / "x.json").write_text('{"id":"wd:Q42"}', encoding="utf-8")
    with pytest.raises(guard.GuardError, match="deep/er/x.json"):
        guard.scan_barred(tmp_path, {"Q42"})
