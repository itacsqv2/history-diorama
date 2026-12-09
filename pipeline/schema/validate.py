"""Document validation, identical in result kinds to `packages/schema/src/validate.ts` and `checks.ts`."""

import json
from collections.abc import Mapping
from functools import cache
from pathlib import Path

import re

from jsonschema import Draft202012Validator, ValidationError, validators

from .ids import find_duplicate_ids
from .text import has_forbidden_chars

SCHEMA_DIR = Path(__file__).resolve().parents[2] / "packages" / "schema" / "json"
URL_KEYS = {"url", "sourcePage"}
LICENSED_KINDS = {"Source", "MediaAsset", "TemporalGeometry"}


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
def _validator(name: str):
    schema = json.loads((SCHEMA_DIR / f"{name}.schema.json").read_text(encoding="utf-8"))
    Draft202012Validator.check_schema(schema)
    return _Validator(schema)


def _is_number(v) -> bool:
    # JSON numbers only: Python's bool is an int, JavaScript's is not.
    return type(v) in (int, float)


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
        if isinstance(value, list):
            for i, v in enumerate(value):
                walk(v, f"{path}/{i}")
            return
        if not isinstance(value, Mapping):
            return
        start, end = value.get("start"), value.get("end")
        if _is_number(start) and _is_number(end) and not start < end:
            errors.append(_error("interval-order", path, f"start {start} is not before end {end}"))
        c = value.get("coordinates")
        if value.get("type") == "Point" and isinstance(c, list) and len(c) >= 2 and _is_number(c[0]) and _is_number(c[1]):
            if c[0] < -180 or c[0] > 180 or c[1] < -90 or c[1] > 90:
                errors.append(_error("coordinate-range", f"{path}/coordinates", f"[{c[0]}, {c[1]}] is outside ±180, ±90"))
        for k, v in value.items():
            if k in URL_KEYS and isinstance(v, str) and not v.startswith("https://"):
                errors.append(_error("url-not-https", f"{path}/{k}", "URL must start with https://"))
            walk(v, f"{path}/{k}")

    for i, record in enumerate(records):
        path = f"/records/{i}"
        walk(record, path)
        if kind in LICENSED_KINDS and isinstance(record, Mapping):
            lic = record.get("license")
            if not isinstance(lic, str) or lic.strip() == "":
                errors.append(_error("licence-missing", f"{path}/license", "licence is missing or blank"))
    with_ids = [r if isinstance(r, Mapping) else {} for r in records]
    for d in find_duplicate_ids(with_ids):
        errors.append(_error("duplicate-id", f"/records/{d['second']}/id", f"{d['id']} also at /records/{d['first']}"))
    return errors


def validate_document(doc) -> list[dict]:
    """Validates one published file: the envelope, every record against its kind's schema, then the code checks."""
    envelope = list(_validator("Envelope").iter_errors(doc))
    if envelope:
        return [_error("schema", _pointer("", e.absolute_path), e.message) for e in envelope]
    kind, records = doc["kind"], doc["records"]
    record_validator = _validator(kind)
    errors = [
        _error("schema", _pointer(f"/records/{i}", e.absolute_path), e.message)
        for i, record in enumerate(records)
        for e in record_validator.iter_errors(record)
    ]
    return errors + check_records(kind, records)
