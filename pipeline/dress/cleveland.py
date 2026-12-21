"""The Cleveland Museum of Art open-access API (issue #280), version 4 (no key; it still answers after v5 launched).

Licence: the museum states "made available under a Creative Commons Zero (CC0) designation"
(https://www.clevelandart.org/open-access); each record carries `share_license_status`, which
`pipeline.dress.licence` reads. `has_image=1` and `cc0=1` narrow the query; the code checks the field again.

The API is read by type, a page of `PAGE` records at a time, and each page is kept in the cache as it arrives, so an
interrupted run resumes at the first page it lacks. A normalised record has the fields listed in `pipeline.dress.met`
and `images` (the `print` and `web` URLs).
"""

import hashlib
import json
import re
from collections.abc import Iterator
from pathlib import Path

from pipeline import atomic
from pipeline.fetch.http import PoliteClient

SOURCE = "cleveland"
API = "https://openaccess-api.clevelandart.org/api/artworks/"
PAGE = 1000
TYPES = ("Textile", "Lace", "Embroidery", "Velvet", "Knitting", "Garment", "Jewelry",
         "Painting", "Sculpture", "Drawing", "Print", "Portrait Miniature")
FIELDS = "id,accession_number,title,creation_date,creation_date_earliest,creation_date_latest,culture,type,technique,department,share_license_status,url,images,creditline,creators"
OBJECT_URL = re.compile(r"^https://(?:www\.)?clevelandart\.org/art/[A-Za-z0-9._-]+$")
IMAGE_URL = re.compile(r"^https://openaccess-cdn\.clevelandart\.org/")
MUSEUM = "The Cleveland Museum of Art"


def page_params(kind: str, skip: int) -> dict:
    return {"has_image": "1", "cc0": "1", "type": kind, "fields": FIELDS, "limit": str(PAGE), "skip": str(skip)}


def fetch_pages(cache: Path, client: PoliteClient, log=print, *, kinds=None, api: str | None = None) -> Iterator[dict]:
    """The raw records of every page of every type, from the cache or the API. Pages land in `cache/cleveland/`."""
    api, kinds = api or API, kinds or TYPES
    # The folder name carries the field list, so a change of fields never reuses pages that lack one.
    folder = cache / f"cleveland-{hashlib.sha256(FIELDS.encode()).hexdigest()[:8]}"
    folder.mkdir(parents=True, exist_ok=True)
    for kind in kinds:
        skip = 0
        while True:
            path = folder / f"{kind.replace(' ', '-')}-{skip:06d}.json"
            if path.is_file():
                data = json.loads(path.read_text(encoding="utf-8"))
            else:
                body, data = client.get_json(api, page_params(kind, skip))
                tmp = path.with_name(path.name + ".part")
                tmp.write_bytes(body)
                atomic.replace(tmp, path)
            rows = data.get("data") or []
            log(f"Cleveland {kind}: {skip}+{len(rows)}")
            yield from rows
            if len(rows) < PAGE:
                break
            skip += PAGE


def maker_of(raw: dict) -> str:
    """The first creator's name without the parenthesis of nationality and dates, else an empty string."""
    for c in raw.get("creators") or []:
        name = re.sub(r"\s*\(.*$", "", str((c or {}).get("description") or "")).strip()
        if name:
            return name
    return ""


def normalise(raw: dict) -> dict:
    culture = raw.get("culture") or []
    images = raw.get("images") or {}
    return {
        "source": SOURCE, "sourceId": str(raw["id"]), "title": (raw.get("title") or "").strip(),
        "classification": raw.get("type") or "", "department": raw.get("department") or "",
        "medium": raw.get("technique") or "", "credit": raw.get("creditline") or "",
        "dateText": raw.get("creation_date") or "", "begin": raw.get("creation_date_earliest"),
        "end": raw.get("creation_date_latest"), "tags": [], "place": tuple(str(c) for c in culture),
        "licenceField": raw.get("share_license_status"), "objectUrl": raw.get("url") or "", "wikidata": "", "maker": maker_of(raw),
        "museum": MUSEUM,
        "images": {k: (images.get(k) or {}).get("url") for k in ("print", "web")},
    }
