"""The data build: raw source files in, published files out (design 3.5).

    python -m pipeline.build --fixtures   # `npm run data:fixtures`: committed fixtures, run by verify
    python -m pipeline.build --snapshot   # `npm run data`: the locked snapshot, downloaded first

Both read a lock, check every input file against it, then build with the network blocked
(`pipeline.offline`). It publishes the basemap, the polity era archives with their label points and
border-change years (`pipeline.polities.era`), and `sources.json`. After the polity build it runs the
Wikidata event stage (`pipeline.events.stage`, issue #50), which writes validated events, places,
people, relationships and a report to `data/stage/wikidata/` (`--stage`). The stage also reads the NOAA
NCEI earthquake rows of the same raw folder and merges each that matches a Wikidata earthquake (#52). The publish step
(`pipeline.publish`, issue #53) then writes the event chunks, their index and the density histogram
under `events/`, the 256 detail shards under `details/`, and the places archive `places.pmtiles`. Its
report goes to `publish-report.json` in the parent of the stage folder (`data/stage/`), never under the
output: it holds the Italian-title share per region and century of the shipped events (#146). The
redirect map `redirects.json` comes from the snapshot's stored redirect replies (#69), kept only for targets
that are records of this build (`redirect_targets`), and from the NOAA rows merged into staged events (#118). The macro-region grid
`regions.json` (#148, `pipeline.publish.regions`) comes from the same admin-0 countries as the event regions.
The paleogeography slices `paleo/` (#200, `pipeline.paleo`) are reconstructed with pyGPlates from the two plate
models in the snapshot, before the events cap is computed. The first appearances and extinction events `life/first-appearances.json` (#247, `pipeline.life`) come from the same files plus the PBDB taxon list and the Wikidata extinction query; a snapshot cut before #247 has none and builds without it. The fossil occurrence counts `pbdb/occurrences.json` (#202, `pipeline.pbdb`) come from the Paleobiology Database list and the same plate models, also before the cap. The search index `search/<bucket>.json` (#150, `pipeline.publish.search`) is written after the selection,
from the published details. The cosmology table (#196, `pipeline.cosmos`) writes `cosmos/epochs.json` and its images from the committed
snapshot `data/cosmos/`. The voyages `flows/flows.json` (#270, `pipeline.flows`) and the Roman roads `roads/roads.json` (#270 PR 3, `pipeline.roads`) come from the committed snapshots `data/flows/` and `data/roads/`, also read by both modes, before the events cap is computed. The review file (#152, `pipeline.review`), `data/review/reviewed.json` for a
snapshot and `fixtures/review/reviewed.json` for any other folder (`--review` for another), goes into the
event stage, which marks each reviewed event `reviewed`; the file itself is never published. A missing
file fails the build.

The probe step (#153, `pipeline.publish.probes`) then runs the engine in Node (`scripts/probe-views.ts`) on
a fixed list of probe views over the temporary folder, and puts what each view displays in the `probes`
section of the publish report. Node 24 or 25 is therefore a build dependency. A probe whose "meanwhile" list
breaks the 5-row region cap fails the build after the report is written; a missing, wrong or failing Node
fails it too, and the report then holds `"probes": {"error": ...}`.

Before the swap, `pipeline.publish.guard` checks the whole temporary folder: the B6 byte scan (pmtiles
metadata and tiles decompressed), the event and detail files against the contracts, the places archive and
the B6 allowlist, the label glyphs (`pipeline.glyphs`, #63), then the size caps of `pipeline.publish.budget`. The events cap is computed once every
other file but the places archive is written: what the total cap leaves after them and the reserves, never
above 35 MB (`budget.events_cap`).

The build writes into a temporary directory and swaps it in only on success, so a failed build
leaves the previous output in place. Every failure exits 1 with its cause.
"""

import argparse
import shutil
import sys
import time
from pathlib import Path

from shapely import make_valid, simplify
from shapely.geometry import MultiPolygon, mapping, shape

from pipeline import atomic, canonical, cosmos, flows, geologic, glyphs, life, offline, paleo, pbdb, publish, review, roads
from pipeline.fetch import snapshot
from pipeline.fetch.archive import ArchiveError
from pipeline.fetch.http import FetchError
from pipeline.fetch.sources import (
    CLIOPATRIA_FILE, COMMONS_ID, FIXTURES, FIXTURES_LOCK, LOCK, NATURAL_EARTH_LAYERS, OSM_ID, ROOT, LockError, find_file,
    natural_earth_file, read_fixtures_lock, read_geojson, read_lock, source_record, verify_files, with_citations,
)
from pipeline.events import read as event_read
from pipeline.events import stage as event_stage
from pipeline.events.classify import RuleError
from pipeline.events import noaa as noaa_events
from pipeline.events import photos as photo_rules
from pipeline.events.noaa import NoaaError
from pipeline.events.read import ReadError
from pipeline.events.stage import StageError
from pipeline.events.validate import StageValidationError
from pipeline.polities import era
from pipeline.publish import budget, dress, guard, journeys, probes, redirects
from pipeline.publish import reference
from pipeline.publish import regions as region_grid
from pipeline.publish import search
from pipeline.publish.chunks import ChunkError
from pipeline.publish.places import PlacesError
from pipeline.schema import validate_document

OUT = ROOT / "app" / "public" / "data"
COORDINATE_DIGITS = 5
PUBLISH_REPORT_FILE = "publish-report.json"
UNSTABLE_REPORT_KEYS = ("spatialSeconds", "probeSeconds")  # a timing: left out of the file so two builds write the same bytes
BASEMAP_NAMES = {"ne_50m_land": "land", "ne_50m_lakes": "lakes", "ne_50m_rivers_lake_centerlines": "rivers"}
NATURAL_EARTH_ID = "src:naturalearth"
NATURAL_EARTH_CHANGES = ("generalised",)  # the preview land of the first frame (#240)
BASEMAP_PROPERTIES = ("min_zoom", "scalerank")
# The first frame of a world view draws `basemap/land.lo.geojson` while the full land loads (#240): the land masses
# of Natural Earth min_zoom 2 or lower, simplified by at most 0.2 degree (about 22 km) and rounded to 1 decimal.
LAND_PREVIEW_FILE = "land.lo"
PREVIEW_MAX_MIN_ZOOM = 2
PREVIEW_TOLERANCE_DEGREES = 0.2
PREVIEW_DIGITS = 1


class BuildError(Exception):
    pass


def basemap_layer(path: Path) -> list[dict]:
    """Natural Earth features with geometry and the zoom properties only, sorted by their canonical text."""
    data = read_geojson(path)
    features = []
    for f in data["features"]:
        props = {k: f["properties"][k] for k in BASEMAP_PROPERTIES if f["properties"].get(k) is not None}
        geometry = canonical.round_geometry(f["geometry"], COORDINATE_DIGITS)
        if geometry is not None:
            features.append({"type": "Feature", "properties": props, "geometry": geometry})
    features.sort(key=canonical.dumps)
    return features


def _polygons(geometry) -> list:
    """The non-empty polygons of a shapely geometry; `make_valid` can also return lines and points."""
    if geometry.is_empty:
        return []
    if geometry.geom_type == "Polygon":
        return [geometry]
    if geometry.geom_type in ("MultiPolygon", "GeometryCollection"):
        return [p for g in geometry.geoms for p in _polygons(g)]
    return []


def _preview_geometry(geometry: dict) -> dict | None:
    """A preview geometry rounded to `PREVIEW_DIGITS`, repaired when rounding made it invalid, or None when no
    polygon is left or it is still invalid after the repair."""
    rounded = canonical.round_geometry(geometry, PREVIEW_DIGITS)
    shaped = shape(rounded)
    if not shaped.is_valid:
        polygons = _polygons(make_valid(shaped))
        if not polygons:
            return None
        shaped = polygons[0] if len(polygons) == 1 else MultiPolygon(polygons)
        rounded = canonical.round_geometry(mapping(shaped), PREVIEW_DIGITS)
        shaped = shape(rounded)
    return rounded if shaped.is_valid and not shaped.is_empty else None


def land_preview(land: list[dict]) -> tuple[list[dict], int]:
    """The coarse land outline of the first frame: the full land's features of `min_zoom` up to
    `PREVIEW_MAX_MIN_ZOOM`, simplified by `PREVIEW_TOLERANCE_DEGREES` (topology kept) and rounded to
    `PREVIEW_DIGITS` decimals, sorted by their canonical text. Input is `basemap_layer(...)` of the land.
    Rounding can fold a thin ring onto itself, so each feature is valid and non-empty after it, or it is dropped.
    Returns the features and how many were dropped."""
    features = []
    dropped = 0
    for f in land:
        if f["properties"].get("min_zoom", 0) > PREVIEW_MAX_MIN_ZOOM:
            continue
        geometry = _preview_geometry(mapping(simplify(shape(f["geometry"]), PREVIEW_TOLERANCE_DEGREES, preserve_topology=True)))
        if geometry is None:
            dropped += 1
            continue
        features.append({"type": "Feature", "properties": f["properties"], "geometry": geometry})
    features.sort(key=canonical.dumps)
    return features, dropped


def with_changes(record: dict, codes: list[str]) -> dict:
    """The record with `codes` added after its own `changes`, each once (design 3.4, issue #34)."""
    merged = list(dict.fromkeys([*record.get("changes", []), *codes]))
    return {**record, "changes": merged} if merged else record


def sources_document(entries: list[dict], polity_changes: list[str] | tuple[str, ...] = era.CHANGES,
                     extra: list[dict] = (), with_life: bool = False,
                     noaa_changes: list[str] | tuple[str, ...] = noaa_events.CHANGES) -> dict:
    """`sources.json`: one `Source` record per lock entry. A source's `citation` comes from `SOURCES` when
    the entry has none, because the 2026-12-09 lock predates the field (issue #29). Cliopatria's record
    gains `polity_changes`, the codes of the steps the polity build ran (`era.publish`, issue #34). NOAA's
    record gains `noaa_changes` (`noaa_events.changes`): the title re-casing every NOAA-only event goes through
    (#117), and the year conversion when the build has a NOAA event before 1 CE (#119). The
    fixtures lock adds `fixture_cut` to its own entries; the snapshot lock has no `changes`. `extra` holds
    finished `Source` records of the committed snapshots (cosmology #196, flows #270), which have their own locks.
    `with_life` adds the change codes of the first-appearance file (#247) to PBDB and Wikidata: only a snapshot that holds its
    files publishes it."""
    added = {era.SOURCE_ID: list(polity_changes), NATURAL_EARTH_ID: list(NATURAL_EARTH_CHANGES), noaa_events.NOAA_ID: list(noaa_changes),
             **{source_id: list(paleo.CHANGES) for source_id in paleo.MODEL_OF_SOURCE},
             pbdb.PBDB_ID: [*pbdb.CHANGES, *(life.CHANGES_PBDB if with_life else ())],
             "src:wikidata": list(life.CHANGES_WIKIDATA if with_life else ()), flows.SOURCE_ID: list(flows.CHANGES), roads.SOURCE_ID: list(roads.CHANGES), COMMONS_ID: list(photo_rules.CHANGES),
             OSM_ID: list(reference.CHANGES)}
    records = [with_changes(r, added.get(r["id"], [])) for r in (source_record(e) for e in with_citations(entries))]
    doc = {"schemaVersion": 1, "kind": "Source", "records": sorted([*records, *extra], key=lambda r: r["id"])}
    errors = validate_document(doc)
    if errors:
        raise BuildError(f"sources.json is invalid: {errors}")
    return doc


def clean_leftovers(out: Path, raw_root: Path | None = None) -> None:
    """Removes what an interrupted run leaves: `.<out>.build`, `.<out>.old`, and `<raw>/*.part`."""
    for leftover in (out.with_name(f".{out.name}.build"), out.with_name(f".{out.name}.old")):
        shutil.rmtree(leftover, ignore_errors=True)
    if raw_root is not None and raw_root.is_dir():
        for part in raw_root.glob("*.part"):
            if part.is_dir():
                shutil.rmtree(part, ignore_errors=True)
            else:
                part.unlink(missing_ok=True)


def check_output(tmp: Path, stage_dir: Path, barred: set[str], events_cap: int | None = None,
                 places: int | None = None) -> None:
    """The checks on the temporary output before it replaces the previous one (#53): the B6 byte scan
    first, then the event files, the B6 allowlist against the stage's people, the detail files, the places
    archive (holding `places` places), the search index (#150), no envelope of a kind never published such as
    the review file (#152), the redirect targets (#190), the label glyphs (#63), and the size caps."""
    guard.scan_barred(tmp, barred)
    guard.check_events(tmp)
    guard.check_allowlist(tmp, {p["id"] for p in publish.read_records(stage_dir / "people.json")})
    guard.check_details(tmp)
    guard.check_photos(tmp)
    guard.check_redirects(tmp)
    guard.check_places(tmp, places)
    guard.check_search(tmp)
    guard.check_unpublished(tmp)
    glyphs.check_build(tmp)
    budget.check(tmp, events_cap)


def redirect_targets(raw: Path, stage_dir: Path) -> set[str]:
    """The IDs a redirect may point at: the staged events (item level, without `#<property>`), places and
    people, and every Cliopatria entity (#69 plan Q3)."""
    ids = set(event_stage.cliopatria(raw)[1])
    for name in ("events", "places", "people"):
        ids |= {r["id"].partition("#")[0] for r in publish.read_records(stage_dir / f"{name}.json")}
    return ids


def size_line(tmp: Path, redirect_count: int) -> str:
    """The total of the temporary output against the total cap, with the places archive and the redirect map."""
    sizes = budget.sizes(tmp)
    media = sum(b for p, b in sizes.items() if p.startswith(budget.MEDIA_PREFIX))
    roads = sum(b for p, b in sizes.items() if p.startswith(budget.ROADS_PREFIX))
    core = sum(b for p, b in sizes.items() if not p.startswith(budget.OUTSIDE_TOTAL))
    return (f"public/data: {core:,} B in {len(sizes)} files, against the {budget.TOTAL_CAP:,} B cap; "
            f"{budget.PLACES_PATH} {sizes.get(budget.PLACES_PATH, 0):,} B of its {budget.PLACES_RESERVE:,} B reserve; "
            f"{search.FOLDER}/ {sum(b for p, b in sizes.items() if p.startswith(budget.SEARCH_PREFIX)):,} B of its "
            f"{budget.SEARCH_RESERVE:,} B reserve; "
            f"{budget.MEDIA_PREFIX} {media:,} B of its {budget.PHOTO_BUDGET:,} B budget, outside the cap; "
            f"{budget.ROADS_PREFIX} {roads:,} B of its {budget.ROADS_CAP:,} B cap, outside the cap; "
            f"{budget.OSM_PREFIX} {sum(b for p, b in sizes.items() if p.startswith(budget.OSM_PREFIX)):,} B of its "
            f"{budget.OSM_CAP:,} B cap, outside the cap; "
            f"{redirects.PATH} {sizes.get(redirects.PATH, 0):,} B with {redirect_count:,} redirects; "
            f"{region_grid.PATH} {sizes.get(region_grid.PATH, 0):,} B")


def write_publish_report(path: Path, rep: dict) -> None:
    """Writes the publish report without its timings, so the file is byte-identical across builds."""
    canonical.write(path, {k: v for k, v in rep.items() if k not in UNSTABLE_REPORT_KEYS})


def review_file(raw: Path) -> Path:
    """The default review file (#152): `data/review/reviewed.json` for an extracted snapshot (it has an event
    manifest), else the fixtures' own, so a copy of the fixtures never reads the real reviews."""
    return review.PATH if event_stage.is_snapshot(raw) else review.FIXTURES_PATH


def build(lock: dict, raw: Path, out: Path, stage_out: Path | None = None, review_path: Path | None = None,
          cosmos_dir: Path | None = None, dress_dir: Path | None = None, no_dress: bool = False) -> list[Path]:
    """Builds from `raw` into `out`, and the event stage into `stage_out` (default `event_stage.STAGE`),
    with the review file at `review_path` (default `review_file(raw)`) and the cosmology snapshot at `cosmos_dir`
    (default `data/cosmos`, committed, read by both modes). Returns the written files, relative to `out`."""
    verify_files(raw, lock["sources"])
    tmp = out.with_name(f".{out.name}.build")
    shutil.rmtree(tmp, ignore_errors=True)
    try:
        for layer in NATURAL_EARTH_LAYERS:
            name = BASEMAP_NAMES[layer]
            features = basemap_layer(find_file(raw, natural_earth_file(layer)))
            canonical.write(tmp / "basemap" / f"{name}.geojson", {"type": "FeatureCollection", "features": features})
            if name == "land":
                preview, dropped = land_preview(features)
                if dropped:
                    print(f"basemap: {dropped} land features dropped from the preview (empty or invalid after rounding)")
                canonical.write(tmp / "basemap" / f"{LAND_PREVIEW_FILE}.geojson", {"type": "FeatureCollection", "features": preview})
        # Validate the source records first: it is cheap, so a bad record fails before the slow tile writing.
        # sources.json is written after the polity build, with the codes of the steps it ran.
        # Macrostrat is in the snapshot lock since #202; the ICS chart is still only in the geologic fixture lock.
        locked = {e["id"] for e in lock["sources"]}
        sources = [*lock["sources"], *(e for e in geologic.source_entries() if e["id"] not in locked)]
        cosmos_lock = cosmos.read_lock(cosmos_dir or cosmos.SOURCE_DIR)
        # The clothing harvest (#280): `data/dress-out/dress/` for a snapshot build, the test shard for fixtures, or `dress_dir`; its Met and Cleveland records are credited.
        # A snapshot build with no harvest fails unless `no_dress` (`--no-dress`) says it goes without on purpose.
        dress_src = dress.locate(event_stage.is_snapshot(raw), dress_dir, no_dress)
        committed_sources = [*cosmos.source_records(cosmos_lock), *flows.source_records(flows.read_locks()), *dress.source_records(dress_src), *roads.source_records(roads.read_lock())]
        sources_document(sources, extra=committed_sources)
        rows, italian = era.read_rows(find_file(raw, CLIOPATRIA_FILE)), era.italian_labels(raw, lock)
        report = era.publish(raw, lock, tmp, rows, italian)
        stage_dir = stage_out or event_stage.STAGE
        events_report, barred = event_stage.run(raw, stage_dir, review_path or review_file(raw))
        manifest = event_read.read_manifest(raw) if event_stage.is_snapshot(raw) else None
        noaa_changes = noaa_events.changes(publish.read_records(stage_dir / "events.json"))
        canonical.write(tmp / "sources.json", sources_document(sources, report["changes"], committed_sources, life.present(raw), noaa_changes))
        geologic.publish(tmp)
        redirect_counts = redirects.publish(raw, tmp, redirect_targets(raw, stage_dir),
                                            publish.read_records(stage_dir / "events.json"))
        grid_counts = region_grid.publish(raw, tmp)  # before the events cap, so it counts as not events
        paleo_report = paleo.publish(raw, tmp)  # same: the slices count as not events (#200)
        pbdb_report = pbdb.publish(raw, tmp)  # same: the occurrence counts too (#202)
        life_report = life.publish(raw, tmp)  # same: first appearances and extinction events (#247); None before the files are in the snapshot
        flows_report = flows.publish(tmp)  # same: the voyages, from the committed snapshot `data/flows/` (#270)
        roads_report = roads.publish(tmp)  # same: the Roman roads, from the committed snapshot `data/roads/` (#270 PR 3)
        dress_report = dress.publish(tmp, dress_src)  # same: the clothing shards count as not events; its images have their own budget (#280)
        reference_counts = reference.publish(raw, lock, tmp)  # same: the OpenStreetMap extract, a byte copy (#61)
        events_cap = budget.events_cap(budget.other_bytes(tmp))  # all written but events, places
        publish_report = publish.run(stage_dir, tmp, manifest, events_cap, rows=rows, italian=italian,
                                     photo_pool=publish.photos.read_pool(raw))
        # After the selection, so the cap input is unchanged: it drops the pairs whose target the cap did not publish (#190).
        pruned = redirects.prune(tmp, guard.published_ids(tmp))
        redirect_counts = {**redirect_counts, "targetNotPublished": pruned, "redirects": redirect_counts["redirects"] - pruned}
        # After the selection, because it indexes the published records only (#150); its reserve is in the cap.
        search_counts = search.publish(tmp, publish.read_records(stage_dir / "places.json"), rows)
        # After the selection, like places and search: its reserve (`budget.COSMOS_RESERVE`) is in the cap (#196).
        cosmos_counts = cosmos.publish(tmp, cosmos_dir or cosmos.SOURCE_DIR)
        # After the selection and the sources, because a journey may name only what this build published (#271); it adds under 100 KB.
        journey_counts = journeys.publish(tmp, journeys.journeys_dir(event_stage.is_snapshot(raw)))
        # Printed before the output checks, so a run that fails a cap or a guard still shows its numbers.
        print("\n".join(era.report_lines(report)))
        print("\n".join(event_stage.report.summary_lines(events_report)))
        print(review.report_line(events_report["review"]))
        print("\n".join(publish.report.summary_lines(publish_report)))
        if publish_report["photos"]["pool"]:
            print(publish.photos.report_line(publish_report["photos"]))
        print(redirects.report_line(redirect_counts))
        print(region_grid.report_line(grid_counts))
        print(paleo.report_line(paleo_report))
        print(pbdb.report_line(pbdb_report))
        print(life.report_line(life_report))
        print(flows.report_line(flows_report))
        print(dress.report_line(dress_report))
        print(reference.report_line(reference_counts))
        print(search.report_line(search_counts))
        print(cosmos.report_line(cosmos_counts))
        print(journeys.report_line(journey_counts))
        print(size_line(tmp, redirect_counts["redirects"]))
        # The probe step reads the finished folder. A step that cannot run still writes the report, with its
        # cause, so no stale report from an earlier build is left beside a failed one.
        started = time.perf_counter()
        try:
            publish_report["probes"] = probes.run(tmp)
        except probes.ProbeError as e:
            publish_report["probes"] = {"error": probes.redact(str(e))}
            write_publish_report(stage_dir.parent / PUBLISH_REPORT_FILE, publish_report)
            raise
        publish_report["probeSeconds"] = time.perf_counter() - started
        probe_lines = probes.report_lines(publish_report["probes"])
        probe_lines[0] += f"; {publish_report['probeSeconds']:.1f} s"
        print("\n".join(probe_lines))
        write_publish_report(stage_dir.parent / PUBLISH_REPORT_FILE, publish_report)
        probes.check(publish_report["probes"])  # after the report, so a failing build still shows its probes
        check_output(tmp, stage_dir, barred, events_cap, publish_report["published"]["places"])
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    old = out.with_name(f".{out.name}.old")
    shutil.rmtree(old, ignore_errors=True)
    if out.exists():
        atomic.replace(out, old)
    atomic.replace(tmp, out)
    shutil.rmtree(old, ignore_errors=True)
    written = sorted(p.relative_to(out) for p in out.rglob("*") if p.is_file())
    print(f"total: {len(written)} files, {sum((out / p).stat().st_size for p in written):,} B in {out}")
    return written


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="pipeline.build", description=__doc__.split("\n\n")[0])
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--fixtures", action="store_true", help="build from fixtures/raw (verify)")
    mode.add_argument("--snapshot", action="store_true", help="download the locked snapshot and build from it")
    parser.add_argument("--lock", type=Path, help="lock file (default: data/sources.lock.json or the fixtures lock)")
    parser.add_argument("--out", type=Path, default=OUT)
    parser.add_argument("--cache", type=Path, default=snapshot.CACHE)
    parser.add_argument("--raw", type=Path, default=snapshot.RAW)
    parser.add_argument("--stage", type=Path, default=None, help="event stage folder (default: data/stage/wikidata)")
    parser.add_argument("--no-dress", action="store_true",
                        help="a snapshot build without the clothing harvest (data/dress-out/dress/): publish no clothing section")
    parser.add_argument("--review", type=Path, default=None,
                        help="review file (default: fixtures/review/reviewed.json or data/review/reviewed.json)")
    args = parser.parse_args(argv)
    label = "data:fixtures" if args.fixtures else "data"
    try:
        clean_leftovers(args.out, None if args.fixtures else args.raw)
        if args.fixtures:
            offline.install()
            lock, raw = read_fixtures_lock(args.lock or FIXTURES_LOCK), FIXTURES if args.lock is None else args.lock.parent
        else:
            lock = read_lock(args.lock or LOCK)
            archive = snapshot.fetch(lock, args.cache)
            raw = snapshot.extract(lock, archive, args.raw)
            offline.install()
        written = build(lock, raw, args.out, args.stage, args.review, no_dress=args.no_dress)
    except (ArchiveError, BuildError, FetchError, LockError, OSError, ValueError, era.PolityError, ReadError,
            RuleError, StageError, StageValidationError, budget.BudgetError, ChunkError, guard.GuardError,
            PlacesError, redirects.RedirectError, NoaaError, cosmos.CosmosError, flows.FlowsError, roads.RoadsError, dress.DressError, paleo.PaleoError, pbdb.PbdbError, life.LifeError, search.SearchError, review.ReviewError,
            probes.ProbeError, journeys.JourneyError, reference.ExtractError) as e:
        print(f"{label} FAILED: {e}", file=sys.stderr)
        return 1
    print(f"{label}: wrote {len(written)} files to {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
