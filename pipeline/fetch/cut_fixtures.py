"""Cut the committed fixtures (`fixtures/raw/`) from the locked snapshot (design 3.5).

    python -m pipeline.fetch.cut_fixtures [--archive <local copy of the snapshot archive>] [--events 3000]

Every fixture is a real subset of the snapshot; nothing is invented. The cut:

- Cliopatria: rows with `FromYear <= 1600` and `ToYear >= 1400` (valid at some point in 1400 to
  1600), every column kept;
- Natural Earth: every feature of the three basemap layers and of the admin-0 countries used for
  region lookup, every column kept;
- Wikidata: the snapshot's entities for the fixture rows' QIDs, labels cut to the chain languages
  of design 3.10 unless the item has none of them, sitelinks kept, re-batched 50 to a file;
- Wikidata events: about `--events` items dated 1400 to 1600 across the ten regions, plus every
  acceptance-criteria item, with their links, people, classes and entities (`event_sample`);
- NOAA NCEI earthquakes: every row of every page with a `year` from 1400 to 1600, every field kept,
  one row per line in id order, zipped (`noaa/earthquakes.jsonl.zip`, issue #52).

Geometry is simplified with `shapely.simplify(0.01, preserve_topology=True)` and rounded to 4
decimals. Plain GeoJSON of the 1400 to 1600 world polities alone measures 7.8 MB, over the 5 MB cap,
so the geometry fixtures are zipped like Cliopatria's release file, one feature per line inside.
The polity Wikidata files stay plain JSON, so label changes show in a diff; the event files are
zipped, one item per line (decision B2). `fixtures.lock.json` records the snapshot, the cut
parameters and each file's sha256, and the build checks them.

All fixtures together stay under `MAX_BYTES` (9,100,000 bytes, decision B2 as raised for #52, #61, #247 and #279: the 960 px images of the photo fixtures add about 0.5 MB). A cut at or over it
fails, lists the largest files and leaves the old fixtures in place; lower `--events` to shrink the
sample. The acceptance-criteria items always stay.

`fixtures/raw/calendar/` is not cut from the snapshot: it holds the calendar evidence of issue #5
with its own `calendar.lock.json`. A cut copies it over unchanged.

`fixtures/raw/osm/` is not cut from the snapshot either: it holds the SYNTHETIC modern-reference archive of
issue #61 (`synthetic_osm`), invented data and no OpenStreetMap data. A cut copies it over unchanged, and the
fixtures lock does not list it.

`fixtures/raw/wikidata/redirects/` is not cut from the snapshot either: it holds one real `props=info`
reply for two merged QIDs, recorded for issue #69, whose targets are a fixture polity and a fixture event.
A cut copies it over unchanged and lists it under `src:wikidata` in `fixtures.lock.json`.
"""

import argparse
import json
import shutil
import sys
from pathlib import Path

import shapely
from shapely.geometry import mapping, shape

from pipeline import atomic, canonical
from pipeline import life as first_appearances
from pipeline import paleo as slices
from pipeline import pbdb as occurrences

from . import event_sample, noaa, paleo, pbdb, snapshot, wikidata
from . import life as life_source
from .archive import ArchiveError
from .http import FetchError, sha256_file
from .refresh import cliopatria_qids
from .sources import (
    CLIOPATRIA_FILE, COMMONS_ID, FIXTURES, FIXTURES_LOCK, LOCK, LOCK_VERSION, MACROSTRAT_ID, MERDITH_ID, MULLER_ID, NATURAL_EARTH_LAYERS,
    NATURAL_EARTH_LOOKUP_LAYERS, NOAA_ID, NOTICE_FILE, OSM_ID, PALEO_IDS, PBDB_ID, SOURCES, LockError, check_sources,
    natural_earth_file, notice_text, read_geojson, read_lock, write_json,
)

FROM_YEAR_MAX = 1600
TO_YEAR_MIN = 1400
SIMPLIFY_DEGREES = 0.01
DECIMALS = 4
MAX_BYTES = 9_100_000  # 8,500,000 for #52 and #61; +100 KB for the first-appearance fixtures (#247); +500 KB for the 960 px photo fixtures (#279)
NOAA_YEARS = (1400, 1600)
NOAA_FILE = "noaa/earthquakes.jsonl.zip"
LARGEST_LISTED = 8
# Kept across cuts, never rewritten (design 3.2 calendar evidence; its own lock).
CALENDAR_DIR = "calendar"
# Kept across cuts, never rewritten (issue #197): the geologic time scale inputs, fetched by `pipeline.fetch.geologic`
# and locked by `geologic.lock.json`. They join the snapshot lock with the next snapshot release.
GEOLOGIC_DIR = "geologic"
# Kept across cuts, never rewritten: the synthetic modern-reference archive (#61), made by `synthetic_osm`.
SYNTHETIC_DIR = "osm"
# Kept across cuts, never rewritten, but listed in the fixtures lock (issue #69's recorded reply).
REDIRECTS_DIR = "wikidata/redirects"
# Kept across cuts and listed in the fixtures lock under `src:commons` (#130): real images of free Commons
# files, fetched by `pipeline.fetch.commons` and chosen by hand for the fixtures' published places, events and persons.
COMMONS_FIXTURE_DIR = "commons"

# The fixtures lock marks every source `changes: ["fixture_cut"]` (issue #34); the Modified lines of the
# fixtures' own LICENSES/ATTRIBUTION.md say in English what the cut did. Neither reaches a snapshot build.
FIXTURE_CHANGES = ["fixture_cut"]
MODIFIED = {
    "src:cliopatria": (f"Test fixture: rows with FromYear <= {FROM_YEAR_MAX} and ToYear >= {TO_YEAR_MIN}, all columns; "
                       f"geometry simplified to {SIMPLIFY_DEGREES} degrees (topology preserved) and rounded to "
                       f"{DECIMALS} decimals; zipped, one feature per line."),
    "src:naturalearth": (f"Test fixture: all features and columns; geometry simplified to {SIMPLIFY_DEGREES} degrees "
                         f"(topology preserved) and rounded to {DECIMALS} decimals; zipped, one feature per line."),
    "src:wikidata": ("Test fixture: the items of the fixture Cliopatria rows; labels cut to "
                     f"{', '.join(wikidata.LABEL_LANGUAGES)} unless an item has none of them; re-batched 50 per file, one item per line. "
                     f"A sample of events dated {event_sample.FROM_YEAR} to {event_sample.TO_YEAR} across the ten regions with "
                     "their links, people, classes and entities; query rows grouped per item; zipped, one item per line. "
                     "One recorded props=info reply for two merged QIDs, unchanged. The query answer for the extinction events "
                     "(`wikidata/extinctions.json`, #247), unchanged."),
    MULLER_ID: ("Test fixture: the coastline features of plates 101 and 701 only, and the rotation lines of those plates "
                "and the plates they are fixed to; the static polygons that hold a fossil fixture point; a three-slice schedule (0, 5 and "
                "10 Ma) beside them."),
    MERDITH_ID: ("Test fixture: the coastline features of plates 101 and 701 only, and the rotation lines of those plates "
                 "and the plates they are fixed to; the static polygons that hold a fossil fixture point; a two-slice schedule (260 and "
                 "270 Ma) beside them."),
    PBDB_ID: ("Test fixture: 200 collections of the list, six columns, chosen so that each lies on plate 101 or 701 and "
              "falls in one of four stages, plus five dated before the Phanerozoic; the service's licence statement "
              "with the record count of this file. The first-appearance files (#247) keep the whole taxon list (phyla and "
              "classes, seven columns), the oldest occurrence of the taxa whose point falls in a fixture polygon and of a few that do not, and the licence statement."),
    COMMONS_ID: ("Test fixture: four items of the fixtures (three places and events, one person) with one to three images each, each a 960 px and a 320 px WebP made by "
                 "the refresh from the Commons file named in `commons/photos.json`, with that file's licence and author."),
    NOAA_ID: (f"Test fixture: the rows of every page with a year from {NOAA_YEARS[0]} to {NOAA_YEARS[1]}, all fields; "
              "one row per line in id order; zipped."),
}


def noaa_lines(rows: list[dict]) -> bytes:
    """The fixture rows: those with a year in `NOAA_YEARS`, one canonical row per line, in id order."""
    kept = sorted((r for r in rows if isinstance(r.get("year"), int) and NOAA_YEARS[0] <= r["year"] <= NOAA_YEARS[1]),
                  key=lambda r: r["id"])
    return "".join(canonical.dumps(r) + "\n" for r in kept).encode("utf-8")


def simplify_geometry(geometry: dict | None) -> dict | None:
    if geometry is None:
        return None
    simplified = shapely.simplify(shape(geometry), SIMPLIFY_DEGREES, preserve_topology=True)
    return canonical.round_geometry(mapping(simplified), DECIMALS)


def simplify_features(features: list[dict]) -> list[dict]:
    return [{**f, "geometry": simplify_geometry(f.get("geometry"))} for f in features]


def in_window(properties: dict) -> bool:
    return properties["FromYear"] <= FROM_YEAR_MAX and properties["ToYear"] >= TO_YEAR_MIN


def collection_extra(collection: dict) -> dict:
    return {k: v for k, v in collection.items() if k not in ("type", "features")}


def cut_entity(entity: dict) -> dict:
    if "missing" in entity or wikidata.needs_fallback(entity):
        return entity
    labels = {k: v for k, v in entity["labels"].items() if k in wikidata.LABEL_LANGUAGES}
    return {**entity, "labels": labels}


# The plates of the paleogeography fixtures (#200): North America and Africa, in both models' hierarchies.
PALEO_PLATES = (101, 701)
PALEO_SCHEDULES = {MULLER_ID: [0, 5, 10], MERDITH_ID: [260, 270]}


def rotation_lines(text: bytes, plates: tuple[int, ...]) -> bytes:
    """The data lines of a GPlates `.rot` file for `plates` and every plate they are fixed to, in file order.
    Read and written as Latin-1 so the comment bytes survive unchanged."""
    rows = []
    for raw in text.decode("latin-1").splitlines():
        parts = raw.split()
        if len(parts) >= 6 and parts[0].lstrip("-").isdigit():
            rows.append((int(parts[0]), int(parts[5]), raw))
    keep = set(plates)
    while True:
        more = {fixed for moving, fixed, _ in rows if moving in keep} - keep - {0}
        if not more:
            break
        keep |= more
    return ("\n".join(raw for moving, _, raw in rows if moving in keep) + "\n").encode("latin-1")


def cut_paleo(raw: Path, tmp: Path, record) -> None:
    """The plate-model fixtures (#200): a real subset of each model's coastlines and rotations, a short schedule and,
    for Müller, the licence text (a build never reads it, the lock does)."""
    gp = slices.pygplates()
    for source_id in PALEO_IDS:
        folder = tmp / paleo_folder(source_id)
        folder.mkdir(parents=True, exist_ok=True)
        coast, rot = (raw / paleo.raw_path(source_id, k) for k in ("coastlines", "rotations"))
        kept = [f for f in gp.FeatureCollection(str(coast)) if f.get_reconstruction_plate_id() in PALEO_PLATES]
        if not kept:
            raise FetchError(f"{coast} holds no coastline of plates {PALEO_PLATES}")
        gp.FeatureCollection(kept).write(str(folder / "coastlines.gpmlz"))
        (folder / "rotations.rot").write_bytes(rotation_lines(rot.read_bytes(), PALEO_PLATES))
        static = raw / paleo.raw_path(source_id, "static")
        kept_static = [f for f in gp.FeatureCollection(str(static)) if f.get_reconstruction_plate_id() in PALEO_PLATES]
        if not kept_static:
            raise FetchError(f"{static} holds no static polygon of plates {PALEO_PLATES}")
        gp.FeatureCollection(kept_static).write(str(folder / "static.gpmlz"))
        canonical.write(folder / "schedule.json", {"ages": PALEO_SCHEDULES[source_id]})
        # static.gpmlz is recorded by `cut_pbdb`, which keeps only the polygons that hold a fossil fixture point.
        names = ["coastlines.gpmlz", "rotations.rot", "schedule.json"]
        licence = raw / paleo.raw_path(source_id, "licence") if "licence" in paleo.MODELS[source_id] else None
        if licence is not None:
            shutil.copyfile(licence, folder / "LICENSE.txt")
            names.append("LICENSE.txt")
        for name in names:
            record(source_id, f"{paleo_folder(source_id)}/{name}")


# The stages of the fossil fixtures (#202, #203): 50 collections each, chosen so that every fixture slice (Müller 0, 5, 10
# Ma and Merdith 260, 270 Ma) has a stage, and Tortonian meets two (5 and 10 Ma). The fixture schedule has only those
# five slices, so a stage older than 10 Ma meets the nearest of them.
FIXTURE_STAGES = ("gts:age:calabrian", "gts:age:zanclean", "gts:age:tortonian", "gts:age:maastrichtian",
                  "gts:age:lutetian", "gts:age:capitanian", "gts:age:wuchiapingian", "gts:age:telychian")
PBDB_PER_STAGE = 50
PBDB_OLDER = 5


def cut_pbdb(raw: Path, tmp: Path, record) -> None:
    """The PBDB fixture (#202): real collections that lie on plates 101 or 701 (checked against the fixture static
    polygons just cut by `cut_paleo`, which must have run) and fall in `FIXTURE_STAGES`, plus a few dated before
    the Phanerozoic. The rows keep the list's order."""
    stages = {s["id"]: s for s in occurrences.read_stages(raw)}
    missing = [i for i in FIXTURE_STAGES if i not in stages]
    if missing:
        raise FetchError(f"the stage table has no {missing}")
    models = {m: occurrences.Plates(tmp, occurrences.models()[m]["source"]) for m in occurrences.models()}
    regions = occurrences.slice_regions(occurrences.slice_schedule(tmp))  # the fixture schedule, just cut
    meets = {i: occurrences.stage_slices(stages[i], regions) for i in FIXTURE_STAGES}
    taken = {i: 0 for i in FIXTURE_STAGES}
    older = 0
    chosen = []
    placed = []  # (model, lon, lat) of the chosen collections that are placed
    for row in csv_rows(raw / pbdb.CSV_FILE):
        _, lon, lat, n, max_ma, min_ma = occurrences.parse_row(row)
        if max_ma is None or min_ma is None or lon is None or lat is None:
            continue
        stage, _ = occurrences.stage_of(max_ma, min_ma, list(stages.values()))
        if stage is None:
            if older < PBDB_OLDER:
                older += 1
                chosen.append(row)
            continue
        if stage["id"] not in taken or taken[stage["id"]] >= PBDB_PER_STAGE:
            continue
        # Every slice the stage meets must place the collection, on one of the two cut plates.
        steps = [(models[m], age) for age, m in meets[stage["id"]]]
        if all(p.plate(lon, lat) in PALEO_PLATES and p.move(lon, lat, p.plate(lon, lat), float(age)) is not None for p, age in steps):
            taken[stage["id"]] += 1
            chosen.append(row)
            placed.extend((m, lon, lat) for age, m in meets[stage["id"]])
    short = [i for i, n in taken.items() if n < PBDB_PER_STAGE]
    if short or older < PBDB_OLDER:
        raise FetchError(f"the PBDB list holds too few collections for the fixtures: {short or 'older'}")
    # Keep only the static polygons that hold a chosen point: the fixtures stay under their cap (design 3.5).
    gp = slices.pygplates()
    for model, plates_of in models.items():
        source_id = occurrences.models()[model]["source"]
        kept = {}
        for placed_model, lon, lat in placed:
            if placed_model == model:
                found = plates_of.partitioner.partition_point(gp.PointOnSphere(lat, lon))
                kept[found.get_feature().get_feature_id().get_string()] = found.get_feature()
        gp.FeatureCollection(list(kept.values())).write(str(tmp / paleo_folder(source_id) / "static.gpmlz"))
        record(source_id, f"{paleo_folder(source_id)}/static.gpmlz")
    folder = tmp / pbdb.FOLDER
    folder.mkdir(parents=True, exist_ok=True)
    lines = [",".join(pbdb.COLUMNS), *(",".join(r) for r in chosen)]
    (tmp / pbdb.CSV_FILE).write_bytes(("\n".join(lines) + "\n").encode("utf-8"))
    info = json.loads((raw / pbdb.INFO_FILE).read_text(encoding="utf-8"))
    info["recordsFound"] = len(chosen)
    (tmp / pbdb.INFO_FILE).write_text(json.dumps(info, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    record(PBDB_ID, pbdb.CSV_FILE)
    record(PBDB_ID, pbdb.INFO_FILE)


LIFE_PLACED = 40
LIFE_UNPLACED = 6
# Taxa kept in every cut whatever their place: two that share a name with another taxon (the rotifer class Bdelloidea
# and a mite; the phylum Rhizopodea and its class), for the test that each takes its own collection.
LIFE_ALWAYS = ("374055", "754", "755")
LIFE_MIN_PLACED = 5  # only the taxa whose point lies in the few fixture static polygons can be placed


def cut_life(source: Path, dest: Path, geometry: Path, stages: Path, record) -> dict:
    """The first-appearance fixtures (#247): the real taxon list whole, the oldest occurrence of each taxon whose point
    lies in the fixture static polygons (`geometry` holds the cut plate models), at most `LIFE_PLACED` of them, plus
    `LIFE_UNPLACED` real ones that lie outside, so the build's count of unplaced taxa is exercised. The extinction
    answer and the licence statement are kept whole. `stages` holds the Macrostrat tables. Returns the counts."""
    taxa = first_appearances.read_taxa(source)
    oldest = first_appearances.read_oldest(source)
    stage_table, periods = occurrences.read_stages(stages), first_appearances.precambrian_periods(stages)
    slice_list = occurrences.slice_schedule(geometry)  # the fixture schedule
    regions = occurrences.slice_regions(slice_list)
    plates: dict = {}
    placed, unplaced = [], []
    for t in taxa:
        point = oldest.get(t["no"])
        if point is None or t["max"] is None:
            continue
        stage = first_appearances.stage_of(t["max"], t["min"], stage_table, periods)
        if stage is None:
            continue
        found = first_appearances.place(point, stage, regions, plates, geometry, slice_list[-1][0])
        (placed if found else unplaced).append(t["no"])
    keep = set(placed[:LIFE_PLACED]) | set(unplaced[:LIFE_UNPLACED]) | (set(LIFE_ALWAYS) & set(oldest))
    if len(placed) < LIFE_MIN_PLACED or len(unplaced) < LIFE_UNPLACED:
        raise FetchError(f"the first-appearance files hold too few taxa for the fixtures: {len(placed)} placed, "
                         f"{len(unplaced)} unplaced")
    (dest / pbdb.FOLDER).mkdir(parents=True, exist_ok=True)
    (dest / "wikidata").mkdir(parents=True, exist_ok=True)
    rows = list(life_source.table_rows(source / life_source.TAXA_FILE))
    chosen = [r for r in life_source.table_rows(source / life_source.OLDEST_FILE) if r[0] in keep]
    (dest / life_source.TAXA_FILE).write_bytes(life_source.csv_bytes(life_source.TAXA_COLUMNS, rows))
    (dest / life_source.OLDEST_FILE).write_bytes(life_source.csv_bytes(life_source.OLDEST_COLUMNS, chosen))
    info = json.loads((source / life_source.INFO_FILE).read_text(encoding="utf-8"))
    info["withOccurrence"] = len(chosen)
    (dest / life_source.INFO_FILE).write_text(json.dumps(info, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    shutil.copyfile(source / life_source.EXTINCTIONS_FILE, dest / life_source.EXTINCTIONS_FILE)
    record(PBDB_ID, life_source.TAXA_FILE)
    record(PBDB_ID, life_source.OLDEST_FILE)
    record(PBDB_ID, life_source.INFO_FILE)
    record("src:wikidata", life_source.EXTINCTIONS_FILE)
    return {"taxa": len(rows), "occurrences": len(chosen), "placed": len(keep & set(placed)), "unplaced": len(keep & set(unplaced))}


def add_life(source: Path, out: Path) -> dict:
    """Adds the first-appearance fixtures to the fixtures in `out`, from the files `pipeline.fetch.life` wrote under
    `source`, and rewrites their lock and notice, leaving every other fixture file as it is (until a snapshot holds
    these files, a full re-cut cannot make them)."""
    old = json.loads((out / "fixtures.lock.json").read_text(encoding="utf-8"))
    tmp = out.with_name(out.name + ".life")
    shutil.rmtree(tmp, ignore_errors=True)
    files: dict[str, list[dict]] = {PBDB_ID: [], "src:wikidata": []}

    def record(source_id: str, rel: str) -> None:
        files[source_id].append({"path": rel, "sha256": sha256_file(tmp / rel), "bytes": (tmp / rel).stat().st_size})

    counts = cut_life(source, tmp, out, out, record)
    for rel in life_source.FILES:
        shutil.copyfile(tmp / rel, out / rel)
    shutil.rmtree(tmp, ignore_errors=True)
    entries = []
    for e in old["sources"]:
        if e["id"] in files:
            keep = [f for f in e["files"] if f["path"] not in life_source.FILES]
            e = {**e, "files": sorted([*keep, *files[e["id"]]], key=lambda f: f["path"]) if e["id"] == PBDB_ID else [*keep, *files[e["id"]]]}
        entries.append(e)
    check_sources(entries, "fixtures")
    (out / NOTICE_FILE).write_bytes(notice_text(
        [{**e, **({"modified": MODIFIED[e["id"]]} if e["id"] in MODIFIED else {})} for e in entries],
        f"Test fixtures cut from {old['snapshot']['id']}",
        "These test fixtures are subsets of the snapshot's files, changed as each Modified line says. "
        "Each keeps its source's licence.").encode("utf-8"))
    new = {**old, "sources": entries,
           "snapshot": {**old["snapshot"], "files": [{"path": NOTICE_FILE, "sha256": sha256_file(out / NOTICE_FILE),
                                                      "bytes": (out / NOTICE_FILE).stat().st_size}]}}
    write_json(out / "fixtures.lock.json", new)
    return counts


def csv_rows(path: Path):
    import csv
    with open(path, encoding="utf-8", newline="") as fh:
        reader = csv.reader(fh)
        next(reader)
        yield from reader


def macrostrat_files(out: Path) -> list[dict]:
    """The lock entries of the real Macrostrat files kept in `out/geologic/macrostrat/` (#197), unchanged."""
    folder = out / GEOLOGIC_DIR / "macrostrat"
    return [{"path": p.relative_to(out).as_posix(), "sha256": sha256_file(p), "bytes": p.stat().st_size}
            for p in sorted(folder.glob("intervals-*.json"))]


def paleo_folder(source_id: str) -> str:
    return paleo.MODELS[source_id]["folder"]


def keep_calendar(out: Path, tmp: Path) -> None:
    """Copies `out/calendar/`, `out/geologic/` and `out/osm/` into the new cut unchanged, so a re-cut never drops
    the calendar evidence, the geologic time scale inputs or the synthetic reference archive."""
    for kept in (CALENDAR_DIR, GEOLOGIC_DIR, SYNTHETIC_DIR):
        if (out / kept).is_dir():
            shutil.copytree(out / kept, tmp / kept)


def keep_redirects(out: Path, tmp: Path, record) -> None:
    """Copies `out/wikidata/redirects/` into the new cut byte for byte and records each file (issue #69)."""
    folder = out / REDIRECTS_DIR
    if not folder.is_dir():
        return
    for p in sorted(folder.glob("*.json")):
        rel = f"{REDIRECTS_DIR}/{p.name}"
        (tmp / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(p, tmp / rel)
        record("src:wikidata", rel)


def keep_commons(out: Path, tmp: Path, record) -> bool:
    """Copies `out/commons/` into the new cut byte for byte and records each file (#130). False when there is none."""
    folder = out / COMMONS_FIXTURE_DIR
    if not folder.is_dir():
        return False
    for p in sorted(q for q in folder.rglob("*") if q.is_file()):
        rel = p.relative_to(out).as_posix()
        (tmp / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(p, tmp / rel)
        record(COMMONS_ID, rel)
    return True


def commons_entry(files: list[dict], previous: dict | None, retrieved: str) -> dict:
    """The fixtures lock entry of the kept Commons files; it keeps an earlier entry's `retrieved` and `version`."""
    meta = {k: v for k, v in SOURCES[COMMONS_ID].items() if k not in ("licenseUrl", "modified")}
    return {**meta, "id": COMMONS_ID, "retrieved": (previous or {}).get("retrieved", retrieved),
            "version": (previous or {}).get("version", "four fixture items (three places and events, one person) with up to three images each, fetched with `pipeline.fetch.commons`"),
            "changes": FIXTURE_CHANGES, "files": files}


def cut(lock: dict, raw: Path, out: Path, n_events: int = event_sample.DEFAULT_EVENTS) -> dict:
    """Writes the fixtures into a fresh `out` and returns the fixtures lock."""
    tmp = out.with_name(out.name + ".part")
    shutil.rmtree(tmp, ignore_errors=True)
    files: dict[str, list[dict]] = {"src:cliopatria": [], "src:naturalearth": [], "src:wikidata": [], NOAA_ID: [],
                                    MULLER_ID: [], MERDITH_ID: [], PBDB_ID: [], MACROSTRAT_ID: macrostrat_files(out),
                                    COMMONS_ID: []}

    previous_commons = next((e for e in (json.loads((out / "fixtures.lock.json").read_text(encoding="utf-8"))["sources"]
                                         if (out / "fixtures.lock.json").is_file() else []) if e["id"] == COMMONS_ID), None)

    def record(source_id: str, rel: str) -> None:
        p = tmp / rel
        files[source_id].append({"path": rel, "sha256": sha256_file(p), "bytes": p.stat().st_size})

    clio = read_geojson(raw / CLIOPATRIA_FILE)
    rows = simplify_features([f for f in clio["features"] if in_window(f["properties"])])
    canonical.write_zip(tmp / CLIOPATRIA_FILE, "cliopatria.geojson", canonical.feature_lines(rows, collection_extra(clio)))
    record("src:cliopatria", CLIOPATRIA_FILE)

    for layer in (*NATURAL_EARTH_LAYERS, *NATURAL_EARTH_LOOKUP_LAYERS):
        rel = natural_earth_file(layer)
        data = read_geojson(raw / rel)
        lines = canonical.feature_lines(simplify_features(data["features"]), collection_extra(data))
        canonical.write_zip(tmp / f"{rel}.zip", f"{layer}.geojson", lines)
        record("src:naturalearth", f"{rel}.zip")

    qids = cliopatria_qids({"features": rows})
    entities = {}
    for p in sorted((raw / "wikidata").glob("wbgetentities-*.json")):
        entities.update(json.loads(p.read_text(encoding="utf-8"))["entities"])
    absent = [q for q in qids if q not in entities]
    if absent:
        raise FetchError(f"the snapshot has no Wikidata response for {', '.join(absent)}")
    for i, ids in enumerate(wikidata.batches(qids), 1):
        rel = f"wikidata/wbgetentities-{i:03d}.json"
        (tmp / rel).parent.mkdir(parents=True, exist_ok=True)
        (tmp / rel).write_bytes(canonical.entity_lines({q: cut_entity(entities[q]) for q in ids}, {"success": 1}))
        record("src:wikidata", rel)
    revisions = json.loads((raw / "wikidata" / "first-revisions.json").read_text(encoding="utf-8"))
    canonical.write(tmp / "wikidata" / "first-revisions.json", {q: revisions[q] for q in qids if q in revisions})
    record("src:wikidata", "wikidata/first-revisions.json")
    events_cut = event_sample.cut(lock, raw, tmp, n_events, record)
    keep_redirects(out, tmp, record)
    kept_commons = keep_commons(out, tmp, record)
    noaa_entry = next(e for e in lock["sources"] if e["id"] == NOAA_ID)
    noaa_data = noaa_lines(noaa.rows(raw, noaa_entry["files"]))
    canonical.write_zip(tmp / NOAA_FILE, "earthquakes.jsonl", noaa_data)
    record(NOAA_ID, NOAA_FILE)
    cut_paleo(raw, tmp, record)
    cut_pbdb(raw, tmp, record)
    if first_appearances.present(raw):  # a snapshot cut before #247 has no first-appearance files
        cut_life(raw, tmp, tmp, raw, record)

    entries = []
    for e in lock["sources"]:
        if e["id"] == OSM_ID:
            continue  # no OpenStreetMap data in the fixtures (#61): `osm/` keeps the synthetic archive
        if e["id"] == COMMONS_ID:
            continue  # the snapshot's 600-photo pool is not a fixture: the three kept photos get their own entry below (#210)
        # Macrostrat's files are the real ones (#197), kept in `geologic/`; the others are cuts.
        changes = {} if e["id"] == MACROSTRAT_ID else {"changes": FIXTURE_CHANGES}
        entries.append({**{k: v for k, v in e.items() if k != "files"}, **changes,
                        "files": sorted(files[e["id"]], key=lambda f: f["path"]) if e["id"] in (*PALEO_IDS, PBDB_ID)
                        else files[e["id"]]})
    if kept_commons:
        entries.append(commons_entry(files[COMMONS_ID], previous_commons, lock["snapshot"]["id"][-10:]))
    check_sources(entries, "fixtures")
    (tmp / NOTICE_FILE).parent.mkdir(parents=True, exist_ok=True)
    (tmp / NOTICE_FILE).write_bytes(notice_text(
        [{**e, **({"modified": MODIFIED[e["id"]]} if e["id"] in MODIFIED else {})} for e in entries],
        f"Test fixtures cut from {lock['snapshot']['id']}",
        "These test fixtures are subsets of the snapshot's files, changed as each Modified line says. "
        "Each keeps its source's licence.").encode("utf-8"))
    fixtures_lock = {
        "lockVersion": LOCK_VERSION,
        "snapshot": {"id": lock["snapshot"]["id"], "sha256": lock["snapshot"]["sha256"],
                     "files": [{"path": NOTICE_FILE, "sha256": sha256_file(tmp / NOTICE_FILE),
                                "bytes": (tmp / NOTICE_FILE).stat().st_size}]},
        "cut": {"cliopatria": {"FromYearMax": FROM_YEAR_MAX, "ToYearMin": TO_YEAR_MIN, "rows": len(rows)},
                "simplifyDegrees": SIMPLIFY_DEGREES, "decimals": DECIMALS,
                "wikidataLabels": list(wikidata.LABEL_LANGUAGES), "wikidataItems": len(qids),
                "events": events_cut,
                "noaa": {"years": list(NOAA_YEARS), "rows": noaa_data.count(b"\n")}},
        "sources": entries,
    }
    write_json(tmp / "fixtures.lock.json", fixtures_lock)
    swap_in(tmp, out)
    return fixtures_lock


def add_paleo(lock: dict, raw: Path, out: Path) -> dict:
    """Adds the plate-model fixtures to the fixtures in `out` and rewrites their lock and notice, leaving every other
    fixture file byte for byte as it is (issue #200: a re-cut of the whole set would risk moving unrelated bytes)."""
    old = json.loads((out / "fixtures.lock.json").read_text(encoding="utf-8"))
    tmp = out.with_name(out.name + ".paleo")
    shutil.rmtree(tmp, ignore_errors=True)
    files: dict[str, list[dict]] = {MULLER_ID: [], MERDITH_ID: [], PBDB_ID: []}

    def record(source_id: str, rel: str) -> None:
        files[source_id].append({"path": rel, "sha256": sha256_file(tmp / rel), "bytes": (tmp / rel).stat().st_size})

    cut_paleo(raw, tmp, record)
    cut_pbdb(raw, tmp, record)
    for source_id in PALEO_IDS:
        shutil.rmtree(out / paleo_folder(source_id), ignore_errors=True)
        shutil.copytree(tmp / paleo_folder(source_id), out / paleo_folder(source_id))
    shutil.rmtree(out / pbdb.FOLDER, ignore_errors=True)
    shutil.copytree(tmp / pbdb.FOLDER, out / pbdb.FOLDER)
    shutil.rmtree(tmp, ignore_errors=True)
    by_id = {e["id"]: e for e in lock["sources"]}
    cut_ids = (*PALEO_IDS, PBDB_ID)
    entries = [e for e in old["sources"] if e["id"] not in (*cut_ids, MACROSTRAT_ID)]
    entries += [{**{k: v for k, v in by_id[i].items() if k != "files"}, "changes": FIXTURE_CHANGES,
                 "files": sorted(files[i], key=lambda f: f["path"])} for i in cut_ids]
    # Macrostrat's files are the real ones, kept in `geologic/` since #197: listed as they are, not cut.
    entries.append({**{k: v for k, v in by_id[MACROSTRAT_ID].items() if k != "files"}, "files": macrostrat_files(out)})
    entries.sort(key=lambda e: e["id"])
    check_sources(entries, "fixtures")
    (out / NOTICE_FILE).write_bytes(notice_text(
        [{**e, **({"modified": MODIFIED[e["id"]]} if e["id"] in MODIFIED else {})} for e in entries],
        f"Test fixtures cut from {lock['snapshot']['id']}",
        "These test fixtures are subsets of the snapshot's files, changed as each Modified line says. "
        "Each keeps its source's licence.").encode("utf-8"))
    new = {**old, "sources": entries,
           "snapshot": {"id": lock["snapshot"]["id"], "sha256": lock["snapshot"]["sha256"],
                        "files": [{"path": NOTICE_FILE, "sha256": sha256_file(out / NOTICE_FILE),
                                   "bytes": (out / NOTICE_FILE).stat().st_size}]}}
    write_json(out / "fixtures.lock.json", new)
    return new


def swap_in(tmp: Path, out: Path) -> None:
    """Replaces `out` with the new cut in `tmp`, keeping `out/calendar/` and `out/osm/`, under the 9.1 MB cap (decision B2)."""
    keep_calendar(out, tmp)
    sizes = sorted(((p.stat().st_size, p.relative_to(tmp).as_posix()) for p in tmp.rglob("*") if p.is_file()), reverse=True)
    total = sum(size for size, _ in sizes)
    if total >= MAX_BYTES:
        shutil.rmtree(tmp, ignore_errors=True)
        largest = ", ".join(f"{rel} {size}" for size, rel in sizes[:LARGEST_LISTED])
        raise FetchError(f"fixtures total {total} bytes, at or over the {MAX_BYTES} byte cap (design 3.5); the old "
                         f"fixtures are unchanged. Lower --events to shrink the event sample. Largest files: {largest}")
    shutil.rmtree(out, ignore_errors=True)
    atomic.replace(tmp, out)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="pipeline.fetch.cut_fixtures", description=__doc__.split("\n\n")[0])
    parser.add_argument("--archive", type=Path, help="a local copy of the locked archive (checked against the lock)")
    parser.add_argument("--lock", type=Path, default=LOCK)
    parser.add_argument("--out", type=Path, default=FIXTURES)
    parser.add_argument("--paleo-only", action="store_true",
                        help="add only the plate-model, fossil and stage fixtures (#200, #202) to the existing fixtures; "
                             "the rest stays as it is")
    parser.add_argument("--life-from", type=Path, metavar="FOLDER",
                        help="add only the first-appearance fixtures (#247) to the existing fixtures, from the files "
                             "`python -m pipeline.fetch.life` wrote under FOLDER; the rest stays as it is")
    parser.add_argument("--events", type=int, default=event_sample.DEFAULT_EVENTS,
                        help="events in the sample, acceptance-criteria items included (lower it when over the cap)")
    args = parser.parse_args(argv)
    try:
        if args.life_from:
            counts = add_life(args.life_from, args.out)
            print(f"fixtures: first-appearance files added to {args.out}: {counts}")
            return 0
        lock = read_lock(args.lock)
        if args.archive:
            if sha256_file(args.archive) != lock["snapshot"]["sha256"]:
                raise FetchError(f"{args.archive} does not match the locked sha256")
            archive_path = args.archive
        else:
            archive_path = snapshot.fetch(lock)
        raw = snapshot.extract(lock, archive_path)
        if args.paleo_only:
            add_paleo(lock, raw, args.out)
            print(f"fixtures: plate models added to {args.out}")
            return 0
        fixtures_lock = cut(lock, raw, args.out, args.events)
    except (ArchiveError, FetchError, LockError, OSError) as e:
        print(f"cut_fixtures FAILED: {e}", file=sys.stderr)
        return 1
    total = sum(p.stat().st_size for p in args.out.rglob("*") if p.is_file())
    ev = fixtures_lock["cut"]["events"]
    print(f"fixtures: {fixtures_lock['cut']['cliopatria']['rows']} Cliopatria rows, "
          f"{fixtures_lock['cut']['wikidataItems']} Wikidata items, {ev['items']} events "
          f"({', '.join(f'{r} {n}' for r, n in ev['regions'].items())}), {ev['entities']} entities, "
          f"{fixtures_lock['cut']['noaa']['rows']} NOAA rows, "
          f"{total} bytes in {args.out} (cap {MAX_BYTES})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
