"""Document validation, identical in result kinds to `packages/schema/src/validate.ts` and `checks.ts`.

Python's `json` reads `NaN` and `Infinity`, which standard JSON forbids; the code checks reject any
non-finite number, and the publish step writes JSON with `allow_nan=False`.
"""

import json
import math
from collections.abc import Mapping
from functools import cache
from pathlib import Path

import re

from jsonschema import Draft202012Validator, ValidationError, validators

from .ids import find_duplicate_ids
from .text import has_forbidden_chars

SCHEMA_DIR = Path(__file__).resolve().parents[2] / "packages" / "schema" / "json"
URL_KEYS = {"url", "sourcePage", "basis", "licenseUrl", "page"}  # `basis`: a review entry (#152); the last two: a photo (#130)
# `https://` and a host; `\Z` because Python's `$` also matches before a final newline.
HTTPS_URL = re.compile(r"^https://[A-Za-z0-9][A-Za-z0-9.-]*(:[0-9]+)?([/?#]|\Z)")
LICENSED_KINDS = {"Source", "MediaAsset", "TemporalGeometry"}
# Blank means only these characters, as in TypeScript: `str.strip()` and `trim()` disagree on others.
BLANK = re.compile(r"[ \t\n\r]*")


def _pattern(validator, pattern, instance, schema):
    # JavaScript `$` matches only at the end; Python `$` also matches before a final newline.
    # Reading `$` as `\Z` makes `"wd:Q1\n"` fail here as it does in ajv.
    if not validator.is_type(instance, "string"):
        return
    anchored = pattern[:-1] + r"\Z" if pattern.endswith("$") and not pattern.endswith(r"\$") else pattern
    if not re.search(anchored, instance):
        yield ValidationError(f"{instance!r} does not match {pattern!r}")


_Validator = validators.extend(Draft202012Validator, {"pattern": _pattern})


@cache
def _validator(name: str, not_required: tuple[str, ...] = ()):
    schema = json.loads((SCHEMA_DIR / f"{name}.schema.json").read_text(encoding="utf-8"))
    if not_required:
        schema["required"] = [k for k in schema.get("required", []) if k not in not_required]
    Draft202012Validator.check_schema(schema)
    return _Validator(schema)


def _is_number(v) -> bool:
    # JSON numbers only: Python's bool is an int, JavaScript's is not.
    return type(v) in (int, float)


def _finite(v) -> bool:
    return _is_number(v) and math.isfinite(v)


def _non_finite_kind(path: str) -> str:
    """The error kind for a non-finite number at `path`: the kind of the field, else `schema`."""
    if re.search(r"/(start|end)\Z", path):
        return "interval-order"
    if re.search(r"/coordinates/[0-9]+\Z", path):
        return "coordinate-range"
    return "schema"


def _pointer(prefix: str, path) -> str:
    return prefix + "".join(f"/{p}" for p in path)


def _error(kind: str, path: str, message: str) -> dict:
    return {"kind": kind, "path": path, "message": message}


def check_records(kind: str, records: list) -> list[dict]:
    """Checks a JSON Schema cannot express. Runs on every record, whether or not it passed the schema."""
    errors: list[dict] = []

    def walk(value, path: str) -> None:
        if isinstance(value, str):
            if has_forbidden_chars(value):
                errors.append(_error("forbidden-character", path, "control or bidirectional override character"))
            return
        if _is_number(value):
            if not math.isfinite(value):
                errors.append(_error(_non_finite_kind(path), path, f"{value} is not a finite number"))
            return
        if isinstance(value, list):
            for i, v in enumerate(value):
                walk(v, f"{path}/{i}")
            return
        if not isinstance(value, Mapping):
            return
        # An interval: a missing end is +inf (design 3.3). Non-finite bounds are reported where they sit.
        start, end = value.get("start"), value.get("end")
        if _finite(start) and _finite(end) and not start < end:
            errors.append(_error("interval-order", path, f"start {start} is not before end {end}"))
        c = value.get("coordinates")
        if value.get("type") == "Point" and isinstance(c, list) and len(c) >= 2 and _finite(c[0]) and _finite(c[1]):
            if c[0] < -180 or c[0] > 180 or c[1] < -90 or c[1] > 90:
                errors.append(_error("coordinate-range", f"{path}/coordinates", f"[{c[0]}, {c[1]}] is outside ±180, ±90"))
        for k, v in value.items():
            if k in URL_KEYS and isinstance(v, str) and not HTTPS_URL.search(v):
                errors.append(_error("url-not-https", f"{path}/{k}", "URL must be https:// with a host"))
            walk(v, f"{path}/{k}")

    for i, record in enumerate(records):
        path = f"/records/{i}"
        walk(record, path)
        if kind in LICENSED_KINDS and isinstance(record, Mapping):
            lic = record.get("license")
            if not isinstance(lic, str) or BLANK.fullmatch(lic):
                errors.append(_error("licence-missing", f"{path}/license", "licence is missing or blank"))
        # A detail is found by its ID, so the record it holds must carry the same one (design 3.5).
        if kind == "DetailShard" and isinstance(record, Mapping) and isinstance(record.get("record"), Mapping):
            rid, inner = record.get("id"), record["record"].get("id")
            if isinstance(rid, str) and isinstance(inner, str) and inner != rid:
                errors.append(_error("detail-id-mismatch", f"{path}/record/id", f"{inner} is not the detail ID {rid}"))
    with_ids = [r if isinstance(r, Mapping) else {} for r in records]
    for d in find_duplicate_ids(with_ids):
        errors.append(_error("duplicate-id", f"/records/{d['second']}/id", f"{d['id']} also at /records/{d['first']}"))
    if kind == "Redirect":
        errors += check_redirects(records)
    if kind == "RegionGrid":
        errors += check_region_grid(records)
    if kind == "SearchEntry":
        errors += check_search_entries(records)
    return errors


def check_search_entries(records: list) -> list[dict]:
    """A search entry's rules (#150), as in TypeScript: `f < t` (`interval-order`) and `x` inside ±180, ±90
    (`coordinate-range`). Non-finite numbers are reported by the walk in `check_records`."""
    errors: list[dict] = []
    for i, r in enumerate(records):
        if not isinstance(r, Mapping):
            continue
        f, t, x = r.get("f"), r.get("t"), r.get("x")
        if _finite(f) and _finite(t) and not f < t:
            errors.append(_error("interval-order", f"/records/{i}", f"f {f} is not before t {t}"))
        if isinstance(x, list) and len(x) >= 2 and _finite(x[0]) and _finite(x[1]):
            if x[0] < -180 or x[0] > 180 or x[1] < -90 or x[1] > 90:
                errors.append(_error("coordinate-range", f"/records/{i}/x", f"[{x[0]}, {x[1]}] is outside ±180, ±90"))
    return errors


@cache
def region_grid_shape() -> tuple[int, int]:
    """`(len(REGIONS), REGION_GRID.columns)`, read from the emitted `RegionGrid` schema's constants."""
    props = json.loads((SCHEMA_DIR / "RegionGrid.schema.json").read_text(encoding="utf-8"))["properties"]
    return len(props["regions"]["const"]), props["columns"]["const"]


def check_region_grid(records: list) -> list[dict]:
    """The macro-region grid's rules (#148), as in TypeScript, all `region-grid`: exactly one record, and in
    each row of `runs` an even length, region indices below the region count, counts of at least 1,
    neighbouring runs with different indices, and counts summing to the column count. Rows that are not
    lists of integers are left to the schema. `720.0` counts as an integer, as in JavaScript."""
    errors: list[dict] = []
    region_count, columns = region_grid_shape()
    if len(records) != 1:
        errors.append(_error("region-grid", "/records", f"a region grid holds exactly one record, not {len(records)}"))
    for i, record in enumerate(records):
        if not isinstance(record, Mapping) or not isinstance(record.get("runs"), list):
            continue
        for j, row in enumerate(record["runs"]):
            path = f"/records/{i}/runs/{j}"
            if not isinstance(row, list) or not all(_finite(v) and float(v).is_integer() for v in row):
                continue
            if len(row) % 2:
                errors.append(_error("region-grid", path, f"{len(row)} values is not a list of [regionIndex, count] pairs"))
                continue
            for k in range(0, len(row), 2):
                if row[k] >= region_count:
                    errors.append(_error("region-grid", f"{path}/{k}", f"region index {row[k]} is not below {region_count}"))
                if row[k + 1] < 1:
                    errors.append(_error("region-grid", f"{path}/{k + 1}", f"run count {row[k + 1]} is below 1"))
                if k > 0 and row[k] == row[k - 2]:
                    errors.append(_error("region-grid", f"{path}/{k}", f"region index {row[k]} repeats the run before it"))
            total = sum(row[1::2])
            if total != columns:
                errors.append(_error("region-grid", path, f"the counts sum to {total}, not {columns}"))
    return errors


def check_redirects(records: list) -> list[dict]:
    """The redirect map's rules (design 3.3, AC-21), as in TypeScript: each source once (`duplicate-id`), no
    ID redirecting to itself (`redirect-self`), and no target that is also a source (`redirect-chain`)."""
    errors: list[dict] = []
    pairs = [(r["from"], r["to"]) if isinstance(r, Mapping) and isinstance(r.get("from"), str)
             and isinstance(r.get("to"), str) else None for r in records]
    sources: dict[str, int] = {}
    for i, p in enumerate(pairs):
        if p is None:
            continue
        if p[0] in sources:
            errors.append(_error("duplicate-id", f"/records/{i}/from", f"{p[0]} also at /records/{sources[p[0]]}"))
        else:
            sources[p[0]] = i
    for i, p in enumerate(pairs):
        if p is None:
            continue
        if p[0] == p[1]:
            errors.append(_error("redirect-self", f"/records/{i}/to", f"{p[1]} redirects to itself"))
        elif p[1] in sources:
            errors.append(_error("redirect-chain", f"/records/{i}/to", f"{p[1]} is also a source, at /records/{sources[p[1]]}"))
    return errors


def validate_document(doc, not_required: tuple[str, ...] = ()) -> list[dict]:
    """Validates one published file: the envelope, every record against its kind's schema, then the code checks.

    `not_required` names record fields the schema requires but this document may lack, for an
    intermediate file that a later step completes (the event stage of issue #50). Every other rule holds.
    """
    envelope = list(_validator("Envelope").iter_errors(doc))
    if envelope:
        return [_error("schema", _pointer("", e.absolute_path), e.message) for e in envelope]
    kind, records = doc["kind"], doc["records"]
    record_validator = _validator(kind, tuple(sorted(not_required)))
    errors = [
        _error("schema", _pointer(f"/records/{i}", e.absolute_path), e.message)
        for i, record in enumerate(records)
        for e in record_validator.iter_errors(record)
    ]
    return errors + check_records(kind, records)


def check_place_tile_properties(props) -> list[dict]:
    """Checks on one place tile's properties that the schema cannot express (decision B4), as in TypeScript."""
    if not isinstance(props, Mapping):
        return []
    errors: list[dict] = []
    for k, v in props.items():
        if isinstance(v, str) and has_forbidden_chars(v):
            errors.append(_error("forbidden-character", f"/{k}", "control or bidirectional override character"))
        if k in ("f", "t") and _is_number(v) and not math.isfinite(v):
            errors.append(_error("interval-order", f"/{k}", f"{v} is not a finite number"))
    f, t = props.get("f"), props.get("t")
    if _finite(f) and _finite(t) and not f < t:
        errors.append(_error("interval-order", "", f"f {f} is not before t {t}"))
    return errors


def validate_place_tile_properties(props) -> list[dict]:
    """Validates the properties of one feature of the places archive: the schema, then the code checks."""
    errors = [_error("schema", _pointer("", e.absolute_path), e.message) for e in _validator("PlaceTileProperties").iter_errors(props)]
    return errors + check_place_tile_properties(props)
