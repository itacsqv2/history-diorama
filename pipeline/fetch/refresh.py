"""`npm run data:refresh`: fetch every source into a new dated snapshot and lock it (design 3.5).

    npm run data:refresh                 # fetch, build the archive, write the lock, print the release command
    npm run data:refresh -- --resume     # continue a stopped refresh of the same --date
    npm run data:refresh -- --publish    # also create the release, upload, and check the uploaded bytes
    npm run data:refresh -- --osm-build 20261225    # cut the Milan extract from that Protomaps build (default: --date)
    npm run data:refresh -- --carry-from data/sources.lock.json   # keep that snapshot's files, fetch what it lacks and the Commons photos

Steps: download Cliopatria and Natural Earth, fetch Wikidata for every Cliopatria QID, fetch the
Wikidata events, places and people (`events`, issue #49), ask which records of the previous lock's
snapshot Wikidata merged (`redirect_source`, issue #69), fetch the NOAA NCEI earthquakes (`noaa`,
issue #52), cut the OpenStreetMap extract of Milan (`osm`, issue #61), write the attribution notice, pack
`data/cache/refresh-<date>/diorama-raw-<date>.tar.zst`, then write `data/sources.lock.json` last, so a
failed step leaves the old lock unchanged. With `--publish` the lock is written only after the uploaded
asset downloads back with the same sha256.

With `--carry-from <lock>` (issue #52, decision 6) the refresh takes the Cliopatria, Natural Earth and
Wikidata files from that lock's archive instead: the archive is downloaded (or reused from `--cache`)
and checked by its sha256, each member is checked against the lock as it is extracted, and its lock
entries (the three, or those and NOAA) are kept as they are, with their own `retrieved` dates. NOAA, when the
lock lacks it, the two plate models (#200), the OpenStreetMap extract (#61) and the Commons photos (#130) are fetched: the redirect
source does not run, so no API request is made, and the carried redirect replies are kept as they are.
The new snapshot must have another release tag than the carried one: another `--date`, or the same day with
`--suffix b` (id `diorama-raw-<date>b`). The suffix only names the snapshot; every `retrieved` stays the date.
A carried OpenStreetMap extract is cut again when its area, zooms or layers differ from `pipeline.fetch.osm`, or when
`--osm-build` is given. A resumed carried refresh does not check the files the same run replaces: the carried photos and
an extract cut again. So a resume must repeat `--osm-build`, or the new extract fails the check against the old lock.

Caps (issues #49, #52): 6,000 query-service requests, 15,000 API requests, 100 NOAA requests and a
1.9 GB archive. Reaching one stops the refresh before the lock is written. Request counts survive
`--resume` in `data/cache/refresh-<date>/state.json`.
"""

import argparse
import json
import re
import shutil
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlencode

from pipeline import atomic, canonical

from . import archive, commons, events, geologic, life, noaa, osm, paleo, pbdb, redirect_source, regions, snapshot, wikidata
from .http import FetchError, PoliteClient, download, sha256_file
from .wikidata import cliopatria_qids
from .sources import (
    CARRIED_SOURCES, CLIOPATRIA_FILE, COMMONS_ID, MACROSTRAT_ID, MERDITH_ID, MULLER_ID, PALEO_IDS, PBDB_ID, CLIOPATRIA_URL, LOCK, LOCK_VERSION, NATURAL_EARTH_BASE, NATURAL_EARTH_LAYERS,
    NATURAL_EARTH_LOOKUP_LAYERS, NOAA_ID, NOTICE_FILE, OSM_ID, REPO,
    ROOT, SOURCES, LockError, check_sources, locked_files, natural_earth_file, noaa_citation, notice_text,
    read_geojson, read_lock, snapshot_names, verify_files, write_json,
    WIKIPEDIA_REVISIONS_ORIGIN, with_citations,
)

CACHE = ROOT / "data" / "cache"
# Issue #49: the refresh stops when it would pass any of these.
SPARQL_CAP = 6_000
API_CAP = 15_000
ARCHIVE_CAP = 1_900_000_000


def file_entry(raw: Path, rel: str, url: str | None = None) -> dict:
    p = raw / rel
    entry = {"path": rel, "sha256": sha256_file(p), "bytes": p.stat().st_size}
    if url:
        entry["url"] = url
    return entry


def source_entry(source_id: str, retrieved: str, files: list[dict], version: str | None = None) -> dict:
    meta = SOURCES[source_id]
    entry = {"id": source_id, "retrieved": retrieved, "files": files,
             **{k: v for k, v in meta.items() if k != "licenseUrl"}}
    if version:
        entry["version"] = version
    return entry


def release_command(names: dict, archive_path: Path, notes_path: Path) -> list[str]:
    return [
        "gh", "release", "create", names["tag"], str(archive_path),
        "--repo", REPO, "--prerelease", "--latest=false",
        "--title", f"Data snapshot {names['id'].removeprefix('diorama-raw-')}",
        "--notes-file", str(notes_path),
    ]


def skipped_lines(skipped: list[dict]) -> list[str]:
    """The query-service requests the refresh gave up on, one line each (issue #49)."""
    return [f"- {s['qid']} {s['property']} ({s['stage']}): {s['reason']}" for s in skipped] or ["- None."]


def release_notes(entries: list[dict], snap: dict, skipped: list[dict] | None = None,
                  carried: dict | None = None) -> str:
    """The notice with every source's citation, then the archive and the skipped queries. Not part of the archive hash.

    With `carried` (the snapshot of a `--carry-from` lock), a section says which sources came from it."""
    carried_lines = [] if carried is None else [
        "## Carried sources",
        "",
        f"Cliopatria, Natural Earth and Wikidata (and NOAA, when the carried lock holds it) are carried unchanged "
        f"from {carried['id']} (sha256 {carried['sha256']}), with their own retrieval dates. The other sources "
        f"were fetched for this snapshot.",
        "",
    ]
    return "\n".join([
        notice_text(with_citations(entries), f"Sources in {snap['id']}").rstrip("\n"),
        "",
        "## Archive",
        "",
        f"- Asset: {snap['asset']}",
        f"- Size: {snap['bytes']} bytes",
        f"- sha256: {snap['sha256']}",
        "",
        "Fetched by `npm run data:refresh`; `data/sources.lock.json` on `main` names this asset. "
        "`npm run data` downloads it, checks the sha256 and builds offline.",
        "",
        *carried_lines,
        "## Skipped queries",
        "",
        f"Skipped queries: {len(skipped or [])}",
        "",
        f"The query service timed out on these properties of these items, even asked alone. The items are kept "
        f"without that property's links. `wikidata/events/manifest.json` in the archive lists them too "
        f"({len(skipped or [])} in all).",
        "",
        *skipped_lines(skipped or []),
        "",
    ])


def download_once(url: str, dest: Path, resume: bool) -> None:
    """Downloads `url`, or with `resume` keeps a complete earlier copy (`download` renames only complete files)."""
    if not (resume and dest.is_file()):
        download(url, dest)


def fetch_polity_labels(raw: Path, client: PoliteClient, log, state: dict, save) -> tuple[list[dict], int]:
    """Labels and sitelinks of every Cliopatria QID (issue #4). Returns the file entries and the
    first-revision lookups used, which count against the snapshot's 500-lookup cap. With a state from
    an earlier run of the same refresh, the stored files are reused."""
    done = state.get("polity")
    if done:
        return [file_entry(raw, f["path"], f.get("url")) for f in done["files"]], done["lookups"]
    qids = cliopatria_qids(read_geojson(raw / CLIOPATRIA_FILE))
    log(f"Wikidata: {len(qids)} QIDs in {len(wikidata.batches(qids))} requests")
    responses = wikidata.fetch_entities(qids, client)
    wd = []
    for i, (ids, body, _) in enumerate(responses, 1):
        rel = f"wikidata/wbgetentities-{i:03d}.json"
        (raw / rel).parent.mkdir(parents=True, exist_ok=True)
        (raw / rel).write_bytes(body)
        wd.append(file_entry(raw, rel, f"{wikidata.API}?{urlencode(wikidata.entity_params(ids))}"))
    entities = wikidata.merged_entities(responses)
    missing = wikidata.missing_qids(entities)
    if missing:
        log(f"Wikidata: {len(missing)} QIDs do not exist: {', '.join(missing)}")
    url_responses, revisions = wikidata.fetch_first_revisions(entities, client)
    log(f"Wikidata: {sum(1 for e in entities.values() if wikidata.needs_fallback(e))} items need the "
        f"earliest-edition fallback; {sum(len(v) for v in revisions.values())} first revisions found")
    for i, (ids, body, _) in enumerate(url_responses, 1):
        rel = f"wikidata/sitelink-urls-{i:03d}.json"
        (raw / rel).write_bytes(body)
        wd.append(file_entry(raw, rel, f"{wikidata.API}?{urlencode(wikidata.entity_params(ids, 'sitelinks/urls'))}"))
    canonical.write(raw / "wikidata" / "first-revisions.json", revisions)
    wd.append(file_entry(raw, "wikidata/first-revisions.json"))
    lookups = len(events.wikipedia_targets((q, data["entities"][q]) for ids, _, data in url_responses for q in ids))
    state["polity"] = {"files": [{k: f[k] for k in ("path", "url") if k in f} for f in wd], "lookups": lookups,
                       "revisions": bool(revisions)}
    save(state)
    return wd, lookups


def fetch_noaa(raw: Path, client: PoliteClient, retrieved: str, log=print, *, state: dict | None = None,
               save=lambda state: None, resume: bool = False) -> dict:
    """Every NOAA page for years up to the snapshot year, and its lock entry (issue #52)."""
    state = {} if state is None else state
    log(f"NOAA {noaa.API}")
    files, summary = noaa.fetch(raw, client, int(retrieved[:4]), log, resume=resume)
    state["noaa"] = summary
    save(state)
    log(f"NOAA: {summary['pages']} pages, {summary['rows']} rows, {client.counts.get(noaa.KIND, 0)} requests")
    entry = source_entry(NOAA_ID, retrieved, files, version=f"HazEL API v1, retrieved {retrieved}")
    entry["citation"] = noaa_citation(retrieved)
    return entry


def fetch_paleo(raw: Path, work: Path, retrieved: str, log=print) -> list[dict]:
    """The lock entries of the two plate models (issue #200), with each model's four members written under `raw`."""
    return [source_entry(source_id, retrieved, paleo.fetch_model(raw, source_id, work, log))
            for source_id in (MULLER_ID, MERDITH_ID)]


def prepare_commons_folder(raw: Path, resume: bool) -> None:
    """A carried refresh fetches the photos again: it removes `raw/commons`, unless `--resume` keeps the finished images of
    the stopped run for `commons.fetch` to reuse (#279)."""
    if not resume:
        shutil.rmtree(raw / "commons", ignore_errors=True)


def fetch_commons(raw: Path, client: PoliteClient, retrieved: str, log=print, *, state: dict | None = None,
                  save=lambda state: None) -> dict | None:
    """The photo candidates' P18 files, licences and thumbnails (#130), and the lock entry, or None when no photo
    passes (the lock then has no `src:commons`). It reads the stored items under `raw`, so it runs after the
    Wikidata files are in place, fetched or carried."""
    state = {} if state is None else state
    # Read the files, never a `BodyStore`: its `files()` rewrites the store to the keys a stage planned, and this
    # step plans none, so it would empty the items the archive keeps.
    facts = events.item_facts(redirect_source.store_paths(raw, "items"))
    sitelinks = {q: f.sitelinks for q, f in facts.items()}
    # Every Cliopatria entity has a panel too (#279): its QID is a candidate, ranked by its own sitelinks.
    polity_qids: list[str] = []
    if (raw / CLIOPATRIA_FILE).is_file():
        entity_links = wikidata.sitelink_counts(raw)
        polity_qids = cliopatria_qids(read_geojson(raw / CLIOPATRIA_FILE))
        for q in polity_qids:
            sitelinks.setdefault(q, entity_links.get(q, 0))
    summary = commons.fetch(raw, sitelinks, client, log, required=polity_qids, people=commons.people_sitelinks(raw, int(retrieved[:4])))
    state["commons"] = summary
    save(state)
    if not summary["pool"]:
        (raw / commons.PHOTOS_FILE).unlink(missing_ok=True)
        return None
    files = [file_entry(raw, rel) for rel in commons.file_paths(raw)]
    return source_entry(COMMONS_ID, retrieved, files, version=(
        f"P18, P94 and P242 images (960 and 320 px) of the {summary['candidates']} best-known items and every polity, "
        f"and P18 portraits of the best-known persons, snapshot {retrieved}"))


def fetch_macrostrat(raw: Path, retrieved: str, log=print) -> dict:
    """Macrostrat's five timescales under `raw/geologic/macrostrat/` and the lock entry (issue #202): the stages
    that say which stage a fossil collection belongs to. The lock paths start with `geologic/`."""
    files = geologic.fetch(raw / "geologic", geologic.client(), log)
    files = [{**f, "path": f"geologic/{f['path']}"} for f in files]
    return source_entry(MACROSTRAT_ID, retrieved, files, version=f"defs/intervals API, retrieved {retrieved}")


def fetch_pbdb(raw: Path, work: Path, retrieved: str, log=print) -> dict:
    """The Paleobiology Database collection list, cut to six columns, and its lock entry (issue #202)."""
    return source_entry(PBDB_ID, retrieved, pbdb.fetch(raw, work, log), version=f"data service 1.2, retrieved {retrieved}")


def fetch_osm(raw: Path, work: Path, cache: Path, build: str, retrieved: str, log=print) -> dict:
    """The OpenStreetMap extract of Milan under `raw/osm/` and its lock entry (issue #61): `url` is the Protomaps
    daily build it was cut from."""
    url = osm.fetch(raw, work, cache, build, log)
    version = (f"Protomaps daily build {build}, zoom {osm.MIN_ZOOM} to {osm.MAX_ZOOM}, "
               f"bbox {','.join(f'{v:g}' for v in osm.BBOX)}")
    return {**source_entry(OSM_ID, retrieved, [file_entry(raw, osm.PATH, url)], version=version), "url": url,
            "extract": osm.extract_facts()}


def life_in(entries: list[dict]) -> bool:
    """Whether the entries already list every first-appearance file (#247): a lock from before it lists none."""
    listed = {f["path"] for e in entries for f in e["files"]}
    return set(life.FILES) <= listed


def fetch_life(raw: Path, work: Path, client: PoliteClient, entries: list[dict], log=print, retrieved: str | None = None) -> list[dict]:
    """The entries with the first-appearance files (#247) fetched under `raw` and added to the PBDB and Wikidata
    entries. About 360 PBDB requests, one second apart; a resumed refresh fetches them again."""
    return life.attach(entries, life.fetch(raw, work / "life-download", client, log=log), retrieved)


def without_stale_plate_models(entries: list[dict]) -> list[dict]:
    """The carried entries minus a plate model whose files lack its static polygons (#202): the lock of #200 holds
    the model without them, so the refresh fetches the model again."""
    return [e for e in entries if e["id"] not in PALEO_IDS
            or any(f["path"] == paleo.raw_path(e["id"], "static") for f in e["files"])]


def read_carried(path: Path) -> dict:
    """The lock a `--carry-from` refresh keeps files from: any lock whose sources are known and include
    Cliopatria, Natural Earth and Wikidata. A lock from before NOAA (#52) or before the plate models (#200)
    lacks some; the refresh fetches only those it lacks."""
    if path.exists():
        found = {e.get("id") for e in json.loads(path.read_text(encoding="utf-8")).get("sources") or []}
        if not (set(CARRIED_SOURCES) <= found <= set(SOURCES)):
            raise LockError(f"{path}: sources are {sorted(map(str, found))}, expected the known sources "
                            f"{sorted(SOURCES)} with at least {sorted(CARRIED_SOURCES)}")
        return read_lock(path, found)
    return read_lock(path)


def carry(raw: Path, carried: dict, cache: Path, log=print, *, state: dict | None = None,
          save=lambda state: None, replaced: tuple[str, ...] = (COMMONS_ID,)) -> list[dict]:
    """Extracts the carried archive into `raw` and returns its lock entries unchanged (issue #52, decision 6).

    `snapshot.fetch` reuses `cache/<asset>` only when its sha256 matches, else downloads it and checks it;
    `archive.extract` checks every member against the carried lock. A resumed run that already extracted
    the same archive checks the files on disk instead."""
    state = {} if state is None else state
    snap = carried["snapshot"]
    if state.get("carried") == snap["sha256"]:
        # This run fetches the `replaced` sources again (the photo pool, at times the OpenStreetMap extract), so their
        # files are not checked.
        verify_files(raw, [e for e in carried["sources"] if e["id"] not in replaced])
    else:
        log(f"Carried: {snap['id']} (sha256 {snap['sha256']})")
        archive.extract(snapshot.fetch(carried, cache), locked_files(carried), raw)
        state["carried"] = snap["sha256"]
        save(state)
    return list(carried["sources"])


def fetch_all(raw: Path, retrieved: str, snapshot_id: str, client: PoliteClient, log=print, *,
              state: dict | None = None, save=lambda state: None, resume: bool = False,
              snapshot_date: str | None = None, noaa_client: PoliteClient | None = None,
              previous_lock: Path | None = None, cache: Path = CACHE, osm_build: str | None = None) -> list[dict]:
    """Downloads every source into `raw` and returns the lock entries. `previous_lock` is the lock this
    refresh replaces: the redirect source asks which of its records Wikidata merged (#69)."""
    state = {} if state is None else state
    log(f"Cliopatria {CLIOPATRIA_URL}")
    download_once(CLIOPATRIA_URL, raw / CLIOPATRIA_FILE, resume)
    clio = [file_entry(raw, CLIOPATRIA_FILE, CLIOPATRIA_URL)]

    ne = []
    for layer in (*NATURAL_EARTH_LAYERS, *NATURAL_EARTH_LOOKUP_LAYERS):
        url = f"{NATURAL_EARTH_BASE}/{layer}.geojson"
        log(f"Natural Earth {url}")
        download_once(url, raw / natural_earth_file(layer), resume)
        ne.append(file_entry(raw, natural_earth_file(layer), url))

    wd, lookups = fetch_polity_labels(raw, client, log, state, save)
    index = regions.RegionIndex(read_geojson(raw / natural_earth_file(regions.ADMIN0_LAYER))["features"])
    run = events.Run(raw, client, snapshot_date or retrieved, state, save, log, region_index=index)
    event_files, summary = events.fetch_events(run, wikidata.FALLBACK_LIMIT - lookups)
    state["summary"] = {**summary, "polityFallbackLookups": lookups}
    save(state)
    log(f"Wikidata events: {json.dumps(state['summary'], sort_keys=True)}")
    wd += [file_entry(raw, rel) for rel in event_files]
    # No `url`: the asked QIDs stay out of the committed lock (#69).
    wd += [file_entry(raw, rel) for rel in redirect_source.fetch(raw, previous_lock, cache, client, log, state=state,
                                                                 save=save, resume=resume)]

    wikidata_entry = source_entry("src:wikidata", retrieved, wd,
                                  version=f"query service and wbgetentities snapshot {snapshot_id}")
    if state["polity"]["revisions"] or summary["fallback"].get("lookups"):
        # The timestamps come from each Wikipedia's API, not Wikidata; the notice says so.
        wikidata_entry["origins"] = [WIKIPEDIA_REVISIONS_ORIGIN]
    entries = [
        source_entry("src:cliopatria", retrieved, clio),
        source_entry("src:naturalearth", retrieved, ne),
        wikidata_entry,
        fetch_noaa(raw, noaa_client or noaa.client(), retrieved, log, state=state, save=save, resume=resume),
        *fetch_paleo(raw, raw.parent / "paleo-zips", retrieved, log),
        fetch_macrostrat(raw, retrieved, log),
        fetch_pbdb(raw, raw.parent / "pbdb-download", retrieved, log),
        *filter(None, [fetch_osm(raw, raw.parent / "osm-download", cache, osm_build or retrieved.replace("-", ""),
                                 retrieved, log)]),
        *filter(None, [fetch_commons(raw, client, retrieved, log, state=state, save=save)]),
    ]
    return fetch_life(raw, raw.parent, client, entries, log)


def publish(cmd: list[str], snap: dict, check_dir: Path) -> None:
    """Creates the release, then downloads the asset back and compares its sha256."""
    subprocess.run(cmd, check=True)
    download(snap["url"], check_dir / snap["asset"], snap["sha256"], max_bytes=snap["bytes"])


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="pipeline.fetch.refresh", description=__doc__.split("\n\n")[0])
    parser.add_argument("--publish", action="store_true", help="create the GitHub release and upload the archive")
    parser.add_argument("--date", default=datetime.now(UTC).strftime("%Y-%m-%d"), help="snapshot date (default: today, UTC)")
    parser.add_argument("--suffix", default="", metavar="LETTERS",
                        help="one to four lowercase letters or digits appended to the snapshot id, tag and work folder "
                             "(`--suffix b` makes `diorama-raw-<date>b`), for a second snapshot on the same day; "
                             "every retrieval date stays --date")
    parser.add_argument("--lock", type=Path, default=LOCK)
    parser.add_argument("--cache", type=Path, default=CACHE)
    parser.add_argument("--resume", action="store_true",
                        help="continue a stopped refresh of the same --date, reusing every stored response")
    parser.add_argument("--carry-from", type=Path, metavar="LOCK",
                        help="keep the Cliopatria, Natural Earth and Wikidata files of this lock's archive "
                             "(checked by its sha256) and fetch what that lock lacks (NOAA, the plate models, the OpenStreetMap "
                             "extract, the Commons photos)")
    parser.add_argument("--osm-build", metavar="YYYYMMDD",
                        help="the Protomaps daily build the OpenStreetMap extract is cut from (default: --date). "
                             "With --carry-from, giving it cuts a carried extract again; repeat it with --resume")
    args = parser.parse_args(argv)
    if args.osm_build and not re.fullmatch(r"\d{8}", args.osm_build):
        parser.error("--osm-build takes YYYYMMDD")
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", args.date):
        parser.error("--date takes YYYY-MM-DD (use --suffix to name a second snapshot of the same day)")
    if not re.fullmatch(r"[a-z0-9]{0,4}", args.suffix):
        parser.error("--suffix takes at most four lowercase letters or digits")
    label = args.date + args.suffix  # the snapshot's name; `retrieved` is always the date alone
    names = snapshot_names(label)
    work = args.cache / f"refresh-{label}"
    raw = work / "raw"
    state_path = work / "state.json"
    client = noaa_client = None
    carried = None
    try:
        if args.carry_from:
            carried = read_carried(args.carry_from)
            if carried["snapshot"]["tag"] == names["tag"]:
                raise LockError(f"--carry-from {args.carry_from} holds {carried['snapshot']['id']}, the same date as "
                                f"this refresh; give another --date, or a --suffix, so the two snapshots never share a release tag")
        if not args.resume:
            shutil.rmtree(work, ignore_errors=True)
        work.mkdir(parents=True, exist_ok=True)
        state = json.loads(state_path.read_text(encoding="utf-8")) if state_path.is_file() else {}
        client = PoliteClient(limits={"sparql": SPARQL_CAP, "api": API_CAP}, counts=state.get("counts"))
        noaa_client = noaa.client({noaa.KIND: state.get("counts", {}).get(noaa.KIND, 0)})

        def save(value: dict) -> None:
            # Written aside and renamed, so a run stopped mid-write (Ctrl-C between chunks) keeps a whole state.
            value["counts"] = {**client.counts, noaa.KIND: noaa_client.counts.get(noaa.KIND, 0)}
            part = state_path.with_name(state_path.name + ".part")
            write_json(part, value)
            atomic.replace(part, state_path)

        if carried:
            # A carried extract is cut again when `--osm-build` asks for a build, or when this code cuts another
            # area, zoom range or layer set than the entry records (#61).
            old_osm = next((e for e in carried["sources"] if e["id"] == OSM_ID), None)
            recut = old_osm is not None and (args.osm_build is not None or old_osm.get("extract") != osm.extract_facts())
            replaced = (COMMONS_ID, OSM_ID) if recut else (COMMONS_ID,)
            kept = carry(raw, carried, args.cache, state=state, save=save, replaced=replaced)
            kept = without_stale_plate_models(kept)
            if recut:
                print("OpenStreetMap extract: the carried one is replaced")
                kept = [e for e in kept if e["id"] != OSM_ID]
            # The photos are always fetched again (#130): a carried `src:commons` and its files give way to the new ones.
            # With `--resume` the images of the stopped run stay, and `commons.fetch` reuses the finished ones (#279).
            kept = [e for e in kept if e["id"] != COMMONS_ID]
            prepare_commons_folder(raw, args.resume)
            have = {e["id"] for e in kept}
            fresh = [] if NOAA_ID in have else [
                fetch_noaa(raw, noaa_client, args.date, state=state, save=save, resume=args.resume)]
            if not set(PALEO_IDS) <= have:  # a lock that already holds the plate models keeps them as they are
                fresh += [e for e in fetch_paleo(raw, work / "paleo-zips", args.date) if e["id"] not in have]
            if MACROSTRAT_ID not in have:
                fresh.append(fetch_macrostrat(raw, args.date))
            if PBDB_ID not in have:
                fresh.append(fetch_pbdb(raw, work / "pbdb-download", args.date))
            if OSM_ID not in have:
                fresh += filter(None, [fetch_osm(raw, work / "osm-download", args.cache,
                                                 args.osm_build or args.date.replace("-", ""), args.date)])
            # The photo pool comes from the carried items, so a carried refresh still fetches it (#130, #210).
            photos = fetch_commons(raw, client, args.date, state=state, save=save)
            if photos:
                fresh.append(photos)
            entries = [*kept, *fresh]
            if not life_in(entries):  # a carried lock from before #247 lists no first-appearance files
                entries = fetch_life(raw, work, client, entries, retrieved=args.date)  # the new files take this date, not the carried one
        else:
            entries = fetch_all(raw, args.date, names["id"], client, state=state, save=save, resume=args.resume,
                                snapshot_date=args.date, noaa_client=noaa_client, previous_lock=args.lock,
                                cache=args.cache, osm_build=args.osm_build)
        check_sources(entries, "refresh")
        notice = notice_text(entries, f"Sources in {names['id']}")
        (raw / NOTICE_FILE).parent.mkdir(parents=True, exist_ok=True)
        (raw / NOTICE_FILE).write_bytes(notice.encode("utf-8"))
        members = [f["path"] for e in entries for f in e["files"]] + [NOTICE_FILE]
        asset = work / names["asset"]
        archive.create(raw, members, asset)
        size = asset.stat().st_size
        if size > ARCHIVE_CAP:
            raise FetchError(f"the archive measures {size} bytes, over the {ARCHIVE_CAP} byte cap (issue #49)")
        snap = {**names, "sha256": sha256_file(asset), "bytes": size, "files": [file_entry(raw, NOTICE_FILE)]}
        notes = work / "release-notes.md"
        if carried:
            # The carried Wikidata files list their own skipped queries.
            skipped = json.loads((raw / events.MANIFEST_FILE).read_text(encoding="utf-8")).get("skipped", [])
        else:
            skipped = state.get("summary", {}).get("skipped", [])
        notes.write_bytes(release_notes(entries, snap, skipped, carried and carried["snapshot"]).encode("utf-8"))
        cmd = release_command(names, asset, notes)
        if args.publish:
            publish(cmd, snap, work / "check")
        lock = {"lockVersion": LOCK_VERSION, "snapshot": snap, "sources": entries}
        write_json(args.lock, lock)
    except (FetchError, LockError, archive.ArchiveError, OSError, subprocess.CalledProcessError) as e:
        print(f"data:refresh FAILED: {e}", file=sys.stderr)
        if client is not None:
            print(f"requests: {client.counts['sparql']} query service, {client.counts['api']} API, "
                  f"{noaa_client.counts.get(noaa.KIND, 0)} NOAA", file=sys.stderr)
        return 1
    print(f"\nSkipped queries ({len(skipped)}):\n" + "\n".join(skipped_lines(skipped)))
    print(f"\nRequests: {client.counts['sparql']} query service (cap {SPARQL_CAP}), "
          f"{client.counts['api']} API (cap {API_CAP}), {noaa_client.counts.get(noaa.KIND, 0)} NOAA (cap {noaa.REQUEST_CAP})")
    if "noaa" in state:
        print(f"NOAA: {state['noaa']['pages']} pages, {state['noaa']['rows']} rows")
    print(f"\nSnapshot {names['id']}: {asset} ({snap['bytes']} bytes, sha256 {snap['sha256']})")
    print(f"Lock written: {args.lock}")
    if args.publish:
        print(f"Published and checked: {snap['url']}")
    else:
        print("Not published. To publish:\n  " + subprocess.list2cmdline(cmd))
    return 0


if __name__ == "__main__":
    sys.exit(main())
