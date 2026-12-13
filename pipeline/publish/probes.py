"""The balance report on probe views (#153, design 3.7, AC-11).

Every data build runs the real engine (`packages/engine`, TypeScript) on a fixed list of probe views and
records what each view displays. Node runs `scripts/probe-views.ts`, which measures; this module owns the
list of views and decides what passes, what warns and what fails. The result is the `probes` section of
`data/stage/publish-report.json`. Nothing goes under `public/data`.

A probe view is a literal engine query, not a camera: `t`, `span`, `bbox`, `zoom`, the globe `cap` or
none, and the map centre, at which the Node step looks the region up in the build's `regions.json`
below zoom 3, as the app does. The views:

- world: every 25th year from 1000 to 2000, span 200, the 1440 x 900 desktop world view at zoom 2 (map area
  1440 x 762),
  flat and on the globe (the same bbox and the hemisphere facing the camera);
- journey: the views of `app/e2e/journey.spec.ts` steps 2, 3, 4, 6 and 7 on the same desktop, flat.

Thresholds:

- **fail**: a probe's "meanwhile" list holds more than `LIST_REGION_CAP` rows of one region. That would
  be an engine bug. The step itself also fails when Node is missing, not 24 or 25, or fails, when its
  output is not what was asked for, or when the engine's region cap is not the one here.
- **warn**: a strong region is skipped. A region is strong in a probe when its best candidate scores
  strictly above the median of the best scores of the regions that have candidates; it is skipped from
  the markers or from both lists together. For the markers (world probes) only the regions with one of
  their top 10 candidates inside the view count, and strength compares their best in-view scores; for
  the lists, strength compares the world-wide best scores. Only the top 10 per region are seen. A
  drift in an engine limit other than the region cap is also a warning. Also: an empty "meanwhile" in a region-mode
  view while other regions have candidates, a list over `LIST_ROWS` rows, more than `MAX_MARKERS` markers.

Every message carries view names, region slugs, counts and scores, never a record ID (#118).
"""

import json
import math
import os
import re
import shutil
import statistics
import subprocess
from pathlib import Path

from pipeline.fetch.sources import ROOT

# The engine's limits (packages/engine/src/engine.ts). The Node step reports the engine's own values and
# the step fails when they differ, so the two cannot drift apart.
LIST_REGION_CAP = 5
LIST_ROWS = 10
MAX_MARKERS = 14
REGION_AREA_BELOW_ZOOM = 3
BALANCE_BELOW_ZOOM = 3
REGION_SHARE_PERCENT = 40
DOMAIN_SHARE_PERCENT = 30
# Only LIST_REGION_CAP decides a failure (D6), so only its drift fails the step; any other drift is a warning.
ENGINE_LIMITS = {"listRegionCap": LIST_REGION_CAP, "listRows": LIST_ROWS, "maxMarkers": MAX_MARKERS,
                 "regionAreaBelowZoom": REGION_AREA_BELOW_ZOOM, "balanceBelowZoom": BALANCE_BELOW_ZOOM,
                 "regionSharePercent": REGION_SHARE_PERCENT, "domainSharePercent": DOMAIN_SHARE_PERCENT}

NODE_ENV = "DIORAMA_NODE"
NODE_MAJORS = (24, 25)  # package.json engines: >=24 <26
HOOKS = "./scripts/ts-hooks.mjs"
SCRIPT = "scripts/probe-views.ts"
TIMEOUT_SECONDS = 900

SPAN = 200
WORLD_YEARS = tuple(range(1000, 2001, 25))
# The map area of a 1440 x 900 desktop: the timeline below it takes 138 px. At zoom 2 around WORLD_CENTRE this
# gives the bbox `app/test/balance-data.test.ts` queries (DESKTOP_WORLD).
VIEWPORT = (1440, 762)
TILE = 512
WORLD_CENTRE = (20.0, 30.0)  # `WORLD_CENTER`, app/src/map/useMapInstance.ts
WORLD_ZOOM = 2.0
HEMISPHERE = 90.0

# (name, year, centre, zoom), from app/e2e/journey.spec.ts. Step 1 is the 1500 world probe; step 5 is a selection.
JOURNEY = (
    ("journey-2-europe", 1500, (14.0, 48.0), 3.2),
    ("journey-3-italy", 1500, (10.25, 45.25), 5.6),
    ("journey-4-milan", 1500, (9.1711, 45.4658), 13.0),  # centred on Santa Maria delle Grazie at CITY_ZOOM
    ("journey-6-italy-1450", 1450, (10.25, 45.25), 5.6),
    ("journey-6-italy-1525", 1525, (10.25, 45.25), 5.6),
    ("journey-6-italy-1550", 1550, (10.25, 45.25), 5.6),
    ("journey-7-europe", 1500, (10.0, 48.0), 2.5),
)


class ProbeError(Exception):
    pass


# Text shaped like a record ID: any `prefix:value` token, with the value characters `ID_PATTERN` in `packages/schema`
# allows (and `#` for a `#P` suffix), and a bare
# QID. The first group keeps what only looks like one: `file:` URLs and source file positions such as
# `engine.ts:12:5`. An `http(s)` URL can only come from the data, so it is redacted like the rest. Node replaces IDs in its error line already; this is the second guard (#118).
ID_TEXT = re.compile(r"(file:[^\s,;]+|\.(?:[cm]?[jt]sx?|json|py):\d+(?::\d+)?)|\b[a-z][a-z0-9-]*:[A-Za-z0-9._~#%-]+|\bQ[1-9]\d*")


def redact(text: str) -> str:
    return ID_TEXT.sub(lambda m: m.group(1) or "<id>", text)


def mercator_bbox(centre: tuple[float, float], zoom: float, size: tuple[int, int] = VIEWPORT) -> list[float]:
    """The flat map's bounds around `centre` for a `size` px viewport at `zoom`, rounded to 4 decimals."""
    world = TILE * 2 ** zoom
    lon, lat = centre
    half_lon = size[0] / world * 180
    y = (1 - math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)) / math.pi) / 2 * world

    def lat_at(py: float) -> float:
        return math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * py / world))))
    return [round(lon - half_lon, 4), round(lat_at(y + size[1] / 2), 4), round(lon + half_lon, 4),
            round(lat_at(y - size[1] / 2), 4)]


def views() -> list[dict]:
    """The probe views, in report order."""
    world_bbox = mercator_bbox(WORLD_CENTRE, WORLD_ZOOM)
    out = []
    for year in WORLD_YEARS:
        base = {"t": year, "span": SPAN, "bbox": world_bbox, "zoom": WORLD_ZOOM, "centre": list(WORLD_CENTRE)}
        out.append({"name": f"world-{year}-flat", **base, "cap": None})
        out.append({"name": f"world-{year}-globe", **base,
                    "cap": {"lon": WORLD_CENTRE[0], "lat": WORLD_CENTRE[1], "radius": HEMISPHERE}})
    for name, year, centre, zoom in JOURNEY:
        out.append({"name": name, "t": year, "span": SPAN, "bbox": mercator_bbox(centre, zoom), "zoom": zoom,
                    "centre": list(centre), "cap": None})
    return out


NOT_FOUND = f"Node not found at the configured path; the data build needs Node on PATH, or {NODE_ENV} set to it"


def node_command() -> list[str]:
    """The Node command, after checking that its version is one `package.json` allows."""
    node = os.environ.get(NODE_ENV) or os.environ.get("npm_node_execpath") or shutil.which("node")
    if not node:
        raise ProbeError(f"probe step: Node not found; the data build needs Node on PATH, or {NODE_ENV} set "
                         f"(TESTING.md, \"Python\")")
    try:
        version = subprocess.run([node, "--version"], capture_output=True, text=True, encoding="utf-8", timeout=60)
    except (FileNotFoundError, PermissionError, OSError):
        raise ProbeError(f"probe step: {NOT_FOUND}") from None
    except subprocess.TimeoutExpired:
        raise ProbeError("probe step: `node --version` did not answer in 60 s") from None
    found = (version.stdout or "").strip()
    major = re.fullmatch(r"v(\d+)\.\d+\.\d+", found)
    if version.returncode != 0 or not major or int(major.group(1)) not in NODE_MAJORS:
        raise ProbeError(f"probe step: Node 24 or 25 required (engines >=24 <26), found {redact(found)[:40] or 'no version'}")
    return [node, "--import", HOOKS, SCRIPT]


ERROR_LINE = re.compile(r"^\s*\w*Error\b")  # `SyntaxError: ...`, `Error [ERR_...]: ...`


def error_line(stderr: str) -> str:
    """The cause in Node's stderr: the last `probe-views:` line, else the first line naming an error. Node may
    end its output with a line such as `Node.js v25.8.1`, which says nothing about the cause."""
    lines = [line.strip() for line in (stderr or "").splitlines() if line.strip()]
    ours = [line for line in lines if line.startswith("probe-views:")]
    cause = ours[-1] if ours else next((line for line in lines if ERROR_LINE.match(line)),
                                         lines[-1] if lines else "no message")
    return redact(cause)


def measure(data_dir: Path, probe_views: list[dict]) -> dict:
    """Runs the Node step on the built folder `data_dir` and returns its output, checked for shape."""
    command = node_command()
    request = json.dumps({"dataDir": str(data_dir), "views": probe_views})
    try:
        done = subprocess.run(command, cwd=ROOT, input=request, capture_output=True, text=True, encoding="utf-8",
                              timeout=TIMEOUT_SECONDS)
    except FileNotFoundError:
        raise ProbeError(f"probe step: {NOT_FOUND}") from None
    except subprocess.TimeoutExpired:
        raise ProbeError(f"probe step: Node did not finish in {TIMEOUT_SECONDS} s") from None
    if done.returncode != 0:
        raise ProbeError(f"probe step: Node exited {done.returncode}: {error_line(done.stderr)}")
    try:
        measured = json.loads(done.stdout)
    except json.JSONDecodeError:
        raise ProbeError(f"probe step: the output is not JSON ({len(done.stdout):,} characters)") from None
    check_shape(measured, probe_views)
    return measured


def is_count(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def is_score(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def is_tally(value) -> bool:
    return isinstance(value, dict) and all(isinstance(k, str) and is_count(n) for k, n in value.items())


def view_problem(v: dict) -> str | None:
    """What is wrong with one measured view, or None."""
    if not (v.get("region") is None or isinstance(v.get("region"), str)):
        return "region"
    markers = v.get("markers")
    if not (isinstance(markers, dict) and is_count(markers.get("count")) and is_tally(markers.get("byRegion"))
            and is_tally(markers.get("byDomain"))):
        return "markers"
    for key in ("here", "meanwhile"):
        lst = v.get(key)
        if not (isinstance(lst, dict) and is_count(lst.get("rows")) and is_tally(lst.get("byRegion"))
                and is_count(lst.get("domains"))):
            return key
    italian = v.get("italian")
    if not (isinstance(italian, dict) and is_count(italian.get("shown")) and is_count(italian.get("withItalian"))):
        return "italian"
    candidates = v.get("candidates")
    if not (isinstance(candidates, dict) and all(
            isinstance(r, str) and isinstance(c, dict) and is_count(c.get("count")) and is_score(c.get("best"))
            and is_count(c.get("inView")) and (c.get("bestInView") is None if c.get("inView") == 0
                                               else is_score(c.get("bestInView")))
            for r, c in candidates.items())):
        return "candidates"
    return None


def check_shape(measured, probe_views: list[dict]) -> None:
    """Raises `ProbeError` unless `measured` answers `probe_views` with the fields `evaluate` reads."""
    if not isinstance(measured, dict) or not isinstance(measured.get("views"), list):
        raise ProbeError("probe step: the output is not a probe report")
    if measured.get("listRegionCap") != LIST_REGION_CAP:
        raise ProbeError(f"probe step: the engine's listRegionCap is {redact(repr(measured.get('listRegionCap')))}, "
                         f"this report checks {LIST_REGION_CAP}")
    if not is_count(measured.get("events")):
        raise ProbeError("probe step: the output has no event count")
    got = [v.get("name") if isinstance(v, dict) else None for v in measured["views"]]
    if got != [v["name"] for v in probe_views]:
        raise ProbeError(f"probe step: {len(got)} results for {len(probe_views)} views, or not in order")
    for v in measured["views"]:
        problem = view_problem(v)
        if problem:
            raise ProbeError(f"probe step: view {v['name']} has no valid {problem}")


def largest(counts: dict[str, int]) -> int:
    return max(counts.values(), default=0)


def strong_regions(candidates: dict[str, dict]) -> tuple[list[str], float | None]:
    """Regions whose best candidate scores strictly above the median of the regions' best scores."""
    if not candidates:
        return [], None
    median = statistics.median(c["best"] for c in candidates.values())
    return sorted(r for r, c in candidates.items() if c["best"] > median), median


def engine_warnings(measured: dict) -> list[str]:
    """The engine limits other than the region cap that differ from this report's: warnings, not failures (D6)."""
    return [f"engine {key} is {redact(repr(measured.get(key)))}, this report assumes {ours}"
            for key, ours in ENGINE_LIMITS.items() if key != "listRegionCap" and measured.get(key) != ours]


def evaluate(probe_views: list[dict], measured: dict) -> dict:
    """The `probes` section: per view its counts, warnings and failures, and the totals."""
    probes, skipped_by_region = [], {}
    drift = engine_warnings(measured)
    warnings_by_surface = {"markers": 0, "lists": 0, "limits": 0, "engine": len(drift)}
    world, world_caps_met = 0, 0
    for view, m in zip(probe_views, measured["views"]):
        name, world_view = view["name"], view["name"].startswith("world-")
        warnings, failures = [], []
        markers, here, meanwhile = m["markers"], m["here"], m["meanwhile"]
        for region, rows in sorted(meanwhile["byRegion"].items()):
            if rows > LIST_REGION_CAP:
                failures.append(f"probe {name}: meanwhile holds {rows} rows of {region}, cap {LIST_REGION_CAP}")
        # Markers: only a region with a candidate inside the view can have a marker in it (the globe hides the
        # far side), so strength compares the best in-view scores of the regions that have one.
        if world_view:
            seen = {r: {"best": c["bestInView"]} for r, c in m["candidates"].items() if c["inView"] > 0}
            strong_seen, median_seen = strong_regions(seen)
            for region in strong_seen:
                if region not in markers["byRegion"]:
                    warnings.append(f"probe {name}: no marker of {region} (best in view {seen[region]['best']:.4f}, "
                                    f"median {median_seen:.4f})")
                    warnings_by_surface["markers"] += 1
                    skipped_by_region[region] = skipped_by_region.get(region, 0) + 1
        # Lists: they take candidates anywhere on Earth, so strength compares the world-wide best scores.
        strong, median = strong_regions(m["candidates"])
        listed = set(here["byRegion"]) | set(meanwhile["byRegion"])
        for region in strong:
            best = m["candidates"][region]["best"]
            if region not in listed:
                warnings.append(f"probe {name}: no row of {region} (best {best:.4f}, median {median:.4f})")
                warnings_by_surface["lists"] += 1
                skipped_by_region[region] = skipped_by_region.get(region, 0) + 1
        others = [r for r in m["candidates"] if r != m["region"]]
        if m["region"] is not None and others and meanwhile["rows"] == 0:
            warnings.append(f"probe {name}: meanwhile is empty while {len(others)} other regions have candidates")
            warnings_by_surface["lists"] += 1
        for label, rows, limit in (("here", here["rows"], LIST_ROWS), ("meanwhile", meanwhile["rows"], LIST_ROWS),
                                   ("markers", markers["count"], MAX_MARKERS)):
            if rows > limit:
                warnings.append(f"probe {name}: {label} holds {rows}, over {limit}")
                warnings_by_surface["limits"] += 1
        # The world-view marker caps (AC-27) apply below zoom 3 only; information, never a warning.
        n = markers["count"]
        caps_met = None if view["zoom"] >= BALANCE_BELOW_ZOOM else (
            n > 0 and largest(markers["byRegion"]) <= max(1, n * REGION_SHARE_PERCENT // 100)
            and largest(markers["byDomain"]) <= max(1, n * DOMAIN_SHARE_PERCENT // 100))
        if world_view:
            world += 1
            world_caps_met += bool(caps_met)
        probes.append({
            "name": name, "t": view["t"], "span": view["span"], "zoom": view["zoom"],
            "projection": "globe" if view["cap"] else "flat", "region": m["region"],
            "markers": {**markers, "largestRegion": largest(markers["byRegion"]),
                        "largestDomain": largest(markers["byDomain"]), "balanceCapsMet": caps_met},
            "here": here, "meanwhile": {**meanwhile, "largestRegion": largest(meanwhile["byRegion"])},
            "italian": m["italian"],
            # A region-mode list stops at LIST_ROWS, so a full one means "at least that many".
            "candidates": {r: {"count": f"{LIST_ROWS}+" if c["count"] >= LIST_ROWS else c["count"],
                               "best": round(c["best"], 4), "inView": c["inView"],
                               "bestInView": None if c["bestInView"] is None else round(c["bestInView"], 4)}
                           for r, c in sorted(m["candidates"].items())},
            "warnings": warnings, "failures": failures,
        })
    return {
        "views": len(probes),
        "events": measured.get("events", 0),
        "failed": sum(len(p["failures"]) for p in probes),
        "warnings": len(drift) + sum(len(p["warnings"]) for p in probes),
        "engineWarnings": drift,
        "warningsBySurface": warnings_by_surface,
        "skippedByRegion": dict(sorted(skipped_by_region.items())),
        "worldBalanceCapsMet": {"met": world_caps_met, "of": world},
        "probes": probes,
    }


def run(data_dir: Path) -> dict:
    """Measures and evaluates the probe views on the built folder `data_dir`. Raises `ProbeError` only when
    the step could not run; a threshold failure is in the section, for `check` to raise after the report."""
    probe_views = views()
    measured = measure(data_dir, probe_views)
    try:
        return evaluate(probe_views, measured)
    except (KeyError, TypeError, ValueError, AttributeError) as e:  # check_shape should have caught it
        raise ProbeError(f"probe step: the output does not have the expected shape ({type(e).__name__})") from None


def check(section: dict) -> None:
    """Raises `ProbeError` when any probe failed, with the first failures."""
    failures = [f for p in section["probes"] for f in p["failures"]]
    if failures:
        shown = "; ".join(failures[:3])
        raise ProbeError(f"{len(failures)} probe failure(s): {shown}" + ("; ..." if len(failures) > 3 else ""))


def report_lines(section: dict) -> list[str]:
    s = section["warningsBySurface"]
    skipped = ", ".join(f"{r} {n}" for r, n in sorted(section["skippedByRegion"].items(), key=lambda kv: (-kv[1], kv[0])))
    caps = section["worldBalanceCapsMet"]
    return [f"probes: {section['views']} views over {section['events']:,} events, {section['failed']} failed, "
            f"{section['warnings']} warnings (markers {s['markers']}, lists {s['lists']}, limits {s['limits']}, "
            f"engine {s['engine']}); "
            f"world views meeting the 40%/30% marker caps: {caps['met']} of {caps['of']}",
            f"  strong regions skipped: {skipped or 'none'}"]
