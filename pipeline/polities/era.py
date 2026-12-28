"""Era archives, label points and border-change years from Cliopatria (design 3.5, 3.6, 3.10).

Each Cliopatria row becomes one geometry row with validity `[f, t)` in astronomical years
(`years.validity`). The row is copied into every era archive its validity overlaps, with `f`/`t` cut
to that era, so exactly one copy matches any year (INV-9, AC-22).

Outputs, under the build's data folder:

- `polities/era_<start>_<end>.pmtiles`: one vector-tile archive per era, layer `polities`.
- `polities/era_<start>_<end>.labels.json`: one label point per POLITY row per era (GeoJSON).
- `polities/index.json`: the eras and their files, for the app.
- `polities.changes.json`: the border-change years for the timeline (design 3.5, "Border-change years").

Every row carries its polity's colour slot `c` (`colour.py`) in tiles and label points.

The tiles carry only what the map draws, filters and outlines on, plus `i`, the row's position in the same
era's label points (#107). The label point holds the rest of the row that the panel shows, and `index.json`
holds the fields every row has in common (`ROW_FIELDS`). Written once per row instead of once in every tile
a row touches, they no longer take two-thirds of the tile bytes.

A RELATION row (`Row.relation`, such as "(Alliance between Han Dynasty and Xiongnu)") draws as a dashed
outline like any aggregate, but it is not the polity whose QID it carries (#108). Its tile row has no
entity ID `e` and no position `i`, and it has no label point, so neither a click nor a label lookup resolves it
to that polity.
"""

import dataclasses
import gzip
import json
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import shapely
from mapbox_vector_tile.Mapbox import vector_tile_pb2
from pmtiles.reader import MmapSource, all_tiles
from pyogrio.raw import write
from shapely.geometry import shape

from pipeline import canonical
from pipeline.fetch.sources import CLIOPATRIA_FILE, CLIOPATRIA_VERSION, find_file, read_geojson
from pipeline.schema import geo_key, is_geo_id, is_id, local_id, normalize_text, wd_id

from . import colour
from .years import astronomical, validity

DATASET = "cliopatria"
SOURCE_ID = "src:cliopatria"
# Cliopatria has no certainty field, so every row is approximate (design 3.3, gate decision D1).
STATUS = "approximate"
# Design 3.6: 3400 BCE, 0, 1000, 1500, 1800 and 2025, in astronomical years. 3400 BCE is -3399.
BOUNDARIES = (astronomical(-3400), 0, 1000, 1500, 1800, 2025)
FOLDER = "polities"
CHANGES_FILE = "polities.changes.json"
LAYER = "polities"
MINZOOM, MAXZOOM = 0, 7
# GDAL's PMTiles writer drops features from a tile larger than MAX_SIZE (default 500 kB), which lost
# 8% of the 1800-2025 rows at zoom 0. It warns only once per process, and not at all once MAX_SIZE is
# set, and its first reduction step already starts near 0.57 of the cap. So the cap stays at 5 MB and
# `check_tiles` keeps a wide margin below it: any compressed tile over TILE_LIMIT (1 MB, a fifth of the
# cap) fails the build, as does any tile-size warning GDAL does raise. Below MAXZOOM the writer
# simplifies instead, by 4 of a tile's 4096 units: half a pixel on a 512-pixel tile. Polygons smaller
# than that vanish at low zoom, as they would on screen; their label points stay (design 3.6).
TILE_OPTIONS = {"MAX_SIZE": "5000000", "SIMPLIFICATION": "4", "SIMPLIFICATION_MAX_ZOOM": "0"}
TILE_LIMIT = 1_000_000
# `check_tiles` fails the build when a row that covers more than this share of a tile is absent from it (#390).
# A smaller piece may vanish in the simplification.
MISSING_SHARE = 1e-3
EARTH_RADIUS = 6378137.0  # metres, the sphere of Web Mercator (EPSG:3857)
LABEL_DIGITS = 4
# Label points sit at the centre of the largest inscribed circle of the row's largest part, found to 0.01°.
LABEL_TOLERANCE = 0.01
# What a tile feature carries (#107): `i`, the row's position in its era's label points (`label_order`); the
# entity ID `e`, which the selection outline filters on; the cut validity `f`/`t` and `agg`, which the style
# filters on; and the colour slot `c`. A RELATION row has no `i` and no `e`.
TILE_FIELDS = ("i", "e", "f", "t", "agg", "c")
# What every row has in common, written once in `polities/index.json` instead of in every tile (#107).
ROW_FIELDS = {"status": STATUS, "ds": DATASET, "v": CLIOPATRIA_VERSION}
# What `publish` does to Cliopatria's data, as `Source.changes` codes (design 3.4, issue #34), in the
# order it does it. `publish` records each code when it runs the step and returns them in its report,
# and `sources.json` carries the recorded codes, so a step that did not run is never credited.
# - bce_to_astronomical: signed years (1 BCE = -1) to astronomical years (1 BCE = 0), `years.validity`.
# - make_valid: invalid geometries repaired with GEOS make_valid, polygonal parts only, `polygonal`. It runs on the
#   source shapes (`read_rows`) and again on the shapes that cross themselves once projected, `projected`.
# - duplicate_aggregates_dropped: an aggregate row with the same entity, validity and shape as a non-aggregate
#   row is not published, `settle_aggregates` (#39). Recorded only when a row was dropped.
# - aggregates_dissolved: parts of an aggregate row that share a border are merged into one shape, so the dashed
#   outline traces no internal border, `settle_aggregates` (#39). Recorded only when a shape changed.
# - label_points: one label point per row, from its largest part, `label_points`.
# - rounded: label point coordinates rounded to LABEL_DIGITS (4) decimals, `label_feature`.
# - clipped_to_eras: validity cut at the era BOUNDARIES, `cut`.
# - tiled: geometry cut into vector tiles for zoom MINZOOM to MAXZOOM, clipped to tile edges and snapped
#   to the 4096-unit grid, `write_tiles`.
# - simplified: simplified by 4 grid units below MAXZOOM (TILE_OPTIONS), `write_tiles`.
CHANGES = ("bce_to_astronomical", "make_valid", "duplicate_aggregates_dropped", "aggregates_dissolved",
           "label_points", "rounded", "clipped_to_eras", "tiled", "simplified")
# Two shapes are the same when the area of their symmetric difference is at most this share of the larger area.
# On the 2026-12-11 snapshot every count from 0 to 1e-4 is the same (381 duplicates), so the value is not a
# tuning knob: it only absorbs floating point noise.
SAME_SHAPE_TOLERANCE = 1e-6
# `shapely.union_all` snaps to this grid (degrees, about 1 cm) so borders that differ by float noise still merge.
DISSOLVE_GRID = 1e-7


class PolityError(Exception):
    pass


@dataclass(frozen=True)
class Row:
    id: str          # geo key over the source row
    entity: str      # wd:<QID>, or cliopatria:<Name> for the one row without a QID
    qid: str | None
    name: str
    f: int           # astronomical, inclusive
    t: int           # astronomical, exclusive
    agg: int         # 1 for aggregate rows such as "(Holy Roman Empire)": dashed outline only
    row_key: str     # Name|FromYear|ToYear as in the source
    area: int        # Cliopatria's Area column, km², rounded
    geometry: object  # shapely MultiPolygon
    colour: int = 0   # the polity's slot, set by `publish` from `colour.assign`
    member_of: tuple[str, ...] = ()   # Cliopatria `MemberOf`: names of the rows this one belongs to
    components: tuple[str, ...] = ()  # Cliopatria `Components`: names of the rows it groups
    relation: bool = False  # Cliopatria `Type` is RELATION (`is_relation`), not POLITY


def eras() -> list[tuple[int, int]]:
    return list(zip(BOUNDARIES, BOUNDARIES[1:]))


def era_name(start: int, end: int) -> str:
    return f"era_{start}_{end}"


def cut(f: int, t: int) -> list[tuple[int, int, int]]:
    """`(era index, f', t')` for every era `[f, t)` overlaps, with the validity cut to that era."""
    return [(i, max(f, a), min(t, b)) for i, (a, b) in enumerate(eras()) if f < b and t > a]


def polygonal(geom):
    """`make_valid`, then only the polygonal parts, as one MultiPolygon (None when nothing is left)."""
    valid = shapely.make_valid(geom)
    parts = [p for p in shapely.get_parts(valid) if p.geom_type in ("Polygon", "MultiPolygon")]
    polygons = [q for p in parts for q in shapely.get_parts(p)]
    polygons = [p for p in polygons if not p.is_empty and p.area > 0]
    return shapely.MultiPolygon(polygons) if polygons else None


RELATION = "RELATION"


def is_relation(properties: dict) -> bool:
    """Whether a Cliopatria row is a relation between polities (`Type` RELATION, such as "(Alliance between
    Gupta Empire and Vakataka Kingdom)"), not a polity (`Type` POLITY). A relation row carries one of its
    polities' QIDs. A parenthesised name does not make a relation: aggregates such as "(Holy Roman Empire)"
    are POLITY rows, and only the name decides `agg`. A relation row keeps its outline and colour slot, but
    its tile row has no entity ID and it has no label point (#108); the entity records of the detail shards
    (#53) read only POLITY rows."""
    return properties.get("Type") == RELATION


def names(value) -> tuple[str, ...]:
    """The names of a `;`-separated Cliopatria column (`MemberOf`, `Components`), normalised, blanks left out."""
    return tuple(n for part in (value or "").split(";") if (n := normalize_text(part).strip()))


def read_rows(path: Path) -> list[Row]:
    """Every Cliopatria row as a `Row`. Fails, naming the rows, on anything it cannot convert."""
    rows, problems, keys = [], [], {}
    for feature in read_geojson(path)["features"]:
        p = feature["properties"]
        name = normalize_text(p["Name"])
        where = f"{name} {p['FromYear']}..{p['ToYear']}"
        try:
            f, t = validity(p["FromYear"], p["ToYear"])
            qid = p.get("Wikidata") or None
            entity = wd_id(qid) if qid else local_id(DATASET, name)
            key = geo_key(DATASET, name, p["FromYear"], p["ToYear"])
            geometry = polygonal(shape(feature["geometry"]))
        except Exception as e:  # any failure is reported with the row it belongs to
            problems.append(f"{where}: {type(e).__name__}: {e}")
            continue
        if key in keys:
            problems.append(f"{where}: geo key {key} also belongs to {keys[key]}")
            continue
        keys[key] = where
        area = p.get("Area")
        if geometry is None:
            problems.append(f"{where}: no polygon left after make_valid")
        elif not isinstance(area, (int, float)) or not np.isfinite(area) or area < 0:
            problems.append(f"{where}: Area is {area!r}")
        elif not (is_geo_id(key) and is_id(entity)):
            problems.append(f"{where}: invalid ID {key} or {entity}")
        else:
            rows.append(Row(key, entity, qid, name, f, t, int(name.startswith("(") and name.endswith(")")),
                            f"{name}|{p['FromYear']}|{p['ToYear']}", round(area), geometry,
                            member_of=names(p.get("MemberOf")), components=names(p.get("Components")),
                            relation=is_relation(p)))
    if problems:
        raise PolityError(f"{len(problems)} Cliopatria rows cannot be published:\n  " + "\n  ".join(problems))
    lo, hi = min(r.f for r in rows), max(r.t for r in rows)
    if lo < BOUNDARIES[0] or hi > BOUNDARIES[-1]:
        raise PolityError(f"rows span [{lo}, {hi}), outside the eras [{BOUNDARIES[0]}, {BOUNDARIES[-1]})")
    return sorted(rows, key=lambda r: (r.f, r.id))


def same_shape(a, b) -> bool:
    """Whether two shapes are equal within `SAME_SHAPE_TOLERANCE` of the larger area."""
    return shapely.symmetric_difference(a, b).area <= SAME_SHAPE_TOLERANCE * max(a.area, b.area)


def dissolve(geometry):
    """The shape with parts that share a border merged (a union snapped to `DISSOLVE_GRID`), or the shape itself
    when no parts merge. It adds no geometry: the union covers the same area (design 3.6, #39)."""
    parts = shapely.get_parts(geometry)
    if len(parts) < 2:
        return geometry
    merged = polygonal(shapely.union_all(list(parts), grid_size=DISSOLVE_GRID))
    return merged if merged is not None and len(merged.geoms) < len(parts) else geometry


def settle_aggregates(rows: list[Row]) -> tuple[list[Row], dict[str, int]]:
    """What the map draws of the aggregate rows (`agg`, POLITY rows with a parenthesised name; RELATION rows are
    never matched, #108), and the counts (design 3.6, #39).

    1. An aggregate row is dropped when a non-aggregate POLITY row has the same entity, the same validity `[f, t)`
       and the same shape (`same_shape`): its dashed outline would only repeat that row's border.
    2. Every other aggregate row, RELATION rows included, has its parts that share a border merged (`dissolve`),
       so the outline shows no internal member border.

    Only the drawn rows change. The caller keeps every row for the entity records and the search, which resolve
    `MemberOf` and `Components` names against all of them."""
    members: dict[tuple, list[Row]] = {}
    for r in rows:
        if not r.agg and not r.relation:
            members.setdefault((r.entity, r.f, r.t), []).append(r)
    kept, dropped, dissolved, merged = [], 0, 0, 0
    for r in rows:
        if r.agg and not r.relation and any(same_shape(r.geometry, m.geometry) for m in members.get((r.entity, r.f, r.t), ())):
            dropped += 1
            continue
        if r.agg:
            geometry = dissolve(r.geometry)
            if geometry is not r.geometry:
                merged += len(r.geometry.geoms) - len(geometry.geoms)
                dissolved += 1
                r = dataclasses.replace(r, geometry=geometry)
        kept.append(r)
    counts = {"aggregateRows": sum(r.agg for r in rows), "dropped": dropped, "dissolved": dissolved, "partsMerged": merged,
              "published": sum(r.agg for r in kept)}
    return kept, counts


def italian_labels(raw: Path, lock: dict) -> dict[str, str]:
    """`{QID: Italian label}` from the snapshot's `wbgetentities` files (Wikidata, CC0)."""
    entry = next(e for e in lock["sources"] if e["id"] == "src:wikidata")
    labels = {}
    for f in sorted(entry["files"], key=lambda f: f["path"]):
        if Path(f["path"]).name.startswith("wbgetentities-"):
            entities = json.loads((raw / f["path"]).read_text(encoding="utf-8"))["entities"]
            for qid, entity in entities.items():
                value = ((entity.get("labels") or {}).get("it") or {}).get("value")
                if isinstance(value, str) and normalize_text(value).strip():
                    labels[qid] = normalize_text(value)
    return labels


def label_points(rows: list[Row]) -> np.ndarray:
    """One point per row: the centre of the largest inscribed circle of its largest part."""
    largest = []
    for r in rows:
        parts = shapely.get_parts(r.geometry)
        largest.append(parts[int(np.argmax(shapely.area(parts)))])
    circles = shapely.maximum_inscribed_circle(np.array(largest, dtype=object), LABEL_TOLERANCE)
    return shapely.get_point(circles, 0)


def entity_of(row: Row) -> str | None:
    """The tile row's entity ID `e`: None for a RELATION row, which GDAL then leaves out of the feature (#108)."""
    return None if row.relation else row.entity


def label_order(rows) -> list[Row]:
    """One era's POLITY rows in the order of its label points: largest area first, then ID. A tile row's `i`
    is its position here (#107). RELATION rows have no label point, so they are left out."""
    return sorted((r for r in rows if not r.relation), key=lambda r: (-r.area, r.id))


def mercator(degrees: np.ndarray) -> np.ndarray:
    """Longitude and latitude to Web Mercator metres, as GDAL projects them for the tiles."""
    lon, lat = np.radians(degrees[:, 0]), np.radians(degrees[:, 1])
    return np.column_stack([EARTH_RADIUS * lon, EARTH_RADIUS * np.log(np.tan(np.pi / 4 + lat / 2))])


def projected(rows: list[Row]) -> np.ndarray:
    """The rows' shapes in Web Mercator, valid there. A shape that is valid in degrees can cross itself once
    projected. GDAL cannot clip such a shape to a tile and leaves it out without a warning (#390)."""
    shapes = shapely.transform(np.array([r.geometry for r in rows], dtype=object), mercator)
    for i in np.flatnonzero(~shapely.is_valid(shapes)):
        shapes[i] = polygonal(shapes[i])
        if shapes[i] is None:
            raise PolityError(f"{rows[i].row_key}: no polygon is left in Web Mercator")
    return shapes


def write_tiles(path: Path, copies: list[tuple[Row, int, int]]) -> None:
    """One era archive from all of that era's row copies. GDAL names the layer `polities` and orders features
    its own way (design 3.5). A RELATION row's feature has no `e` key (`entity_of`) and no `i` key."""
    position = {r.id: i for i, r in enumerate(label_order(r for r, _, _ in copies))}
    shapes = projected([r for r, _, _ in copies])
    columns = {
        "i": [position.get(r.id, 0) for r, _, _ in copies], "e": [entity_of(r) for r, _, _ in copies],
        "f": [f for _, f, _ in copies], "t": [t for _, _, t in copies], "agg": [r.agg for r, _, _ in copies],
        "c": [r.colour for r, _, _ in copies],
    }
    fields = [np.array(columns[k], dtype=object if k == "e" else np.int32) for k in TILE_FIELDS]
    # GDAL leaves a masked value out of the feature, as it does the None `e` of a RELATION row.
    no_position = np.array([r.id not in position for r, _, _ in copies], dtype=bool)
    masks = [no_position if k == "i" else None for k in TILE_FIELDS]
    path.parent.mkdir(parents=True, exist_ok=True)
    write(str(path), shapely.to_wkb(shapes), fields, list(TILE_FIELDS), field_mask=masks, layer=LAYER, driver="PMTiles",
          geometry_type="MultiPolygon", crs="EPSG:3857", encoding="UTF-8",
          dataset_options={"MINZOOM": str(MINZOOM), "MAXZOOM": str(MAXZOOM), "NAME": LAYER, **TILE_OPTIONS})
    keys = [tuple((k, int(v) if k != "e" else v) for k, v in zip(TILE_FIELDS, values) if v is not None)
            for values in zip([position.get(r.id) for r, _, _ in copies], *(columns[k] for k in TILE_FIELDS[1:]))]
    check_tiles(path, shapes, keys, [r.row_key for r, _, _ in copies])


def tile_rows(data: bytes) -> Counter:
    """How many features of one tile carry each set of properties, as `((name, value), ...)` in TILE_FIELDS order."""
    tile = vector_tile_pb2.tile()
    tile.ParseFromString(gzip.decompress(data) if data[:2] == b"\x1f\x8b" else data)
    rows = Counter()
    for layer in tile.layers:
        values = [getattr(v, v.ListFields()[0][0].name) for v in layer.values]
        for feature in layer.features:
            props = {layer.keys[k]: values[v] for k, v in zip(feature.tags[::2], feature.tags[1::2])}
            rows[tuple((k, props[k]) for k in TILE_FIELDS if k in props)] += 1
    return rows


def check_tiles(path: Path, shapes: np.ndarray, keys: list[tuple], names: list[str]) -> None:
    """Fails when a compressed tile exceeds TILE_LIMIT, a margin far below the cap where GDAL drops features, or when
    a row that covers more than MISSING_SHARE of a tile is not in it (#390). `shapes` are the rows' shapes in Web
    Mercator, `keys` their tile properties (`tile_rows`), `names` what an error calls them. RELATION rows have no `i`,
    so some share a key: a lost one goes unseen in a tile where a smaller piece of a row with the same key is written."""
    written = {}
    with open(path, "rb") as fh:
        for (z, x, y), data in all_tiles(MmapSource(fh)):
            if len(data) > TILE_LIMIT:
                raise PolityError(f"{path.name}: tile {z}/{x}/{y} has {len(data):,} bytes, over the {TILE_LIMIT:,}-byte "
                                  f"margin below the {int(TILE_OPTIONS['MAX_SIZE']):,}-byte cap at which GDAL drops features")
            written[z, x, y] = tile_rows(data)
    half = np.pi * EARTH_RADIUS
    # Each step clips the pieces of one zoom to the four tiles below, so no step cuts a whole shape again.
    rows, pieces, x, y = np.arange(len(shapes)), shapes, np.zeros(len(shapes), int), np.zeros(len(shapes), int)
    for z in range(MAXZOOM + 1):
        side = 2 * half / 2 ** z
        if z:
            rows, pieces = np.repeat(rows, 4), np.repeat(pieces, 4)
            x = np.repeat(x * 2, 4) + np.tile([0, 1, 0, 1], len(x))
            y = np.repeat(y * 2, 4) + np.tile([0, 0, 1, 1], len(y))
        west, north = x * side - half, half - y * side
        pieces = shapely.intersection(pieces, shapely.box(west, north - side, west + side, north))
        keep = ~shapely.is_empty(pieces)
        rows, pieces, x, y = rows[keep], pieces[keep], x[keep], y[keep]
        large = shapely.area(pieces) > MISSING_SHARE * side ** 2
        expected = Counter((z, int(tx), int(ty), keys[i]) for i, tx, ty in zip(rows[large], x[large], y[large]))
        absent = [k for k, n in expected.items() if written.get(k[:3], Counter())[k[3]] < n]
        if absent:
            _, tx, ty, key = absent[0]
            rows_of_key = " or ".join(n for n, k in zip(names, keys) if k == key)
            raise PolityError(f"{path.name}: {len(absent)} rows are missing from zoom {z} tiles they cover, "
                              f"the first is {rows_of_key} in tile {z}/{tx}/{ty}")


def label_feature(row: Row, point, f: int, t: int, italian: dict[str, str]) -> dict:
    props = {"id": row.id, "e": row.entity, "n": row.name, "a": row.area, "f": f, "t": t, "agg": row.agg,
             "c": row.colour, "rk": row.row_key}
    if row.qid in italian:
        props["n_it"] = italian[row.qid]
    coords = canonical.round_coordinates([shapely.get_x(point), shapely.get_y(point)], LABEL_DIGITS)
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": coords}, "properties": props}


def change_years(rows: list[Row]) -> list[int]:
    """Every row's start year and the year after its last year, ascending (design 3.5)."""
    return sorted({r.f for r in rows} | {r.t for r in rows})


def publish(raw: Path, lock: dict, out: Path, rows: list[Row] | None = None,
            italian: dict[str, str] | None = None) -> dict:
    """Writes the era archives, label points, index and change years into `out`. Returns the report.
    `rows` and `italian` default to `read_rows` and `italian_labels` of `raw`; the build passes them in
    because the detail shards (#53) read the same rows and labels."""
    changes: list[str] = []
    rows = read_rows(find_file(raw, CLIOPATRIA_FILE)) if rows is None else rows
    changes += ["bce_to_astronomical", "make_valid"]  # read_rows: `validity` and `polygonal` on every row
    colouring = colour.assign(rows)
    colour.check(colouring, rows)
    # The colouring runs on every row, RELATION rows included, before they lose their entity ID: leaving
    # them out could reorder the greedy colouring and move POLITY slots (AC-29, #108).
    rows = [dataclasses.replace(r, colour=colouring.slots[r.entity]) for r in rows]
    italian = italian_labels(raw, lock) if italian is None else italian
    source_rows = rows
    rows, aggregates = settle_aggregates(rows)
    changes += [c for c, n in (("duplicate_aggregates_dropped", aggregates["dropped"]),
                               ("aggregates_dissolved", aggregates["dissolved"])) if n]
    points = label_points(rows)
    changes.append("label_points")
    per_era: list[list[tuple[Row, object, int, int]]] = [[] for _ in eras()]
    for row, point in zip(rows, points):
        for i, f, t in cut(row.f, row.t):
            per_era[i].append((row, point, f, t))
    changes.append("clipped_to_eras")
    index, report = [], []
    for (start, end), copies in zip(eras(), per_era):
        name = era_name(start, end)
        tiles, labels = f"{FOLDER}/{name}.pmtiles", f"{FOLDER}/{name}.labels.json"
        # A RELATION row has no label point: it would show the relation's name under a polity's ID (#108).
        # The order is `label_order`, so a tile row's `i` is its label point's position (#107).
        point = {r.id: (p, f, t) for r, p, f, t in copies}
        features = [label_feature(r, *point[r.id], italian) for r in label_order(r for r, *_ in copies)]
        (out / FOLDER).mkdir(parents=True, exist_ok=True)
        (out / labels).write_bytes(canonical.feature_lines(features))
        if features and "rounded" not in changes:
            changes.append("rounded")
        if copies:
            write_tiles(out / tiles, [(r, f, t) for r, _, f, t in copies])
            changes += [c for c in ("tiled", "simplified") if c not in changes]
        index.append({"start": start, "end": end, "rows": len(copies), "labels": labels,
                      **({"tiles": tiles} if copies else {})})
        report.append({"start": start, "end": end, "rows": len(copies),
                       "tilesBytes": (out / tiles).stat().st_size if copies else 0,
                       "labelsBytes": (out / labels).stat().st_size})
    canonical.write(out / FOLDER / "index.json", {
        "boundaries": list(BOUNDARIES), "eras": index, "layer": LAYER, "maxzoom": MAXZOOM, "minzoom": MINZOOM,
        "row": ROW_FIELDS, "source": SOURCE_ID,
    })
    canonical.write(out / CHANGES_FILE, change_years(rows))
    entities = {r.entity: r.qid for r in source_rows}
    return {
        "rows": len(source_rows), "aggregates": aggregates, "eras": report, "kinds": row_kinds(source_rows), "relations": relation_counts(rows, per_era), "changeYears": len(change_years(rows)),
        "entities": len(entities), "entitiesWithItalian": sum(q in italian for q in entities.values()),
        "rowsWithItalian": sum(r.qid in italian for r in source_rows),
        "colour": {"slots": colouring.used, "edges": colouring.edges, "conflicts": len(colouring.conflicts)},
        "changes": [c for c in CHANGES if c in changes],
    }


def row_kinds(rows: list[Row]) -> dict[str, int]:
    """Rows by Cliopatria `Type`, and the POLITY rows with a parenthesised name (aggregates, not relations)."""
    return {"polity": sum(not r.relation for r in rows), "relation": sum(r.relation for r in rows),
            "polityParenthesised": sum(not r.relation and r.agg == 1 for r in rows)}


def relation_counts(rows: list[Row], per_era: list[list[tuple[Row, object, int, int]]]) -> dict[str, int]:
    """What #108 leaves out: RELATION rows, their era copies (label points they no longer get), and the
    entities with both kinds of row. Tile rows and label points with a relation's entity ID are 0 by
    construction (`entity_of`, `publish`); `test_era.py` checks the written files."""
    relation = [r for r in rows if r.relation]
    polity_entities = {r.entity for r in rows if not r.relation}
    mixed = {r.entity for r in relation} & polity_entities
    return {"rows": len(relation), "labelPointsLeftOut": sum(r.relation for c in per_era for r, *_ in c),
            "mixedEntities": len(mixed), "mixedRows": sum(r.entity in mixed for r in relation),
            "mixedLabelPointsLeftOut": sum(r.relation and r.entity in mixed for c in per_era for r, *_ in c)}


def report_lines(report: dict) -> list[str]:
    k = report["kinds"]
    lines = [f"polities: {report['rows']} Cliopatria rows, {report['changeYears']} change years",
             f"  row types: {k['polity']} POLITY ({k['polityParenthesised']} with a parenthesised name), "
             f"{k['relation']} RELATION"]
    if "relations" in report:
        r = report["relations"]
        lines.append(f"  RELATION rows: {r['rows']} drawn as outlines without an entity ID or label point; "
                     f"{r['labelPointsLeftOut']} label points left out; {r['mixedEntities']} polities also have "
                     f"RELATION rows ({r['mixedRows']} rows, {r['mixedLabelPointsLeftOut']} label points)")
    for e in report["eras"]:
        lines.append(f"  era [{e['start']}, {e['end']}): {e['rows']} rows, tiles {e['tilesBytes']:,} B, "
                     f"labels {e['labelsBytes']:,} B")
    share = report["entitiesWithItalian"] / report["entities"] if report["entities"] else 0
    lines.append(f"  Italian names: {report['entitiesWithItalian']} of {report['entities']} polities ({share:.1%}), "
                 f"{report['rowsWithItalian']} of {report['rows']} rows")
    if "aggregates" in report:
        a = report["aggregates"]
        lines.append(f"  aggregate rows: {a['aggregateRows']} in the source, {a['dropped']} dropped as duplicates of a member row, "
                     f"{a['dissolved']} dissolved ({a['partsMerged']} parts merged), {a['published']} published")
    c = report["colour"]
    lines.append(f"  colours: {c['slots']} of {colour.SLOTS} slots, {c['edges']} neighbouring polity pairs, "
                 f"{c['conflicts']} conflicts")
    return lines
