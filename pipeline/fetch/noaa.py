"""NOAA NCEI earthquakes for the snapshot: every page of the HazEL API, stored byte for byte (issue #52).

The NCEI/WDS Global Significant Earthquake Database comes from
`GET https://www.ngdc.noaa.gov/hazel/hazard-service/api/v1/earthquakes?minYear=-2150&maxYear=<year>&page=N`,
the fetch path whose calendar rule issue #5 fixed (design 3.2). Each answer is
`{items, page, totalPages, itemsPerPage, totalItems}`. The API has no version, so the pin is the
snapshot date plus each page's body, sha256 and byte count.

The fetch reads page 1, then pages 2 to `totalPages`, through `PoliteClient` with `kind="noaa"`, 2 s
apart. It then checks the set: every page reports the same `totalItems` and `totalPages`, no `id`
repeats, and the number of ids equals `totalItems`, which must be above 0. If NCEI edits the database
mid-run and the check fails, the fetch restarts once from page 1; a second failure stops the refresh.
With `resume`, stored pages are reused and the check still runs on the whole set, so a resumed run
cannot mix two editions.

Caps (issue #52): 100 requests, 5 MB per page, 50 MB in all. Reaching one stops the refresh before
the lock is written.
"""

import json
from pathlib import Path
from urllib.parse import urlencode

from pipeline import atomic

from .http import FetchError, PoliteClient, RequestCap, sha256_file

API = "https://www.ngdc.noaa.gov/hazel/hazard-service/api/v1/earthquakes"
KIND = "noaa"
MIN_YEAR = -2150
INTERVAL = 2.0
REQUEST_CAP = 100
PAGE_CAP = 5_000_000
TOTAL_CAP = 50_000_000
DIR = "noaa"


class Inconsistent(FetchError):
    """The pages do not form one edition of the database."""


def page_file(n: int) -> str:
    return f"{DIR}/earthquakes-p{n:03d}.json"


def page_params(max_year: int, n: int) -> dict:
    return {"minYear": MIN_YEAR, "maxYear": max_year, "page": n}


def page_url(max_year: int, n: int, api: str = API) -> str:
    return f"{api}?{urlencode(page_params(max_year, n))}"


def client(counts: dict | None = None, **options) -> PoliteClient:
    """A client with NOAA's spacing and request cap; `counts` starts at 0 NOAA requests unless given."""
    return PoliteClient(interval=INTERVAL, limits={KIND: REQUEST_CAP}, counts={KIND: 0, **(counts or {})}, **options)


def check_pages(pages: list[dict]) -> int:
    """Checks that the parsed pages form one edition and returns its `totalItems`. Raises `Inconsistent`."""
    first = pages[0]
    total, n_pages = first.get("totalItems"), first.get("totalPages")
    if type(total) is not int or total <= 0:
        raise Inconsistent(f"NOAA: totalItems is {total!r}, expected a number above 0")
    if len(pages) != n_pages:
        raise Inconsistent(f"NOAA: {len(pages)} pages fetched, page 1 reports totalPages {n_pages!r}")
    seen: set[int] = set()
    for i, page in enumerate(pages, 1):
        if page.get("totalItems") != total or page.get("totalPages") != n_pages:
            raise Inconsistent(f"NOAA: page {i} reports totalItems {page.get('totalItems')!r} and totalPages "
                               f"{page.get('totalPages')!r}, page 1 {total} and {n_pages}")
        items = page.get("items")
        if not isinstance(items, list):
            raise Inconsistent(f"NOAA: page {i} has no items list")
        for row in items:
            rid = row.get("id") if isinstance(row, dict) else None
            if type(rid) is not int:
                raise Inconsistent(f"NOAA: page {i} has a row without an integer id: {str(row)[:200]}")
            if rid in seen:
                raise Inconsistent(f"NOAA: id {rid} appears twice (page {i})")
            seen.add(rid)
    if len(seen) != total:
        raise Inconsistent(f"NOAA: {len(seen)} distinct ids, totalItems says {total}")
    return total


def fetch_pages(raw: Path, http: PoliteClient, max_year: int, log, reuse: bool, api: str) -> list[bytes]:
    """Every page's body, in order: stored ones when `reuse`, else fetched and written byte for byte."""
    used = 0

    def get(n: int) -> bytes:
        nonlocal used
        path = raw / page_file(n)
        if reuse and path.is_file():
            body = path.read_bytes()
        else:
            body, _ = http.get_json(api, page_params(max_year, n), kind=KIND)
            if len(body) > PAGE_CAP:
                raise FetchError(f"NOAA: page {n} measures {len(body)} bytes, over the {PAGE_CAP} byte cap")
            path.parent.mkdir(parents=True, exist_ok=True)
            part = path.with_name(path.name + ".part")
            part.write_bytes(body)
            atomic.replace(part, path)
        used += len(body)
        if used > TOTAL_CAP:
            raise FetchError(f"NOAA: the pages measure {used} bytes by page {n}, over the {TOTAL_CAP} byte cap")
        return body

    first = get(1)
    try:
        n_pages = json.loads(first).get("totalPages")
    except (json.JSONDecodeError, AttributeError) as e:
        raise Inconsistent(f"NOAA: page 1 is not a JSON object: {e}") from e
    if type(n_pages) is not int or n_pages < 1:
        raise Inconsistent(f"NOAA: page 1 reports totalPages {n_pages!r}")
    # Stop before sending anything the cap would refuse halfway.
    to_send = sum(1 for n in range(2, n_pages + 1) if not (reuse and (raw / page_file(n)).is_file()))
    if http.counts.get(KIND, 0) + to_send > REQUEST_CAP:
        raise RequestCap(f"NOAA: {n_pages} pages need {to_send} more requests, over the cap of {REQUEST_CAP} "
                         f"({http.counts.get(KIND, 0)} sent)")
    log(f"NOAA: {n_pages} pages")
    return [first, *(get(n) for n in range(2, n_pages + 1))]


def fetch(raw: Path, http: PoliteClient, max_year: int, log=print, *, resume: bool = False,
          api: str | None = None) -> tuple[list[dict], dict]:
    """Fetches every page into `raw/noaa/` and returns `(file entries, {"pages", "rows"})`."""
    api = api or API
    for attempt in (1, 2):
        try:
            bodies = fetch_pages(raw, http, max_year, log, resume and attempt == 1, api)
            total = check_pages([json.loads(b) for b in bodies])
            break
        except json.JSONDecodeError as e:
            error: FetchError = Inconsistent(f"NOAA: a page is not JSON: {e}")
        except Inconsistent as e:
            error = e
        if attempt == 2:
            raise FetchError(f"{error} (after one restart from page 1)")
        log(f"{error}; restarting from page 1")
    files = []
    for n in range(1, len(bodies) + 1):
        path = raw / page_file(n)
        files.append({"path": page_file(n), "sha256": sha256_file(path), "bytes": path.stat().st_size,
                      "url": page_url(max_year, n, api)})
    return files, {"pages": len(bodies), "rows": total}


def rows(raw: Path, files: list[dict]) -> list[dict]:
    """Every row of the stored pages, in page order."""
    return [row for f in files for row in json.loads((raw / f["path"]).read_bytes())["items"]]
