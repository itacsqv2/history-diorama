"""The modern city-scale reference in the build (issue #61, design 3.4).

`osm/milan.pmtiles` is an OpenStreetMap Derivative Database under ODbL 1.0. The build copies it byte for byte from the
snapshot and writes `osm/NOTICE.txt` beside it. It reads nothing inside the file and no other step uses it. A lock with
no `src:osm-protomaps` entry (the fixtures, and snapshots up to `data-2026-12-22b`) publishes neither file.
"""

import shutil
from pathlib import Path

from pipeline.fetch import osm
from pipeline.fetch.sources import OSM_ID

FOLDER = "osm"
NOTICE = "osm/NOTICE.txt"
# The `Source.changes` codes of the published record.
CHANGES = ("area_extract",)


class ExtractError(Exception):
    pass


def notice_text(entry: dict, file: dict, snapshot_url: str | None) -> str:
    """The ODbL notice (sections 4.2, 4.3 and 4.6) that ships beside the extract. The area, zooms and layers are the
    ones the lock entry records for the file it locks, not what the code would cut today."""
    facts = entry.get("extract")
    if not facts:
        raise ExtractError(f"{OSM_ID} records no `extract` facts (area, zooms, layers): cut it again with data:refresh")
    bbox = ",".join(f"{v:g}" for v in facts["bbox"])
    lines = [
        "Modern reference of DIORAMA: milan.pmtiles",
        "",
        "Contains information from OpenStreetMap, which is made available here under the Open Database License (ODbL) 1.0:",
        "https://opendatacommons.org/licenses/odbl/1-0/",
        "",
        "Attribution: © OpenStreetMap contributors (https://www.openstreetmap.org/copyright)",
        f"Attribution in the source build's metadata, as plain text: {osm.BUILD_ATTRIBUTION}",
        "",
        "This file is a Derivative Database of OpenStreetMap. It is offered under the ODbL 1.0: you may copy, use and",
        "adapt it under that licence.",
        "",
        f"Source build: {entry['url']}",
        f"Version: {entry['version']}",
        f"Retrieved: {entry['retrieved']}",
        f"Area (west,south,east,north): {bbox}",
        f"Zoom: {facts['minZoom']} to {facts['maxZoom']}",
        f"Changes: cut to that area and zoom range, and only the {', '.join(facts['layers'])} layers kept.",
        "Some min_zoom and population_rank values of the places layer come from Natural Earth (public domain).",
        f"sha256 of milan.pmtiles: {file['sha256']}",
        f"Size: {file['bytes']} bytes",
        "",
        f"This file on the site: /data/{osm.PATH}",
        *([f"The same bytes, in the raw data snapshot ({osm.PATH} in the archive): {snapshot_url}"] if snapshot_url else []),
        "",
    ]
    return "\n".join(lines)


def publish(raw: Path, lock: dict, out: Path) -> dict | None:
    """Copies the locked extract to `out/osm/` and writes its notice. Returns `{"bytes"}`, or None when the lock has no
    extract."""
    entry = next((e for e in lock["sources"] if e["id"] == OSM_ID), None)
    if entry is None:
        return None
    paths = [f["path"] for f in entry["files"]]
    if paths != [osm.PATH]:
        raise ExtractError(f"{OSM_ID} must lock {osm.PATH} alone, not {paths}")
    file = entry["files"][0]
    dest = out / osm.PATH
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(raw / osm.PATH, dest)
    (out / NOTICE).write_bytes(notice_text(entry, file, (lock.get("snapshot") or {}).get("url")).encode("utf-8"))
    return {"bytes": file["bytes"]}


def report_line(counts: dict | None) -> str:
    if counts is None:
        return "modern reference: none (the lock has no OpenStreetMap extract)"
    return f"modern reference: {osm.PATH} {counts['bytes']:,} B (ODbL 1.0) and {NOTICE}"
