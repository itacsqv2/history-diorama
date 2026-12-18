"""Macrostrat geologic intervals for the time scale snapshot (issue #197, design 3.4 "Geologic time scale").

Macrostrat answers `GET https://macrostrat.org/api/v2/defs/intervals?timescale=<name>` with
`{"success": {"v", "license", "data": [...]}}`; its `license` field says `CC-BY 4.0`. One request per ICS rank
(`TIMESCALES`: eons, eras, periods, epochs, ages), 5 in all, stored byte for byte under `macrostrat/`.
The API has no version, so the pin is the retrieval date plus each body's sha256 and byte count.

The ICS International Chronostratigraphic Chart is licensed CC BY 4.0 (its data repository says so; #211). DIORAMA never
fetches or redistributes the chart: it ships two facts of it. The
Hadean, which Macrostrat's lists leave out, is written by DIORAMA from the chart (`HADEAN`); `pipeline.geologic`
cross-checks the build against the same ICS values.

This module only fetches. The refresh (`pipeline.fetch.refresh`) does not call it yet: the two sources are not in the
locked 2026-12-11 snapshot, so they are cut as the committed fixture in `fixtures/raw/geologic/` with
`python -m pipeline.fetch.geologic` (5 requests). The build publishes the scale from that fixture in every mode; the
sources join the snapshot lock with the next snapshot release.
"""

import argparse
import json
import sys
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlencode

from pipeline import atomic

from .http import FetchError, PoliteClient, sha256_file

API = "https://macrostrat.org/api/v2/defs/intervals"
KIND = "macrostrat"
REQUEST_CAP = 10
BODY_CAP = 2_000_000
INTERVAL = 2.0
DIR = "macrostrat"
LOCK_FILE = "geologic.lock.json"
MACROSTRAT_ID = "src:macrostrat-intervals"
ICS_ID = "src:ics-chart"
# Rank order, coarse to fine. The Macrostrat timescale each is read from.
TIMESCALES = {
    "eon": "international eons",
    "era": "international eras",
    "period": "international periods",
    "epoch": "international epochs",
    "age": "international ages",
}
ICS_VERSION = "v2026/06"
# The ICS chart row the build adds (design 3.4; research-events-deeptime 6.3). Values read from the chart's
# machine-readable form, https://github.com/i-c-stratigraphy/chart, `chart.ttl` (`owl:versionInfo "2026-06"`,
# commit 6c565a0 of 2026-12-01): `gtsd:Hadean`, `gts:rank rank:Eon`, `gtsd:inMYA 4567` to `4031`,
# `schema:color "#AE027E"`. The chart marks the Hadean's top as 4031 with a margin of 3 Ma.
HADEAN = {"name": "Hadean", "rank": "eon", "bAge": 4567.0, "tAge": 4031.0, "color": "#AE027E"}

SOURCES = {
    MACROSTRAT_ID: {
        "title": "Macrostrat geologic time scale intervals (international eons, eras, periods, epochs, ages)",
        "url": "https://macrostrat.org/api/v2/defs/intervals",
        "license": "CC-BY-4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "attribution": ("Macrostrat (https://macrostrat.org), geologic time scale intervals, licensed under a Creative "
                        "Commons Attribution 4.0 International License (the API reports \"CC-BY 4.0\")."),
    },
    ICS_ID: {
        "title": "ICS International Chronostratigraphic Chart",
        "url": "https://stratigraphy.org/chart",
        "license": "CC-BY-4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "attribution": ("(c) International Commission on Stratigraphy, 2026. International Chronostratigraphic Chart "
                        f"{ICS_VERSION} (https://stratigraphy.org/chart), licensed under a Creative Commons "
                        "Attribution 4.0 International License. DIORAMA ships only the Hadean's boundary ages and "
                        "colour, and uses the chart's values to check the Macrostrat ones; the chart itself is not "
                        "redistributed."),
        "citation": ("Cohen, K.M., Harper, D.A.T., Gibbard, P.L. & Car, N. (2025). The ICS International "
                     "Chronostratigraphic Chart this decade. Episodes 48: 105-115, "
                     "https://doi.org/10.18814/epiiugs/2025/025001"),
    },
}


def timescale_params(name: str) -> dict:
    return {"timescale": name}


def timescale_url(name: str, api: str = API) -> str:
    return f"{api}?{urlencode(timescale_params(name))}"


def timescale_file(rank: str) -> str:
    return f"{DIR}/intervals-{rank}.json"


def client(**options) -> PoliteClient:
    return PoliteClient(interval=INTERVAL, limits={KIND: REQUEST_CAP}, counts={KIND: 0}, **options)


def fetch(raw: Path, http: PoliteClient, log=print, api: str | None = None) -> list[dict]:
    """Fetches one timescale per rank into `raw/macrostrat/`, byte for byte, and returns their file entries."""
    api = api or API
    files = []
    for rank, name in TIMESCALES.items():
        body, _ = http.get_json(api, timescale_params(name), kind=KIND)
        if len(body) > BODY_CAP:
            raise FetchError(f"Macrostrat: {name} measures {len(body)} bytes, over the {BODY_CAP} byte cap")
        path = raw / timescale_file(rank)
        path.parent.mkdir(parents=True, exist_ok=True)
        part = path.with_name(path.name + ".part")
        part.write_bytes(body)
        atomic.replace(part, path)
        log(f"Macrostrat: {name}, {len(body)} bytes")
        files.append({"path": timescale_file(rank), "sha256": sha256_file(path), "bytes": len(body),
                      "url": timescale_url(name, api)})
    return files


def lock_document(files: list[dict], retrieved: str) -> dict:
    """The fixture's own lock: the two sources of the scale, outside the snapshot lock until a release carries them."""
    macrostrat = {"id": MACROSTRAT_ID, "retrieved": retrieved, "files": files,
                  "version": f"defs/intervals API, retrieved {retrieved}",
                  **{k: v for k, v in SOURCES[MACROSTRAT_ID].items() if k != "licenseUrl"}}
    ics = {"id": ICS_ID, "retrieved": retrieved, "version": ICS_VERSION, "files": [],
           **{k: v for k, v in SOURCES[ICS_ID].items() if k != "licenseUrl"}}
    return {"lockVersion": 1,
            "purpose": ("Geologic time scale inputs for issue #197 (design 3.4). Not part of any data snapshot until "
                        "a snapshot release adds them to data/sources.lock.json."),
            "retrieved": retrieved, "sources": [macrostrat, ics]}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="pipeline.fetch.geologic", description=__doc__.split("\n\n")[0])
    parser.add_argument("--out", type=Path, required=True, help="folder to write: macrostrat/ and geologic.lock.json")
    parser.add_argument("--date", default=datetime.now(UTC).strftime("%Y-%m-%d"))
    args = parser.parse_args(argv)
    http = client()
    try:
        files = fetch(args.out, http)
    except FetchError as e:
        print(f"geologic fetch FAILED: {e}", file=sys.stderr)
        return 1
    text = json.dumps(lock_document(files, args.date), sort_keys=True, indent=2, ensure_ascii=False) + "\n"
    (args.out / LOCK_FILE).write_bytes(text.encode("utf-8"))
    print(f"{http.counts[KIND]} Macrostrat requests; lock written: {args.out / LOCK_FILE}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
