"""Canonical JSON for every file the pipeline writes (design 3.5, Determinism).

Sorted keys, compact separators, UTF-8 without escaping (`"Đại Việt"` stays as written), LF line
ends, and no NaN or Infinity: `allow_nan=False` makes `json.dumps` raise instead. Coordinates are
rounded by `round_coordinates`, and `-0.0` becomes `0.0` so the sign of zero never changes a byte.
"""

import json
import zipfile
from pathlib import Path


def dumps(value) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def write(path: Path, value) -> None:
    """Writes `value` as canonical JSON plus a final newline."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes((dumps(value) + "\n").encode("utf-8"))


def feature_lines(features: list, extra: dict | None = None) -> bytes:
    """A GeoJSON FeatureCollection with one canonical feature per line. Still one valid JSON document."""
    head = {"type": "FeatureCollection", **(extra or {})}
    opening = dumps(head)[:-1] + ',"features":[\n'
    body = ",\n".join(dumps(f) for f in features)
    return (opening + body + "\n]}\n").encode("utf-8")


def entity_lines(entities: dict, extra: dict | None = None) -> bytes:
    """A `wbgetentities`-shaped document with one canonical entity per line, in key order."""
    rows = ",\n".join(f"{dumps(k)}:{dumps(entities[k])}" for k in sorted(entities))
    tail = "".join(f",{dumps(k)}:{dumps(v)}" for k, v in sorted((extra or {}).items()))
    return ('{"entities":{\n' + rows + "\n}" + tail + "}\n").encode("utf-8")


def write_zip(path: Path, member: str, data: bytes) -> None:
    """A one-member zip with a fixed timestamp and permissions, so equal data gives equal bytes."""
    path.parent.mkdir(parents=True, exist_ok=True)
    info = zipfile.ZipInfo(member, date_time=(1980, 1, 1, 0, 0, 0))
    info.compress_type = zipfile.ZIP_DEFLATED
    info.external_attr = 0o644 << 16
    with zipfile.ZipFile(path, "w") as z:
        z.writestr(info, data, compresslevel=9)


def _round(x: float, digits: int) -> float:
    r = round(float(x), digits)
    return 0.0 if r == 0 else r


def round_coordinates(coords, digits: int):
    """Rounds every number in a GeoJSON `coordinates` array; `-0.0` becomes `0.0`."""
    if isinstance(coords, (list, tuple)):
        return [round_coordinates(c, digits) for c in coords]
    return _round(coords, digits)


def round_geometry(geometry: dict | None, digits: int) -> dict | None:
    if geometry is None:
        return None
    if geometry["type"] == "GeometryCollection":
        return {"type": "GeometryCollection", "geometries": [round_geometry(g, digits) for g in geometry["geometries"]]}
    return {"type": geometry["type"], "coordinates": round_coordinates(geometry["coordinates"], digits)}
