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


def _walk_value(value, path: str, errors: list[dict], url_keys) -> None:
    """The checks every value gets, wherever it sits: forbidden characters, finite numbers, interval order, point range, https links."""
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
            _walk_value(v, f"{path}/{i}", errors, url_keys)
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
        if k in url_keys and isinstance(v, str) and not HTTPS_URL.search(v):
            errors.append(_error("url-not-https", f"{path}/{k}", "URL must be https:// with a host"))
        _walk_value(v, f"{path}/{k}", errors, url_keys)


def check_records(kind: str, records: list) -> list[dict]:
    """Checks a JSON Schema cannot express. Runs on every record, whether or not it passed the schema."""
    errors: list[dict] = []

    def walk(value, path: str) -> None:
        _walk_value(value, path, errors, URL_KEYS)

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


# Fields of the deep-time files that hold a link a reader may follow (#252).
FILE_URL_KEYS = {"doi", "licenseUrl", "sourceUrl", "objectUrl"}
# In a record `basis` is a link (a review entry's evidence); in the flows file it is a word (`endpoints`), so the file walk leaves it out (#270).
FILE_LINK_KEYS = (URL_KEYS | FILE_URL_KEYS) - {"basis"}


def _plain(v) -> str:
    """A whole number as JavaScript writes it: `5.0` is `5`."""
    return str(int(v)) if isinstance(v, float) and v.is_integer() else str(v)


def validate_file(name: str, doc) -> list[dict]:
    """Validates one deep-time file (#252): the schema named `name`, then the code checks of `check_file`."""
    errors = [_error("schema", _pointer("", e.absolute_path), e.message) for e in _validator(name).iter_errors(doc)]
    return errors + check_file(name, doc)


def check_file(name: str, doc) -> list[dict]:
    """The code checks of a deep-time file, as `checkFile` in TypeScript: the walk of `check_records` (with the
    links of `FILE_URL_KEYS`), then the rules of each file. Paths start at the document, for example `/slices/3`.
    Error kinds: `file-order`, `file-reference`, `duplicate-id`, `interval-order`, `coordinate-range`, `ring-open`, `cell-id`, `count-sum`, `journey-cite`, `certainty-basis`."""
    errors: list[dict] = []
    _walk_value(doc, "", errors, FILE_LINK_KEYS)
    if not isinstance(doc, Mapping):
        return errors
    if name == "PaleoIndex":
        _check_paleo_index(doc, errors)
    if name == "PaleoSlice":
        _check_paleo_slice(doc, errors)
    if name == "CosmosEpochs":
        _check_cosmos_epochs(doc, errors)
    if name == "FossilOccurrences":
        _check_fossils(doc, errors)
    if name == "FirstAppearances":
        _check_first_appearances(doc, errors)
    if name == "DressShard":
        _check_dress(doc, errors)
    if name == "Flows":
        _check_flows(doc, errors)
    if name == "Roads":
        _check_roads(doc, errors)
    if name == "Journey":
        _check_journey(doc, errors)
    if name == "JourneyIndex":
        _check_journey_index(doc, errors)
    return errors


def _objects(v) -> list[tuple[int, Mapping]]:
    return [(i, x) for i, x in enumerate(v) if isinstance(x, Mapping)] if isinstance(v, list) else []


def _check_paleo_index(doc: Mapping, errors: list[dict]) -> None:
    models: dict[str, Mapping] = {}
    for i, m in enumerate(doc.get("models") if isinstance(doc.get("models"), list) else []):
        if not isinstance(m, Mapping) or not isinstance(m.get("id"), str):
            continue
        if m["id"] in models:
            errors.append(_error("duplicate-id", f"/models/{i}/id", f"{m['id']} is listed twice"))
        models[m["id"]] = m
        if _finite(m.get("fromMa")) and _finite(m.get("toMa")) and m["fromMa"] > m["toMa"]:
            errors.append(_error("interval-order", f"/models/{i}", f"fromMa {_plain(m['fromMa'])} is after toMa {_plain(m['toMa'])}"))
    last = None
    seen_age: dict[float, int] = {}
    for i, s in enumerate(doc.get("slices") if isinstance(doc.get("slices"), list) else []):
        if not isinstance(s, Mapping) or not _finite(s.get("ageMa")) or not isinstance(s.get("model"), str):
            continue
        age, model = s["ageMa"], s["model"]
        m = models.get(model)
        if m is None:
            errors.append(_error("file-reference", f"/slices/{i}/model", f"{model} is not in models"))
        elif _finite(m.get("fromMa")) and _finite(m.get("toMa")) and (age < m["fromMa"] or age > m["toMa"]):
            errors.append(_error("file-reference", f"/slices/{i}/ageMa",
                                 f"{_plain(age)} Ma is outside {model} ({_plain(m['fromMa'])} to {_plain(m['toMa'])} Ma)"))
        path = s.get("path")
        if isinstance(path, str) and path != f"paleo/{model}/{_plain(age)}.json":
            errors.append(_error("file-reference", f"/slices/{i}/path", f"{path} is not paleo/{model}/{_plain(age)}.json"))
        if age in seen_age:
            errors.append(_error("duplicate-id", f"/slices/{i}/ageMa", f"{_plain(age)} Ma also at /slices/{seen_age[age]}"))
        else:
            seen_age[age] = i
        if last is not None and (age < last[0] or (age == last[0] and model < last[1])):
            errors.append(_error("file-order", f"/slices/{i}", "slices are not sorted by age, then model"))
        last = (age, model)


def _check_paleo_slice(doc: Mapping, errors: list[dict]) -> None:
    geometry = doc.get("geometry")
    if not isinstance(geometry, Mapping) or not isinstance(geometry.get("coordinates"), list):
        return
    for i, polygon in enumerate(geometry["coordinates"]):
        if not isinstance(polygon, list):
            continue
        for j, ring in enumerate(polygon):
            if not isinstance(ring, list):
                continue
            path = f"/geometry/coordinates/{i}/{j}"
            for k, p in enumerate(ring):
                if isinstance(p, list) and len(p) >= 2 and _finite(p[0]) and _finite(p[1]) and (p[0] < -180 or p[0] > 180 or p[1] < -90 or p[1] > 90):
                    errors.append(_error("coordinate-range", f"{path}/{k}", f"[{p[0]}, {p[1]}] is outside ±180, ±90"))
            # Compared as numbers: `5` and `5.0`, `0` and `-0.0` are the same position, as in TypeScript.
            if ring and not (isinstance(ring[0], list) and isinstance(ring[-1], list) and len(ring[0]) >= 2 and len(ring[-1]) >= 2
                             and ring[0][0] == ring[-1][0] and ring[0][1] == ring[-1][1]):
                errors.append(_error("ring-open", path, "a ring ends where it starts"))


def _check_cosmos_epochs(doc: Mapping, errors: list[dict]) -> None:
    rows: dict[str, int] = {}
    last = float("-inf")
    first = _objects(doc.get("rows"))[:1]
    if first and _is_number(first[0][1].get("ageAfterBigBangYears")) and first[0][1]["ageAfterBigBangYears"] != 0:
        errors.append(_error("file-order", "/rows/0", "the first row is not the Big Bang (age 0)"))
    for i, r in _objects(doc.get("rows")):
        if isinstance(r.get("id"), str):
            if r["id"] in rows:
                errors.append(_error("duplicate-id", f"/rows/{i}/id", f"{r['id']} also at /rows/{rows[r['id']]}"))
            else:
                rows[r["id"]] = i
        age = r.get("ageAfterBigBangYears")
        if _is_number(age):
            if age < last:
                errors.append(_error("file-order", f"/rows/{i}", "rows are not in time order"))
            last = max(last, age)
    images: set[str] = set()
    for i, im in _objects(doc.get("images")):
        if isinstance(im.get("id"), str):
            if im["id"] in images:
                errors.append(_error("duplicate-id", f"/images/{i}/id", f"{im['id']} is listed twice"))
            images.add(im["id"])
        if isinstance(im.get("rowId"), str) and im["rowId"] not in rows:
            errors.append(_error("file-reference", f"/images/{i}/rowId", f"{im['rowId']} is not a row"))


def _is_int(v) -> bool:
    return _finite(v) and float(v).is_integer()


def _check_journey(doc: Mapping, errors: list[dict]) -> None:
    """A journey step that has a note cites at least one record (#271), as `checkJourney` in TypeScript."""
    for i, s in _objects(doc.get("steps")):
        if "note" in s and not (isinstance(s.get("cites"), list) and s["cites"]):
            errors.append(_error("journey-cite", f"/steps/{i}", "a step with a note cites no record"))


def _check_journey_index(doc: Mapping, errors: list[dict]) -> None:
    """The journey list is sorted by `id`, one row per path (#271), as `checkJourneyIndex` in TypeScript."""
    previous = None
    for i, j in _objects(doc.get("journeys")):
        if not isinstance(j.get("id"), str):
            continue
        if previous == j["id"]:
            errors.append(_error("duplicate-id", f"/journeys/{i}/id", f"{j['id']} is listed twice"))
        elif previous is not None and previous > j["id"]:
            errors.append(_error("file-order", f"/journeys/{i}", "journeys are not sorted by id"))
        previous = j["id"]
        if _finite(j.get("firstYear")) and _finite(j.get("lastYear")) and j["firstYear"] > j["lastYear"]:
            errors.append(_error("interval-order", f"/journeys/{i}", f"firstYear {j['firstYear']} is after lastYear {j['lastYear']}"))


def _check_first_appearances(doc: Mapping, errors: list[dict]) -> None:
    """The first-appearance file's rules (#247), as `checkFirstAppearances` in TypeScript."""
    seen: set[str] = set()

    def once(value, path: str) -> None:
        if isinstance(value, str):
            if value in seen:
                errors.append(_error("duplicate-id", path, f"{value} is listed twice"))
            seen.add(value)

    last = None
    for i, a in _objects(doc.get("appearances")):
        path = f"/appearances/{i}"
        once(a.get("id"), f"{path}/id")
        top, bottom = a.get("firstMaxMa"), a.get("firstMinMa")
        if _finite(top) and _finite(bottom):
            if bottom > top:
                errors.append(_error("interval-order", path, f"firstMinMa {_plain(bottom)} is above firstMaxMa {_plain(top)}"))
            key = (-top, -bottom, str(a.get("id")))
            if last is not None and last >= key:
                errors.append(_error("file-order", path, "appearances are not sorted by age, oldest first"))
            last = key
        place = a.get("place")
        if not isinstance(place, Mapping):
            continue
        span = place.get("rangeMa") if isinstance(place.get("rangeMa"), list) else []
        if len(span) >= 2 and _finite(span[0]) and _finite(span[1]) and span[1] > span[0]:
            errors.append(_error("interval-order", f"{path}/place/rangeMa", f"{_plain(span[1])} is above {_plain(span[0])}"))
        last_age = float("-inf")
        for j, s in enumerate(place.get("slices") if isinstance(place.get("slices"), list) else []):
            if not isinstance(s, list) or not s or not _finite(s[0]):
                continue
            if not s[0] > last_age:
                errors.append(_error("file-order", f"{path}/place/slices/{j}", "slices are not youngest first, or one age repeats"))
            last_age = s[0]
    last_event = None
    for i, e in _objects(doc.get("extinctions")):
        once(e.get("id"), f"/extinctions/{i}/id")
        if not _finite(e.get("ageMa")):
            continue
        key = (-e["ageMa"], str(e.get("id")))
        if last_event is not None and last_event >= key:
            errors.append(_error("file-order", f"/extinctions/{i}", "extinctions are not sorted by age, oldest first"))
        last_event = key


def _check_fossils(doc: Mapping, errors: list[dict]) -> None:
    """The fossil file's rules (#252), as `checkFossils` in TypeScript."""
    grid = doc.get("grid") if isinstance(doc.get("grid"), Mapping) else {}
    degrees, size = grid.get("widthDegreesAtEquator"), grid.get("cellSize")
    width = round(360 / degrees) if _finite(degrees) and degrees > 0 else None
    max_row = math.ceil(1 / (1.5 * size)) + 1 if _finite(size) and size > 0 else None
    models = doc.get("models") if isinstance(doc.get("models"), Mapping) else {}
    previous = None
    for i, s in _objects(doc.get("stages")):
        if _finite(s.get("bAge")) and _finite(s.get("tAge")) and not s["bAge"] > s["tAge"]:
            errors.append(_error("interval-order", f"/stages/{i}", f"bAge {s['bAge']} is not above tAge {s['tAge']}"))
        if previous is not None and _finite(previous.get("tAge")) and _finite(s.get("bAge")) and not previous["tAge"] >= s["bAge"]:
            errors.append(_error("file-order", f"/stages/{i}", "stages are not oldest first, or they overlap"))
        previous = s
        last_age = float("-inf")
        for j, w in _objects(s.get("slices")):
            path = f"/stages/{i}/slices/{j}"
            if _finite(w.get("ageMa")):
                if not w["ageMa"] > last_age:
                    errors.append(_error("file-order", path, "slices are not youngest first, or one age repeats"))
                last_age = w["ageMa"]
            if isinstance(w.get("model"), str) and w["model"] not in models:
                errors.append(_error("file-reference", f"{path}/model", f"{w['model']} is not in models"))
            total, last = 0, None
            for k, c in enumerate(w.get("cells") if isinstance(w.get("cells"), list) else []):
                if not isinstance(c, list) or len(c) < 3 or not all(_is_int(v) for v in c[:3]):
                    continue
                q, r, n = (int(v) for v in c[:3])
                total += n
                if width and width > 0 and ((2 * q + r + width) // (2 * width) != 0 or (max_row is not None and abs(r) > max_row)):
                    errors.append(_error("cell-id", f"{path}/cells/{k}", f"[{q}, {r}] is not the canonical id of a cell"))
                if last is not None and not (last[0] < q or (last[0] == q and last[1] < r)):
                    errors.append(_error("file-order", f"{path}/cells/{k}", "cells are not sorted by q, then r, or one repeats"))
                last = (q, r)
            if _finite(w.get("occurrences")) and isinstance(w.get("cells"), list) and w["occurrences"] != total:
                errors.append(_error("count-sum", f"{path}/occurrences", f"{_plain(w['occurrences'])} is not the sum of the cells, {total}"))


# Era bounds in the museum's years, [from, to); the same table as `pipeline/dress/eras.py` and `DRESS_BOUNDS` in checks.ts.
_DRESS_BOUNDS = {"before-0": (float("-inf"), 0), "0-1000": (0, 1000), "1000-1500": (1000, 1500), "1500-1800": (1500, 1800),
                 "1800-on": (1800, float("inf"))}
_DRESS_SOURCE_OF = {"met": "src:met-open-access", "cleveland": "src:cleveland-open-access"}
# Per museum key: its name, the hosts of its object pages and the licence its records carry (as `DRESS_MUSEUM` in checks.ts).
_DRESS_MUSEUM = {"met": ("The Metropolitan Museum of Art", ("www.metmuseum.org",), "CC0-1.0"),
                 "cleveland": ("The Cleveland Museum of Art", ("clevelandart.org", "www.clevelandart.org"), "CC0-1.0")}
_DRESS_LICENCE_URL = {"CC0-1.0": "https://creativecommons.org/publicdomain/zero/1.0/",
                      "LicenseRef-PublicDomain": "https://creativecommons.org/publicdomain/mark/1.0/"}


def _check_dress(doc: Mapping, errors: list[dict]) -> None:
    """A clothing shard's rules (#280), as `checkDress` in TypeScript."""
    era = doc.get("era")
    bounds = _DRESS_BOUNDS.get(era) if isinstance(era, str) else None
    seen: dict[str, int] = {}
    used: set[str] = set()
    last = ""
    for i, it in _objects(doc.get("items")):
        path = f"/items/{i}"
        if not isinstance(it.get("id"), str):
            continue
        ident = it["id"]
        if ident in seen:
            errors.append(_error("duplicate-id", f"{path}/id", f"{ident} also at /items/{seen[ident]}"))
        else:
            seen[ident] = i
        if ident < last:
            errors.append(_error("file-order", path, "items are not sorted by id"))
        last = ident
        src, _, num = ident.partition(":")
        if isinstance(it.get("source"), str):
            used.add(it["source"])
            if it["source"] != _DRESS_SOURCE_OF.get(src):
                errors.append(_error("file-reference", f"{path}/source", f"{it['source']} is not the source of {ident}"))
        museum = _DRESS_MUSEUM.get(src)
        if museum:
            if isinstance(it.get("museum"), str) and it["museum"] != museum[0]:
                errors.append(_error("file-reference", f"{path}/museum", f"{it['museum']} is not the museum of {ident}"))
            url = it.get("objectUrl")
            if isinstance(url, str) and (url.split("/") + ["", "", ""])[2] not in museum[1]:
                errors.append(_error("file-reference", f"{path}/objectUrl", f"{url} is not a page of {museum[0]}"))
            if isinstance(it.get("license"), str) and it["license"] != museum[2]:
                errors.append(_error("file-reference", f"{path}/license", f"{it['license']} is not the licence of {src} records"))
        if isinstance(it.get("license"), str) and isinstance(it.get("licenseUrl"), str) and _DRESS_LICENCE_URL.get(it["license"]) != it["licenseUrl"]:
            errors.append(_error("file-reference", f"{path}/licenseUrl", f"{it['licenseUrl']} is not the page of {it['license']}"))
        for key, px in (("thumb", 240), ("image", 960)):
            want = f"img/{src}-{num}-{px}.webp"
            if isinstance(it.get(key), str) and it[key] != want:
                errors.append(_error("file-reference", f"{path}/{key}", f"{it[key]} is not {want}"))
        d = it.get("date")
        if isinstance(d, Mapping) and _finite(d.get("begin")) and _finite(d.get("end")):
            if d["begin"] > d["end"]:
                errors.append(_error("interval-order", f"{path}/date", f"begin {_plain(d['begin'])} is after end {_plain(d['end'])}"))
            elif bounds:
                mid = (d["begin"] + d["end"]) / 2
                if not (bounds[0] <= mid < bounds[1]):
                    errors.append(_error("file-reference", f"{path}/date",
                                         f"{_plain(d['begin'])} to {_plain(d['end'])} is not in the era {era}"))
    sources = doc.get("sources")
    if isinstance(sources, list) and (len(sources) != len(used) or not all(isinstance(s, str) and s in used for s in sources)):
        errors.append(_error("file-reference", "/sources", "sources are not exactly the sources of the items"))
    if _finite(doc.get("eligible")) and isinstance(doc.get("items"), list) and doc["eligible"] < len(doc["items"]):
        errors.append(_error("file-reference", "/eligible", "eligible is below the number of items"))


def _check_roads(doc: Mapping, errors: list[dict]) -> None:
    """The roads file's rules (#270 PR 3), as `checkRoads` in TypeScript."""
    sources: set[str] = set()
    for i, s in _objects(doc.get("sources")):
        if isinstance(s.get("id"), str):
            if s["id"] in sources:
                errors.append(_error("duplicate-id", f"/sources/{i}/id", f"{s['id']} is listed twice"))
            sources.add(s["id"])
    span = doc.get("span") if isinstance(doc.get("span"), Mapping) else None
    ids: set = set()
    last = -1
    for i, r in enumerate(doc.get("roads") if isinstance(doc.get("roads"), list) else []):
        if not isinstance(r, list) or len(r) < 8:
            continue
        path = f"/roads/{i}"
        rid, dating, t0, t1, lines = r[0], r[4], r[5], r[6], r[7]
        if _finite(rid):
            if rid in ids:
                errors.append(_error("duplicate-id", f"{path}/0", f"{_plain(rid)} is listed twice"))
            ids.add(rid)
            if rid < last:
                errors.append(_error("file-order", path, "roads are not sorted by id"))
            last = rid
        if _finite(t0) and _finite(t1) and not t0 < t1:
            errors.append(_error("interval-order", path, f"t0 {_plain(t0)} is not before t1 {_plain(t1)}"))
        if span is not None and dating == "span" and (t0 != span.get("t0") or t1 != span.get("t1")):
            errors.append(_error("file-reference", f"{path}/4", "a road dated by span does not carry the span of the file"))
        for j, line in enumerate(lines if isinstance(lines, list) else []):
            for k, p in enumerate(line if isinstance(line, list) else []):
                if isinstance(p, list) and len(p) >= 2 and _finite(p[0]) and _finite(p[1]) and (p[0] < -180 or p[0] > 180 or p[1] < -90 or p[1] > 90):
                    errors.append(_error("coordinate-range", f"{path}/7/{j}/{k}", f"[{p[0]}, {p[1]}] is outside ±180, ±90"))


def _check_periods(f: Mapping, s: Mapping, path: str, errors: list[dict]) -> None:
    """`flow-periods` (#270), as `checkPeriods` in TypeScript."""
    trade, periods = f.get("kind") == "trade", s.get("periods")
    if trade != ("periods" in s):
        errors.append(_error("flow-periods", path, "a trade segment needs periods" if trade else "only a trade segment has periods"))
        return
    if not isinstance(periods, list) or not periods or not all(isinstance(p, list) and len(p) == 3 and all(_finite(x) for x in p) for p in periods):
        return
    wrong = next((k for k, p in enumerate(periods) if not p[0] < p[1] or p[2] < 1 or (k > 0 and p[0] <= periods[k - 1][0])), None)
    if wrong is not None:
        errors.append(_error("flow-periods", f"{path}/periods/{wrong}", "a period needs t0 before t1, a voyage, and a later t0 than the one before"))
    elif s.get("t0") != periods[0][0] or s.get("t1") != max(p[1] for p in periods):
        errors.append(_error("flow-periods", path, "the segment does not run from its first period to its last"))


def _check_flows(doc: Mapping, errors: list[dict]) -> None:
    """The flows file's rules (#270), as `checkFlows` in TypeScript."""
    sources: set[str] = set()
    for i, s in _objects(doc.get("sources")):
        if isinstance(s.get("id"), str):
            if s["id"] in sources:
                errors.append(_error("duplicate-id", f"/sources/{i}/id", f"{s['id']} is listed twice"))
            sources.add(s["id"])
    ids: dict[str, str] = {}
    last = None
    for i, f in _objects(doc.get("flows")):
        if isinstance(f.get("id"), str):
            if f["id"] in ids:
                errors.append(_error("duplicate-id", f"/flows/{i}/id", f"{f['id']} also at {ids[f['id']]}"))
            else:
                ids[f["id"]] = f"/flows/{i}"
        for j, s in _objects(f.get("segments")):
            path = f"/flows/{i}/segments/{j}"
            if isinstance(s.get("id"), str):
                if s["id"] in ids:
                    errors.append(_error("duplicate-id", f"{path}/id", f"{s['id']} also at {ids[s['id']]}"))
                else:
                    ids[s["id"]] = path
            if _finite(s.get("t0")) and _finite(s.get("t1")) and not s["t0"] < s["t1"]:
                errors.append(_error("interval-order", path, f"t0 {_plain(s['t0'])} is not before t1 {_plain(s['t1'])}"))
            if s.get("certainty") == "certain" and s.get("basis") in ("endpoints", "model"):
                errors.append(_error("certainty-basis", f"{path}/certainty", f"a segment on the basis {s['basis']} is never certain"))
            _check_periods(f, s, path, errors)
            if isinstance(s.get("sourceId"), str) and s["sourceId"] not in sources:
                errors.append(_error("file-reference", f"{path}/sourceId", f"{s['sourceId']} is not in sources"))
            for k, p in enumerate(s.get("line") if isinstance(s.get("line"), list) else []):
                if isinstance(p, list) and len(p) >= 2 and _finite(p[0]) and _finite(p[1]) and (p[0] < -360 or p[0] > 360 or p[1] < -90 or p[1] > 90):
                    errors.append(_error("coordinate-range", f"{path}/line/{k}", f"[{p[0]}, {p[1]}] is outside ±360, ±90"))
        for end in ("from", "to"):
            p = f[end].get("point") if isinstance(f.get(end), Mapping) else None
            if isinstance(p, list) and len(p) >= 2 and _finite(p[0]) and _finite(p[1]) and (p[0] < -180 or p[0] > 180 or p[1] < -90 or p[1] > 90):
                errors.append(_error("coordinate-range", f"/flows/{i}/{end}/point", f"[{p[0]}, {p[1]}] is outside ±180, ±90"))
        segments = _objects(f.get("segments"))
        first = segments[0][1] if segments else None
        if first is not None and _finite(first.get("t0")) and isinstance(f.get("id"), str):
            if last is not None and (first["t0"] < last[0] or (first["t0"] == last[0] and f["id"] < last[1])):
                errors.append(_error("file-order", f"/flows/{i}", "flows are not sorted by t0, then id"))
            last = (first["t0"], f["id"])
