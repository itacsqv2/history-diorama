"""Record identifiers (INV-7, AC-21), matching `packages/schema/src/ids.ts`.

Geometry keys are computed here only; the app checks their shape and never hashes.
"""

import hashlib
import json
import re
import unicodedata
from collections.abc import Iterable, Mapping
from pathlib import Path

_SCHEMA_DIR = Path(__file__).resolve().parents[2] / "packages" / "schema" / "json"
# The ID pattern comes from the emitted schema, so the two languages share one definition.
_ID = re.compile(json.loads((_SCHEMA_DIR / "HistoricalEvent.schema.json").read_text(encoding="utf-8"))["properties"]["id"]["pattern"])
_GEO = re.compile(r"^geo:[0-9a-f]{16}$")
_QID = re.compile(r"^Q[1-9][0-9]*$")
_PID = re.compile(r"^P[1-9][0-9]*$")


def wd_id(qid: str) -> str:
    """`wd:<QID>` for an entity, place or person with a Wikidata item."""
    if not _QID.fullmatch(qid):
        raise ValueError(f"not a QID: {qid}")
    return f"wd:{qid}"


def wd_property_id(qid: str, prop: str) -> str:
    """`wd:<QID>#<property>` for an event derived from an item's property, for example `wd:Q244952#P571`."""
    if not _PID.fullmatch(prop):
        raise ValueError(f"not a property: {prop}")
    return f"{wd_id(qid)}#{prop}"


def is_id(value: str) -> bool:
    # fullmatch, so a trailing newline fails as it does in JavaScript.
    return _ID.fullmatch(value) is not None


def is_geo_id(value: str) -> bool:
    return _GEO.fullmatch(value) is not None


def geo_key(dataset: str, name: str, from_year: int, to_year: int) -> str:
    """`geo:` plus the first 16 hex characters of SHA-256 over `dataset|Name|FromYear|ToYear` (UTF-8, NFC).

    Years must be integers, as in Cliopatria, so `1500` and `1500.0` cannot give two keys for one row.
    """
    for year in (from_year, to_year):
        if type(year) is not int:
            raise TypeError(f"year must be an int, got {year!r}")
    text = unicodedata.normalize("NFC", f"{dataset}|{name}|{from_year}|{to_year}")
    return "geo:" + hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def find_duplicate_ids(records: Iterable[Mapping]) -> list[dict]:
    """Every pair of positions that share an ID, in input order: `{"id", "first", "second"}`."""
    seen: dict[str, list[int]] = {}
    pairs = []
    for i, record in enumerate(records):
        rid = record.get("id") if isinstance(record, Mapping) else None
        if not isinstance(rid, str):
            continue
        for first in seen.get(rid, []):
            pairs.append({"id": rid, "first": first, "second": i})
        seen.setdefault(rid, []).append(i)
    return pairs
