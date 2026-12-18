"""Fossil occurrence counts per geologic stage on a hex grid (issue #202, design 3.4, 3.5).

    pbdb/occurrences.json    for each Phanerozoic stage, the number of PBDB occurrences in each 3 degree hex cell

The Paleobiology Database (CC0) lists collections: a place, an age range and a number of occurrences each. The
build turns that list into counts a map can draw under the paleogeography slices of #200, in four steps. It runs
with the network blocked, on files the lock checks.

1. **Stage.** A collection goes to the stage that holds most of its age range (`max_ma` to `min_ma`); an exact tie
   goes to the older stage. This is PBDB's own `timerule=major`. A collection with a single age goes to the stage
   that holds it, and the older one when the age is a boundary. The stages are Macrostrat's international ages,
   Phanerozoic only (the same intervals the geologic time scale of #197 holds). A collection whose range lies mostly
   in the Precambrian is left out and counted. 36 percent of the placeable collections span more than one stage,
   so a stage count is the number of occurrences *dated to that stage by this rule*, not a record of when the
   animals lived there. The credits and the screen text say that.
2. **Place on the plate.** The present-day point gets a plate ID from the static polygons of the model, then the
   model's rotation moves it to the age of the slice the map draws for the stage's middle age (to 0.1 Ma): the
   nearest slice, the older one on a tie, within the model chosen at the middle age (`reconstruction_age`). The
   model is Müller et al. 2019 below 255 Ma (`SWITCH_MA`) and Merdith et al. 2021 from it, the model of the slice
   the map shows, with the same rotation files, so the fossils sit on the coastlines they are drawn with. Müller
   stops at 250 Ma, so its nearest slice for 251 to 254 Ma is the 250 Ma one. PBDB's own paleocoordinates
   (Wright, Scotese, Seton models) are not used. A point that lies in no static polygon, or whose plate has no
   rotation at that age, is left out and counted; it is never moved to the nearest plate.
3. **Hex cell.** The rotated point is rounded to 0.01 degree and binned on a pointy-top hexagonal grid over an
   equal-area cylindrical plane (x = longitude in radians, y = sine of latitude), with the hexagon width equal to
   3 degrees of longitude at the equator. The cell is `[q, r]` in axial coordinates (`CELL_SIZE`, `cell_of`);
   `cell_centre` is the inverse. All cells have the same area, 3 degrees at the equator being about 330 km.
4. **Count.** Each cell holds the sum of `n_occs` of its collections. Cells are sorted by `q`, then `r`, and the file
   is written canonically, so two builds are byte-identical (AC-20).

The build stops, and writes nothing, when the licence of `datainfo.json` is not CC0, a file differs from the lock,
a row has an age or a coordinate that is not a number, or the stage table is not the one this build expects.
"""

import csv
import json
import math
from pathlib import Path

from . import canonical, geologic, paleo
from .fetch import pbdb as source
from .fetch.paleo import raw_path
from .fetch.sources import MACROSTRAT_ID, MERDITH_ID, MULLER_ID, PBDB_ID

FOLDER = "pbdb"
OUTPUT = f"{FOLDER}/occurrences.json"
CHANGES = ("occurrences_binned",)
CELL_DEGREES = 3.0
DECIMALS = 2
MAX_NO_COUNT = 0.01  # the build fails when more than this share of the rows has no n_occs
GEOLOGIC = "geologic"  # where the snapshot keeps Macrostrat (`geologic/macrostrat/intervals-*.json`)
KIND = "occurrences dated to this stage"
#: x = longitude in radians, y = sine of latitude; a pointy-top hexagon of circumradius CELL_SIZE is
#: sqrt(3) * CELL_SIZE wide, which is CELL_DEGREES of longitude at the equator.
CELL_SIZE = math.radians(CELL_DEGREES) / math.sqrt(3)
SQRT3 = math.sqrt(3)


class PbdbError(Exception):
    pass


def models() -> dict:
    """The two plate models by the key the output uses, each with the snapshot paths of its rotation and static files."""
    return {"muller2019": {"source": MULLER_ID}, "merdith2021": {"source": MERDITH_ID}}


# The map shows the slice nearest to a date and takes the older one on a tie (#201), so a stage uses the model of the
# slice its middle age shows: Müller up to its last slice (250 Ma) plus the gap up to halfway to Merdith's first
# slice (260 Ma), Merdith from there. Owner decision on the #202 review.
SWITCH_MA = (max(paleo.MODELS["muller2019"]["ages"]) + min(paleo.MODELS["merdith2021"]["ages"])) / 2


def model_for(age: float) -> str:
    """The model of the slice the map shows at `age` Ma: Müller below 255 Ma, Merdith from 255 Ma (a tie goes older)."""
    return "muller2019" if age < SWITCH_MA else "merdith2021"


def reconstruction_age(age: float, model: str) -> float:
    """The age a stage is reconstructed at: the age of the slice the map draws for `age` Ma, the nearest slice of
    `model`, the older one on a tie (as #201 picks it). Müller's last slice is 250 Ma, so 251 to 254 Ma gives 250; a
    middle age of 265 is as far from Merdith's 260 as from 270 and gives 270."""
    return float(min(paleo.MODELS[model]["ages"], key=lambda slice_age: (abs(slice_age - age), -slice_age)))


# --- Stages -----------------------------------------------------------------------------------------

def read_stages(raw: Path) -> list[dict]:
    """The Phanerozoic stages, oldest first: Macrostrat's international ages that lie inside the Phanerozoic eon.
    The rows are checked by `pipeline.geologic` (licence, fields, unbroken boundaries)."""
    try:
        eons = geologic.read_rows(raw / GEOLOGIC, "eon")
        ages = geologic.read_rows(raw / GEOLOGIC, "age")
    except (geologic.GeologicError, OSError, json.JSONDecodeError) as e:
        raise PbdbError(f"the stage table cannot be read: {e}") from e
    base = [e["b_age"] for e in eons if e["name"] == "Phanerozoic"]
    if len(base) != 1:
        raise PbdbError("Macrostrat's eons do not hold exactly one Phanerozoic")
    stages = [{"id": f"gts:age:{geologic.slug(a['name'])}", "name": a["name"], "bAge": float(a["b_age"]),
               "tAge": float(a["t_age"])} for a in ages if a["b_age"] <= base[0]]
    stages.sort(key=lambda s: -s["bAge"])
    if not stages or stages[-1]["tAge"] != 0 or len({s["id"] for s in stages}) != len(stages):
        raise PbdbError("the Phanerozoic stages do not run to the present, or two share a name")
    for s in stages:
        s["mid"] = round((s["bAge"] + s["tAge"]) / 2, 1)
        s["model"] = model_for(s["mid"])
        s["at"] = reconstruction_age(s["mid"], s["model"])
    return stages


def stage_of(max_ma: float, min_ma: float, stages: list[dict]) -> tuple[dict | None, int]:
    """`(stage, stages touched)` for an age range. The stage holds most of the range; a tie goes to the older stage.
    `stage` is None when the range lies mostly before the first stage (the Precambrian)."""
    if max_ma < min_ma:
        raise PbdbError(f"the age range {max_ma} to {min_ma} Ma runs backwards")
    base = stages[0]["bAge"]
    if max_ma == min_ma:
        if max_ma > base:
            return None, 0
        # A single age: the stage that holds it, the older one on a boundary.
        for s in stages:  # oldest first
            if s["tAge"] <= max_ma <= s["bAge"]:
                return s, 1
        raise PbdbError(f"no stage holds {max_ma} Ma")
    best, best_overlap, touched = None, 0.0, 0
    for s in stages:  # oldest first, so a tie keeps the older stage
        # Rounded to a millionth of a million years: 517.3 - 511.7 against 511.7 - 506.5 is a tie to the eye, but
        # the floats differ in the last digit and would send the collection to the younger stage.
        overlap = round(min(max_ma, s["bAge"]) - max(min_ma, s["tAge"]), 6)
        if overlap > 0:
            touched += 1
            if overlap > best_overlap:
                best, best_overlap = s, overlap
    before = round(max(0.0, max_ma - base), 6)
    if best is None or before >= best_overlap:
        return None, touched
    return best, touched


# --- Hex cells --------------------------------------------------------------------------------------

def cell_of(lon: float, lat: float) -> tuple[int, int]:
    """The axial hex cell `(q, r)` of a point, from longitude and latitude rounded to 0.01 degree."""
    lon = ((round(lon, DECIMALS) + 180.0) % 360.0) - 180.0  # [-180, 180): 180 and -180 are one meridian
    x = math.radians(lon)
    y = math.sin(math.radians(round(lat, DECIMALS)))
    q = (SQRT3 / 3 * x - y / 3) / CELL_SIZE
    r = (2 / 3 * y) / CELL_SIZE
    return wrap_cell(*hex_round(q, r))


def wrap_cell(q: int, r: int) -> tuple[int, int]:
    """The cell `(q, r)` as its one stable id: the id whose centre lies in [-180, 180) degrees of longitude. The
    row is 360 / CELL_DEGREES cells round, so a cell across the antimeridian has the same id as its twin."""
    width = round(360 / CELL_DEGREES)
    k = (2 * q + r + width) // (2 * width)  # floor((q + r / 2 + width / 2) / width), in integers
    return q - width * k, r


def hex_round(q: float, r: float) -> tuple[int, int]:
    """The hexagon of a fractional axial position: round the three cube coordinates and fix the largest error."""
    s = -q - r
    rq, rr, rs = round(q), round(r), round(s)
    dq, dr, ds = abs(rq - q), abs(rr - r), abs(rs - s)
    if dq > dr and dq > ds:
        rq = -rr - rs
    elif dr > ds:
        rr = -rq - rs
    return int(rq), int(rr)


def cell_centre(q: int, r: int) -> tuple[float, float]:
    """`(lon, lat)` in degrees of the centre of cell `(q, r)`: the inverse of the grid."""
    q, r = wrap_cell(q, r)
    y = CELL_SIZE * 1.5 * r
    return CELL_DEGREES * (q + r / 2), math.degrees(math.asin(max(-1.0, min(1.0, y))))


# --- The collection list ----------------------------------------------------------------------------

def read_info(raw: Path) -> dict:
    path = raw / source.INFO_FILE
    if not path.is_file():
        raise PbdbError(f"{path} is missing: the PBDB files are part of the snapshot")
    info = json.loads(path.read_text(encoding="utf-8"))
    if info.get("dataLicense") != source.LICENCE:
        raise PbdbError(f"{path.name}: the service's Data License is {info.get('dataLicense')!r}, "
                        f"expected {source.LICENCE!r}")
    return info


def number(value: str, what: str, row: int) -> float | None:
    if value == "":
        return None
    try:
        out = float(value)
    except ValueError:
        raise PbdbError(f"{source.CSV_FILE} row {row}: {what} {value!r} is not a number") from None
    if not math.isfinite(out):
        raise PbdbError(f"{source.CSV_FILE} row {row}: {what} {value!r} is not finite")
    return out


def parse_row(row: list[str], i: int = 0) -> tuple:
    """`(collection_no, lon, lat, n_occs, max_ma, min_ma)` of one row; a blank count, age or coordinate is None.
    Raises `PbdbError` for a value that is not a number."""
    n = number(row[3], "n_occs", i)
    if n is not None and (n < 0 or n != int(n)):
        raise PbdbError(f"{source.CSV_FILE} row {i}: n_occs {row[3]!r} is not a whole number")
    return (row[0], number(row[1], "lng", i), number(row[2], "lat", i), None if n is None else int(n),
            number(row[4], "max_ma", i), number(row[5], "min_ma", i))


def read_collections(raw: Path):
    """Yields `(collection_no, lon, lat, n_occs, max_ma, min_ma)` per row; a blank age or coordinate is None."""
    path = raw / source.CSV_FILE
    if not path.is_file():
        raise PbdbError(f"{path} is missing: the PBDB files are part of the snapshot")
    with open(path, encoding="utf-8", newline="") as fh:
        reader = csv.reader(fh)
        if next(reader, None) != list(source.COLUMNS):
            raise PbdbError(f"{path.name}: the header is not {list(source.COLUMNS)}")
        for i, row in enumerate(reader, 2):
            if len(row) != len(source.COLUMNS):
                raise PbdbError(f"{path.name} row {i}: {len(row)} columns, expected {len(source.COLUMNS)}")
            yield parse_row(row, i)


# --- Plates -----------------------------------------------------------------------------------------

class Plates:
    """A model's rotation file and static polygons, loaded once, with the plate of a present-day point cached."""

    def __init__(self, raw: Path, source_id: str):
        gp = paleo.pygplates()
        files = [raw / raw_path(source_id, k) for k in ("rotations", "static")]
        missing = [str(f) for f in files if not f.is_file()]
        if missing:
            raise PbdbError(f"{missing[0]} is missing: the plate model's files are part of the snapshot")
        try:
            self.rotations = gp.RotationModel(str(files[0]))
            self.partitioner = gp.PlatePartitioner(gp.FeatureCollection(str(files[1])), self.rotations)
        except Exception as e:  # pyGPlates raises its own error classes
            raise PbdbError(f"pyGPlates cannot read {files[0].parent.name}: {type(e).__name__}: {e}") from e
        self.gp = gp
        self.plate_cache: dict[tuple[float, float], int | None] = {}
        self.rotation_cache: dict[tuple[float, int], object] = {}

    def plate(self, lon: float, lat: float) -> int | None:
        key = (lon, lat)
        if key not in self.plate_cache:
            found = self.partitioner.partition_point(self.gp.PointOnSphere(lat, lon))
            self.plate_cache[key] = found.get_feature().get_reconstruction_plate_id() if found else None
        return self.plate_cache[key]

    def move(self, lon: float, lat: float, plate: int, age: float) -> tuple[float, float] | None:
        """The point at `age` Ma as `(lon, lat)`, or None when the plate has no rotation at that age."""
        key = (age, plate)
        if key not in self.rotation_cache:
            try:
                self.rotation_cache[key] = self.rotations.get_rotation(age, plate, use_identity_for_missing_plate_ids=False)
            except Exception:  # no rotation for this plate at this age
                self.rotation_cache[key] = None
        rotation = self.rotation_cache[key]
        if rotation is None:
            return None
        new_lat, new_lon = (rotation * self.gp.PointOnSphere(lat, lon)).to_lat_lon()
        new_lon = ((new_lon + 180.0) % 360.0) - 180.0
        return new_lon, new_lat


# --- The stage ---------------------------------------------------------------------------------------

def build(raw: Path, retrieved: str) -> tuple[dict, dict]:
    """`(document, report)`: the file to write and the counts the build prints. Raises `PbdbError`."""
    read_info(raw)
    stages = read_stages(raw)
    plates: dict[str, Plates] = {}
    totals = {"collections": 0, "occurrences": 0, "no count": 0, "no age": 0, "no place": 0, "older than the Phanerozoic": 0,
              "in no static polygon": 0, "no rotation": 0, "placed": 0, "placed occurrences": 0, "multi-stage": 0}
    by_stage: dict[str, dict] = {s["id"]: {} for s in stages}
    by_id = {s["id"]: s for s in stages}
    for _, lon, lat, n, max_ma, min_ma in read_collections(raw):
        totals["collections"] += 1
        if n is None:
            totals["no count"] += 1  # a collection with no occurrence count adds nothing to count
            continue
        totals["occurrences"] += n
        if max_ma is None or min_ma is None:
            totals["no age"] += 1
            continue
        if lon is None or lat is None or not (-180 <= lon <= 180 and -90 <= lat <= 90):
            totals["no place"] += 1
            continue
        stage, touched = stage_of(max_ma, min_ma, stages)
        if stage is None:
            totals["older than the Phanerozoic"] += 1
            continue
        model = plates.get(stage["model"])
        if model is None:
            model = plates[stage["model"]] = Plates(raw, models()[stage["model"]]["source"])
        plate = model.plate(lon, lat)
        if plate is None:
            totals["in no static polygon"] += 1
            continue
        moved = model.move(lon, lat, plate, stage["at"])
        if moved is None:
            totals["no rotation"] += 1
            continue
        cells = by_stage[stage["id"]]
        cell = cell_of(*moved)
        cells[cell] = cells.get(cell, 0) + n
        totals["placed"] += 1
        totals["placed occurrences"] += n
        totals["multi-stage"] += touched > 1
    if totals["no count"] > MAX_NO_COUNT * totals["collections"]:
        raise PbdbError(f"{totals['no count']} of {totals['collections']} collections have no n_occs: "
                        f"more than {MAX_NO_COUNT:.0%}, so the download is not what the build expects")
    if not totals["placed"]:
        raise PbdbError("no collection could be placed")
    out = []
    for sid, cells in by_stage.items():
        cells = {cell: n for cell, n in cells.items() if n > 0}  # a collection can hold no occurrence (n_occs 0)
        if not cells:
            continue
        s = by_id[sid]
        out.append({"id": s["id"], "name": s["name"], "bAge": s["bAge"], "tAge": s["tAge"], "middleAge": s["mid"], "reconstructedAt": s["at"],
                    "model": s["model"], "occurrences": sum(cells.values()),
                    "cells": [[q, r, cells[(q, r)]] for q, r in sorted(cells)]})
    meta = {m: {"name": paleo.MODELS[m]["name"], "version": paleo.MODELS[m]["version"],
                "rangeMa": list(paleo.MODELS[m]["range"]), "sourceId": paleo.MODELS[m]["source"]} for m in plates}
    # `sourceId` names the source each part comes from (the credits check every published file against it).
    doc = {"schemaVersion": 1, "kind": "FossilOccurrences", "sourceId": PBDB_ID, "licence": "CC0-1.0",
           "stageTable": {"sourceId": MACROSTRAT_ID, "scale": "international ages of the Phanerozoic"},
           "retrieved": retrieved, "unit": KIND,
           "rule": "each collection goes to the stage that holds most of its age range; a tie goes to the older stage",
           "positions": ("present-day collection points moved by the plate model named in `models`, with its static "
                         "polygons and rotation file, to `reconstructedAt`: the age of the slice the map draws for the "
                         "stage's `middleAge`"),
           "modelRule": ("a stage uses the model of the paleogeography slice the map shows at its middle age: the nearest "
                         "slice, the older one on a tie, so Muller 2019 below `switchMa` and Merdith 2021 from it"),
           "switchMa": SWITCH_MA,
           "grid": {"type": "hex-pointy-axial", "plane": "x = longitude in radians, y = sine of latitude",
                    "widthDegreesAtEquator": CELL_DEGREES, "cellSize": CELL_SIZE, "roundedTo": 10 ** -DECIMALS,
                    "cell": "[q, r, occurrences]; the centre is x = cellSize * sqrt(3) * (q + r / 2), "
                            "y = cellSize * 1.5 * r",
                    "antimeridian": "the id of a cell is the one whose centre longitude lies in [-180, 180); "
                                    "a cell that crosses 180 degrees is drawn on both sides"},
           "models": meta, "stages": out}
    check_document(doc)
    return doc, {**totals, "cells": sum(len(s["cells"]) for s in out), "stages": len(out)}


DOCUMENT_KEYS = {"schemaVersion", "kind", "sourceId", "licence", "stageTable", "retrieved", "unit", "rule", "positions",
                 "modelRule", "switchMa", "grid", "models", "stages"}
STAGE_KEYS = {"id", "name", "bAge", "tAge", "middleAge", "reconstructedAt", "model", "occurrences", "cells"}
GRID_KEYS = {"type", "plane", "widthDegreesAtEquator", "cellSize", "roundedTo", "cell", "antimeridian"}
MODEL_KEYS = {"name", "version", "rangeMa", "sourceId"}


def check_document(doc: dict) -> None:
    """Fails with `PbdbError` unless `doc` has exactly the keys #203 reads, with the types and orders it relies on:
    stages oldest first, each with its cells sorted by `q`, then `r`, unique, in canonical ids (`wrap_cell`), and an
    `occurrences` that is the sum of its cells."""
    def keys(what: str, got: dict, want: set) -> None:
        if set(got) != want:
            raise PbdbError(f"{OUTPUT}: {what} has the keys {sorted(got)}, expected {sorted(want)}")
    keys("the document", doc, DOCUMENT_KEYS)
    keys("grid", doc["grid"], GRID_KEYS)
    if doc["schemaVersion"] != 1 or doc["kind"] != "FossilOccurrences":
        raise PbdbError(f"{OUTPUT}: schemaVersion and kind are not 1 and FossilOccurrences")
    for name, model in doc["models"].items():
        keys(f"model {name}", model, MODEL_KEYS)
    previous = None
    for s in doc["stages"]:
        keys(f"stage {s.get('id')}", s, STAGE_KEYS)
        if s["model"] not in doc["models"]:
            raise PbdbError(f"{OUTPUT}: stage {s['id']} names the model {s['model']}, which `models` lacks")
        if previous is not None and not previous["tAge"] >= s["bAge"]:
            raise PbdbError(f"{OUTPUT}: stage {s['id']} is not younger than {previous['id']}")
        previous = s
        cells = s["cells"]
        if not cells or [tuple(c[:2]) for c in cells] != sorted({tuple(c[:2]) for c in cells}):
            raise PbdbError(f"{OUTPUT}: stage {s['id']} has cells that are empty, repeated or not sorted")
        for cell in cells:
            q, r, n = cell
            if not all(type(v) is int for v in cell) or n < 1 or wrap_cell(q, r) != (q, r):
                raise PbdbError(f"{OUTPUT}: stage {s['id']} has the invalid cell {cell}")
        if s["occurrences"] != sum(c[2] for c in cells):
            raise PbdbError(f"{OUTPUT}: stage {s['id']} counts {s['occurrences']} but its cells hold {sum(c[2] for c in cells)}")


def retrieved_date(raw: Path) -> str:
    info = read_info(raw)
    stamp = info.get("accessTime", "")
    # "Fri 2026-12-18 01:24:09 GMT" -> "2026-12-18"
    for word in stamp.split():
        if len(word) == 10 and word[4] == "-" and word[7] == "-":
            return word
    raise PbdbError(f"{source.INFO_FILE}: the access time {stamp!r} holds no date")


def publish(raw: Path, out: Path) -> dict:
    """Writes `out/pbdb/occurrences.json`; returns the report. A failure writes nothing."""
    doc, report = build(raw, retrieved_date(raw))
    canonical.write(out / OUTPUT, doc)
    report["bytes"] = (out / OUTPUT).stat().st_size
    return report


def report_line(report: dict) -> str:
    c = report["collections"]
    dropped = ", ".join(f"{report[k]} {k}" for k in ("no count", "no age", "no place", "older than the Phanerozoic",
                                                    "in no static polygon", "no rotation"))
    share = 100 * report["multi-stage"] / report["placed"]
    return (f"pbdb/: {report['bytes']:,} B, {report['stages']} stages, {report['cells']:,} cells, "
            f"{report['placed']:,} of {c:,} collections placed ({report['placed occurrences']:,} of "
            f"{report['occurrences']:,} occurrences); left out: {dropped}; {share:.1f}% of the placed collections "
            f"span more than one stage")
