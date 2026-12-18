"""The paleogeography slices (issue #200, design 3.4, 3.5, AC-20).

The tests run the real stage on the committed fixtures (`fixtures/raw/paleo/`): a cut of the Müller and Merdith
coastlines and rotations with a short schedule, so each run takes seconds. Failure paths use small copies of them.
"""

import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from shapely.geometry import Polygon

from pipeline import paleo
from pipeline.fetch.sources import FIXTURES, ROOT, read_fixtures_lock, verify_files
from pipeline.publish import budget

# The fixture slices, hashed over (path, bytes) in path order. A change of pyGPlates, GEOS or platform that moves
# one byte fails here and is reviewed, instead of drifting unnoticed (AC-20).
GOLDEN = "151c0e92c2e3e3becd4ab4dbb3297552e45036a426869154b41d3a032dc9b7f8"


def slice_files(root: Path) -> dict[str, bytes]:
    return {p.relative_to(root).as_posix(): p.read_bytes() for p in sorted((root / "paleo").rglob("*.json"))}


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    out = tmp_path_factory.mktemp("paleo-out")
    report = paleo.publish(FIXTURES, out)
    return out, report


def test_every_slice_names_its_model_version_and_age(built):
    out, report = built
    index = json.loads((out / paleo.INDEX).read_text(encoding="utf-8"))
    assert report["slices"] == len(index["slices"]) == 5
    for entry in index["slices"]:
        doc = json.loads((out / entry["path"]).read_text(encoding="utf-8"))
        p = doc["properties"]
        assert p["ageMa"] == entry["ageMa"] and p["model"] == entry["model"]
        assert p["kind"] == "reconstructed present-day coastlines"
        assert p["modelName"] and p["modelVersion"] and p["sourceId"].startswith("src:gplates-")
        assert doc["geometry"]["type"] == "MultiPolygon" and doc["geometry"]["coordinates"]
        assert entry["bytes"] == (out / entry["path"]).stat().st_size


def test_the_index_gives_one_model_per_age_and_names_the_handover(built):
    out, _ = built
    index = json.loads((out / paleo.INDEX).read_text(encoding="utf-8"))
    ages = [s["ageMa"] for s in index["slices"]]
    assert ages == sorted(set(ages)) == [0, 5, 10, 260, 270]
    assert {s["ageMa"]: s["model"] for s in index["slices"]} == {
        0: "muller2019", 5: "muller2019", 10: "muller2019", 260: "merdith2021", 270: "merdith2021"}
    assert index["handoverMa"] == 250
    assert [m["id"] for m in index["models"]] == ["muller2019", "merdith2021"]


def test_the_full_schedule_is_126_slices_with_muller_owning_250():
    muller, merdith = paleo.MODELS["muller2019"]["ages"], paleo.MODELS["merdith2021"]["ages"]
    assert (len(muller), muller[0], muller[-1]) == (51, 0, 250)
    assert (len(merdith), merdith[0], merdith[-1]) == (75, 260, 1000)
    assert not set(muller) & set(merdith)


def test_coordinates_are_in_range_rounded_and_rings_are_closed(built):
    out, _ = built
    for name, data in slice_files(out).items():
        if name.endswith("index.json"):
            continue
        for polygon in json.loads(data)["geometry"]["coordinates"]:
            ring = polygon[0]
            assert len(ring) >= 4 and ring[0] == ring[-1], name
            for lon, lat in ring:
                assert -180 <= lon <= 180 and -90 <= lat <= 90, name
                assert lon == round(lon, 1) and lat == round(lat, 1), name


def test_a_merdith_slice_older_than_400_ma_carries_the_readme_caveat():
    square = Polygon([(0, 0), (10, 0), (10, 10), (0, 10)])
    old = paleo.slice_document("merdith2021", 600, [square])
    young = paleo.slice_document("merdith2021", 400, [square])
    muller = paleo.slice_document("muller2019", 100, [square])
    assert old["properties"]["caveat"] == paleo.CAVEAT_BEFORE_400MA
    assert "caveat" not in young["properties"] and "caveat" not in muller["properties"]


def test_rings_under_the_minimum_area_are_dropped_and_a_slice_with_none_fails():
    speck = Polygon([(0, 0), (0.5, 0), (0.5, 0.5), (0, 0.5)])
    assert paleo.rings([speck]) == []
    with pytest.raises(paleo.PaleoError, match="keeps no coastline"):
        paleo.slice_document("muller2019", 0, [speck])


def test_two_runs_with_different_hash_seeds_give_identical_bytes(tmp_path):
    outputs = []
    for seed in ("1", "2"):
        out = tmp_path / f"out-{seed}"
        env = {**os.environ, "PYTHONHASHSEED": seed, "PYTHONUTF8": "1", "PYTHONDONTWRITEBYTECODE": "1"}
        code = f"from pathlib import Path; from pipeline import paleo; paleo.publish(Path(r'{FIXTURES}'), Path(r'{out}'))"
        done = subprocess.run([sys.executable, "-c", code], cwd=ROOT, env=env, capture_output=True, text=True)
        assert done.returncode == 0, done.stderr
        outputs.append(slice_files(out))
    assert outputs[0] == outputs[1] and len(outputs[0]) == 6


def test_the_fixture_slices_match_their_golden_hash(built):
    out, _ = built
    h = hashlib.sha256()
    for name, data in slice_files(out).items():
        h.update(name.encode() + b"\0" + data)
    assert h.hexdigest() == GOLDEN


def copy_fixtures(tmp_path: Path) -> Path:
    raw = tmp_path / "raw"
    shutil.copytree(FIXTURES / "paleo", raw / "paleo")
    return raw


def test_a_missing_model_file_fails_naming_it(tmp_path):
    raw = copy_fixtures(tmp_path)
    (raw / "paleo" / "merdith2021" / "rotations.rot").unlink()
    with pytest.raises(paleo.PaleoError, match=r"rotations\.rot is missing"):
        paleo.publish(raw, tmp_path / "out")


def test_an_age_outside_the_models_range_fails(tmp_path):
    raw = copy_fixtures(tmp_path)
    (raw / "paleo" / "muller2019" / "schedule.json").write_text('{"ages": [0, 260]}', encoding="utf-8")
    with pytest.raises(paleo.PaleoError, match=r"\[260\] are outside the model's range 0 to 250 Ma"):
        paleo.publish(raw, tmp_path / "out")


def test_two_models_answering_for_one_age_fail(tmp_path):
    raw = copy_fixtures(tmp_path)
    (raw / "paleo" / "merdith2021" / "schedule.json").write_text('{"ages": [10]}', encoding="utf-8")
    with pytest.raises(paleo.PaleoError, match="two models answer for one age: 10"):
        paleo.publish(raw, tmp_path / "out")


def test_a_coastline_file_pyGPlates_cannot_read_fails_with_its_cause(tmp_path):
    raw = copy_fixtures(tmp_path)
    (raw / "paleo" / "muller2019" / "coastlines.gpmlz").write_bytes(b"not a gpml file")
    with pytest.raises(paleo.PaleoError, match="pyGPlates failed at 0 Ma"):
        paleo.publish(raw, tmp_path / "out")


def test_a_missing_pygplates_names_the_install_command(monkeypatch):
    monkeypatch.setitem(sys.modules, "pygplates", None)
    with pytest.raises(paleo.PaleoError, match="pyGPlates is not installed"):
        paleo.pygplates()


def test_the_fixture_models_match_the_fixtures_lock():
    lock = read_fixtures_lock()
    entries = [e for e in lock["sources"] if e["id"] in paleo.MODEL_OF_SOURCE]
    assert len(entries) == 2
    verify_files(FIXTURES, entries)


# --- The size cap (budget) ------------------------------------------------------------------------------------


def test_the_total_cap_is_what_95_mb_leaves_after_the_app_reserve():
    """#210: `scripts/deploy-budget.json` holds the 95 MB deploy cap and the 3.7 MB app reserve (the app measured
    3,344,590 B); the data cap is derived, so data plus app can never pass 95 MB."""
    assert (budget.DEPLOY_CAP, budget.APP_BUILD_RESERVE) == (95_000_000, 3_700_000)
    assert budget.TOTAL_CAP == budget.DEPLOY_CAP - budget.APP_BUILD_RESERVE == 91_300_000
    assert budget.TOTAL_CAP + budget.APP_BUILD_RESERVE <= 95_000_000 < 100_000_000
    assert budget.TOTAL_CAP + 3_344_590 < 95_000_000  # the measured app fits under a data build at the cap
    assert budget.WARN_TOTAL < budget.TOTAL_CAP


def test_the_events_cap_stays_at_its_ceiling_with_the_slices_counted_as_not_events():
    """On the data-2026-12-11 numbers: files that are not events 29,807,908 B (places and search reserves apart),
    plus the 8,846,644 B of slices measured on the full build."""
    other = 29_807_908 + 8_846_644
    assert budget.events_cap(other) == budget.EVENTS_CAP == 35_000_000


def test_paleo_bytes_over_their_cap_fail_the_budget(tmp_path):
    folder = tmp_path / "data"
    (folder / "paleo").mkdir(parents=True)
    (folder / "paleo" / "index.json").write_bytes(b"x" * (budget.PALEO_CAP + 1))
    with pytest.raises(budget.BudgetError, match=r"paleo/ is 10,200,001 B, over its 10,200,000 B cap"):
        budget.check(folder)


def test_paleo_bytes_at_their_cap_pass(tmp_path):
    folder = tmp_path / "data"
    (folder / "paleo").mkdir(parents=True)
    (folder / "paleo" / "index.json").write_bytes(b"x" * budget.PALEO_CAP)
    assert budget.check(folder)["total"] == budget.PALEO_CAP


# --- The fetch (pipeline/fetch/paleo.py), against a local zip ---------------------------------------------------


@pytest.fixture
def local_zenodo(tmp_path, monkeypatch):
    """A fake Zenodo: `download` copies a small zip with the members of the Merdith model, and the model's MD5 and
    size are those of that zip. Nothing reaches the network."""
    import zipfile
    from pipeline.fetch import paleo as fetch_paleo
    from pipeline.fetch.sources import MERDITH_ID
    m = fetch_paleo.MODELS[MERDITH_ID]
    z = tmp_path / "model.zip"
    with zipfile.ZipFile(z, "w") as zf:
        zf.writestr(m["coastlines"][0], b"coastline bytes")
        zf.writestr(m["rotations"][0], b"rotation bytes")
        zf.writestr(m["static"][0], b"static polygon bytes")
    monkeypatch.setitem(m, "zipMd5", fetch_paleo.md5_file(z))
    monkeypatch.setitem(m, "zipBytes", z.stat().st_size)
    asked = []

    def fake_download(url, dest, *a, **k):
        asked.append(url)
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(z, dest)

    monkeypatch.setattr(fetch_paleo, "download", fake_download)
    return fetch_paleo, MERDITH_ID, z, asked


def test_the_fetch_checks_the_zip_md5_and_locks_each_member_by_sha256(tmp_path, local_zenodo):
    fetch_paleo, source_id, _, asked = local_zenodo
    files = fetch_paleo.fetch_model(tmp_path / "raw", source_id, tmp_path / "work")
    assert asked == ["https://zenodo.org/api/records/13635864/files/Merdith_etal_2021_ESR_v1.2.4.zip/content"]
    assert [f["path"] for f in files] == ["paleo/merdith2021/coastlines.gpmlz", "paleo/merdith2021/rotations.rot",
                                          "paleo/merdith2021/static.gpmlz"]
    for f in files:
        data = (tmp_path / "raw" / f["path"]).read_bytes()
        assert f["bytes"] == len(data) and f["sha256"] == hashlib.sha256(data).hexdigest() and f["url"] == asked[0]


def test_merdiths_static_polygons_are_kept_as_a_deterministic_gpmlz(tmp_path, local_zenodo):
    """#202: Merdith ships the polygons as plain `.gpml`; the snapshot keeps them gzip-compressed, which is what a
    `.gpmlz` file is, with no name and no time in the header, so two fetches store the same bytes."""
    import gzip
    fetch_paleo, source_id, _, _ = local_zenodo
    fetch_paleo.fetch_model(tmp_path / "a", source_id, tmp_path / "work")
    fetch_paleo.fetch_model(tmp_path / "b", source_id, tmp_path / "work")
    stored = (tmp_path / "a" / "paleo" / "merdith2021" / "static.gpmlz").read_bytes()
    assert stored == (tmp_path / "b" / "paleo" / "merdith2021" / "static.gpmlz").read_bytes()
    assert gzip.decompress(stored) == b"static polygon bytes" and stored[:2] == b"\x1f\x8b"
    # Müller's file is already a `.gpmlz` and is kept as it is.
    assert fetch_paleo.gzip_member(b"x") == fetch_paleo.gzip_member(b"x")


def test_a_zip_with_another_md5_fails_and_is_deleted(tmp_path, local_zenodo, monkeypatch):
    from pipeline.fetch.http import FetchError
    fetch_paleo, source_id, _, _ = local_zenodo
    monkeypatch.setitem(fetch_paleo.MODELS[source_id], "zipMd5", "0" * 32)
    monkeypatch.setitem(fetch_paleo.MODELS[source_id], "zipBytes", 10**9)
    with pytest.raises(FetchError, match="MD5 is not the 0{32} Zenodo publishes"):
        fetch_paleo.fetch_model(tmp_path / "raw", source_id, tmp_path / "work")
    assert not (tmp_path / "work" / fetch_paleo.MODELS[source_id]["zip"]).exists()
    assert not (tmp_path / "raw").exists()


def test_a_zip_without_a_needed_member_fails_naming_it(tmp_path, local_zenodo, monkeypatch):
    from pipeline.fetch.http import FetchError
    fetch_paleo, source_id, z, _ = local_zenodo
    monkeypatch.setitem(fetch_paleo.MODELS[source_id], "coastlines", ("Coastlines/other.gpmlz", "coastlines.gpmlz"))
    with pytest.raises(FetchError, match=r"has no member Coastlines/other\.gpmlz"):
        fetch_paleo.fetch_model(tmp_path / "raw", source_id, tmp_path / "work")


def test_a_slice_that_breaks_its_schema_stops_the_build(tmp_path, monkeypatch):
    # The reconstruction puts a longitude past 180 degrees in a slice: publish raises, names the file and the field,
    # and writes no index (#252).
    raw = copy_fixtures(tmp_path)
    monkeypatch.setattr(paleo, "reconstruct", lambda *_: [Polygon([(179, 0), (181, 0), (181, 2), (179, 2)])])
    out = tmp_path / "out"
    with pytest.raises(paleo.PaleoError, match=r"paleo/muller2019/0\.json breaks its PaleoSlice schema: /geometry/coordinates/0/0/1"):
        paleo.publish(raw, out)
    assert not (out / paleo.INDEX).exists()


def test_an_index_that_breaks_its_schema_stops_the_build(tmp_path, monkeypatch):
    # A negative handover age: every slice is fine, the index is not, so the build stops before it writes `index.json`.
    raw = copy_fixtures(tmp_path)
    monkeypatch.setattr(paleo, "HANDOVER_MA", -1)
    out = tmp_path / "out"
    with pytest.raises(paleo.PaleoError, match=r"paleo/index\.json breaks its PaleoIndex schema: /handoverMa"):
        paleo.publish(raw, out)
    assert not (out / paleo.INDEX).exists()
