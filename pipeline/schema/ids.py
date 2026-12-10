"""Record identifiers (INV-7, AC-21), matching `packages/schema/src/ids.ts` and `shard.ts`.

Geometry keys are computed here only; the app checks their shape. Shard keys are computed on both sides.
"""

import hashlib
import json
import re
from collections.abc import Iterable, Mapping
from pathlib import Path
from urllib.parse import quote

from .text import normalize_text

_SCHEMA_DIR = Path(__file__).resolve().parents[2] / "packages" / "schema" / "json"
# The ID pattern comes from the emitted schema, so the two languages share one definition.
_ID = re.compile(json.loads((_SCHEMA_DIR / "HistoricalEvent.schema.json").read_text(encoding="utf-8"))["properties"]["id"]["pattern"])
_GEO = re.compile(r"^geo:[0-9a-f]{16}$")
_SLUG = re.compile(r"[a-z0-9]+(-[a-z0-9]+)*")
_SOURCE_KEY = re.compile(r"[a-z][a-z0-9-]*")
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
    """`geo:` plus the first 16 hex characters of SHA-256 over `dataset|Name|FromYear|ToYear` (UTF-8).

    `dataset` must be a slug, as in `provenance.dataset`. The name is hashed after `normalize_text`
    (forbidden characters removed, NFC), so two spellings of one stored name give one key. Years must
    be integers, as in Cliopatria, so `1500` and `1500.0` cannot give two keys for one row.
    """
    if not isinstance(dataset, str) or not _SLUG.fullmatch(dataset):
        raise ValueError(f"dataset must be a slug, got {dataset!r}")
    for year in (from_year, to_year):
        if type(year) is not int:
            raise TypeError(f"year must be an int, got {year!r}")
    text = f"{dataset}|{normalize_text(name)}|{from_year}|{to_year}"
    return "geo:" + hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def shard_key(record_id: str) -> str:
    """The detail shard that holds `record_id` (design 3.5), as `shardKey` in `packages/schema/src/shard.ts`.

    The first two hex characters of SHA-256 over the ID's UTF-8 bytes, as written: a percent-encoded ID
    is hashed encoded. Raises `ValueError` when the value is not a record ID, so an ID is always ASCII.
    """
    if not isinstance(record_id, str) or not is_id(record_id):
        raise ValueError(f"not a record ID: {record_id!r}")
    return hashlib.sha256(record_id.encode("utf-8")).hexdigest()[:2]


def local_id(source_key: str, raw: str) -> str:
    """`<source key>:<local id>` for a record from a source other than Wikidata, for example `noaa-eq:644`.

    The local ID is `normalize_text(raw)` as UTF-8, percent-encoded with uppercase hex except for
    `A-Z a-z 0-9 . _ ~ -`. `wd` and `geo` are reserved; `test` is for fixtures only.
    """
    if not _SOURCE_KEY.fullmatch(source_key) or source_key in ("wd", "geo"):
        raise ValueError(f"not a source key: {source_key!r}")
    local = normalize_text(raw)
    if local == "":
        raise ValueError("local ID is empty")
    return f"{source_key}:{quote(local, safe='', encoding='utf-8')}"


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
