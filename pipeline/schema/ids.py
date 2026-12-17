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


def geo_key(dataset: str, name: str, from_year: int, to_year: int | None) -> str:
    """`geo:` plus the first 16 hex characters of SHA-256 over `dataset|Name|FromYear|ToYear` (UTF-8).

    A row with no end year (`to_year` is `None`) hashes `dataset|Name|FromYear|open` instead. `open` is a
    word, not a year, so it invents no date (design 3.3) and cannot equal a closed row's text, which ends
    in an integer.

    `dataset` must be a slug, as in `provenance.dataset`. The name is hashed after `normalize_text`
    (forbidden characters removed, NFC), so two spellings of one stored name give one key. Years must
    be integers, as in Cliopatria, so `1500` and `1500.0` cannot give two keys for one row.
    """
    if not isinstance(dataset, str) or not _SLUG.fullmatch(dataset):
        raise ValueError(f"dataset must be a slug, got {dataset!r}")
    for year in (from_year, to_year):
        if year is not None and type(year) is not int:
            raise TypeError(f"year must be an int, got {year!r}")
    if type(from_year) is not int:
        raise TypeError(f"from year must be an int, got {from_year!r}")
    end = "open" if to_year is None else to_year
    text = f"{dataset}|{normalize_text(name)}|{from_year}|{end}"
    return "geo:" + hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def _row_key(row: Mapping) -> str:
    return geo_key(row["dataset"], row["name"], row["fromYear"], row.get("toYear"))


def open_key_redirects(previous_open: Iterable[Mapping], rows: Iterable[Mapping],
                       earlier: Iterable[Mapping] = ()) -> list[dict]:
    """The redirects for open rows that gained an end year (design 3.3). Pure; no file is read.

    `previous_open` lists the open keys of the last build, each `{key, dataset, name, fromYear}`. `rows` are
    the current source rows, `{dataset, name, fromYear, toYear}` with `toYear` `None` or absent while open.
    A previous open key whose row now has an end year maps to that row's closed key. A row that is still
    open, or gone from the source, gives none (see `vanished_open_keys`). `earlier` is the redirect map so
    far, `{from, to}` pairs; one whose target is now a source is rewritten to the new target, so no chain
    remains (`redirect-chain`). The result is `earlier` and the new pairs, sorted by `from`.
    """
    closed = {}
    for row in rows:
        if row.get("toYear") is not None:
            closed[(row["dataset"], normalize_text(row["name"]), row["fromYear"])] = _row_key(row)
    new: dict[str, str] = {}
    for prev in previous_open:
        target = closed.get((prev["dataset"], normalize_text(prev["name"]), prev["fromYear"]))
        if target is not None and target != prev["key"]:
            new[prev["key"]] = target
    merged = {r["from"]: new.get(r["to"], r["to"]) for r in earlier}
    merged.update(new)
    return [{"from": k, "to": merged[k]} for k in sorted(merged)]


def vanished_open_keys(previous_open: Iterable[Mapping], rows: Iterable[Mapping]) -> list[str]:
    """Previous open keys whose `(dataset, name, fromYear)` no source row has any more, sorted. They get no
    redirect: the stage report counts them as unresolved."""
    present = {(r["dataset"], normalize_text(r["name"]), r["fromYear"]) for r in rows}
    return sorted(p["key"] for p in previous_open
                  if (p["dataset"], normalize_text(p["name"]), p["fromYear"]) not in present)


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
