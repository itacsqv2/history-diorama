"""The Met open-access data (issue #280): the CSV for the candidates, the object API for the image.

Licence: the CSV and the API are released under CC0 (https://metmuseum.github.io/); an object's images are public
domain only when `Is Public Domain` is True, which `pipeline.dress.licence` reads per record. The CSV is 341 MB and
comes from the repository's LFS endpoint. `download_csv` resumes an interrupted download from the `.part` file.

A normalised record has `source`, `sourceId`, `title`, `classification`, `department`, `medium`, `credit`, `dateText`,
`maker`, `makerPrefix`, `begin`, `end`, `tags`, `place` (country, culture and region text, then the department's region for the two single-region departments), `licenceField`, `objectUrl`,
`wikidata`.
"""

import csv
import re
from collections.abc import Iterator
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from pipeline import atomic
from pipeline.fetch.http import USER_AGENT, FetchError

SOURCE = "met"
CSV_URL = "https://media.githubusercontent.com/media/metmuseum/openaccess/master/MetObjects.csv"
CSV_NAME = "MetObjects.csv"
CSV_BYTES_MAX = 600_000_000  # 341 MB on 2026-12-21
API = "https://collectionapi.metmuseum.org/public/collection/v1/objects/"
OBJECT_URL = re.compile(r"^https://www\.metmuseum\.org/art/collection/search/[0-9]+$")
IMAGE_URL = re.compile(r"^https://images\.metmuseum\.org/")
MUSEUM = "The Metropolitan Museum of Art"
CHUNK = 1 << 20
# The only departments whose whole collection is one region: the last place field, after country, culture and region.
DEPARTMENT_PLACE = {"Egyptian Art": "Egypt", "Ancient West Asian Art": "West Asia"}


def download_csv(cache: Path, log=print, *, url: str = CSV_URL, timeout: float = 120) -> Path:
    """The CSV in `cache`, downloaded or resumed. A complete file (its size equals the server's length) is reused."""
    cache.mkdir(parents=True, exist_ok=True)
    dest, part = cache / CSV_NAME, cache / f"{CSV_NAME}.part"
    if dest.is_file():
        return dest
    have = part.stat().st_size if part.exists() else 0
    headers = {"User-Agent": USER_AGENT, **({"Range": f"bytes={have}-"} if have else {})}
    try:
        with urlopen(Request(url, headers=headers), timeout=timeout) as r:
            if have and r.status != 206:
                have = 0  # the server ignored the range: start again
            length = r.headers.get("Content-Length")
            if length is None or not length.strip().isdigit():
                raise FetchError(f"{url}: the server sent no usable Content-Length ({length!r}), so a truncated file could not be told "
                                 "from a whole one; nothing was kept")
            total = have + int(length)
            if total > CSV_BYTES_MAX:
                raise FetchError(f"{url}: {total} bytes is over the {CSV_BYTES_MAX} cap")
            log(f"Met CSV: {'resuming at ' + str(have) if have else 'downloading'} {total} bytes")
            with open(part, "ab" if have else "wb") as fh:
                while chunk := r.read(CHUNK):
                    fh.write(chunk)
        got = part.stat().st_size
        if got != total or total == 0:
            raise FetchError(f"{url}: got {got} bytes, expected {total}; the partial file is kept, run again to resume it")
    except FetchError:
        raise
    except HTTPError as e:
        if e.code == 416 and have:  # the part is already the whole file
            atomic.replace(part, dest)
            return dest
        raise FetchError(f"{url}: HTTP {e.code} {e.reason}") from e
    atomic.replace(part, dest)
    return dest


def year(value: str) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def squeeze(text: str) -> str:
    """White space runs (the CSV has line ends inside credit lines) as one space."""
    return re.sub(r"\s+", " ", text or "").strip()


# A maker is the first artist, and only when the Met names that person without a qualifier ("After", "In the Style of",
# "Formerly attributed to") and not as an anonymous or unknown hand ("Unidentified artist", "Yoruba artist").
ANONYMOUS_MAKER = re.compile(r"^(?:unidentified|unknown|anonymous)\b|\bartists?$|^unidentified\b", re.I)


def title_of(row: dict) -> str:
    """The title; for a bilingual one (`Chinese title|English title`) the text after the last `|`; the object name when the
    title is empty (`titleEmpty` then lets the harvest prefer the API's title)."""
    title = squeeze((row["Title"] or "").rsplit("|", 1)[-1]) or squeeze(row["Title"].replace("|", " "))
    return title or squeeze(row["Object Name"])


def maker_of(row: dict) -> str:
    first_prefix = (row.get("Artist Prefix") or "").split("|")[0].strip()
    name = (row.get("Artist Display Name") or "").split("|")[0].strip()
    return "" if first_prefix or ANONYMOUS_MAKER.search(name) else name


def normalise(row: dict) -> dict:
    tags = [t.strip() for t in (row.get("Tags") or "").split("|") if t.strip()]
    return {
        "source": SOURCE, "sourceId": row["Object ID"].strip(), "title": title_of(row), "titleEmpty": not squeeze(row["Title"]),
        "classification": row["Classification"].strip(), "department": row["Department"].strip(),
        "medium": row["Medium"].strip(), "credit": squeeze(row["Credit Line"]), "dateText": squeeze(row["Object Date"]),
        "begin": year(row["Object Begin Date"]), "end": year(row["Object End Date"]), "tags": tags,
        "place": (row["Country"], row["Culture"], row["Region"], DEPARTMENT_PLACE.get(row["Department"].strip(), "")), "licenceField": row["Is Public Domain"],
        "objectUrl": f"https://www.metmuseum.org/art/collection/search/{row['Object ID'].strip()}",
        "maker": maker_of(row), "makerPrefix": (row.get("Artist Prefix") or "").split("|")[0].strip(), "wikidata": row["Object Wikidata URL"].strip().replace("http://", "https://", 1), "museum": MUSEUM,
    }


def read_csv(path: Path) -> Iterator[dict]:
    """Every row of the CSV as a normalised record, in file order."""
    csv.field_size_limit(10**9)
    with open(path, encoding="utf-8-sig", newline="") as fh:
        for row in csv.DictReader(fh):
            yield normalise(row)
