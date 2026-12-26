"""The publish step for events (issue #53, PR 1): chunks, index, histogram, selection, caps and B6 guards.

Each Done-when item of #53 PR 1 and each approved amendment item has a named test here. Most tests run
the publish step on the event stage of the committed fixtures; the cap tests lower a cap so the drop
path runs. Synthetic events use `test:` IDs, never invented Wikidata QIDs. Everything runs offline.

`gzBytes` depends on the zlib version, so no test compares it with a committed value; the determinism
test compares two runs in one process.
"""

import dataclasses
import gzip
import json
import math
import re
import shutil
from pathlib import Path

import pytest
import shapely

from pipeline import build, canonical, publish
from pipeline.events import report as report_of_stage, stage
from pipeline.fetch.sources import CLIOPATRIA_FILE, FIXTURES, read_fixtures_lock
from pipeline.polities import era
from pipeline.publish import budget, chunks, guard, histogram, region_links, select, shards, spatial
from pipeline.schema import shard_key, validate_document

# The files of the data-2026-12-11 full build that are not events, places.pmtiles or search/: 29,803,010 B
# measured by the #150 full build (public/data 74,438,424 B; places.pmtiles 1,456,290 B; search/ 8,179,948 B),
# plus the 4,898 B #168's NOAA redirects add to redirects.json (51 B to 4,949 B, measured on its full build).
OTHER_2026_12_11 = 29_807_908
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


def scores_of(events: list[dict]) -> dict[str, float]:
    """Selection scores equal to the published ones."""
    return {e["id"]: e["relevance"]["score"] for e in events}


def write_stage(folder: Path, events: list[dict], people: list[dict] = (), places: list[dict] = (),
                relationships: list[dict] = (), scores: dict[str, float] | None = None) -> Path:
    """A synthetic stage with the files the publish step reads."""
    canonical.write(folder / "selection.json", {"schemaVersion": 1, "kind": "SelectionScores",
                                                "scores": scores_of(events) if scores is None else scores})
    for name, kind, records in (("events", "HistoricalEvent", events), ("people", "HistoricalPerson", people),
                                ("places", "HistoricalPlace", places),
                                ("relationships", "HistoricalRelationship", relationships)):
        canonical.write(folder / f"{name}.json", {"schemaVersion": 1, "kind": kind, "records": list(records)})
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


def outputs(root: Path) -> dict:
    """`{path: bytes}` of every file under `root`, but a PMTiles archive as its decoded tiles: GDAL may order
    features differently between runs (design 3.5, Determinism)."""
    from pipeline.tests.test_determinism import decoded
    return {p.relative_to(root).as_posix(): decoded(p) if p.suffix == ".pmtiles" else p.read_bytes()
            for p in sorted(root.rglob("*")) if p.is_file()}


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
    written = sum(b for p, b in budget.sizes(tmp_path).items() if p.startswith(budget.EVENT_PREFIXES))
    assert rep["eventsBytesBefore"] > cap >= rep["eventsBytes"] == written
    # The smallest K: one fewer drop does not fit (the run builds K - 1 with the detail shards).
    assert rep["k"] > 0 and rep["dropped"] > 0 and rep["kMinusOneFits"] is False
    protected = select.protected_ids(fixture_events)
    groups = select.ranked_groups(fixture_events, protected, publish.read_scores(fixture_stage[0]))
    expected = select.drop_ids(groups, rep["k"])
    kept = ids_in(tmp_path)
    assert {e["id"] for e in fixture_events} - kept == expected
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
    groups = select.ranked_groups(fixture_events, protected, publish.read_scores(fixture_stage[0]))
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
    assert (budget.EVENTS_CAP, budget.TOTAL_CAP) == (35_000_000, 91_300_000)
    with pytest.raises(budget.BudgetError, match=r"events are .* over the 1,000 B events budget .*not a host limit.*; largest: events/"):
        budget.check(out, events_cap=1_000)
    with pytest.raises(budget.BudgetError, match=r"public/data is .* over the 1,000 B cap; largest: "):
        budget.check(out, total_cap=1_000)


def test_a_total_over_75_mb_warns_and_the_check_still_passes(fixture_out, capsys, monkeypatch):
    """Lead's ruling on #150: the ceiling is a warning, not a failure; the total cap stays the check. #200 moved them
    to 90 MB and 92 MB, #210 to 89.3 MB and 91.3 MB."""
    out, _ = fixture_out
    assert budget.WARN_TOTAL == 89_300_000
    budget.check(out)
    assert "WARNING" not in capsys.readouterr().out
    monkeypatch.setattr(budget, "WARN_TOTAL", 1_000)
    totals = budget.check(out)
    assert capsys.readouterr().out.startswith(f"WARNING: public/data is {totals['total']:,} B, over the 1,000 B ceiling")


def test_a_build_over_75_mb_warns_and_passes(tmp_path, stub_tiles, monkeypatch, capsys):
    monkeypatch.setattr(budget, "WARN_TOTAL", 1_000)
    written = build.build(read_fixtures_lock(), FIXTURES, tmp_path / "data", tmp_path / "stage")
    assert written and any(l.startswith("WARNING: public/data is ") for l in capsys.readouterr().out.splitlines())


def test_the_events_cap_counts_detail_shards():
    """`details/**` counts against the events cap (PR 2 writes it)."""
    files = {"events/index.json": b"x" * 10, "details/00.json": b"x" * 5, "polities/index.json": b"x" * 7}
    assert budget.events_bytes(files) == 15


def test_the_events_cap_is_what_the_total_cap_leaves_and_never_above_35_mb():
    """Lead's decision of 2026-12-11: total 80 MB (92 MB since #200); events get the total less the other files, the 3 MB app
    build reserve, the places reserve and (#150) the search reserve, never more than 35 MB, and the build
    fails when nothing is left. PR 3 replaced PR 2's 5 MB places estimate with 1.5 MB, from the measured
    886,572 B archive. #145 raised it to 1.6 MB when the archive reached 1,456,290 B on the `data-2026-12-11`
    snapshot. #150 added the search reserve, the measured index plus 15%."""
    assert (budget.TOTAL_CAP, budget.APP_BUILD_RESERVE, budget.PLACES_RESERVE) == (91_300_000, 3_700_000, 1_600_000)
    assert budget.SEARCH_RESERVE == 9_406_941
    assert budget.COSMOS_RESERVE == 150_000  # #196: epochs.json and the images
    assert budget.events_cap(52_465_870) == 23_977_189  # the 2026-12-10 snapshot's other files (13,527,189 under 80 MB, less the 150,000 B cosmos reserve of #196 and, since #210, the 700,000 B larger app reserve and the 700,000 B lower cap)
    assert budget.events_cap(0) == budget.EVENTS_CAP == 35_000_000  # the ceiling
    assert budget.events_cap(41_443_059) == 35_000_000  # exactly at the ceiling
    assert budget.events_cap(41_443_060) == 34_999_999
    assert budget.events_cap(76_443_058) == 1
    with pytest.raises(budget.BudgetError, match="the 91,300,000 B cap leaves no room for events"):
        budget.events_cap(76_593_059)
    # The search reserve must not cut the events cap of the data-2026-12-11 build (lead's condition on #150):
    # its files that are not events, without places.pmtiles and search/, take OTHER_2026_12_11 B, which
    # leaves 48,185,151 B of room (36,185,151 B under the old 80 MB cap), 13,185,151 B above the ceiling.
    # #210: with the 3.7 MB app reserve and the 91.3 MB cap that room is 46,785,151 B, still above the ceiling.
    room = budget.TOTAL_CAP - OTHER_2026_12_11 - budget.APP_BUILD_RESERVE - 1_600_000 - 9_406_941
    assert room == 46_785_151
    assert budget.events_cap(OTHER_2026_12_11) == 35_000_000
    # The slices and the fossil file are written before the cap is computed, so they count as not events. On the
    # measured full build (8,872,998 B of paleo/ and about 456,000 B of pbdb/ once #203a keys it by slice) the room
    # is 37,456,153 B: the events cap stays at 35 MB and the selection does not change (#210). This fails when
    # a reserve or the cap moves enough to cut it.
    assert room - 8_872_998 - 456_000 >= budget.EVENTS_CAP


def test_the_build_computes_the_events_cap_from_the_other_files(tmp_path, stub_tiles, monkeypatch):
    seen = []
    run = publish.run

    def spy(stage_dir, out, manifest=None, events_cap=None, **kw):
        seen.append((events_cap, budget.other_bytes(out)))
        return run(stage_dir, out, manifest, events_cap, **kw)

    monkeypatch.setattr(publish, "run", spy)
    monkeypatch.setattr(budget, "TOTAL_CAP", 40_000_000)  # so the room left is under the 35 MB ceiling
    build.build(read_fixtures_lock(), FIXTURES, tmp_path / "data", tmp_path / "stage")
    (cap, other), = seen
    # Every file but the events, the places archive, the search index (#150) and the cosmology folder (#196),
    # which are written after the selection, was already written; the stub writes empty archives.
    search = sum(budget.sizes(tmp_path / "data" / "search").values())
    cosmology = sum(budget.sizes(tmp_path / "data" / "cosmos").values())
    media = sum(budget.sizes(tmp_path / "data" / "media").values())  # #130: the photos are written after the cap
    journeys = sum(budget.sizes(tmp_path / "data" / "journeys").values())  # #271: the index is written after the cap
    assert search > 0 and cosmology > 0 and media > 0 and journeys > 0
    # `other_bytes` leaves media out (#279), so only the folders written after the cap are taken off here.
    assert other == budget.other_bytes(tmp_path / "data") - search - cosmology - journeys > 0
    reserves = budget.APP_BUILD_RESERVE + budget.PLACES_RESERVE + budget.SEARCH_RESERVE + budget.COSMOS_RESERVE
    assert cap == 40_000_000 - other - reserves < budget.EVENTS_CAP


def test_a_build_over_the_total_cap_fails_and_keeps_the_previous_output(tmp_path, stub_tiles, monkeypatch):
    out = previous_output(tmp_path)
    monkeypatch.setattr(budget, "TOTAL_CAP", 1_000)
    with pytest.raises(budget.BudgetError, match="the 1,000 B cap leaves no room for events"):
        build.build(read_fixtures_lock(), FIXTURES, out, tmp_path / "stage")
    assert_previous_output(tmp_path, out)


def test_the_region_century_table_counts_the_shipped_events_not_the_staged_ones(fixture_stage, fixture_events,
                                                                                tmp_path):
    """Design 3.10, #146: the Italian-title share per region and century is that of the events in
    `events/*.json`. The cap drops events here, so the staged and shipped sets differ."""
    rep = run_publish(fixture_stage[0], tmp_path, events_cap=1_000_000)
    shipped = {r["id"]: r for records in published(tmp_path).values() for r in records}
    # From -3399 on, so the difference below comes from the cap only.
    staged = report_of_stage.by_region_century(select.split_early(fixture_events)[0])
    assert rep["dropped"] > 0 and len(shipped) < len(select.split_early(fixture_events)[0])
    assert rep["byRegionCentury"] == report_of_stage.by_region_century(sorted(shipped.values(),
                                                                              key=lambda e: e["id"]))
    assert sum(g["events"] for g in rep["byRegionCentury"]) == len(shipped) == rep["kept"]
    # The cap changes the Italian share of at least one group, so a staged count would be wrong.
    staged_share = {(g["region"], g["century"]): g["italianShare"] for g in staged}
    assert any(g["italianShare"] != staged_share[g["region"], g["century"]] for g in rep["byRegionCentury"])
    lines = publish.report.summary_lines(rep)
    assert lines.count("  score per region and century (events; min q1 median q3 max; Italian titles):") == 1
    assert sum(line.startswith("    ") for line in lines) == len(rep["byRegionCentury"])


def test_the_publish_report_counts_italian_titles_of_the_events_that_ship(fixture_stage, fixture_events, tmp_path):
    """#161: `italianTitles` of the publish report is over the shipped events, overall and per century. Under a cap
    that drops events, the staged count (the stage report's `italianTitles`) is a different set."""
    rep = run_publish(fixture_stage[0], tmp_path, events_cap=1_000_000)
    # A long item sits in several chunks: one record per ID.
    shipped = sorted({r["id"]: r for records in published(tmp_path).values() for r in records}.values(), key=lambda e: e["id"])
    staged = report_of_stage.italian_titles(select.split_early(fixture_events)[0])
    assert rep["dropped"] > 0 and rep["kept"] == len(shipped) < staged["events"]
    assert rep["italianTitles"] == report_of_stage.italian_titles(shipped)
    assert rep["italianTitles"] != staged
    assert rep["italianTitles"]["events"] == rep["kept"]
    assert sum(c["events"] for c in rep["italianTitles"]["byCentury"]) == rep["kept"]
    assert sum(c["withIt"] for c in rep["italianTitles"]["byCentury"]) == rep["italianTitles"]["withIt"]
    it = rep["italianTitles"]
    assert f"  Italian titles (published): {it['withIt']:,} of {it['events']:,} ({it['share']:.1%})" in publish.report.summary_lines(rep)


def test_the_build_writes_the_publish_report_next_to_the_stage_and_not_in_the_output(tmp_path, stub_tiles):
    """#146: `data/stage/publish-report.json` keeps the 4-digit shares the console rounds; the timing is
    left out, so the file is deterministic."""
    out, stage_dir = tmp_path / "data", tmp_path / "stage" / "wikidata"
    build.build(read_fixtures_lock(), FIXTURES, out, stage_dir)
    path = tmp_path / "stage" / build.PUBLISH_REPORT_FILE
    rep = json.loads(path.read_text(encoding="utf-8"))
    shipped = {r["id"]: r for records in published(out).values() for r in records}
    assert rep["byRegionCentury"] == report_of_stage.by_region_century(sorted(shipped.values(),
                                                                              key=lambda e: e["id"]))
    assert rep["kept"] == len(shipped) and "spatialSeconds" not in rep
    assert not list(out.rglob(build.PUBLISH_REPORT_FILE))


def test_an_event_before_minus_3399_is_not_in_the_region_century_table(tmp_path):
    """#146: an Italian-titled event that is staged but not shipped does not raise the share."""
    events = [event(1, -3500, -3499, title={"it": "a", "en": "a"}), event(2, 1500, 1501, title={"it": "b", "en": "b"}),
              event(3, 1510, 1511), event(4, 1520, 1521)]
    rep = run_publish(write_stage(tmp_path / "stage", events), tmp_path / "out")
    assert [(g["region"], g["century"], g["events"], g["withIt"], g["italianShare"]) for g in rep["byRegionCentury"]] \
        == [("europe", 1500, 3, 1, 0.3333)]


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
    with pytest.raises(guard.GuardError, match="events.json: 1 label maps break the label cut, the first a title") as e:
        run_publish(write_stage(tmp_path / "stage", events), tmp_path / "out")
    assert "test:e1" not in str(e.value)  # counts, never IDs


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
    assert "index.json" in names and "density.json" in names and "density-regions.json" in names and "region-links.json" in names and len(names) == len(index_of(out)) + 4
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
        chunks.build(events, {e["id"] for e in events}, scores_of(events))


@pytest.mark.parametrize("years, precision, long", [(200, 1, False), (201, 1, True), (10, 99, False), (10, 100, True)])
def test_a_long_item_lasts_over_200_years_or_has_a_precision_of_100_years(years, precision, long):
    assert chunks.is_long(event(1, 1500, 1500 + years, precision=precision)) is long


def test_the_selection_drops_the_lowest_scores_first_with_literal_ids():
    """Europe has 3 unprotected events (e4 is protected), Oceania 4; lowest score first, ties by ID."""
    events = [event(1, 1500, 1501, score=0.9), event(2, 1500, 1501, score=0.1), event(3, 1500, 1501, score=0.1),
              event(4, 1500, 1501, score=0.1), event(5, 1500, 1501, region="oceania", score=0.2),
              event(6, 1500, 1501, region="oceania", score=0.8), event(7, 1500, 1501, region="oceania", score=0.3),
              event(8, 1500, 1501, region="oceania", score=0.4)]
    groups = select.ranked_groups(events, {"test:e4"}, scores_of(events))
    assert [e["id"] for e in groups[("europe", 15)]] == ["test:e2", "test:e3", "test:e1"]
    assert select.drop_ids(groups, 2) == {"test:e2", "test:e5"}  # round(2 x 3/7) = 1, round(2 x 4/7) = 1
    assert select.drop_ids(groups, 4) == {"test:e2", "test:e3", "test:e5", "test:e7"}  # 2 and 2
    assert select.drop_ids(groups, 7) == {"test:e1", "test:e2", "test:e3", "test:e5", "test:e6", "test:e7", "test:e8"}


def test_the_publish_step_chooses_by_the_selection_score_not_by_the_published_one(tmp_path):
    """#360 follow-up: the pull of small groups lowered the published score of the Black Death, the only
    medicine event of its century, and the cut dropped it. Here e0 has the lowest published score."""
    events = [event(n, 1500 + n, score=0.1 + n / 10) for n in range(6)]
    first = {**scores_of(events), "test:e0": 1.0}
    size = run_publish(write_stage(tmp_path / "a", events), tmp_path / "all")["eventsBytes"]
    by_published = run_publish(write_stage(tmp_path / "b", events), tmp_path / "by-published", events_cap=size - 1)
    chosen = run_publish(write_stage(tmp_path / "c", events, scores=first), tmp_path / "chosen", events_cap=size - 1)
    assert by_published["dropped"] == chosen["dropped"] > 0
    assert "test:e0" not in ids_in(tmp_path / "by-published") and "test:e0" in ids_in(tmp_path / "chosen")
    assert "test:e1" not in ids_in(tmp_path / "chosen")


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
    assert outputs(a) == outputs(b) and "places.pmtiles" in outputs(a)
    assert [r["gzBytes"] for r in index_of(a)] == [r["gzBytes"] for r in index_of(b)]


def test_the_inventory_covers_the_event_files():
    from pipeline.tests.test_credits import load_inventory, uncovered_data_files
    files = ["events/index.json", "events/density.json", "events/density-regions.json", "events/region-links.json", "events/1494-1500.json", "events/long-m3399-0.json"]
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

    def barring_the_italian_wars(raw, out, review_path=None):
        report, barred = run(raw, out, review_path)  # the stage's own scan passed
        return report, barred | {"Q273348"}

    monkeypatch.setattr(stage, "run", barring_the_italian_wars)
    out = previous_output(tmp_path)
    with pytest.raises(guard.GuardError, match=r"(details|events)/.*\.json holds 1 link values without a linked-humans row") as e:
        build.build(read_fixtures_lock(), FIXTURES, out, tmp_path / "stage")
    assert "Q273348" not in str(e.value)
    assert_previous_output(tmp_path, out)


def test_the_b6_allowlist_runs_on_the_temporary_output_and_a_failure_keeps_the_previous_output(
        tmp_path, stub_tiles, monkeypatch):
    """An event naming a person outside the stage's people fails the build before the swap."""
    run = stage.run

    def without_people(raw, out, review_path=None):
        result = run(raw, out, review_path)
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


def write_pmtiles(path: Path, tile: bytes, metadata: dict, compression, zoom: int = 0,
                  header_zoom: int | None = None) -> None:
    """A one-tile PMTiles archive, its tile at `zoom`/0/0. The writer gzips the metadata; `compression` is the
    header's tile code. `header_zoom` overwrites the header's minimum and maximum zoom (bytes 100 and 101),
    which the writer otherwise takes from the tiles, so a header can disagree with its tile."""
    from pmtiles.tile import Compression, TileType, zxy_to_tileid
    from pmtiles.writer import Writer
    data = gzip.compress(tile, mtime=0) if compression == Compression.GZIP else tile
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "wb") as f:
        w = Writer(f)
        w.write_tile(zxy_to_tileid(zoom, 0, 0), data)
        w.finalize({"tile_type": TileType.MVT, "tile_compression": compression, "min_lon_e7": 0, "min_lat_e7": 0,
                    "max_lon_e7": 0, "max_lat_e7": 0, "center_zoom": 0, "center_lon_e7": 0, "center_lat_e7": 0}, metadata)
    if header_zoom is not None:
        data = bytearray(path.read_bytes())
        data[100] = data[101] = header_zoom
        path.write_bytes(bytes(data))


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


# --- PR 2: detail shards ----------------------------------------------------------------------------

SANTA_MARIA = "wd:Q244952"  # the place; its inception event is wd:Q244952#P571 (15th century, so long)
LAST_SUPPER = "wd:Q128910"  # an event located at Santa Maria delle Grazie, [1490, 1500)


def shard_records(out: Path) -> dict[str, dict]:
    """`{id: detail}` of every detail under `out`, checking each sits in its own shard."""
    found = {}
    for key in shards.SHARD_KEYS:
        for d in json.loads((out / shards.path_of(key)).read_text(encoding="utf-8"))["records"]:
            assert shard_key(d["id"]) == key
            found[d["id"]] = d
    return found


def chunks_holding(out: Path) -> dict[str, list[str]]:
    """`{event id: sorted keys of the chunks that hold it}`."""
    held: dict[str, list[str]] = {}
    for key, records in sorted(published(out).items()):
        for r in records:
            held.setdefault(r["id"], []).append(key)
    return held


def place(n: int, events: list[str]) -> dict:
    return {"id": f"test:pl{n}", "names": {"en": f"Test place {n}"}, "point": {"type": "Point", "coordinates": [9.19, 45.46]},
            "placeType": "town", "eventIds": events}


def person(n: int) -> dict:
    return {"id": f"test:p{n}", "names": {"en": f"Test person {n}"}}


def polity_row(name: str, f: int, t: int, entity: str | None = None, member_of: tuple[str, ...] = (),
               components: tuple[str, ...] = (), relation: bool = False) -> era.Row:
    """A Cliopatria row; its geometry plays no part in the entity records."""
    return era.Row(id=f"geo:{name}-{f}", entity=entity or f"test:{name.lower()}", qid=None, name=name, f=f, t=t,
                   agg=int(name.startswith("(")), row_key=f"{name}|{f}|{t - 1}", area=1,
                   geometry=shapely.MultiPolygon([shapely.box(0, 0, 1, 1)]), member_of=member_of,
                   components=components, relation=relation)


def write_full_stage(folder: Path, events: list[dict], places: list[dict] = (), people: list[dict] = (),
                     relationships: list[dict] = ()) -> Path:
    return write_stage(folder, events, people, places, relationships)


def run_details(stage_dir: Path, out: Path, **kw) -> dict:
    rep = run_publish(stage_dir, out, **kw)
    guard.check_details(out)
    return rep


@pytest.fixture(scope="module")
def fixture_details(fixture_stage, tmp_path_factory) -> tuple[Path, dict]:
    """`(output folder, report)` of the publish step on the fixture stage with the fixture Cliopatria rows."""
    out = tmp_path_factory.mktemp("details")
    rows = era.read_rows(FIXTURES / CLIOPATRIA_FILE)
    italian = era.italian_labels(FIXTURES, read_fixtures_lock())
    return out, run_details(fixture_stage[0], out, rows=rows, italian=italian)


def test_all_256_shards_are_written_and_an_empty_one_holds_no_records(tmp_path):
    """Design 3.5: details/00.json to details/ff.json all exist; an empty shard has `records: []`."""
    out = tmp_path / "out"
    run_details(write_full_stage(tmp_path / "stage", [event(1, 1500, 1501)]), out)
    names = sorted(p.name for p in (out / "details").iterdir())
    assert names == [f"{i:02x}.json" for i in range(256)]
    docs = {n: json.loads((out / "details" / n).read_text(encoding="utf-8")) for n in names}
    assert all(d["kind"] == "DetailShard" and validate_document(d) == [] for d in docs.values())
    full = [n for n, d in docs.items() if d["records"]]
    assert full == [f"{shard_key('test:e1')}.json"]
    empty = docs["00.json" if full != ["00.json"] else "01.json"]
    assert (out / "details" / ("00.json" if full != ["00.json"] else "01.json")).read_text(encoding="utf-8") == \
        '{"kind":"DetailShard","records":[],"schemaVersion":1}\n' and empty["records"] == []
    (out / "details" / "7f.json").unlink()
    with pytest.raises(guard.GuardError, match="lacks 1 of the 256 shards"):
        guard.check_details(out)


def test_a_detail_holds_every_relationship_from_or_to_it_and_its_related_events_once_with_sorted_chunk_keys(tmp_path):
    """Design 3.5: the full record, every relationship from or to it with both ends published, and
    `relatedEvents` (relatedIds, eventIds, or the citing events) in ID order, each once, chunk keys sorted."""
    long_item = event(1, 1400, 1700, people=("test:p1",))  # long: in long-1000-1500 and long-1500-1800
    later = {**event(2, 1500, 1501, people=("test:p1",)), "relatedIds": ["test:e1", "test:e9"], "placeId": "test:pl1"}
    early = event(3, -4000, -3990, people=("test:p2",))  # before -3399: never published
    rels = [{"fromId": "test:e2", "toId": "test:e1", "type": "part-of"},
            {"fromId": "test:e2", "toId": "test:pl1", "type": "located-at"},
            {"fromId": "test:e1", "toId": "test:p1", "type": "participant"},
            {"fromId": "test:e3", "toId": "test:e1", "type": "successor-of"}]
    stage_dir = write_full_stage(tmp_path / "stage", [long_item, later, early], [place(1, ["test:e2"])],
                                 [person(1), person(2)], rels)
    out = tmp_path / "out"
    run_details(stage_dir, out)
    d = shard_records(out)
    held = chunks_holding(out)
    assert held["test:e1"] == ["long-1000-1500", "long-1500-1800"]
    e1, e2, p1, pl1 = d["test:e1"], d["test:e2"], d["test:p1"], d["test:pl1"]
    assert e1["kind"] == "event" and e1["record"] == long_item  # the full record, description included
    assert e1["relationships"] == [rels[2], rels[0]]  # from and to it, in from-to order; e3 is unpublished
    assert e2["relationships"] == [rels[0], rels[1]]
    assert e2["record"]["relatedIds"] == ["test:e1"]  # test:e9 is not published
    assert e2["relatedEvents"] == [{"id": "test:e1", "chunks": ["long-1000-1500", "long-1500-1800"]}]  # e9 unknown
    assert p1["kind"] == "person" and p1["relationships"] == [rels[2]]
    assert p1["relatedEvents"] == [{"id": "test:e1", "chunks": held["test:e1"]}, {"id": "test:e2", "chunks": held["test:e2"]}]
    assert pl1["kind"] == "place" and pl1["relatedEvents"] == [{"id": "test:e2", "chunks": held["test:e2"]}]
    assert pl1["relationships"] == [rels[1]]
    for detail in d.values():
        related = [r["id"] for r in detail["relatedEvents"]]
        assert len(related) == len(set(related))
        assert all(r["chunks"] == sorted(r["chunks"]) for r in detail["relatedEvents"])
    # The guard catches a repeated related event.
    path = out / shards.path_of(shard_key("test:p1"))
    doc = json.loads(path.read_text(encoding="utf-8"))
    for detail in doc["records"]:
        if detail["id"] == "test:p1":
            detail["relatedEvents"].append(detail["relatedEvents"][0])
    canonical.write(path, doc)
    with pytest.raises(guard.GuardError, match="repeat an ID"):
        guard.check_details(out)


def test_an_event_detail_lists_only_published_records_in_related_ids(tmp_path):
    """Lead's decision of 2026-12-11: an event's detail record keeps in `relatedIds` only published records, like
    `relatedEvents`; its chunk record is unchanged."""
    events = [event(1, 1500, 1501), {**event(2, 1500, 1501), "relatedIds": ["test:e1", "test:e3", "test:e9"]},
              event(3, -4000, -3990)]  # e3 starts before -3399 and e9 was never staged: neither is published
    out = tmp_path / "out"
    run_details(write_full_stage(tmp_path / "stage", events), out)
    d = shard_records(out)
    assert d["test:e2"]["record"] == {**events[1], "relatedIds": ["test:e1"]}
    assert d["test:e2"]["relatedEvents"] == [{"id": "test:e1", "chunks": chunks_holding(out)["test:e1"]}]
    assert d["test:e1"]["record"] == events[0]
    chunk = next(r for records in published(out).values() for r in records if r["id"] == "test:e2")
    assert chunk["relatedIds"] == ["test:e1", "test:e3", "test:e9"]


def test_santa_maria_delle_grazie_detail_lists_its_events_with_their_chunks(fixture_details):
    """The named check of the #53 plan: the place wd:Q244952 lists its inception event wd:Q244952#P571 and
    the Last Supper wd:Q128910, each with the keys of every chunk that holds it, and both events'
    `located-at` relationships."""
    out, _ = fixture_details
    d = shard_records(out)
    held = chunks_holding(out)
    church = d[SANTA_MARIA]
    assert church["kind"] == "place" and church["record"]["eventIds"] == [LAST_SUPPER, f"{SANTA_MARIA}#P571"]
    assert church["relatedEvents"] == [{"id": LAST_SUPPER, "chunks": held[LAST_SUPPER]},
                                       {"id": f"{SANTA_MARIA}#P571", "chunks": held[f"{SANTA_MARIA}#P571"]}]
    assert held[f"{SANTA_MARIA}#P571"] == ["long-1000-1500", "long-1500-1800"]  # 15th-century precision: long
    assert held[LAST_SUPPER] == ["1050-1500"]
    located = [r for r in church["relationships"] if r["toId"] == SANTA_MARIA]
    assert located == [{"fromId": LAST_SUPPER, "toId": SANTA_MARIA, "type": "located-at"},
                       {"fromId": f"{SANTA_MARIA}#P571", "toId": SANTA_MARIA, "type": "located-at"}]
    # No place-to-polity relationship: the place view (#58) computes it from the polity tiles.
    assert not [r for r in church["relationships"] if r["fromId"] == SANTA_MARIA]
    supper = d[LAST_SUPPER]
    assert supper["record"]["description"]["en"] == "mural painting by Leonardo da Vinci"  # chunks omit it
    assert "description" not in next(r for r in published(out)["1050-1500"] if r["id"] == LAST_SUPPER)
    assert {"fromId": LAST_SUPPER, "toId": "wd:Q762", "type": "created-by"} in supper["relationships"]
    assert {"id": LAST_SUPPER, "chunks": ["1050-1500"]} in d["wd:Q762"]["relatedEvents"]


def test_descriptions_are_cut_to_it_en_mul_before_any_event_is_dropped_and_never_truncated(tmp_path):
    """Decision 1: over the cap, detail descriptions keep only it, en and mul; whole texts, never cut short.
    Under the cap nothing is trimmed."""
    long_text = "x" * 4000
    events = [{**event(n, 1500, 1501), "description": {"en": f"English {n}", "it": f"Italiano {n}", "mul": f"Mul {n}",
                                                       "fr": long_text}} for n in range(1, 4)]
    events.append({**event(4, 1500, 1501), "description": {"de": long_text}})
    stage_dir = write_full_stage(tmp_path / "stage", events)
    loose = run_details(stage_dir, tmp_path / "loose")
    assert loose["descriptionsTrimmed"] is False and shard_records(tmp_path / "loose")["test:e1"]["record"] == events[0]
    cap = loose["eventsBytes"] - 4 * len(long_text) + 2_000  # fits only without the long fr and de texts
    tight = run_details(stage_dir, tmp_path / "tight", events_cap=cap)
    assert tight["descriptionsTrimmed"] is True and tight["k"] == 0 and tight["dropped"] == 0
    assert tight["eventsBytes"] <= cap < loose["eventsBytes"]
    d = shard_records(tmp_path / "tight")
    for n in range(1, 4):
        assert d[f"test:e{n}"]["record"]["description"] == {"en": f"English {n}", "it": f"Italiano {n}", "mul": f"Mul {n}"}
    assert "description" not in d["test:e4"]["record"]  # nothing of it, en or mul to keep
    assert all("description" not in r for records in published(tmp_path / "tight").values() for r in records)
    assert shards.trimmed({"description": {"en": long_text, "zh": "y"}}) == {"description": {"en": long_text}}


def test_the_published_set_holds_places_with_a_published_event_linked_people_and_every_entity(tmp_path):
    """Decision 5: places with at least one published event, people a published event lists, and every
    Cliopatria entity, with its names, interval, parents and members."""
    kept = {**event(1, 1450, 1451, people=("test:p1",)), "placeId": "test:pl1", "entityIds": ["test:alpha"]}
    early = {**event(2, -4000, -3990, people=("test:p2",)), "placeId": "test:pl2"}  # before -3399: dropped
    rows = [polity_row("Alpha", 1400, 1450, member_of=("(Gamma)",)),
            polity_row("Alpha Kingdom", 1450, 1600, entity="test:alpha", member_of=("Nowhere",)),
            polity_row("(Gamma)", 1420, 1480, entity="test:gamma", components=("Alpha", "Alpha Kingdom")),
            polity_row("Delta", 1700, 1800, member_of=("(Gamma)",))]  # no overlapping (Gamma) row
    stage_dir = write_full_stage(tmp_path / "stage", [kept, early],
                                 [place(1, ["test:e1"]), place(2, ["test:e2"]), place(3, [])],
                                 [person(1), person(2), person(3)])
    rep = run_details(stage_dir, tmp_path / "out", rows=rows)
    d = shard_records(tmp_path / "out")
    assert {i for i in d if i.startswith("test:pl")} == {"test:pl1"}
    assert {i for i in d if i.startswith("test:p") and not i.startswith("test:pl")} == {"test:p1"}
    assert {i for i in d if d[i]["kind"] == "entity"} == {"test:alpha", "test:gamma", "test:delta"}
    assert rep["published"] == {"events": 1, "places": 1, "people": 1, "entities": 3}
    alpha = d["test:alpha"]["record"]
    assert alpha == {"id": "test:alpha", "names": {"en": "Alpha Kingdom"}, "interval": {"start": 1400, "end": 1600},
                     "type": "polity", "parentIds": ["test:gamma"], "memberIds": [],
                     "sources": [{"sourceId": "src:cliopatria", "locator": "Alpha Kingdom"}]}
    assert d["test:alpha"]["relatedEvents"] == [{"id": "test:e1", "chunks": chunks_holding(tmp_path / "out")["test:e1"]}]
    assert d["test:gamma"]["record"]["memberIds"] == ["test:alpha"] and d["test:gamma"]["relatedEvents"] == []
    assert d["test:delta"]["record"]["parentIds"] == []
    assert rep["unresolvedEntityNames"] == 2  # "Nowhere", and "(Gamma)" for Delta's row


def test_entity_names_take_the_italian_wikidata_label_of_the_polity(fixture_details):
    """Design 3.10: `en` is Cliopatria's name, `it` the Wikidata Italian label of the polity's QID."""
    out, rep = fixture_details
    d = shard_records(out)
    hungary = d["wd:Q16056854"]["record"]  # the Kingdom of Hungary, the fixture case of 3.10
    assert hungary["names"]["en"] and set(hungary["names"]) <= {"en", "it"}
    entities_ = [x for x in d.values() if x["kind"] == "entity"]
    polities = {r.entity for r in era.read_rows(FIXTURES / CLIOPATRIA_FILE) if not r.relation}
    assert len(entities_) == rep["published"]["entities"] == len(polities)  # every entity with a POLITY row
    assert any("it" in x["record"]["names"] for x in entities_)
    assert all(x["record"]["sources"][0]["sourceId"] == "src:cliopatria" for x in entities_)


def test_the_b6_allowlist_covers_detail_shards_and_a_failure_keeps_the_previous_output(tmp_path, stub_tiles, monkeypatch):
    """B6 on the temporary output: a person record or `personIds` entry outside the stage's people, or a
    relationship to an unpublished record, in `details/` fails the build and keeps the previous output."""
    run = stage.run

    def without_people(raw, out, review_path=None):
        result = run(raw, out, review_path)
        canonical.write(out / "people.json", {"schemaVersion": 1, "kind": "HistoricalPerson", "records": []})
        return result

    calls = []

    def check_allowlist(folder, allowed, published=frozenset()):
        calls.append(sorted(p.name for p in folder.iterdir()))
        names = {name for name, _ in guard.envelopes(folder)}
        assert any(n.startswith("details/") for n in names)
        details_only = folder.with_name("details-only")
        shutil.rmtree(details_only, ignore_errors=True)
        shutil.copytree(folder / "details", details_only / "details")
        with pytest.raises(guard.GuardError, match=r"details/"):
            original(details_only, allowed, published)
        original(folder, allowed, published)

    original = guard.check_allowlist
    monkeypatch.setattr(stage, "run", without_people)
    monkeypatch.setattr(guard, "check_allowlist", check_allowlist)
    out = previous_output(tmp_path)
    with pytest.raises(guard.GuardError, match=r"people outside the allowed set") as e:
        build.build(read_fixtures_lock(), FIXTURES, out, tmp_path / "stage")
    assert calls and "wd:Q" not in str(e.value)
    assert_previous_output(tmp_path, out)
    # An entity is a published target: a relationship to one passes, to an unknown record fails.
    canonical.write(tmp_path / "x" / "details" / "00.json", {"schemaVersion": 1, "kind": "DetailShard", "records": [
        {"id": "test:alpha", "kind": "entity", "record": {"id": "test:alpha"}, "relationships": [
            {"fromId": "test:pl1", "toId": "test:alpha", "type": "located-at"}]},
        {"id": "test:pl1", "kind": "place", "record": {"id": "test:pl1"}, "relationships": [
            {"fromId": "test:pl1", "toId": "test:alpha", "type": "located-at"},
            {"fromId": "test:pl1", "toId": "test:gone", "type": "located-at"}]}]})
    with pytest.raises(guard.GuardError, match=r"details/00.json \(1\)"):
        guard.check_allowlist(tmp_path / "x", set())


def test_two_publish_runs_with_details_are_byte_identical_and_canonical(fixture_stage, tmp_path):
    """Determinism (design 3.5): two runs give the same bytes, and each assembled shard is the canonical text
    of its own content."""
    rows = era.read_rows(FIXTURES / CLIOPATRIA_FILE)
    italian = era.italian_labels(FIXTURES, read_fixtures_lock())
    a, b = tmp_path / "a", tmp_path / "b"
    run_details(fixture_stage[0], a, rows=rows, italian=italian)
    run_details(fixture_stage[0], b, rows=list(reversed(rows)), italian=dict(reversed(italian.items())))
    assert outputs(a) == outputs(b)
    for key in shards.SHARD_KEYS:
        data = (a / shards.path_of(key)).read_bytes()
        assert data == (canonical.dumps(json.loads(data)) + "\n").encode("utf-8")


# --- PR 2 review: relation rows, check_details failure paths ----------------------------------------


def test_the_polity_classifier_tells_relation_rows_from_parenthesised_polity_rows():
    """`era.is_relation` reads Cliopatria's `Type`; a parenthesised name does not make a relation. The fixture
    counts are exact. The snapshot is not in the repository, so its counts (12,869 POLITY, 377 RELATION,
    1,365 parenthesised POLITY on 2026-12-10) come from the build report line this test also checks."""
    rows = era.read_rows(FIXTURES / CLIOPATRIA_FILE)
    assert era.row_kinds(rows) == {"polity": 1752, "relation": 90, "polityParenthesised": 204}
    bohemia = next(r for r in rows if r.name == "(Kingdom of Bohemia)")
    assert bohemia.agg == 1 and bohemia.relation is False  # an aggregate POLITY row, not a relation
    jaffna = next(r for r in rows if r.name == "(Jaffna kingdom subject to Vijayanagara Empire)")
    assert jaffna.relation is True and jaffna.entity == "wd:Q1311219"  # it carries the Jaffna kingdom's QID
    assert era.is_relation({"Type": "RELATION"}) and not era.is_relation({"Type": "POLITY", "Name": "(X)"})
    line = era.report_lines({"rows": len(rows), "changeYears": 0, "kinds": era.row_kinds(rows), "eras": [],
                             "entities": 1, "entitiesWithItalian": 0, "rowsWithItalian": 0,
                             "colour": {"slots": 0, "edges": 0, "conflicts": 0}})[1]
    assert line == "  row types: 1752 POLITY (204 with a parenthesised name), 90 RELATION"


def test_relation_rows_add_nothing_to_an_entity_record_and_a_relation_only_entity_has_none(tmp_path):
    """Review F1: a RELATION row that carries a polity's QID gives that polity no name, year, parent or member;
    an entity with only RELATION rows gets no record, and its events drop it with its relationships."""
    rows = [polity_row("Jaffna", 1300, 1400, entity="test:jaffna"),
            polity_row("(Jaffna subject to Vijay)", 1400, 1600, entity="test:jaffna", relation=True,
                       components=("Jaffna", "Vijay"), member_of=("Vijay",)),
            polity_row("Vijay", 1300, 1600, entity="test:vijay"),
            polity_row("(Alliance)", 1450, 1460, entity="test:alliance", relation=True),
            polity_row("Tie A", 1300, 1350, entity="test:tie"), polity_row("(Tie)", 1350, 1400, entity="test:tie")]
    ents = publish.entities.records(rows, {})
    jaffna = next(r for r in ents.records if r["id"] == "test:jaffna")
    assert jaffna["names"] == {"en": "Jaffna"} and jaffna["interval"] == {"start": 1300, "end": 1400}
    assert jaffna["parentIds"] == [] and jaffna["memberIds"] == []
    assert next(r for r in ents.records if r["id"] == "test:tie")["names"] == {"en": "Tie A"}  # a tie: no parentheses
    assert {r["id"] for r in ents.records} == {"test:jaffna", "test:vijay", "test:tie"}
    assert (ents.relation_rows, ents.mixed, ents.relation_only) == (2, 1, frozenset({"test:alliance"}))
    cites = {**event(1, 1455, 1456), "entityIds": ["test:alliance", "test:vijay"]}
    rels = [{"fromId": "test:e1", "toId": "test:alliance", "type": "participant"},
            {"fromId": "test:e1", "toId": "test:vijay", "type": "participant"}]
    out = tmp_path / "out"
    rep = run_details(write_stage(tmp_path / "stage", [cites], relationships=rels), out, rows=rows)
    d = shard_records(out)
    assert d["test:e1"]["record"]["entityIds"] == ["test:vijay"] and d["test:e1"]["relationships"] == [rels[1]]
    assert next(r for records in published(out).values() for r in records)["entityIds"] == ["test:vijay"]
    assert "test:alliance" not in d
    assert (rep["relationRows"], rep["mixedEntities"], rep["relationOnlyEntities"], rep["relationOnlyEvents"]) == (2, 1, 1, 1)
    assert any("relation-only entity: 1 without a record, removed from 1 events" in line
               for line in publish.report.summary_lines(rep))


@pytest.fixture(scope="session")
def era_label_files(tmp_path_factory) -> list[Path]:
    """The polity label points of the fixture Cliopatria rows, one file per era, as the polity build makes them."""
    folder = tmp_path_factory.mktemp("labels")
    rows = era.read_rows(FIXTURES / CLIOPATRIA_FILE)
    for i, (a, b) in enumerate(era.eras()):
        # As `era.publish`: a RELATION row has no label point (#108).
        copies = [(r, f, t) for r in rows if not r.relation for j, f, t in era.cut(r.f, r.t) if j == i]
        feats = [era.label_feature(r, shapely.Point(0, 0), f, t, {}) for r, f, t in copies]
        canonical.write(folder / f"{a}_{b}.labels.json", {"type": "FeatureCollection", "features": feats})
    return sorted(folder.glob("*.labels.json"))


def test_every_published_entity_is_in_the_polity_labels_or_counted_as_relation_only(fixture_details, era_label_files):
    """Lead's requirement (b): each published entity ID appears in the polity label points. Since #108 only
    POLITY rows have label points, so the label points hold exactly the published entities, and the
    relation-only entities, counted in the report, appear in none."""
    out, rep = fixture_details
    entities_ = {i for i, d in shard_records(out).items() if d["kind"] == "entity"}
    labelled = set()
    for path in era_label_files:
        labelled |= {f["properties"]["e"] for f in json.loads(path.read_text(encoding="utf-8"))["features"]}
    assert entities_ == labelled
    relation_only = {r.entity for r in era.read_rows(FIXTURES / CLIOPATRIA_FILE)} - labelled
    assert len(relation_only) == rep["relationOnlyEntities"] == 7  # the fixtures' relation-only entities
    assert rep["mixedEntities"] == 10 and rep["relationRows"] == 90


@pytest.mark.parametrize("case, match", [
    ("misplaced", r"holds 1 details that belong in another shard"),
    ("invalid", r"is invalid: \d+ errors, the first schema"),
    ("extra", r"holds 1 other files"),
    ("unlisted-chunk", r"1 details cite a chunk that events/index.json does not list"),
])
def test_check_details_fails_on_each_tampered_shard_folder(fixture_details, tmp_path, case, match):
    """Review F2: every check_details failure path, on a tampered copy of a good output. Messages give counts
    and file names, never IDs."""
    copy = tmp_path / "copy"
    shutil.copytree(fixture_details[0], copy)
    full = next(k for k in shards.SHARD_KEYS
                if json.loads((copy / shards.path_of(k)).read_text(encoding="utf-8"))["records"])
    path = copy / shards.path_of(full)
    doc = json.loads(path.read_text(encoding="utf-8"))
    detail = doc["records"][0]
    if case == "misplaced":
        other = shards.path_of(next(k for k in shards.SHARD_KEYS if k != full))
        target = json.loads((copy / other).read_text(encoding="utf-8"))
        target["records"].append(detail)
        canonical.write(copy / other, target)
    elif case == "invalid":
        detail["kind"] = "nonsense"
        canonical.write(path, doc)
    elif case == "extra":
        (copy / "details" / "extra.json").write_text("{}", encoding="utf-8")
    else:
        detail["relatedEvents"] = [{"id": "test:e1", "chunks": ["no-such-chunk"]}]
        canonical.write(path, doc)
    with pytest.raises(guard.GuardError, match=match) as e:
        guard.check_details(copy)
    assert detail["id"] not in str(e.value)


# --- #125: a polity's events by space and time ------------------------------------------------------

MILAN = "wd:Q153529"  # the Duchy of Milan: on the full build no event lists it in entityIds
SQUARE = shapely.MultiPolygon([shapely.box(0, 0, 10, 10)])


def at(e: dict, lon: float, lat: float) -> dict:
    return {**e, "geometry": {"type": "Point", "coordinates": [lon, lat]}}


def square_row(name: str, f: int, t: int, geometry=SQUARE, **kw) -> era.Row:
    """A Cliopatria row of the 10° square at the origin, unless `geometry` says otherwise."""
    return dataclasses.replace(polity_row(name, f, t, **kw), geometry=geometry)


def test_an_event_matches_a_row_when_the_shape_covers_its_point_during_the_rows_years():
    """The #125 rule: a POLITY row's shape covers the point (the edge counts) and the event's interval meets the
    row's validity. The years are that intersection; an ongoing event ends with the row; touching or overlapping
    ranges of several rows merge, a gap stays. RELATION rows, Area events and points outside match nothing."""
    rows = [square_row("Sq", 1400, 1450, entity="test:sq"), square_row("Sq", 1450, 1480, entity="test:sq"),
            square_row("Sq", 1490, 1500, entity="test:sq"),
            square_row("(Alliance of Sq)", 1000, 2000, entity="test:other", relation=True)]
    events = [
        at(event(1, 1440, 1495), 5, 5),     # three rows: [1440, 1480) merged, then [1490, 1495)
        at(event(2, 1470, 1471), 10, 5),    # on the edge
        at(event(3, 1470, 1471), 20, 5),    # outside the shape
        at(event(4, 1300, 1400), 5, 5),     # ends where the first row starts: no common year
        at(event(5, 1495), 5, 5),           # ongoing: ends with the row
        {**event(6, 1470, 1471), "geometry": {"type": "Area", "areaId": "test:area"}},
        at(event(7, 1450.5, 1450.75), 0, 0),  # a corner, a fraction of a year
    ]
    assert spatial.matches(rows, events) == {"test:sq": {
        "test:e1": [(1440, 1480), (1490, 1495)],
        "test:e2": [(1470, 1471)],
        "test:e5": [(1495, 1500)],
        "test:e7": [(1450.5, 1450.75)],
    }}


def test_a_hole_in_a_shape_excludes_its_inside_but_not_its_edge():
    """Review L3: a point inside a hole of the shape is outside the polity; a point on the hole's edge is covered,
    because `covers` counts the boundary. A BCE event matches in astronomical years."""
    ring = shapely.MultiPolygon([shapely.Polygon(shapely.box(0, 0, 10, 10).exterior.coords, [shapely.box(4, 4, 6, 6).exterior.coords])])
    rows = [square_row("Ring", -500, -200, geometry=ring, entity="test:ring")]
    events = [at(event(1, -300, -299), 5, 5),    # inside the hole
              at(event(2, -300, -299), 4, 5),    # on the hole's edge
              at(event(3, -600, -450), 2, 2),    # BCE, before the row starts: [-500, -450)
              at(event(4, -100, -50), 2, 2)]     # after the row
    assert spatial.matches(rows, events) == {"test:ring": {"test:e2": [(-300, -299)], "test:e3": [(-500, -450)]}}


def test_spatial_matches_cover_a_polity_split_at_the_antimeridian():
    """Rows such as the Russian Empire's lie on both sides of ±180°: an Aleutian point matches the eastern part."""
    split = shapely.MultiPolygon([shapely.box(160, 50, 180, 70), shapely.box(-180, 50, -160, 70)])
    rows = [square_row("Empire", 1800, 1900, geometry=split, entity="test:empire")]
    events = [at(event(1, 1850, 1851), -175.5, 52.0), at(event(2, 1850, 1851), 170, 60), at(event(3, 1850, 1851), 0, 60)]
    assert spatial.matches(rows, events) == {"test:empire": {"test:e1": [(1850, 1851)], "test:e2": [(1850, 1851)]}}


def test_spatial_matches_do_not_depend_on_the_order_of_rows_or_events():
    rows = [square_row("A", 1400, 1500, entity="test:a"), square_row("B", 1450, 1550, entity="test:b"),
            square_row("A", 1600, 1700, entity="test:a")]
    events = [at(event(n, 1300 + 37 * n, 1310 + 41 * n), n % 11, n % 7) for n in range(1, 12)]
    first = spatial.matches(rows, events)
    again = spatial.matches(list(reversed(rows)), list(reversed(events)))
    assert canonical.dumps(first) == canonical.dumps(again) and first


def test_an_entity_detail_lists_its_spatial_events_after_its_linked_ones(tmp_path):
    """#125: `spatialEvents` holds the published events inside the polity's shape in its years, in ID order, with
    their chunks and `{start, end}` years, and never one `relatedEvents` already lists. An entity without a match
    has no field, and no other kind of detail has one."""
    rows = [square_row("Sq", 1400, 1500, entity="test:sq"), square_row("Far", 1400, 1500, entity="test:far")]
    rows[1] = dataclasses.replace(rows[1], geometry=shapely.MultiPolygon([shapely.box(50, 50, 51, 51)]))
    linked = {**at(event(1, 1450, 1451), 5, 5), "entityIds": ["test:sq"]}  # linked and inside: listed once
    events = [linked, at(event(3, 1420, 1600), 5, 5), at(event(2, 1490, 1491), 1, 1), at(event(4, 1450, 1451), 20, 20),
              at(event(5, -4000, -3990), 5, 5)]  # before -3399: never published
    out = tmp_path / "out"
    rep = run_details(write_full_stage(tmp_path / "stage", events), out, rows=rows)
    d = shard_records(out)
    held = chunks_holding(out)
    sq = d["test:sq"]
    assert sq["relatedEvents"] == [{"id": "test:e1", "chunks": held["test:e1"]}]
    assert sq["spatialEvents"] == [
        {"id": "test:e2", "chunks": held["test:e2"], "years": [{"start": 1490, "end": 1491}]},
        {"id": "test:e3", "chunks": held["test:e3"], "years": [{"start": 1420, "end": 1500}]},
    ]
    assert "spatialEvents" not in d["test:far"]
    assert all("spatialEvents" not in x for x in d.values() if x["kind"] != "entity")
    text = (out / shards.path_of(shard_key("test:sq"))).read_text(encoding="utf-8")
    assert '"relationships":[],"spatialEvents":[{"chunks":' in text  # canonical key order, after relationships
    assert rep["spatialSeconds"] >= 0 and "matched in" in "\n".join(publish.report.summary_lines(rep))
    assert rep["spatial"] == {"entities": 1, "entries": 2, "ranges": 2,
                              "bytes": len(f',"spatialEvents":{canonical.dumps(sq["spatialEvents"])}')}


def test_milan_at_1500_lists_the_last_supper_by_space_and_time(fixture_details):
    """The #125 check case on the fixture build: none of the 3 events that list the Duchy of Milan lies in its
    1497-1501 row, but The Last Supper, [1490, 1500) at Santa Maria delle Grazie, lies inside its shape then."""
    out, rep = fixture_details
    milan = shard_records(out)[MILAN]
    assert len(milan["relatedEvents"]) == 3 and LAST_SUPPER not in {r["id"] for r in milan["relatedEvents"]}
    supper = next(s for s in milan["spatialEvents"] if s["id"] == LAST_SUPPER)
    assert supper["chunks"] == chunks_holding(out)[LAST_SUPPER]
    assert any(y["start"] < 1502 and y["end"] > 1497 for y in supper["years"])
    assert rep["spatial"]["entities"] > 0 and rep["spatial"]["bytes"] > 0


def test_the_events_cap_counts_spatial_events(tmp_path):
    """#125 adds bytes to details/**, which the events cap counts: a cap that the spatial field alone breaks
    makes the publish step trim or drop until the output, field included, fits."""
    rows = [square_row("Sq", 1400, 1600, entity="test:sq")]
    events = [at(event(n, 1400 + n, 1401 + n, score=n / 100), 5, 5) for n in range(1, 60)]
    stage_dir = write_full_stage(tmp_path / "stage", events)
    without = run_details(stage_dir, tmp_path / "plain")
    full = run_details(stage_dir, tmp_path / "full", rows=rows)
    assert full["eventsBytes"] - without["eventsBytes"] >= full["spatial"]["bytes"] > 0
    cap = full["eventsBytes"] - 1
    capped = run_details(stage_dir, tmp_path / "capped", rows=rows, events_cap=cap)
    assert capped["eventsBytes"] <= cap and capped["k"] > 0
    budget.check(tmp_path / "capped", cap)


@pytest.mark.parametrize("case, match", [
    ("repeat", r"spatialEvents repeat an ID$"),
    ("order", r"spatialEvents are not in ID order"),
    ("linked", r"spatialEvents repeat an ID of relatedEvents"),
    ("chunk", r"spatialEvents cite a chunk that events/index.json does not list"),
    ("unknown", r"spatialEvents name an event no chunk holds"),
    ("empty", r"is invalid: \d+ errors, the first interval-order"),
    ("unmerged", r"spatialEvents hold years that are empty, unsorted or not merged"),
    ("outside", r"spatialEvents hold years outside their event's interval"),
    ("kind", r"is invalid: \d+ errors, the first schema"),
])
def test_check_details_fails_on_each_bad_spatial_events_field(tmp_path, case, match):
    """#125: every spatialEvents failure path of check_details, on a tampered copy of a good output. Messages
    give counts and file names, never IDs."""
    rows = [square_row("Sq", 1400, 1600, entity="test:sq")]
    events = [at(event(1, 1450, 1460), 5, 5), at(event(2, 1470, 1480), 5, 5), {**at(event(3, 1500, 1510), 5, 5), "entityIds": ["test:sq"]}]
    out = tmp_path / "out"
    run_details(write_full_stage(tmp_path / "stage", events), out, rows=rows)
    path = out / shards.path_of(shard_key("test:sq"))
    doc = json.loads(path.read_text(encoding="utf-8"))
    detail = next(x for x in doc["records"] if x["id"] == "test:sq")
    entries = detail["spatialEvents"]
    if case == "repeat":
        entries.append(entries[0])
    elif case == "order":
        entries.reverse()
    elif case == "linked":
        entries.append({**entries[0], "id": "test:e3"})
    elif case == "chunk":
        entries[0]["chunks"] = ["no-such-chunk"]
    elif case == "unknown":
        entries.append({**entries[1], "id": "test:e9"})
    elif case == "empty":
        entries[0]["years"] = [{"start": 1455, "end": 1455}]
    elif case == "unmerged":
        entries[0]["years"] = [{"start": 1450, "end": 1455}, {"start": 1455, "end": 1460}]
    elif case == "outside":
        entries[0]["years"] = [{"start": 1449, "end": 1460}]
    else:  # an event's detail with the field
        canonical.write(path, doc)
        path = out / shards.path_of(shard_key("test:e1"))
        doc = json.loads(path.read_text(encoding="utf-8"))
        next(x for x in doc["records"] if x["id"] == "test:e1")["spatialEvents"] = entries
    canonical.write(path, doc)
    with pytest.raises(guard.GuardError, match=match) as e:
        guard.check_details(out)
    assert "test:" not in str(e.value)


# --- The region density (#272) ----------------------------------------------------------------------------


def dense(region, start, precision=1, verification="reviewed", score=0.5):
    return {"id": f"test:{region}:{start}:{precision}:{verification}", "region": region, "precisionYears": precision,
            "verification": verification, "interval": {"start": start, "end": start}, "relevance": {"score": score}}


def test_the_region_list_matches_the_schema():
    ts = (Path(__file__).resolve().parents[2] / "packages" / "schema" / "src" / "schemas.ts").read_text(encoding="utf-8")
    listed = re.search(r"export const REGIONS = \[(.*?)\]", ts, re.S).group(1)
    assert tuple(re.findall(r"'([a-z-]+)'", listed)) == histogram.REGIONS


def test_the_certainty_rule_matches_the_schema_fixture():
    """`certaintyOf` in TypeScript and `is_certain` here read one table: packages/schema/fixtures/certainty.json."""
    table = json.loads((Path(__file__).resolve().parents[2] / "packages" / "schema" / "fixtures" / "certainty.json").read_text(encoding="utf-8"))
    for case in table["cases"]:
        got = "certain" if histogram.is_certain(case) else "estimate"
        assert got == case["certainty"], case


def test_region_density_counts_events_per_region_cell_and_certainty():
    events = [
        dense("europe", 1500), dense("europe", 1501, verification="unreviewed"), dense("europe", 1502, precision=10),
        dense("europe", 1700, verification="disputed"), dense("oceania", 1500, verification="cross-checked"),
    ]
    doc = histogram.region_density(events)
    assert doc["kind"] == "RegionDensity" and validate_document(doc) == []
    by = {r["region"]: r["buckets"] for r in doc["records"]}
    assert list(by) == list(histogram.REGIONS)
    assert by["europe"] == [[1500, 5, 1, 2], [1700, 5, 0, 1]]
    assert by["oceania"] == [[1500, 5, 1, 0]]
    assert by["east-asia"] == []


def test_region_density_of_no_events_has_ten_empty_regions():
    doc = histogram.region_density([])
    assert validate_document(doc) == [] and [r["buckets"] for r in doc["records"]] == [[]] * 10


def test_region_density_splits_the_histogram_cell_by_cell(fixture_out):
    out, _ = fixture_out
    density = json.loads((out / chunks.DENSITY_PATH).read_text(encoding="utf-8"))["records"]
    regions = json.loads((out / chunks.REGION_DENSITY_PATH).read_text(encoding="utf-8"))["records"]
    total = {b["start"]: sum(b["counts"]) for b in density if sum(b["counts"])}
    split: dict[int, int] = {}
    for r in regions:
        for start, _years, certain, estimate in r["buckets"]:
            split[start] = split.get(start, 0) + certain + estimate
    assert split == total


def test_the_region_density_stays_far_under_its_cap(fixture_out):
    """The owner capped it at 300 KB on the full build (#272); on the fixtures it is far below."""
    out, _ = fixture_out
    assert (out / chunks.REGION_DENSITY_PATH).stat().st_size < 30_000


def test_the_guard_catches_a_region_density_that_disagrees_with_the_histogram(fixture_out, tmp_path):
    out, _ = fixture_out
    for case, match in (("order", "ten regions in order"), ("cell", "not a cell of"), ("sum", "count other events"), ("empty", "empty cell")):
        copy = tmp_path / case
        shutil.copytree(out, copy)
        path = copy / chunks.REGION_DENSITY_PATH
        doc = json.loads(path.read_text(encoding="utf-8"))
        europe = doc["records"][0]["buckets"]
        if case == "order":
            doc["records"].reverse()
        elif case == "cell":
            europe[0][0] += 1
        elif case == "sum":
            europe[0][2] += 1
        else:
            europe[0][2] = europe[0][3] = 0
        canonical.write(path, doc)
        with pytest.raises(guard.GuardError, match=match):
            guard.check_events(copy)


def test_the_guard_enforces_the_size_cap_of_the_region_density(fixture_out, monkeypatch):
    out, _ = fixture_out
    guard.check_events(out)
    monkeypatch.setattr(guard, "REGION_DENSITY_MAX_BYTES", 1000)
    with pytest.raises(guard.GuardError, match="over its 1,000 B cap"):
        guard.check_events(out)


# --- The pins and links of the bands (#272, PR 3) ------------------------------------------------------------


def linked(region, start, related=(), score=0.5, name=None, precision=1, verification="reviewed", point=True):
    ident = name or f"wd:Q{abs(hash((region, start, score))) % 9000 + 1}"
    geometry = {"type": "Point", "coordinates": [10.5, 45.25]} if point else {"type": "AreaRef", "id": "wd:Q1"}
    return {"id": ident, "region": region, "precisionYears": precision, "verification": verification, "relatedIds": list(related),
            "interval": {"start": start, "end": start}, "relevance": {"score": score}, "geometry": geometry,
            "title": {"en": ident}}


def test_the_pin_and_link_limits_match_the_schema():
    ts = (Path(__file__).resolve().parents[2] / "packages" / "schema" / "src" / "schemas.ts").read_text(encoding="utf-8")
    assert int(re.search(r"REGION_PINS = (\d+)", ts).group(1)) == region_links.REGION_PINS
    assert int(re.search(r"REGION_LINK_YEARS = (\d+)", ts).group(1)) == region_links.REGION_LINK_YEARS


def test_pins_are_the_best_events_with_a_point_best_first_and_capped():
    events = [linked("europe", 1500 + i, score=i / 100, name=f"wd:Q{i + 1}") for i in range(40)]
    events.append(linked("europe", 1500, score=0.99, name="wd:Q900", point=False))
    pins = region_links.pins(events)
    assert len(pins) == region_links.REGION_PINS
    assert pins[0]["id"] == "wd:Q40" and pins[0]["t"] == 1539 and pins[0]["lon"] == 10.5 and pins[0]["lat"] == 45.25
    assert all(p["id"] != "wd:Q900" for p in pins)  # no point, no pin
    assert [p["id"] for p in pins[:3]] == ["wd:Q40", "wd:Q39", "wd:Q38"]


def test_a_link_joins_two_regions_once_with_the_later_start_and_both_events_certain():
    a = linked("europe", 1916.14, related=["wd:Q2", "wd:Q3"], name="wd:Q1")
    b = linked("oceania", 1918.86, related=["wd:Q1"], name="wd:Q2", verification="unreviewed")
    c = linked("east-asia", 1916.5, name="wd:Q3")
    doc = region_links.region_links([a, b, c])
    assert doc["kind"] == "RegionLinks" and validate_document(doc) == []
    by = {r["region"]: r for r in doc["records"]}
    assert list(by) == list(histogram.REGIONS)
    # Europe is index 0, east-asia 5, oceania 9: each pair sits with the lower index, once.
    assert by["europe"]["links"] == [[5, 1916.5, 1, 1], [9, 1918.86, 0, 1]]
    assert all(r["links"] == [] for r in doc["records"] if r["region"] != "europe")


def test_a_pin_says_how_sure_the_sources_are_of_its_date():
    sure = linked("europe", 1500, name="wd:Q1", score=0.9)
    coarse = linked("europe", 1301, name="wd:Q2", score=0.8, precision=100)
    unchecked = linked("europe", 1400, name="wd:Q3", score=0.7, verification="unreviewed")
    pins = {p["id"]: p for p in region_links.pins([sure, coarse, unchecked])}
    assert (pins["wd:Q1"]["precisionYears"], pins["wd:Q1"]["verified"], pins["wd:Q1"]["certain"]) == (1, 1, 1)
    assert (pins["wd:Q2"]["precisionYears"], pins["wd:Q2"]["verified"], pins["wd:Q2"]["certain"]) == (100, 1, 0)  # checked, but a century
    assert (pins["wd:Q3"]["precisionYears"], pins["wd:Q3"]["verified"], pins["wd:Q3"]["certain"]) == (1, 0, 0)


def test_links_that_are_alike_fold_into_one_row_with_a_count():
    a = linked("europe", 1900, related=["wd:Q3", "wd:Q4"], name="wd:Q1")
    b = linked("europe", 1900, related=["wd:Q3"], name="wd:Q2")
    c = linked("oceania", 1910, name="wd:Q3")
    d = linked("oceania", 1910, name="wd:Q4")
    doc = region_links.region_links([a, b, c, d])
    assert validate_document(doc) == []
    assert doc["records"][0]["links"] == [[9, 1910, 1, 3]]  # three pairs, one row


def test_a_link_needs_two_regions_published_events_and_starts_within_25_years():
    far = linked("europe", 1900, related=["wd:Q2", "wd:Q3", "wd:Q4"], name="wd:Q1")
    near_but_same_region = linked("europe", 1901, name="wd:Q2")
    too_far = linked("oceania", 1926, name="wd:Q3")
    edge = linked("oceania", 1925, name="wd:Q4")
    links = region_links.links([far, near_but_same_region, too_far, edge])
    assert links[0] == [[9, 1925, 1, 1]]  # 25 years apart still links; 26 does not; the unpublished and same-region ones never


def test_the_guard_recomputes_the_pins_and_links_from_the_chunks(fixture_out, tmp_path):
    out, _ = fixture_out
    guard.check_events(out)
    for case in ("pin", "link"):
        copy = tmp_path / case
        shutil.copytree(out, copy)
        path = copy / chunks.REGION_LINKS_PATH
        doc = json.loads(path.read_text(encoding="utf-8"))
        if case == "pin":
            europe = next(r for r in doc["records"] if r["region"] == "europe")
            europe["pins"].reverse()
        else:
            doc["records"][0]["links"].append([1, 1500.0, 1, 1])
        canonical.write(path, doc)
        with pytest.raises(guard.GuardError, match="is not what the"):
            guard.check_events(copy)
