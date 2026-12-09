"""Shared data records and identifiers, Python side (design 3.3).

The JSON Schemas are written by `npm run schema:emit` from `packages/schema/src/schemas.ts`.
This package validates against those copies and repeats the TypeScript code checks, so both
languages report the same error kinds for the shared fixtures in `packages/schema/fixtures`.
"""

from .ids import find_duplicate_ids, geo_key, is_geo_id, is_id, local_id, wd_id, wd_property_id
from .intervals import interval_end, intervals_intersect
from .text import has_forbidden_chars, normalize_text
from .validate import validate_document

__all__ = [
    "find_duplicate_ids", "geo_key", "has_forbidden_chars", "interval_end", "intervals_intersect",
    "is_geo_id", "is_id", "local_id",
    "normalize_text", "validate_document", "wd_id", "wd_property_id",
]
