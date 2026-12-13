"""The balance report on probe views (#153, design 3.7, AC-11).

The light tests feed `probes.evaluate` and `probes.measure` hand-made measurements and fake Node runs. The
build tests (`stub_tiles` or the shared fixture build) run the real Node step, or replace it with a breach.
"""

import json
import re
import subprocess
from pathlib import Path

import pytest

from pipeline import build
from pipeline.fetch.sources import ROOT
from pipeline.publish import probes

ID_TEXT = re.compile(r"wd:|noaa-eq:|cliopatria:|test:|Q[0-9]")


def assert_no_id(message: str) -> None:
    """The #118 rule, as in #173: a message names counts, never a record ID."""
    assert not ID_TEXT.search(message), message


def counts(**by_region: int) -> dict:
    return {"rows": sum(by_region.values()), "byRegion": dict(by_region), "domains": min(5, sum(by_region.values()))}


def measured_view(view: dict, **overrides) -> dict:
    """A clean measurement of `view`: every region with candidates shows up, nothing breaks a cap."""
    m = {
        "name": view["name"],
        "region": "europe" if view["zoom"] < probes.REGION_AREA_BELOW_ZOOM else None,
        "markers": {"count": 3, "byRegion": {"europe": 1, "east-asia": 1, "south-asia": 1},
                    "byDomain": {"politics": 1, "art": 1, "war": 1}},
        "here": counts(europe=10),
        "meanwhile": counts(**{"east-asia": 5, "south-asia": 5}),
        "italian": {"shown": 23, "withItalian": 20},
        "candidates": {"europe": {"count": 10, "best": 0.9, "inView": 10, "bestInView": 0.9},
                       "east-asia": {"count": 10, "best": 0.8, "inView": 10, "bestInView": 0.8},
                       "south-asia": {"count": 7, "best": 0.7, "inView": 7, "bestInView": 0.7}},
    }
    m.update(overrides)
    return m


def measurement(**by_name) -> dict:
    """A clean measurement of every probe view; `by_name` replaces the overrides of named views."""
    return {**probes.ENGINE_LIMITS, "events": 3052,
            "views": [measured_view(v, **by_name.get(v["name"], {})) for v in probes.views()]}


def only(section: dict, name: str) -> dict:
    return next(p for p in section["probes"] if p["name"] == name)


# --- the views -------------------------------------------------------------------------------------------


def test_the_views_are_41_world_years_in_two_projections_and_7_journey_views():
    views = probes.views()
    assert len(views) == 89
    names = [v["name"] for v in views]
    assert len(set(names)) == 89
    world = [v for v in views if v["name"].startswith("world-")]
    assert sorted({v["t"] for v in world}) == list(range(1000, 2001, 25))
    assert sum(v["cap"] is None for v in world) == sum(v["cap"] is not None for v in world) == 41
    assert [v["name"] for v in views if not v["name"].startswith("world-")] == [n for n, *_ in probes.JOURNEY]
    assert all(v["span"] == 200 for v in views)


def test_the_flat_world_view_is_the_desktop_query_of_the_balance_test():
    # app/test/balance-data.test.ts queries the 1440 x 900 desktop world view at zoom 2 (AC-27).
    text = (ROOT / "app" / "test" / "balance-data.test.ts").read_text(encoding="utf-8")
    bbox = [float(x) for x in re.search(r"bbox: \[([-0-9., ]+)\]", text).group(1).split(",")]
    assert probes.views()[0]["bbox"] == bbox
    centre = re.search(r"WORLD_CENTER: \[number, number\] = \[([-0-9.]+), ([-0-9.]+)\]",
                       (ROOT / "app" / "src" / "map" / "useMapInstance.ts").read_text(encoding="utf-8"))
    assert probes.WORLD_CENTRE == (float(centre.group(1)), float(centre.group(2)))


def test_the_journey_views_use_the_centres_and_zooms_of_the_journey():
    text = (ROOT / "app" / "e2e" / "journey.spec.ts").read_text(encoding="utf-8")

    def constant(name: str) -> tuple[tuple[float, float], float]:
        m = re.search(rf"const {name}: .*= \{{ center: \[([-0-9.]+), ([-0-9.]+)\], zoom: ([0-9.]+) \}};", text)
        return (float(m.group(1)), float(m.group(2))), float(m.group(3))
    journey = {name: (t, centre, zoom) for name, t, centre, zoom in probes.JOURNEY}
    assert journey["journey-2-europe"][1:] == constant("EUROPE")
    for name in ("journey-3-italy", "journey-6-italy-1450", "journey-6-italy-1525", "journey-6-italy-1550"):
        assert journey[name][1:] == constant("ITALY")
    assert "jump(page, [10, 48], 2.5)" in text and journey["journey-7-europe"][1:] == ((10.0, 48.0), 2.5)
    assert f"const CITY_ZOOM = {int(journey['journey-4-milan'][2])};" in text
    assert [journey[n][0] for n in journey] == [1500, 1500, 1500, 1450, 1525, 1550, 1500]


def test_the_engine_limits_here_are_the_engines():
    # The Node step also reports the engine's values and the step fails on a difference; this pins them at rest.
    text = (ROOT / "packages" / "engine" / "src" / "engine.ts").read_text(encoding="utf-8")
    assert f"export const LIST_ROWS = {probes.LIST_ROWS};" in text
    assert f"export const MAX_MARKERS = {probes.MAX_MARKERS};" in text
    assert f"export const REGION_AREA_BELOW_ZOOM = {probes.REGION_AREA_BELOW_ZOOM};" in text
    assert f"export const BALANCE_BELOW_ZOOM = {probes.BALANCE_BELOW_ZOOM};" in text
    assert f"export const REGION_SHARE_PERCENT = {probes.REGION_SHARE_PERCENT};" in text
    assert f"export const DOMAIN_SHARE_PERCENT = {probes.DOMAIN_SHARE_PERCENT};" in text
    script = (ROOT / "scripts" / "probe-views.ts").read_text(encoding="utf-8")
    for key in probes.ENGINE_LIMITS:
        assert f"{key}: " in script, key
    assert "export const LIST_REGION_CAP = Math.ceil(LIST_ROWS / 2);" in text
    assert probes.LIST_REGION_CAP == -(-probes.LIST_ROWS // 2)


# --- evaluate: pass, fail, warn ---------------------------------------------------------------------------


def test_a_clean_measurement_passes_with_no_warning():
    section = probes.evaluate(probes.views(), measurement())
    assert (section["views"], section["failed"], section["warnings"]) == (89, 0, 0)
    probes.check(section)
    first = only(section, "world-1000-flat")
    assert first["projection"] == "flat" and only(section, "world-1000-globe")["projection"] == "globe"
    assert first["candidates"]["europe"] == {"count": "10+", "best": 0.9, "inView": 10, "bestInView": 0.9}
    assert first["candidates"]["south-asia"] == {"count": 7, "best": 0.7, "inView": 7, "bestInView": 0.7}
    assert section["engineWarnings"] == []
    assert first["markers"]["balanceCapsMet"] is True
    assert only(section, "journey-3-italy")["markers"]["balanceCapsMet"] is None  # zoom 5.6: not a world view
    assert section["worldBalanceCapsMet"] == {"met": 82, "of": 82}
    assert_no_id(json.dumps(section))


def test_a_synthetic_breach_of_the_half_list_cap_fails_with_counts_only():
    breach = {"meanwhile": counts(europe=6, **{"east-asia": 4})}
    section = probes.evaluate(probes.views(), measurement(**{"world-1300-flat": breach}))
    assert section["failed"] == 1
    assert only(section, "world-1300-flat")["failures"] == ["probe world-1300-flat: meanwhile holds 6 rows of europe, cap 5"]
    with pytest.raises(probes.ProbeError, match="1 probe failure") as e:
        probes.check(section)
    assert "6 rows of europe" in str(e.value)
    assert_no_id(str(e.value))


def test_exactly_five_rows_of_one_region_is_not_a_breach():
    section = probes.evaluate(probes.views(), measurement(**{"world-1300-flat": {"meanwhile": counts(europe=5)}}))
    assert section["failed"] == 0


def test_a_strong_region_without_a_marker_warns_and_passes():
    markers = {"count": 2, "byRegion": {"europe": 2}, "byDomain": {"politics": 1, "art": 1}}
    section = probes.evaluate(probes.views(), measurement(**{"world-1500-globe": {"markers": markers}}))
    view = only(section, "world-1500-globe")
    # The median of 0.9, 0.8 and 0.7 is 0.8: europe (0.9) is strong, east-asia (0.8) is not, south-asia is weak.
    assert view["warnings"] == []
    markers = {"count": 2, "byRegion": {"south-asia": 2}, "byDomain": {"politics": 1, "art": 1}}
    section = probes.evaluate(probes.views(), measurement(**{"world-1500-globe": {"markers": markers}}))
    view = only(section, "world-1500-globe")
    assert view["warnings"] == ["probe world-1500-globe: no marker of europe (best in view 0.9000, median 0.8000)"]
    assert (section["failed"], section["warningsBySurface"]["markers"], section["skippedByRegion"]) == (0, 1, {"europe": 1})
    probes.check(section)
    assert_no_id(json.dumps(section))


def test_a_strong_region_with_no_candidate_in_view_does_not_warn_for_markers():
    # On the globe the far side holds no marker: a region whose candidates all lie there is not skipped.
    markers = {"count": 2, "byRegion": {"east-asia": 1, "south-asia": 1}, "byDomain": {"politics": 1, "art": 1}}
    candidates = {"europe": {"count": 10, "best": 0.9, "inView": 0, "bestInView": None},
                  "east-asia": {"count": 10, "best": 0.8, "inView": 10, "bestInView": 0.8},
                  "south-asia": {"count": 7, "best": 0.7, "inView": 7, "bestInView": 0.7}}
    section = probes.evaluate(probes.views(), measurement(**{"world-1500-globe": {"markers": markers, "candidates": candidates}}))
    assert section["warnings"] == 0
    candidates["europe"].update(inView=1, bestInView=0.9)
    section = probes.evaluate(probes.views(), measurement(**{"world-1500-globe": {"markers": markers, "candidates": candidates}}))
    assert only(section, "world-1500-globe")["warnings"] == [
        "probe world-1500-globe: no marker of europe (best in view 0.9000, median 0.8000)"]


def test_marker_strength_compares_the_best_in_view_scores_of_the_regions_in_view():
    # Europe's best is world-wide the highest, but its best in view (0.6) is below the in-view median (0.7):
    # not strong for the markers. East Asia (0.8 in view) is strong and has a marker.
    markers = {"count": 2, "byRegion": {"east-asia": 1, "south-asia": 1}, "byDomain": {"politics": 1, "art": 1}}
    candidates = {"europe": {"count": 10, "best": 0.9, "inView": 1, "bestInView": 0.6},
                  "east-asia": {"count": 10, "best": 0.8, "inView": 10, "bestInView": 0.8},
                  "south-asia": {"count": 7, "best": 0.7, "inView": 7, "bestInView": 0.7},
                  "oceania": {"count": 3, "best": 0.95, "inView": 0, "bestInView": None}}
    lists = {"meanwhile": counts(**{"east-asia": 5, "south-asia": 4, "oceania": 1})}
    section = probes.evaluate(probes.views(), measurement(**{"world-1500-globe": {"markers": markers, "candidates": candidates, **lists}}))
    assert only(section, "world-1500-globe")["warnings"] == []
    assert only(section, "world-1500-globe")["candidates"]["oceania"]["bestInView"] is None
    markers["byRegion"] = {"south-asia": 2}
    section = probes.evaluate(probes.views(), measurement(**{"world-1500-globe": {"markers": markers, "candidates": candidates, **lists}}))
    assert only(section, "world-1500-globe")["warnings"] == [
        "probe world-1500-globe: no marker of east-asia (best in view 0.8000, median 0.7000)"]


@pytest.mark.parametrize("key", [k for k in probes.ENGINE_LIMITS if k != "listRegionCap"])
def test_a_drift_in_any_other_engine_limit_is_a_warning_not_a_failure(monkeypatch, tmp_path, key):
    drifted = {**measurement(), key: 99}
    fake_node(monkeypatch, stdout=json.dumps(drifted))
    measured = probes.measure(tmp_path, probes.views())
    section = probes.evaluate(probes.views(), measured)
    assert section["engineWarnings"] == [f"engine {key} is 99, this report assumes {probes.ENGINE_LIMITS[key]}"]
    assert (section["failed"], section["warnings"], section["warningsBySurface"]["engine"]) == (0, 1, 1)
    probes.check(section)
    assert "engine 1)" in probes.report_lines(section)[0]


def test_a_marker_skip_outside_world_views_is_not_checked():
    markers = {"count": 1, "byRegion": {"south-asia": 1}, "byDomain": {"art": 1}}
    section = probes.evaluate(probes.views(), measurement(**{"journey-3-italy": {"markers": markers}}))
    assert section["warnings"] == 0


def test_a_strong_region_in_neither_list_warns():
    lists = {"here": counts(**{"south-asia": 3}), "meanwhile": counts(**{"east-asia": 2})}
    section = probes.evaluate(probes.views(), measurement(**{"journey-3-italy": lists}))
    assert only(section, "journey-3-italy")["warnings"] == [
        "probe journey-3-italy: no row of europe (best 0.9000, median 0.8000)"]
    assert section["warningsBySurface"]["lists"] == 1


def test_a_best_score_equal_to_the_median_is_not_strong():
    candidates = {"europe": {"count": 1, "best": 0.5, "inView": 1, "bestInView": 0.5},
                  "east-asia": {"count": 1, "best": 0.5, "inView": 1, "bestInView": 0.5}}
    assert probes.strong_regions(candidates) == ([], 0.5)
    markers = {"count": 0, "byRegion": {}, "byDomain": {}}
    section = probes.evaluate(probes.views(), measurement(**{"world-1000-flat": {
        "candidates": candidates, "markers": markers, "here": counts(), "meanwhile": counts()}}))
    assert only(section, "world-1000-flat")["warnings"] == [
        "probe world-1000-flat: meanwhile is empty while 1 other regions have candidates"]


def test_one_region_with_candidates_never_warns():
    one = {"candidates": {"oceania": {"count": 2, "best": 0.3, "inView": 2, "bestInView": 0.3}}, "markers": {"count": 0, "byRegion": {}, "byDomain": {}},
           "here": counts(), "meanwhile": counts(), "region": "oceania"}
    section = probes.evaluate(probes.views(), measurement(**{"world-1000-flat": one}))
    assert section["warnings"] == 0


def test_lists_and_markers_over_their_limits_warn_and_do_not_fail():
    over = {"markers": {"count": 15, "byRegion": {"europe": 5, "east-asia": 5, "south-asia": 5},
                        "byDomain": {"politics": 5, "art": 5, "war": 5}},
            "here": counts(europe=11)}
    section = probes.evaluate(probes.views(), measurement(**{"world-1900-flat": over}))
    assert only(section, "world-1900-flat")["warnings"] == [
        "probe world-1900-flat: here holds 11, over 10", "probe world-1900-flat: markers holds 15, over 14"]
    assert section["failed"] == 0


def test_the_summary_lines_carry_counts():
    markers = {"count": 2, "byRegion": {"south-asia": 2}, "byDomain": {"politics": 1, "art": 1}}
    section = probes.evaluate(probes.views(), measurement(**{"world-1500-flat": {"markers": markers}}))
    lines = probes.report_lines(section)
    assert lines[0].startswith("probes: 89 views over 3,052 events, 0 failed, 1 warnings (markers 1, lists 0, limits 0, engine 0)")
    assert lines[1] == "  strong regions skipped: europe 1"


# --- measure: the Node step and its failures --------------------------------------------------------------


def fake_node(monkeypatch, returncode=0, stdout="", stderr="", version="v25.8.1"):
    """Fakes Node. `version` is the `node --version` output, or a callable that answers that call itself."""
    monkeypatch.setenv(probes.NODE_ENV, "node-under-test")

    def run(command, **kwargs):
        if command == ["node-under-test", "--version"]:
            if callable(version):
                return version(command, **kwargs)
            return subprocess.CompletedProcess(command, 0, f"{version}\n", "")
        assert command[0] == "node-under-test" and command[1:] == ["--import", probes.HOOKS, probes.SCRIPT]
        assert json.loads(kwargs["input"])["views"] == probes.views()
        return subprocess.CompletedProcess(command, returncode, stdout, stderr)
    monkeypatch.setattr(probes.subprocess, "run", run)


def test_measure_returns_a_well_formed_node_output(monkeypatch, tmp_path):
    fake_node(monkeypatch, stdout=json.dumps(measurement()))
    assert probes.measure(tmp_path, probes.views()) == measurement()


def bad_view(**fields) -> str:
    out = measurement()
    out["views"][3] = {**out["views"][3], **fields}
    return json.dumps(out)


@pytest.mark.parametrize("returncode,stdout,stderr,match", [
    (1, "", "probe-views: ChunkFormatError: events/1500.json: wd:Q244952 has no title\n", "Node exited 1"),
    # Node may end with its version line: the cause is the probe-views line, or the first line naming an error.
    (1, "", "probe-views: ChunkFormatError: events/1500.json: wd:Q244952 has no title\nNode.js v22.0.0\n",
     r"Node exited 1: probe-views: ChunkFormatError: events/1500\.json: <id> has no title$"),
    (1, "", "node:internal/modules/run_main:123\n    throw err;\nError [ERR_MODULE_NOT_FOUND]: no module geo:0123456789abcdef\n"
            "    at x (file.js:1:1)\nNode.js v22.0.0\n",
     r"Node exited 1: Error \[ERR_MODULE_NOT_FOUND\]: no module <id>$"),
    (1, "", "", "Node exited 1: no message"),
    # A source excerpt mentions Error but is not the error line: the first line that starts with an error name is.
    (1, "", "file:///C:/repo/scripts/probe-views.ts:120\n  throw new Error(`bad ${x}`);\n  ^\n\n"
            "SyntaxError: Unexpected token in noaa-eq:12\n    at run (file:///C:/repo/scripts/probe-views.ts:120:5)\n"
            "Node.js v25.8.1\n",
     r"Node exited 1: SyntaxError: Unexpected token in <id>$"),
    (0, "not json", "", "not JSON"),
    (0, json.dumps({"views": "no"}), "", "not a probe report"),
    (0, json.dumps({**measurement(), "views": measurement()["views"][:-1]}), "", "88 results for 89 views"),
    (0, json.dumps({**measurement(), "listRegionCap": 6}), "", "listRegionCap is 6"),
    (0, json.dumps({**measurement(), "listRegionCap": "wd:Q1"}), "", "listRegionCap is '<id>',"),
    (0, json.dumps({**measurement(), "views": [{**v, "candidates": None} for v in measurement()["views"]]}), "",
     "has no valid candidates"),
    (0, bad_view(region=3), "", "world-1025-globe has no valid region"),
    (0, bad_view(meanwhile={"rows": "6", "byRegion": {}, "domains": 0}), "", "has no valid meanwhile"),
    (0, bad_view(here={"rows": 1, "byRegion": {"europe": -1}, "domains": 1}), "", "has no valid here"),
    (0, bad_view(markers={"count": 1, "byRegion": [], "byDomain": {}}), "", "has no valid markers"),
    (0, bad_view(candidates={"europe": {"count": 1, "best": "high", "inView": 1}}), "", "has no valid candidates"),
    (0, bad_view(candidates={"europe": {"count": 1, "best": 0.5}}), "", "has no valid candidates"),
    (0, bad_view(candidates={"europe": {"count": 1, "best": 0.5, "inView": 0, "bestInView": 0.5}}), "",
     "has no valid candidates"),
    (0, bad_view(candidates={"europe": {"count": 1, "best": 0.5, "inView": 1, "bestInView": None}}), "",
     "has no valid candidates"),
])
def test_a_step_that_cannot_run_or_answers_wrongly_raises(monkeypatch, tmp_path, returncode, stdout, stderr, match):
    fake_node(monkeypatch, returncode, stdout, stderr)
    with pytest.raises(probes.ProbeError, match=match) as e:
        probes.measure(tmp_path, probes.views())
    assert_no_id(str(e.value))


@pytest.mark.parametrize("version", ["v22.0.0", "v26.0.0", "v8", "", "Node.js wd:Q1"])
def test_a_node_outside_the_engines_range_raises(monkeypatch, tmp_path, version):
    fake_node(monkeypatch, stdout=json.dumps(measurement()), version=version)
    with pytest.raises(probes.ProbeError, match=r"Node 24 or 25 required \(engines >=24 <26\), found") as e:
        probes.measure(tmp_path, probes.views())
    assert_no_id(str(e.value))


def test_node_version_timing_out_raises(monkeypatch, tmp_path):
    def hang(command, **kwargs):
        raise subprocess.TimeoutExpired(command, kwargs["timeout"])
    fake_node(monkeypatch, version=hang)
    with pytest.raises(probes.ProbeError, match=r"`node --version` did not answer in 60 s"):
        probes.measure(tmp_path, probes.views())


def test_node_version_failing_to_start_raises(monkeypatch, tmp_path):
    def denied(command, **kwargs):
        raise OSError("[WinError 5] Access is denied")
    fake_node(monkeypatch, version=denied)
    with pytest.raises(probes.ProbeError, match="Node not found at the configured path"):
        probes.measure(tmp_path, probes.views())


def test_node_version_exiting_non_zero_raises(monkeypatch, tmp_path):
    fake_node(monkeypatch, version=lambda command, **kwargs: subprocess.CompletedProcess(command, 3, "v25.8.1\n", "bad"))
    with pytest.raises(probes.ProbeError, match=r"Node 24 or 25 required \(engines >=24 <26\), found v25\.8\.1"):
        probes.measure(tmp_path, probes.views())


@pytest.mark.parametrize("version", ["v24.0.0", "v25.8.1"])
def test_node_24_and_25_are_accepted(monkeypatch, tmp_path, version):
    fake_node(monkeypatch, stdout=json.dumps(measurement()), version=version)
    assert probes.measure(tmp_path, probes.views())["events"] == 3052


def test_a_shape_check_miss_in_evaluate_is_a_probe_error_not_a_traceback(monkeypatch, tmp_path):
    monkeypatch.setattr(probes, "measure", lambda data_dir, views: {**measurement(), "views": [{}] * 89})
    with pytest.raises(probes.ProbeError, match="does not have the expected shape"):
        probes.run(tmp_path)


def test_node_missing_raises_a_clear_error(monkeypatch, tmp_path):
    monkeypatch.delenv(probes.NODE_ENV, raising=False)
    monkeypatch.delenv("npm_node_execpath", raising=False)
    monkeypatch.setattr(probes.shutil, "which", lambda name: None)
    with pytest.raises(probes.ProbeError, match="Node not found; the data build needs Node on PATH"):
        probes.measure(tmp_path, probes.views())
    monkeypatch.setenv(probes.NODE_ENV, str(tmp_path / "no-node.exe"))
    with pytest.raises(probes.ProbeError, match="Node not found at the configured path"):
        probes.measure(tmp_path, probes.views())


def test_the_real_node_step_on_a_folder_without_events_fails_with_its_cause(tmp_path):
    # The real Node and script: the folder has no events/index.json.
    with pytest.raises(probes.ProbeError, match=r"Node exited 1: probe-views: Error: ENOENT") as e:
        probes.measure(tmp_path, probes.views())
    assert_no_id(str(e.value))


@pytest.mark.parametrize("text,redacted", [
    ("wd:Q1#P571 and noaa-eq:12, cliopatria:x; test:1, Q42", "<id> and <id>, <id>; <id>, <id>"),
    ("geo:0123456789abcdef at geo:fedcba9876543210,", "<id> at <id>,"),
    ("probe-views: Error: ENOENT, open C:\\data\\events\\index.json", "probe-views: Error: ENOENT, open C:\\data\\events\\index.json"),
    ("probe step: Node exited 1: no message", "probe step: Node exited 1: no message"),
    # `file:` URLs and source file positions only look like IDs, and stay; an ID beside them goes.
    ("at run (file:///C:/repo/scripts/probe-views.ts:120:5) wd:Q1",
     "at run (file:///C:/repo/scripts/probe-views.ts:120:5) <id>"),
    ("engine.ts:12:5, chunks.ts:40, regions.json:3, build.py:12, hooks.mjs:1:2 and Q42",
     "engine.ts:12:5, chunks.ts:40, regions.json:3, build.py:12, hooks.mjs:1:2 and <id>"),
    # An http(s) URL can only come from the data: its QID goes.
    ("see https://www.wikidata.org/wiki/Q5 now", "see https://www.wikidata.org/wiki/<id> now"),
    # Not a source extension: the ID after the dot goes.
    ("x.test:1 and x.geo:0123456789", "x.<id> and x.<id>"),
])
def test_redaction_replaces_every_id_shaped_token(text, redacted):
    assert probes.redact(text) == redacted
    assert_no_id(probes.redact(text))


def test_the_node_redaction_is_the_same_pattern():
    script = (ROOT / "scripts" / "probe-views.ts").read_text(encoding="utf-8")
    assert f"const ID_TEXT = /{probes.ID_TEXT.pattern}/g;" in script


# --- the build ------------------------------------------------------------------------------------------


def previous_output(tmp_path: Path) -> Path:
    out = tmp_path / "data"
    (out / "basemap").mkdir(parents=True)
    (out / "basemap" / "land.geojson").write_text("previous", encoding="utf-8")
    return out


def run_main(out: Path, stage: Path) -> int:
    return build.main(["--fixtures", "--out", str(out), "--stage", str(stage / "wikidata")])


def test_a_breach_fails_the_build_keeps_the_old_output_and_writes_the_report(tmp_path, stub_tiles, monkeypatch, capsys):
    breach = {"meanwhile": counts(europe=6, **{"east-asia": 4})}
    monkeypatch.setattr(probes, "measure", lambda data_dir, views: measurement(**{"world-1300-globe": breach}))
    out, stage = previous_output(tmp_path), tmp_path / "stage"
    assert run_main(out, stage) == 1
    err = capsys.readouterr().err
    assert "data:fixtures FAILED: 1 probe failure(s): probe world-1300-globe: meanwhile holds 6 rows of europe, cap 5" in err
    assert_no_id(err.split("FAILED:", 1)[1])
    assert (out / "basemap" / "land.geojson").read_text(encoding="utf-8") == "previous"
    assert sorted(p.name for p in out.iterdir()) == ["basemap"]
    assert not (tmp_path / ".data.build").exists()
    report = json.loads((stage / build.PUBLISH_REPORT_FILE).read_text(encoding="utf-8"))
    assert report["probes"]["failed"] == 1 and "probeSeconds" not in report


def test_a_missing_node_fails_the_build_and_keeps_the_old_output(tmp_path, stub_tiles, monkeypatch, capsys):
    monkeypatch.setenv(probes.NODE_ENV, str(tmp_path / "no-node.exe"))
    out, stage = previous_output(tmp_path), tmp_path / "stage"
    (stage).mkdir()
    (stage / build.PUBLISH_REPORT_FILE).write_text('{"probes": {"views": 89}}', encoding="utf-8")  # an earlier build's
    assert run_main(out, stage) == 1
    assert "data:fixtures FAILED: probe step: Node not found" in capsys.readouterr().err
    assert (out / "basemap" / "land.geojson").read_text(encoding="utf-8") == "previous"
    assert sorted(p.name for p in out.iterdir()) == ["basemap"]
    assert not (tmp_path / ".data.build").exists()
    report = json.loads((stage / build.PUBLISH_REPORT_FILE).read_text(encoding="utf-8"))
    assert report["probes"] == {"error": f"probe step: {probes.NOT_FOUND}"}
    assert report["kept"] > 0  # the rest of this build's report, not the stale one


def test_the_fixture_build_reports_every_probe_view_with_no_failure(fixture_publish_report):
    section = fixture_publish_report["probes"]
    assert section["views"] == 89 and len(section["probes"]) == 89
    assert section["failed"] == 0
    assert section["events"] > 0
    assert "probeSeconds" not in fixture_publish_report
    # The real engine fills the lists of the journey's step 7 view, and caps "meanwhile" at 5 per region.
    step7 = only(section, "journey-7-europe")
    assert step7["region"] == "europe" and step7["here"]["rows"] > 0 and step7["meanwhile"]["rows"] > 0
    assert all(p["meanwhile"]["largestRegion"] <= probes.LIST_REGION_CAP for p in section["probes"])
    assert_no_id(json.dumps(section))
