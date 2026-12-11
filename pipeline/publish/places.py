"""The places archive, `places.pmtiles` (issue #53, PR 3; decision B4; design 3.5; #48 `PlaceTileProperties`).

**What is published.** Every place with at least one published event (`shards.Details.published`): the
same set the detail shards hold.

**One point layer, `places`, at zoom 11 only** (`PLACE_TILE_MIN_ZOOM`). MapLibre overzooms the zoom-11
tiles past it, and the app draws nothing below it. GDAL's PMTiles driver writes the archive, as it writes
the polity tiles, so the determinism test compares it decoded, not by bytes.

**Feature properties**, validated with `validate_place_tile_properties` before writing:

- `id`: the place ID;
- `n`: the English pick, the first label present in the order `en`, `mul`, the chain label, the
  earliest-edition label. After the label cut (design 3.10) a place holds at most one chain label, and an
  earliest-edition label only when it holds nothing else. A place whose only label is Italian takes it:
  that label is then its earliest, and only, edition (lead's decision of 2026-12-11);
- `n_lang`: the language of `n`, present only when it is not `en`;
- `n_it`: the Italian label, present only when the place has one;
- `type`: the place type, a slug;
- `f`, `t`: the start and end of the place's interval, each present only when the interval has it.

A place with no label at all fails the build (the schema forbids it, so this is a guard).

Messages give counts and the first error's kind and field, never an ID (decision B6).
"""

from collections import Counter
from pathlib import Path

import numpy as np
import shapely
from pyogrio.raw import write

from pipeline.events import labels
from pipeline.events.records import id_key
from pipeline.schema import validate_place_tile_properties

PATH = "places.pmtiles"
LAYER = "places"
ZOOM = 11  # PLACE_TILE_MIN_ZOOM in packages/schema/src/schemas.ts
FIELDS = ("id", "n", "n_lang", "n_it", "type", "f", "t")
NUMBERS = ("f", "t")


class PlacesError(Exception):
    pass


def english_pick(names: dict[str, str]) -> tuple[str, str] | None:
    """`(language, label)` of the name `n` shows: `en`, `mul`, the chain label, then the earliest-edition label,
    which for a place labelled only in Italian is `it`. None when the place has no label."""
    for lang in ("en", "mul", *labels.CHAIN):
        if lang in names:
            return lang, names[lang]
    edition = next((lang for lang in sorted(names) if lang not in labels.LANGUAGES), None)
    if edition is None and "it" in names:
        edition = "it"
    return (edition, names[edition]) if edition is not None else None


def properties(place: dict) -> dict | None:
    """The tile properties of one place, or None when it has no label."""
    names = place["names"]
    pick = english_pick(names)
    if pick is None:
        return None
    lang, name = pick
    props = {"id": place["id"], "n": name, "type": place["placeType"]}
    if lang != "en":
        props["n_lang"] = lang
    if "it" in names:
        props["n_it"] = names["it"]
    interval = place.get("interval") or {}
    if "start" in interval:
        props["f"] = interval["start"]
    if "end" in interval:
        props["t"] = interval["end"]
    return props


def features(places: list[dict]) -> list[tuple[list[float], dict]]:
    """`(coordinates, properties)` per place in ID order, validated. Fails with counts, never an ID."""
    ordered = sorted(places, key=lambda p: id_key(p["id"]))
    props = [properties(p) for p in ordered]
    unnamed = sum(p is None for p in props)
    if unnamed:
        raise PlacesError(f"{PATH}: {unnamed} places have no label, so n has nothing to show")
    errors = [(e, i) for i, p in enumerate(props) for e in validate_place_tile_properties(p)]
    if errors:
        (first, _), bad = errors[0], len({i for _, i in errors})
        raise PlacesError(f"{PATH}: {bad} place features fail the tile schema, the first {first['kind']} at "
                          f"'{first['path'] or '/'}'")
    return [(p["point"]["coordinates"], q) for p, q in zip(ordered, props)]


def write_tiles(path: Path, items: list[tuple[list[float], dict]]) -> None:
    """One point layer at zoom `ZOOM` only. A missing property is written as null, which GDAL leaves out of
    the tile."""
    geometries = shapely.to_wkb(np.array([shapely.Point(*xy) for xy, _ in items], dtype=object))
    fields = [np.array([p.get(k, np.nan) for _, p in items], dtype=np.float64) if k in NUMBERS
              else np.array([p.get(k) for _, p in items], dtype=object) for k in FIELDS]
    path.parent.mkdir(parents=True, exist_ok=True)
    write(str(path), geometries, fields, list(FIELDS), layer=LAYER, driver="PMTiles", geometry_type="Point",
          crs="EPSG:4326", encoding="UTF-8",
          dataset_options={"MINZOOM": str(ZOOM), "MAXZOOM": str(ZOOM), "NAME": LAYER})


def publish(out: Path, places: list[dict]) -> dict:
    """Writes `out/places.pmtiles` for the published places. Returns counts for the report.

    GDAL cannot write an archive with no feature, so with no place nothing is written; `guard.check_places`
    then fails the build. Only unit tests of the event files publish no place."""
    items = features(places)
    if items:
        write_tiles(out / PATH, items)
    props = [p for _, p in items]
    return {
        "places": len(items),
        "notEnglish": sum("n_lang" in p for p in props),
        "byLanguage": dict(sorted(Counter(p["n_lang"] for p in props if "n_lang" in p).items())),
        "italian": sum("n_it" in p for p in props),
        "italianOnly": sum(p.get("n_lang") == "it" for p in props),
        "bytes": (out / PATH).stat().st_size if items else 0,
    }
