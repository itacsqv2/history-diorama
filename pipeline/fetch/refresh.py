"""`npm run data:refresh`: fetch every source into a new dated snapshot and lock it (design 3.5).

    npm run data:refresh                 # fetch, build the archive, write the lock, print the release command
    npm run data:refresh -- --publish    # also create the release, upload, and check the uploaded bytes

Steps: download Cliopatria and Natural Earth, fetch Wikidata for every Cliopatria QID, write the
attribution notice, pack `data/cache/refresh-<date>/diorama-raw-<date>.tar.zst`, then write
`data/sources.lock.json` last, so a failed step leaves the old lock unchanged. With `--publish` the
lock is written only after the uploaded asset downloads back with the same sha256.
"""

import argparse
import shutil
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlencode

from pipeline import canonical

from . import archive, wikidata
from .http import FetchError, PoliteClient, download, sha256_file
from .sources import (
    CLIOPATRIA_FILE, CLIOPATRIA_URL, LOCK, LOCK_VERSION, NATURAL_EARTH_BASE, NATURAL_EARTH_LAYERS, NOTICE_FILE, REPO,
    ROOT, SOURCES, LockError, check_sources, natural_earth_file, notice_text, read_geojson, snapshot_names, write_json,
    WIKIPEDIA_REVISIONS_ORIGIN, with_citations,
)

CACHE = ROOT / "data" / "cache"


def cliopatria_qids(collection: dict) -> list[str]:
    """Every QID in the `Wikidata` column, in numeric order."""
    found = set()
    for f in collection["features"]:
        value = f["properties"].get("Wikidata")
        if isinstance(value, str):
            found.update(wikidata.QID.findall(value))
    return wikidata.sorted_qids(found)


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


def release_notes(entries: list[dict], snap: dict) -> str:
    """The notice with every source's citation, then the archive. Not part of the archive hash."""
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
    ])


def fetch_all(raw: Path, retrieved: str, snapshot_id: str, client: PoliteClient, log=print) -> list[dict]:
    """Downloads every source into `raw` and returns the lock entries."""
    log(f"Cliopatria {CLIOPATRIA_URL}")
    download(CLIOPATRIA_URL, raw / CLIOPATRIA_FILE)
    clio = [file_entry(raw, CLIOPATRIA_FILE, CLIOPATRIA_URL)]

    ne = []
    for layer in NATURAL_EARTH_LAYERS:
        url = f"{NATURAL_EARTH_BASE}/{layer}.geojson"
        log(f"Natural Earth {url}")
        download(url, raw / natural_earth_file(layer))
        ne.append(file_entry(raw, natural_earth_file(layer), url))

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

    wikidata_entry = source_entry("src:wikidata", retrieved, wd, version=f"wbgetentities snapshot {snapshot_id}")
    if revisions:
        # The timestamps come from each Wikipedia's API, not Wikidata; the notice says so.
        wikidata_entry["origins"] = [WIKIPEDIA_REVISIONS_ORIGIN]
    return [
        source_entry("src:cliopatria", retrieved, clio),
        source_entry("src:naturalearth", retrieved, ne),
        wikidata_entry,
    ]


def publish(cmd: list[str], snap: dict, check_dir: Path) -> None:
    """Creates the release, then downloads the asset back and compares its sha256."""
    subprocess.run(cmd, check=True)
    download(snap["url"], check_dir / snap["asset"], snap["sha256"], max_bytes=snap["bytes"])


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="pipeline.fetch.refresh", description=__doc__.split("\n\n")[0])
    parser.add_argument("--publish", action="store_true", help="create the GitHub release and upload the archive")
    parser.add_argument("--date", default=datetime.now(UTC).strftime("%Y-%m-%d"), help="snapshot date (default: today, UTC)")
    parser.add_argument("--lock", type=Path, default=LOCK)
    parser.add_argument("--cache", type=Path, default=CACHE)
    args = parser.parse_args(argv)
    names = snapshot_names(args.date)
    work = args.cache / f"refresh-{args.date}"
    raw = work / "raw"
    try:
        shutil.rmtree(work, ignore_errors=True)
        entries = fetch_all(raw, args.date, names["id"], PoliteClient())
        check_sources(entries, "refresh")
        notice = notice_text(entries, f"Sources in {names['id']}")
        (raw / NOTICE_FILE).parent.mkdir(parents=True, exist_ok=True)
        (raw / NOTICE_FILE).write_bytes(notice.encode("utf-8"))
        members = [f["path"] for e in entries for f in e["files"]] + [NOTICE_FILE]
        asset = work / names["asset"]
        archive.create(raw, members, asset)
        snap = {**names, "sha256": sha256_file(asset), "bytes": asset.stat().st_size,
                "files": [file_entry(raw, NOTICE_FILE)]}
        notes = work / "release-notes.md"
        notes.write_bytes(release_notes(entries, snap).encode("utf-8"))
        cmd = release_command(names, asset, notes)
        if args.publish:
            publish(cmd, snap, work / "check")
        lock = {"lockVersion": LOCK_VERSION, "snapshot": snap, "sources": entries}
        write_json(args.lock, lock)
    except (FetchError, LockError, archive.ArchiveError, OSError, subprocess.CalledProcessError) as e:
        print(f"data:refresh FAILED: {e}", file=sys.stderr)
        return 1
    print(f"\nSnapshot {names['id']}: {asset} ({snap['bytes']} bytes, sha256 {snap['sha256']})")
    print(f"Lock written: {args.lock}")
    if args.publish:
        print(f"Published and checked: {snap['url']}")
    else:
        print("Not published. To publish:\n  " + subprocess.list2cmdline(cmd))
    return 0


if __name__ == "__main__":
    sys.exit(main())
