"""The Paleobiology Database collection list, cut for the fossil occurrence counts (issue #202, design 3.4).

One request: `colls/list.csv?all_records&vocab=pbdb&datainfo&rowcount`. The answer opens with a block of metadata
lines (`Data License`, `Access Time`, `Records Found`, ...) and then the collection table. The collection table
holds, for each collection, its place (`lng`, `lat`), its age range (`max_ma`, `min_ma`) and its number of
occurrences (`n_occs`), so the sum of `n_occs` is the occurrence count and no two-million-row download is needed.

The snapshot keeps two files, both checked by sha256 in the lock:

    pbdb/collections.csv   the six columns the build uses (collection_no, lng, lat, n_occs, max_ma, min_ma), the
                           service's rows in its order, values byte for byte
    pbdb/datainfo.json     the licence and the access time the service stated, and the record count

The service states `Data License: Creative Commons CC0`. The refresh stops when it says anything else, and
`pipeline.pbdb` checks `datainfo.json` again at build time. The download is part of the refresh only: the build
never touches the network (AC-20).
"""

import csv
import io
import json
from pathlib import Path

from .http import FetchError, download, sha256_file

API = "https://paleobiodb.org/data1.2/colls/list.csv"
PARAMS = "all_records&vocab=pbdb&datainfo&rowcount"
URL = f"{API}?{PARAMS}"
DOWNLOAD_CAP = 120_000_000  # the list was 40.3 MB on 2026-12-17
COLUMNS = ("collection_no", "lng", "lat", "n_occs", "max_ma", "min_ma")
LICENCE = "Creative Commons CC0"
LICENCE_URL = "https://creativecommons.org/publicdomain/zero/1.0/"
FOLDER = "pbdb"
CSV_FILE = f"{FOLDER}/collections.csv"
INFO_FILE = f"{FOLDER}/datainfo.json"


def parse(path: Path, columns: tuple[str, ...] = COLUMNS) -> tuple[dict, list[list[str]]]:
    """The metadata block and the `columns` of every row of a downloaded list. Raises `FetchError`."""
    meta: dict[str, str] = {}
    rows: list[list[str]] = []
    with open(path, encoding="utf-8", newline="") as fh:
        reader = csv.reader(fh)
        for record in reader:
            if record == ["Records:"]:
                break
            if len(record) == 2 and record[0] and not record[0].endswith(":"):
                meta[record[0]] = record[1]
        else:
            raise FetchError(f"{path.name}: no `Records:` line, so no collection table")
        header = next(reader, None)
        if not header or any(c not in header for c in columns):
            raise FetchError(f"{path.name}: the table lacks a column of {list(columns)}: {header}")
        at = [header.index(c) for c in columns]
        rows = [[r[i] for i in at] for r in reader if r]
    if meta.get("Data License") != LICENCE:
        raise FetchError(f"{path.name}: Data License is {meta.get('Data License')!r}, expected {LICENCE!r}; "
                         f"nothing was stored")
    if meta.get("License URL") != LICENCE_URL:
        raise FetchError(f"{path.name}: License URL is {meta.get('License URL')!r}, expected {LICENCE_URL!r}")
    found = meta.get("Records Found", "")
    if not found.isdigit() or int(found) != len(rows):
        raise FetchError(f"{path.name}: the service found {found!r} records but the table holds {len(rows)}")
    return meta, rows


def cut(work_file: Path, raw: Path, log=print) -> list[dict]:
    """Writes `pbdb/collections.csv` and `pbdb/datainfo.json` under `raw` from a downloaded list; returns their
    lock entries (without `url`)."""
    meta, rows = parse(work_file)
    out = io.StringIO(newline="")
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(COLUMNS)
    writer.writerows(rows)
    (raw / FOLDER).mkdir(parents=True, exist_ok=True)
    (raw / CSV_FILE).write_bytes(out.getvalue().encode("utf-8"))
    info = {"dataLicense": meta["Data License"], "licenseUrl": meta["License URL"],
            "accessTime": meta.get("Access Time", ""), "recordsFound": len(rows), "request": PARAMS}
    (raw / INFO_FILE).write_text(json.dumps(info, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    log(f"PBDB: {len(rows)} collections, {sum(int(r[3] or 0) for r in rows)} occurrences, "
        f"{(raw / CSV_FILE).stat().st_size} bytes cut")
    return [{"path": p, "sha256": sha256_file(raw / p), "bytes": (raw / p).stat().st_size}
            for p in (CSV_FILE, INFO_FILE)]


def fetch(raw: Path, work: Path, log=print, url: str = URL) -> list[dict]:
    """Downloads the collection list into `work`, then cuts it into `raw`. Returns the lock `files[]` entries."""
    work.mkdir(parents=True, exist_ok=True)
    list_file = work / "pbdb-collections-full.csv"
    log(f"PBDB {url}")
    download(url, list_file, max_bytes=DOWNLOAD_CAP, timeout=600)
    return [{**e, "url": url} for e in cut(list_file, raw, log)]
