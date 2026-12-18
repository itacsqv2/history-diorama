"""The paleogeography slices (issue #200, design 3.4, 3.5): present-day coastlines moved by a plate model.

    paleo/index.json              the models, the handover age and one entry per slice
    paleo/<model>/<age>.json      one slice: a GeoJSON Feature (MultiPolygon) for one age in Ma

Two models, one per age range (owner decision D3, 2026-12-17): Müller et al. 2019 owns 0 to 250 Ma every 5 Ma
(51 slices), Merdith et al. 2021 owns 260 to 1000 Ma every 10 Ma (75 slices). Müller owns 250 Ma, so exactly one
model answers for each age; `index.json` records the handover. Beyond 1 Ga no coastlines are claimed (D2).

What a slice shows. Both models move **present-day coastlines** with their plate rotations (the Müller data
says "present-day coastlines cookie-cut using the static polygons"; the Merdith coastline file is mainly for the
past 400 Ma). They are not ancient shorelines and carry no sea level. Every slice says so in its properties
(`kind`), and a Merdith slice older than 400 Ma carries `caveat: coastlines-before-400ma`. The screen text
(#201) must say the same.

Steps, all with the network blocked and every input checked against the lock before this runs:

1. pyGPlates reconstructs the model's coastline polygons to the age and cuts them at the dateline;
2. shapely simplifies each ring by 0.35 degrees (Douglas-Peucker, topology kept) and drops rings under
   0.5 square degrees;
3. coordinates are rounded to 1 decimal (0.1 degree, about 11 km), rings are oriented counter-clockwise, and the
   rings are sorted by their canonical text, so the bytes depend on nothing but the inputs (AC-20).

At those settings all 126 slices measured 8,846,644 B (Müller 3.80 MB, Merdith 5.05 MB, largest slice 100,916 B).
The fixtures build uses a small cut of the real models and a short schedule, a `schedule.json` beside each
model's files (`fixtures/raw/paleo/`).
"""

import json
from pathlib import Path

from shapely.geometry import Polygon
from shapely.geometry.polygon import orient

from . import canonical
from .fetch.paleo import MODELS as SOURCE_FILES, raw_path
from .fetch.sources import MERDITH_ID, MULLER_ID
from .schema import validate_file

FOLDER = "paleo"
INDEX = f"{FOLDER}/index.json"
SIMPLIFY_DEGREES = 0.35
MIN_RING_AREA = 0.5  # square degrees
DECIMALS = 1
# Müller answers 0 to 250 Ma and Merdith 260 to 1000 Ma, so no slice exists for 251 to 259 Ma. The data holds no
# rule for the gap (owner decision, #200 review): #201 shows the nearest slice and takes the older one on a tie,
# so 251 to 255 Ma shows Müller 250 and 256 to 259 Ma shows Merdith 260.
HANDOVER_MA = 250
KIND = "reconstructed present-day coastlines"
CAVEAT_BEFORE_400MA = "coastlines-before-400ma"
CHANGES = ("plate_reconstructed", "paleo_simplified")

# Per model: the schedule of the full build and the age range the published model covers.
MODELS = {
    "muller2019": {"source": MULLER_ID, "name": "Müller et al. 2019", "version": "v3.0",
                   "ages": tuple(range(0, 251, 5)), "range": (0, 250)},
    "merdith2021": {"source": MERDITH_ID, "name": "Merdith et al. 2021", "version": "v1.2.4",
                    "ages": tuple(range(260, 1001, 10)), "range": (0, 1000)},
}
MODEL_OF_SOURCE = {m["source"]: key for key, m in MODELS.items()}


class PaleoError(Exception):
    pass


def check_schema(name: str, doc: dict, where: str) -> None:
    """Stops the build when a file breaks its schema (#252). `name` is `PaleoSlice` or `PaleoIndex`."""
    errors = validate_file(name, doc)
    if errors:
        raise PaleoError(f"{where} breaks its {name} schema: " + "; ".join(f"{e['path']} {e['message']}" for e in errors[:3]))


def slice_path(model: str, age: int) -> str:
    return f"{FOLDER}/{model}/{age}.json"


def schedule(raw: Path, model: str) -> tuple[int, ...]:
    """The ages of `model`: the full schedule, or the `ages` of the `schedule.json` a fixtures cut keeps beside
    the model's files. Each age must lie in the model's published range."""
    meta = MODELS[model]
    path = raw / SOURCE_FILES[meta["source"]]["folder"] / "schedule.json"
    ages = tuple(meta["ages"])
    if path.is_file():
        ages = tuple(json.loads(path.read_text(encoding="utf-8"))["ages"])
    lo, hi = meta["range"]
    outside = [a for a in ages if not lo <= a <= hi]
    if not ages or outside:
        raise PaleoError(f"{model}: ages {outside or list(ages)} are outside the model's range {lo} to {hi} Ma")
    return ages


def input_files(raw: Path, model: str) -> tuple[Path, Path]:
    source = MODELS[model]["source"]
    files = []
    for key in ("coastlines", "rotations"):
        p = raw / raw_path(source, key)
        if not p.is_file():
            raise PaleoError(f"{p} is missing: the {MODELS[model]['name']} {key} file is part of the snapshot")
        files.append(p)
    return files[0], files[1]


def pygplates():
    try:
        import pygplates
    except ImportError as e:
        raise PaleoError("pyGPlates is not installed: run `pip install -r pipeline/requirements.txt` "
                         "(pygplates==1.1.0)") from e
    return pygplates


def reconstruct(coastlines: Path, rotations: Path, age: int) -> list[Polygon]:
    """The coastline polygons at `age` Ma, cut at the dateline, as lon/lat shapely polygons."""
    gp = pygplates()
    try:
        model = gp.RotationModel(str(rotations))
        features = gp.FeatureCollection(str(coastlines))
        reconstructed: list = []
        gp.reconstruct(features, model, reconstructed, float(age))
    except Exception as e:  # pyGPlates raises its own error classes (file format, time outside the model)
        raise PaleoError(f"pyGPlates failed at {age} Ma: {type(e).__name__}: {e}") from e
    wrapper = gp.DateLineWrapper()
    polygons = []
    for rfg in reconstructed:
        geometry = rfg.get_reconstructed_geometry()
        if not isinstance(geometry, gp.PolygonOnSphere):
            continue
        for wrapped in wrapper.wrap(geometry):
            points = [(p.get_longitude(), p.get_latitude()) for p in wrapped.get_exterior_points()]
            if len(points) >= 3:
                polygons.append(Polygon(points))
    if not polygons:
        raise PaleoError(f"{coastlines.name} reconstructs to no polygon at {age} Ma")
    return polygons


def rings(polygons: list[Polygon]) -> list[list[list[float]]]:
    """Simplified, rounded exterior rings, counter-clockwise and sorted by their canonical text.

    Interior rings are not kept, and the models have none to lose: the coastline files hold 2,460 (Müller) and
    2,937 (Merdith) geometries, all `pygplates.PolygonOnSphere`, which has an exterior ring only (a lake or
    inland sea is its own feature). Counted on the 2026-12-17 snapshot."""
    out = []
    for polygon in polygons:
        if not polygon.is_valid:
            polygon = polygon.buffer(0)
        simple = polygon.simplify(SIMPLIFY_DEGREES, preserve_topology=True)
        for part in ([simple] if simple.geom_type == "Polygon" else list(getattr(simple, "geoms", []))):
            if part.geom_type != "Polygon" or part.is_empty or part.area < MIN_RING_AREA:
                continue
            ring = []
            for x, y in orient(Polygon(part.exterior), 1.0).exterior.coords:
                point = [canonical._round(x, DECIMALS), canonical._round(y, DECIMALS)]
                if not ring or point != ring[-1]:
                    ring.append(point)
            if len(ring) >= 4 and ring[0] == ring[-1]:
                out.append(ring)
    out.sort(key=canonical.dumps)
    return out


def slice_document(model: str, age: int, polygons: list[Polygon]) -> dict:
    meta = MODELS[model]
    ring_list = rings(polygons)
    if not ring_list:
        raise PaleoError(f"{model} at {age} Ma keeps no coastline after simplification")
    properties = {"ageMa": age, "kind": KIND, "model": model, "modelName": meta["name"],
                  "modelVersion": meta["version"], "sourceId": meta["source"]}
    if model == "merdith2021" and age > 400:
        properties["caveat"] = CAVEAT_BEFORE_400MA
    return {"type": "Feature", "properties": properties,
            "geometry": {"type": "MultiPolygon", "coordinates": [[r] for r in ring_list]}}


def publish(raw: Path, out: Path) -> dict:
    """Writes every slice and `paleo/index.json` under `out`. Returns `{"slices", "bytes", "perModel"}`."""
    entries, per_model, models = [], {}, []
    for model, meta in MODELS.items():
        coastlines, rotations = input_files(raw, model)
        ages = schedule(raw, model)
        total = 0
        for age in ages:
            path = slice_path(model, age)
            document = slice_document(model, age, reconstruct(coastlines, rotations, age))
            check_schema("PaleoSlice", document, path)
            canonical.write(out / path, document)
            size = (out / path).stat().st_size
            total += size
            entries.append({"ageMa": age, "bytes": size, "model": model, "path": path})
        per_model[model] = {"slices": len(ages), "bytes": total}
        models.append({"fromMa": min(ages), "id": model, "kind": KIND, "name": meta["name"], "sourceId": meta["source"],
                       "toMa": max(ages), "version": meta["version"]})
    entries.sort(key=lambda e: (e["ageMa"], e["model"]))
    seen = [e["ageMa"] for e in entries]
    if len(set(seen)) != len(seen):
        raise PaleoError("two models answer for one age: " + ", ".join(str(a) for a in sorted(set(a for a in seen if seen.count(a) > 1))))
    index = {"schemaVersion": 1, "kind": "PaleoIndex", "handoverMa": HANDOVER_MA, "models": models, "slices": entries}
    check_schema("PaleoIndex", index, INDEX)
    canonical.write(out / INDEX, index)
    return {"slices": len(entries), "bytes": sum(e["bytes"] for e in entries) + (out / INDEX).stat().st_size,
            "perModel": per_model}


def report_line(report: dict) -> str:
    parts = ", ".join(f"{m} {v['slices']} slices {v['bytes']:,} B" for m, v in report["perModel"].items())
    return f"paleo/: {report['slices']} slices, {report['bytes']:,} B ({parts})"
