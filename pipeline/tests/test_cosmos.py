"""The cosmology epoch table (issue #196): schema, licence gate, derived times, determinism.

Reads the committed snapshot `data/cosmos/`. Failure tests copy it into a temporary folder and break one thing.
"""

import json
import shutil
from pathlib import Path

import pytest

from pipeline import cosmos

GYR = 1e9


@pytest.fixture
def snap(tmp_path) -> Path:
    shutil.copytree(cosmos.SOURCE_DIR, tmp_path / "cosmos")
    return tmp_path / "cosmos"


def edit_lock(snap: Path, change) -> None:
    path = snap / cosmos.LOCK_FILE
    lock = json.loads(path.read_text(encoding="utf-8"))
    change(lock)
    path.write_text(json.dumps(lock), encoding="utf-8")


def image_source(lock: dict) -> dict:
    return next(e for e in lock["sources"] if "image" in e)


def planck(lock: dict) -> dict:
    return next(e for e in lock["sources"] if e["id"] == cosmos.PLANCK_ID)


def published(tmp_path: Path) -> dict:
    cosmos.publish(tmp_path / "out")
    return json.loads((tmp_path / "out" / "cosmos" / "epochs.json").read_text(encoding="utf-8"))


# --- The table ------------------------------------------------------------------------------------------


def test_the_table_has_the_expected_shape(tmp_path):
    doc = published(tmp_path)
    assert doc["schema"] == "cosmos-epochs/1" and doc["yearOfPresent"] == 2000
    assert [r["id"] for r in doc["rows"]] == [rid for rid, _, _ in cosmos.ROWS]
    row_keys = {"id", "labelKey", "license", "sourceId", "derivation", "derived", "redshift", "redshiftError",
                "ageAfterBigBangYears", "uncertaintyYears", "year"}
    for r in doc["rows"]:
        assert set(r) == row_keys
        assert r["license"] in cosmos.ROW_LICENSES and r["sourceId"] == cosmos.PLANCK_ID
    image_keys = {"id", "file", "sha256", "bytes", "width", "height", "title", "credit", "attribution", "license",
                  "licenseUrl", "sourceUrl", "retrieved", "captionKey", "rowId", "sourceId"}
    assert doc["images"], "no image shipped"
    for i in doc["images"]:
        assert set(i) == image_keys and i["license"] in cosmos.IMAGE_LICENSES
        assert i["bytes"] <= cosmos.IMAGE_CAP and i["file"].endswith(".webp")
        assert i["rowId"] in {r["id"] for r in doc["rows"]}


def test_the_values_are_the_ones_quoted_from_table_2(tmp_path):
    """The numbers of the paper's Table 2, column TT,TE,EE+lowE+lensing, as read on the published table."""
    doc = published(tmp_path)
    by_id = {r["id"]: r for r in doc["rows"]}
    assert by_id["cosmos:recombination"]["redshift"] == 1089.92 and by_id["cosmos:recombination"]["redshiftError"] == 0.25
    assert by_id["cosmos:reionisation"]["redshift"] == 7.67 and by_id["cosmos:reionisation"]["redshiftError"] == 0.73
    assert doc["ageOfUniverseYears"] == 13_797_000_000
    assert by_id["cosmos:present"]["ageAfterBigBangYears"] == 13_797_000_000
    assert by_id["cosmos:present"]["uncertaintyYears"] == 23_000_000
    values = json.loads((cosmos.SOURCE_DIR / "values.json").read_text(encoding="utf-8"))["values"]
    assert values["H0"] == {"error": 0.54, "value": 67.36} and values["Omega_m"] == {"error": 0.0073, "value": 0.3153}


def test_the_integral_reproduces_the_published_age(tmp_path):
    values = json.loads((cosmos.SOURCE_DIR / "values.json").read_text(encoding="utf-8"))
    v = values["values"]
    rad = cosmos.omega_r(v, values["radiation"])
    age = cosmos.age_years(0.0, v["H0"]["value"], v["Omega_m"]["value"], rad)
    assert abs(age - 13.797 * GYR) < 0.02 * GYR, age
    # Doubling the steps changes nothing that matters: the rule is converged.
    finer = cosmos.age_years(0.0, v["H0"]["value"], v["Omega_m"]["value"], rad, steps=2 * cosmos.STEPS)
    assert abs(finer - age) < 1e3


def test_derived_rows_say_so_and_cite_their_formula_and_inputs(tmp_path):
    doc = published(tmp_path)
    rows = {r["id"]: r for r in doc["rows"]}
    for rid in ("cosmos:recombination", "cosmos:reionisation"):
        r = rows[rid]
        assert r["derived"] is True
        assert r["derivation"]["formula"] and {"H0", "Omega_m", "Omega_r"} <= set(r["derivation"]["inputs"])
    for rid in ("cosmos:big-bang", "cosmos:present"):
        assert rows[rid]["derived"] is False and rows[rid]["derivation"] is None
    # Recombination is about 370,000 years after the Big Bang and reionisation's midpoint about 0.65 billion years.
    assert 360_000 < rows["cosmos:recombination"]["ageAfterBigBangYears"] < 385_000
    assert 0.6 * GYR < rows["cosmos:reionisation"]["ageAfterBigBangYears"] < 0.75 * GYR
    ages = [r["ageAfterBigBangYears"] for r in doc["rows"]]
    assert ages == sorted(ages) and len(set(ages)) == len(ages)
    assert rows["cosmos:present"]["year"] == 2000 and rows["cosmos:big-bang"]["year"] == 2000 - 13_797_000_000


def test_planck_and_the_derivation_are_credited_with_their_change_code():
    lock = cosmos.read_lock()
    assert "cosmic_time_derived" in planck(lock)["changes"]
    assert "image_resized" in image_source(lock)["changes"]


def test_two_publishes_give_identical_bytes(tmp_path):
    cosmos.publish(tmp_path / "a")
    cosmos.publish(tmp_path / "b")
    files = sorted(p.relative_to(tmp_path / "a") for p in (tmp_path / "a").rglob("*") if p.is_file())
    assert files and files == sorted(p.relative_to(tmp_path / "b") for p in (tmp_path / "b").rglob("*") if p.is_file())
    for f in files:
        assert (tmp_path / "a" / f).read_bytes() == (tmp_path / "b" / f).read_bytes()


def test_the_image_is_copied_unchanged(tmp_path):
    doc = published(tmp_path)
    i = doc["images"][0]
    assert (tmp_path / "out" / "cosmos" / i["file"]).read_bytes() == (cosmos.SOURCE_DIR / i["file"]).read_bytes()


# --- Failures -------------------------------------------------------------------------------------------


def test_an_image_without_a_licence_fails(snap):
    edit_lock(snap, lambda lock: image_source(lock).pop("license"))
    with pytest.raises(cosmos.CosmosError, match="has no licence"):
        cosmos.read_lock(snap)


def test_a_blank_licence_fails(snap):
    edit_lock(snap, lambda lock: image_source(lock).update(license="  "))
    with pytest.raises(cosmos.CosmosError, match="has no licence"):
        cosmos.read_lock(snap)


def test_the_values_source_without_a_licence_fails(snap):
    edit_lock(snap, lambda lock: planck(lock).pop("license"))
    with pytest.raises(cosmos.CosmosError, match="has no licence"):
        cosmos.read_lock(snap)


@pytest.mark.parametrize("licence", ["CC-BY-SA-3.0-IGO", "LicenseRef-ESA-Standard", "CC-BY-NC-4.0", "CC-BY-3.0"])
def test_a_licence_outside_the_rule_fails(snap, licence):
    edit_lock(snap, lambda lock: image_source(lock).update(license=licence))
    with pytest.raises(cosmos.CosmosError, match="outside the allowed"):
        cosmos.read_lock(snap)


def test_published_facts_are_not_an_image_licence(snap):
    edit_lock(snap, lambda lock: image_source(lock).update(license=cosmos.FACTS_LICENSE))
    with pytest.raises(cosmos.CosmosError, match="images ship only under"):
        cosmos.read_lock(snap)


@pytest.mark.parametrize("field", ["attribution", "title", "version"])
def test_an_image_without_attribution_title_or_version_fails(snap, field):
    edit_lock(snap, lambda lock: image_source(lock).update({field: ""}))
    with pytest.raises(cosmos.CosmosError, match=f"has no {field}"):
        cosmos.read_lock(snap)


@pytest.mark.parametrize("field", ["sourceUrl", "captionKey", "rowId"])
def test_an_image_without_its_page_caption_or_row_fails(snap, field):
    edit_lock(snap, lambda lock: image_source(lock)["image"].pop(field))
    with pytest.raises(cosmos.CosmosError, match=f"image has no {field}"):
        cosmos.read_lock(snap)


def test_an_image_without_a_retrieved_date_fails(snap):
    edit_lock(snap, lambda lock: image_source(lock).pop("retrieved"))
    with pytest.raises(cosmos.CosmosError, match="retrieved"):
        cosmos.read_lock(snap)


def test_a_changed_image_fails_its_hash(snap):
    path = snap / image_source(cosmos.read_lock())["image"]["file"]
    path.write_bytes(path.read_bytes() + b"x")
    with pytest.raises(cosmos.CosmosError, match="does not match its lock entry"):
        cosmos.read_lock(snap)


def test_a_missing_image_file_fails(snap):
    (snap / image_source(cosmos.read_lock())["image"]["file"]).unlink()
    with pytest.raises(cosmos.CosmosError, match="is missing"):
        cosmos.read_lock(snap)


def test_a_changed_values_file_fails_its_hash(snap):
    (snap / "values.json").write_text('{"values":{}}', encoding="utf-8")
    with pytest.raises(cosmos.CosmosError, match="does not match its lock entry"):
        cosmos.read_lock(snap)


def test_an_image_over_the_byte_cap_fails(snap, monkeypatch):
    monkeypatch.setattr(cosmos, "IMAGE_CAP", 1000)
    with pytest.raises(cosmos.CosmosError, match="over the 1,000 B image cap"):
        cosmos.read_lock(snap)


def test_an_unknown_change_code_fails_the_source_schema(snap):
    edit_lock(snap, lambda lock: planck(lock).update(changes=["made_up"]))
    with pytest.raises(cosmos.CosmosError, match="invalid Source records"):
        cosmos.read_lock(snap)


def test_a_missing_lock_names_the_command(tmp_path):
    with pytest.raises(cosmos.CosmosError, match="pipeline.fetch.cosmos"):
        cosmos.read_lock(tmp_path)


def test_a_row_with_a_different_redshift_than_the_cited_one_fails(tmp_path):
    lock = cosmos.read_lock()
    values = json.loads((cosmos.SOURCE_DIR / "values.json").read_text(encoding="utf-8"))
    doc = cosmos.epochs_document(lock, values)
    doc["rows"][1]["redshift"] = 1090.0
    with pytest.raises(cosmos.CosmosError, match="the cited value is 1089.92"):
        cosmos.check_document(doc, values, {e["id"]: e for e in lock["sources"]})


def test_a_row_without_a_source_or_licence_fails():
    lock = cosmos.read_lock()
    values = json.loads((cosmos.SOURCE_DIR / "values.json").read_text(encoding="utf-8"))
    sources = {e["id"]: e for e in lock["sources"]}
    for field, message in (("sourceId", "unknown source"), ("license", "no allowed licence")):
        doc = cosmos.epochs_document(lock, values)
        doc["rows"][0][field] = None
        with pytest.raises(cosmos.CosmosError, match=message):
            cosmos.check_document(doc, values, sources)


def test_an_image_row_with_a_rejected_licence_fails_the_document():
    lock = cosmos.read_lock()
    values = json.loads((cosmos.SOURCE_DIR / "values.json").read_text(encoding="utf-8"))
    doc = cosmos.epochs_document(lock, values)
    doc["images"][0]["license"] = "CC-BY-SA-3.0-IGO"
    with pytest.raises(cosmos.CosmosError, match="outside the allowed"):
        cosmos.check_document(doc, values, {e["id"]: e for e in lock["sources"]})


def test_the_planck_cmb_map_is_recorded_as_rejected_and_not_shipped():
    lock = json.loads((cosmos.SOURCE_DIR / cosmos.LOCK_FILE).read_text(encoding="utf-8"))
    assert "planck-cmb" in {r["id"] for r in lock["rejected"]}
    assert all("planck-cmb" not in e["id"] for e in lock["sources"])
    assert not any("planck" in p.name.lower() and p.suffix in {".webp", ".jpg", ".png"} for p in cosmos.SOURCE_DIR.rglob("*"))
