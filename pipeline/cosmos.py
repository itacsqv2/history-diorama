"""The cosmology epoch table: `cosmos/epochs.json` and its images (issue #196, design 3.4 and 3.5).

The build reads the committed snapshot `data/cosmos/` (`pipeline.fetch.cosmos` writes it), checks it, computes
the epoch times and writes `cosmos/epochs.json` plus each image, byte for byte, under `cosmos/img/`. The app
loads the file lazily; it is not critical data. Nothing is fetched here.

Times. Planck gives redshifts, not cosmic times, for recombination and reionisation. Each such row's age after the
Big Bang is computed from the Planck 2018 inputs (H0, Omega_m) for a flat universe with matter, radiation and a
cosmological constant:

    t(z) = (1 / H0) * integral from a = 0 to 1/(1+z) of  a da / sqrt(Omega_m a + Omega_r + Omega_L a^4)

with Omega_L = 1 - Omega_m - Omega_r. The integral is Simpson's rule in float64 with a fixed `STEPS`; the
integrand is smooth at a = 0, so no radiation-era tail is added. The row is flagged `derived` and carries its
formula and inputs. The uncertainty is the effect of the redshift's own error alone; the errors of H0 and
Omega_m are not propagated. `test_cosmos.py` requires the same integral at a = 1 to land within 0.02 Gyr of the
published age. The Big Bang and the present are the published age, never derived.

The axis. `year` is 2000 - (published age - age after the Big Bang), so the present is year 2000.0 (design 3.2).

Licences. A row needs a licence, an image needs source, licence, attribution, page and date, and the build
fails on any gap. An image ships only under `IMAGE_LICENSES`.
"""

import json
import math
import re
from pathlib import Path

from pipeline import canonical
from pipeline.fetch.sources import ROOT, LockError, source_record, verify_files
from pipeline.schema import validate_document, validate_file

SOURCE_DIR = ROOT / "data" / "cosmos"
LOCK_FILE = "cosmos.lock.json"
OUT_DIR = "cosmos"
EPOCHS_FILE = "epochs.json"
STEPS = 20_000
IMAGE_CAP = 100_000
# The image rule (owner decision 6): the originating page says public domain, CC0 or CC BY 4.0. CC BY-SA, the ESA
# Standard Licence, and an unclear case are rejected.
IMAGE_LICENSES = ("CC-BY-4.0", "CC0-1.0", "LicenseRef-PublicDomain")
# Measured values quoted with their citation: no licence is claimed. The article's own licence line was not read (#211).
FACTS_LICENSE = "LicenseRef-PublishedFacts"
ROW_LICENSES = (*IMAGE_LICENSES, FACTS_LICENSE)
IMAGE_FIELDS = ("file", "title", "credit", "sourceUrl", "captionKey", "rowId", "width", "height", "licenceEvidence", "licenceQuote")
MPC_KM = 3.0856775814913673e19
YEAR_S = 365.25 * 86400
PLANCK_ID = "src:planck-2018-vi"
PHOTON_OMEGA_H2 = 2.4728e-5  # photons at T_CMB = 2.7255 K
NEUTRINO_FACTOR = 0.2271  # 7/8 * (4/11)^(4/3), per effective neutrino species
FORMULA = ("t(z) = (1/H0) * integral_0^a a' da' / sqrt(Omega_m a' + Omega_r + Omega_L a'^4), a = 1/(1+z), "
           "Omega_L = 1 - Omega_m - Omega_r, Omega_r h^2 = 2.4728e-5 (1 + 0.2271 Neff)")
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
HTTPS = re.compile(r"^https://[^/\s]+")
# Rows in time order: id, label key, the `values.json` key of its redshift (None: not derived from one).
ROWS = (
    ("cosmos:big-bang", "cosmos.row.big-bang", None),
    ("cosmos:recombination", "cosmos.row.recombination", "z_star"),
    ("cosmos:reionisation", "cosmos.row.reionisation", "z_re"),
    ("cosmos:present", "cosmos.row.present", None),
)


class CosmosError(Exception):
    pass


def omega_r(values: dict, radiation: dict) -> float:
    h = values["H0"]["value"] / 100
    return PHOTON_OMEGA_H2 * (1 + NEUTRINO_FACTOR * radiation["Neff"]) / h ** 2


def age_years(z: float, h0: float, omega_m: float, omega_rad: float, steps: int = STEPS) -> float:
    """Age after the Big Bang at redshift `z`, in years, from the integral in the module text (`z` = 0: today)."""
    omega_l = 1 - omega_m - omega_rad
    top = 1 / (1 + z)

    def f(a: float) -> float:
        return a / math.sqrt(omega_m * a + omega_rad + omega_l * a ** 4)

    h = top / steps
    total = f(0.0) + f(top) + sum((4 if i % 2 else 2) * f(i * h) for i in range(1, steps))
    hubble_time_years = MPC_KM / h0 / YEAR_S
    return total * h / 3 * hubble_time_years


def read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        raise CosmosError(f"{path}: {e}") from e


def check_source(entry: dict, where: str) -> None:
    """A source or image needs a licence, an attribution, an https page and a date."""
    sid = entry.get("id", "?")
    for key in ("title", "attribution", "version"):
        if not isinstance(entry.get(key), str) or not entry[key].strip():
            raise CosmosError(f"{where}: {sid} has no {key}")
    if not isinstance(entry.get("license"), str) or not entry["license"].strip():
        raise CosmosError(f"{where}: {sid} has no licence")
    if entry["license"] not in ROW_LICENSES:
        raise CosmosError(f"{where}: {sid} has licence {entry['license']}, outside the allowed {', '.join(ROW_LICENSES)}")
    for key in ("url", "licenseUrl"):
        if not isinstance(entry.get(key), str) or not HTTPS.match(entry[key]):
            raise CosmosError(f"{where}: {sid} has no https {key}")
    if not isinstance(entry.get("retrieved"), str) or not DATE.match(entry["retrieved"]):
        raise CosmosError(f"{where}: {sid} has no retrieved date")


def check_image(entry: dict, where: str) -> None:
    sid = entry["id"]
    image = entry.get("image")
    if not isinstance(image, dict):
        raise CosmosError(f"{where}: {sid} has no image record")
    if entry["license"] not in IMAGE_LICENSES:
        raise CosmosError(f"{where}: {sid} is an image under {entry['license']}; images ship only under "
                          f"{', '.join(IMAGE_LICENSES)}")
    for key in IMAGE_FIELDS:
        if key not in image or (isinstance(image[key], str) and not image[key].strip()):
            raise CosmosError(f"{where}: {sid} image has no {key}")
    if not HTTPS.match(image["sourceUrl"]) or not image["file"].endswith((".webp", ".jpg")):
        raise CosmosError(f"{where}: {sid} image needs an https page and a .webp or .jpg file")
    paths = {f["path"] for f in entry["files"]}
    if image["file"] not in paths or image["licenceEvidence"] not in paths:
        raise CosmosError(f"{where}: {sid} image file or licence evidence is not in its files")


def read_lock(src: Path = SOURCE_DIR) -> dict:
    """The checked lock of `src`: licences, records, files and hashes. Raises `CosmosError`."""
    path = src / LOCK_FILE
    if not path.is_file():
        raise CosmosError(f"{path} is missing: run `python -m pipeline.fetch.cosmos`")
    lock = read_json(path)
    entries = lock.get("sources")
    if lock.get("lockVersion") != 1 or not isinstance(entries, list) or not entries:
        raise CosmosError(f"{path}: not a cosmos lock")
    for e in entries:
        check_source(e, str(path))
        if not isinstance(e.get("files"), list) or not e["files"]:
            raise CosmosError(f"{path}: {e['id']} lists no files")
        if "image" in e:
            check_image(e, str(path))
    doc = {"schemaVersion": 1, "kind": "Source", "records": [source_record(e) for e in entries]}
    errors = validate_document(doc)
    if errors:
        raise CosmosError(f"{path}: invalid Source records: " + "; ".join(f"{e['path']} {e['message']}" for e in errors))
    try:
        verify_files(src, entries)
    except LockError as e:
        raise CosmosError(str(e)) from e
    # An image's licence must be quoted from the evidence page saved beside it (#196 review).
    for e in entries:
        if "image" in e:
            text = (src / e["image"]["licenceEvidence"]).read_text(encoding="utf-8")
            if " ".join(e["image"]["licenceQuote"].split()) not in " ".join(text.split()):
                raise CosmosError(f"{path}: {e['id']} licence quote is not in {e['image']['licenceEvidence']}")
    # Every file under img/ is some image record's file, in the lock and on disk (#196 review).
    image_files = {e["image"]["file"] for e in entries if "image" in e}
    listed = {f["path"] for e in entries for f in e["files"] if f["path"].startswith("img/")}
    on_disk = {p.relative_to(src).as_posix() for p in (src / "img").rglob("*") if p.is_file()} if (src / "img").is_dir() else set()
    if (extra := (listed | on_disk) - image_files):
        raise CosmosError(f"{path}: {sorted(extra)[0]} is under img/ but is no image record's file")
    if PLANCK_ID not in {e["id"] for e in entries}:
        raise CosmosError(f"{path}: {PLANCK_ID} is missing")
    for e in entries:
        for f in e["files"]:
            if f["path"].startswith("img/") and f["bytes"] > IMAGE_CAP:
                raise CosmosError(f"{path}: {f['path']} is {f['bytes']:,} B, over the {IMAGE_CAP:,} B image cap")
    return lock


def source_records(lock: dict) -> list[dict]:
    """The `Source` records for `sources.json`: the lock's, with `changes` as written."""
    return [source_record(e) for e in lock["sources"]]


def epochs_document(lock: dict, values: dict) -> dict:
    """`cosmos/epochs.json`, built from the checked lock and `values.json`. Pure: the same input gives the same bytes."""
    v = values["values"]
    h0, om = v["H0"]["value"], v["Omega_m"]["value"]
    rad = omega_r(v, values["radiation"])
    published = v["ageGyr"]["value"] * 1e9
    published_error = v["ageGyr"]["error"] * 1e9
    inputs = {"H0": h0, "Omega_m": om, "Omega_r": round(rad, 8), "Neff": values["radiation"]["Neff"],
              "Tcmb_K": values["radiation"]["Tcmb_K"]}
    rows = []
    for rid, label, key in ROWS:
        row = {"id": rid, "labelKey": label, "license": FACTS_LICENSE, "sourceId": PLANCK_ID, "derivation": None,
               "derived": False, "redshift": None, "redshiftError": None}
        if key:
            z, dz = v[key]["value"], v[key]["error"]
            age = age_years(z, h0, om, rad)
            error = (age_years(z - dz, h0, om, rad) - age_years(z + dz, h0, om, rad)) / 2
            row |= {"ageAfterBigBangYears": round(age), "uncertaintyYears": round(abs(error)), "redshift": z,
                    "redshiftError": dz, "derived": True,
                    "derivation": {"formula": FORMULA, "inputs": inputs, "uncertainty": "from the redshift error alone",
                                   "valuesFile": f"{key} in Table 2 of the cited paper"}}
        elif rid == "cosmos:present":
            row |= {"ageAfterBigBangYears": round(published), "uncertaintyYears": round(published_error), "redshift": 0.0}
        else:
            row |= {"ageAfterBigBangYears": 0, "uncertaintyYears": 0}
        row["year"] = round(2000 - published + row["ageAfterBigBangYears"])
        rows.append(row)
    sources = {e["id"]: e for e in lock["sources"]}
    images = []
    for e in lock["sources"]:
        if "image" not in e:
            continue
        i = e["image"]
        file = next(f for f in e["files"] if f["path"] == i["file"])
        images.append({
            "id": e["id"].replace("src:img-", "cosmos:img-"), "file": i["file"], "sha256": file["sha256"], "bytes": file["bytes"],
            "width": i["width"], "height": i["height"], "title": i["title"], "credit": i["credit"],
            "attribution": e["attribution"], "license": e["license"], "licenseUrl": e["licenseUrl"],
            "sourceUrl": i["sourceUrl"], "retrieved": e["retrieved"], "captionKey": i["captionKey"],
            "rowId": i["rowId"], "sourceId": e["id"], "changes": list(e.get("changes", [])),
        })
    doc = {"schema": "cosmos-epochs/1", "yearOfPresent": 2000, "table": values["table"], "paper": values["paper"],
           "ageOfUniverseYears": round(published), "rows": rows, "images": sorted(images, key=lambda i: i["id"])}
    check_document(doc, values, sources)
    errors = validate_file("CosmosEpochs", doc)
    if errors:
        raise CosmosError("epochs.json breaks its CosmosEpochs schema: " + "; ".join(f"{e['path']} {e['message']}" for e in errors[:3]))
    return doc


def check_document(doc: dict, values: dict, sources: dict) -> None:
    """The document's own rules: every row has a licence and a known source; each redshift is the cited number;
    rows are in time order; each image has a licence from the rule, its source and a row."""
    ids = {r["id"] for r in doc["rows"]}
    last = -1
    for r in doc["rows"]:
        if r.get("license") not in ROW_LICENSES:
            raise CosmosError(f"row {r.get('id')} has no allowed licence")
        if r.get("sourceId") not in sources:
            raise CosmosError(f"row {r['id']} has an unknown source {r.get('sourceId')!r}")
        key = next((k for rid, _, k in ROWS if rid == r["id"]), None)
        if key and r["redshift"] != values["values"][key]["value"]:
            raise CosmosError(f"row {r['id']} has redshift {r['redshift']}, the cited value is {values['values'][key]['value']}")
        if r["ageAfterBigBangYears"] < last:
            raise CosmosError(f"row {r['id']} is out of time order")
        last = r["ageAfterBigBangYears"]
    for i in doc["images"]:
        if i["license"] not in IMAGE_LICENSES:
            raise CosmosError(f"image {i['id']} has licence {i['license']}, outside the allowed {', '.join(IMAGE_LICENSES)}")
        if i["sourceId"] not in sources or i["rowId"] not in ids:
            raise CosmosError(f"image {i['id']} names an unknown source or row")


def publish(out: Path, src: Path = SOURCE_DIR) -> dict:
    """Writes `cosmos/epochs.json` and the images under `out`. Returns the lock's source records and counts."""
    lock = read_lock(src)
    values = read_json(src / "values.json")
    doc = epochs_document(lock, values)
    canonical.write(out / OUT_DIR / EPOCHS_FILE, doc)
    for i in doc["images"]:
        target = out / OUT_DIR / i["file"]
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes((src / i["file"]).read_bytes())
    return {"sources": source_records(lock), "rows": len(doc["rows"]), "images": len(doc["images"]),
            "bytes": (out / OUT_DIR / EPOCHS_FILE).stat().st_size + sum(i["bytes"] for i in doc["images"])}


def report_line(counts: dict) -> str:
    return f"cosmos/: {counts['rows']} rows, {counts['images']} images, {counts['bytes']:,} B"
