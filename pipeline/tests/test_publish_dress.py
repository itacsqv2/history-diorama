"""The clothing data in the published folder (issue #280, PR 3): the copy, the check, the 200 MB image budget and the credits.
Every test runs offline on the committed test shard of `fixtures/dress/` or a copy of it."""

import json
import shutil
from pathlib import Path

import pytest
from PIL import Image

from pipeline.dress import harvest
from pipeline.fetch.sources import ROOT
from pipeline.publish import budget, dress, guard

FIXTURE = ROOT / "fixtures" / "dress"
SHARD = "south-asia-1000-1500.json"


@pytest.fixture
def harvest_dir(tmp_path) -> Path:
    """A copy of the test shard that a test may break."""
    src = tmp_path / "harvest"
    shutil.copytree(FIXTURE, src)
    # A real harvest carries one change code; `fixture_cut` is the committed test shard's own.
    edit(src / "sources.json", lambda d: [r.update(changes=["object_images_resized"]) for r in d["records"]])
    return src


def edit(path: Path, change) -> None:
    doc = json.loads(path.read_text(encoding="utf-8"))
    change(doc)
    path.write_text(json.dumps(doc), encoding="utf-8")


# --- the copy ----------------------------------------------------------------------------------------


def test_the_fixture_shard_is_published_with_its_images_and_counted(tmp_path):
    counts = dress.publish(tmp_path / "out", FIXTURE)
    out = tmp_path / "out" / "dress"
    assert counts["shards"] == 1 and counts["items"] == 4 and counts["images"] == 8
    assert counts["imageBytes"] == sum(p.stat().st_size for p in (out / "img").iterdir())
    assert counts["jsonBytes"] == (out / SHARD).stat().st_size
    assert sorted(p.name for p in out.iterdir()) == ["img", SHARD], "sources.json goes to the credits, not to the folder"
    assert "4 objects" in dress.report_line(counts) and "outside the total cap" in dress.report_line(counts)


def test_a_build_without_a_harvest_publishes_nothing_and_says_so(tmp_path):
    for src in (None, tmp_path / "missing", tmp_path):
        counts = dress.publish(tmp_path / "out", src)
        assert counts["shards"] == 0 and not (tmp_path / "out" / "dress").exists()
    assert dress.report_line(counts) == "dress/: no clothing harvest in this build"
    assert dress.source_records(None) == [] and dress.source_records(tmp_path) == []


def test_a_snapshot_build_with_no_harvest_fails_unless_it_says_no_dress(tmp_path):
    missing = tmp_path / "missing"
    with pytest.raises(dress.DressError, match="no clothing harvest at .*--no-dress"):
        dress.locate(True, missing)
    with pytest.raises(dress.DressError, match="no clothing harvest"):
        dress.locate(True, tmp_path)  # an empty folder is no harvest
    assert dress.locate(True, missing, skip=True) is None
    assert dress.locate(False, None) == FIXTURE, "a fixtures build never needs a harvest"


def test_a_folder_with_files_and_no_shard_is_an_error_not_an_absence(tmp_path):
    (tmp_path / "img").mkdir()
    (tmp_path / "img" / "met-1-240.webp").write_bytes(b"x")
    with pytest.raises(dress.DressError, match="holds files but no shard"):
        dress.publish(tmp_path / "out", tmp_path)
    with pytest.raises(dress.DressError, match="holds files but no shard"):
        dress.locate(True, tmp_path)
    assert dress.locate(True, tmp_path, skip=True) is None, "--no-dress ignores the folder"


def test_the_build_takes_the_no_dress_flag():
    import inspect

    from pipeline import build
    assert "no_dress" in inspect.signature(build.build).parameters
    assert "--no-dress" in inspect.getsource(build.main) and "no_dress=args.no_dress" in inspect.getsource(build.main)


def test_a_snapshot_build_reads_the_local_harvest_and_a_fixtures_build_the_test_shard():
    assert dress.source_dir(True) == ROOT / "data" / "dress-out" / "dress"
    assert dress.source_dir(False) == FIXTURE


def test_the_records_come_from_the_harvest_sources_file():
    records = dress.source_records(FIXTURE)
    assert [r["id"] for r in records] == ["src:cleveland-open-access", "src:met-open-access"]
    assert all(r["license"] == "CC0-1.0" and "object_images_resized" in r["changes"] for r in records)


# --- the check ---------------------------------------------------------------------------------------


def test_the_harvest_records_must_be_the_two_museums_under_cc0_with_the_scaled_copy_code(harvest_dir):
    def records(change):
        edit(harvest_dir / "sources.json", change)
        with pytest.raises(dress.DressError) as e:
            dress.source_records(harvest_dir)
        return str(e.value)
    assert "src:other is not the Met or Cleveland" in records(lambda d: d["records"][0].update(id="src:other"))
    edit(harvest_dir / "sources.json", lambda d: d["records"][0].update(id="src:cleveland-open-access"))
    assert "is CC-BY-4.0, not CC0-1.0" in records(lambda d: d["records"][0].update(license="CC-BY-4.0"))
    edit(harvest_dir / "sources.json", lambda d: d["records"][0].update(license="CC0-1.0"))
    old = records(lambda d: d["records"][0].update(changes=["photo_resized"]))
    assert "not ['object_images_resized']" in old and "run it again" in old
    assert "not ['object_images_resized']" in records(lambda d: d["records"][0].update(changes=["fixture_cut", "object_images_resized"]))
    assert "duplicate-id" in records(lambda d: d["records"].append(dict(d["records"][0])))


def test_the_fixture_shard_alone_may_carry_fixture_cut():
    assert all(r["changes"] == ["fixture_cut", "object_images_resized"] for r in dress.source_records(FIXTURE))


def test_a_harvest_without_its_sources_file_fails(harvest_dir):
    (harvest_dir / "sources.json").unlink()
    with pytest.raises(dress.DressError, match="sources.json is missing"):
        dress.publish(harvest_dir.parent / "out", harvest_dir)


def test_a_shard_that_breaks_its_schema_fails_with_the_file_named(harvest_dir):
    edit(harvest_dir / SHARD, lambda d: d["items"][0].update(license="CC-BY-4.0"))
    with pytest.raises(dress.DressError, match=r"1 clothing data problems: south-asia-1000-1500.json"):
        dress.publish(harvest_dir.parent / "out", harvest_dir)
    assert not (harvest_dir.parent / "out" / "dress").exists()


def test_a_shard_named_after_another_cell_fails(harvest_dir):
    (harvest_dir / SHARD).rename(harvest_dir / "europe-1000-1500.json")
    with pytest.raises(dress.DressError, match="named after another cell"):
        dress.check(harvest_dir)


def test_a_shard_that_names_an_unlisted_source_fails(harvest_dir):
    edit(harvest_dir / "sources.json", lambda d: d["records"].pop())
    with pytest.raises(dress.DressError, match="which sources.json does not list"):
        dress.check(harvest_dir)


@pytest.mark.parametrize("name", ["cleveland-2001-240.webp", "met-1002-960.webp"])
def test_a_missing_image_fails(harvest_dir, name):
    (harvest_dir / "img" / name).unlink()
    with pytest.raises(dress.DressError, match=f"has no file img/{name}"):
        dress.check(harvest_dir)


def test_an_image_that_is_not_webp_or_not_an_image_fails(harvest_dir):
    Image.new("RGB", (240, 160)).save(harvest_dir / "img" / "met-1002-240.webp", format="PNG")
    (harvest_dir / "img" / "met-1001-240.webp").write_bytes(b"not an image")
    with pytest.raises(dress.DressError) as e:
        dress.check(harvest_dir)
    assert "met-1002-240.webp is PNG, not WebP" in str(e.value) and "met-1001-240.webp is not an image" in str(e.value)


def test_a_thumbnail_with_the_wrong_shape_fails_and_one_pixel_of_rounding_passes(harvest_dir):
    img = harvest_dir / "img"
    # met:1001 is 640x960, so its thumbnail is 160x240; met:1002 is 960x720, so 240x180.
    assert dress.thumb_size(640, 960) == (160, 240) and dress.thumb_size(960, 720) == (240, 180)
    assert dress.thumb_size(162, 192) == (162, 192), "a picture smaller than 240 px is not scaled up (the real Met object 309543)"
    Image.new("RGB", (161, 240)).save(img / "met-1001-240.webp", format="WEBP")
    Image.new("RGB", (240, 179)).save(img / "met-1002-240.webp", format="WEBP")
    dress.check(harvest_dir)
    Image.new("RGB", (240, 160)).save(img / "met-1001-240.webp", format="WEBP")  # square-ish: another shape
    Image.new("RGB", (240, 177)).save(img / "met-1002-240.webp", format="WEBP")
    with pytest.raises(dress.DressError) as e:
        dress.check(harvest_dir)
    assert "met-1001-240.webp is 240x160, but the shape of its item makes 160x240" in str(e.value)
    assert "met-1002-240.webp is 240x177" in str(e.value)


def test_a_folder_or_a_link_in_img_fails(harvest_dir):
    (harvest_dir / "img" / "sub").mkdir()
    problems = "img/sub is a folder"
    try:
        (harvest_dir / "img" / "link.webp").symlink_to(harvest_dir / "img" / "met-1001-240.webp")
        problems += "|img/link.webp is a link"
    except (OSError, NotImplementedError):
        pass  # a machine that may not make links (Windows without the privilege) still checks the folder
    with pytest.raises(dress.DressError, match=problems):
        dress.check(harvest_dir)
    with pytest.raises(dress.DressError) as e:
        dress.check(harvest_dir)
    assert "only plain image files may be in img/" in str(e.value)


def test_a_large_image_with_the_wrong_size_or_a_big_thumbnail_fails(harvest_dir):
    img = harvest_dir / "img"
    Image.new("RGB", (100, 100)).save(img / "met-1002-960.webp", format="WEBP")
    Image.new("RGB", (400, 300)).save(img / "met-1001-240.webp", format="WEBP")
    with pytest.raises(dress.DressError) as e:
        dress.check(harvest_dir)
    assert "met-1002-960.webp is 100x100, but its item says 960x720" in str(e.value)
    assert "met-1001-240.webp is 400x300, over 240 px" in str(e.value)


def test_a_file_that_belongs_to_no_item_fails(harvest_dir):
    shutil.copyfile(harvest_dir / "img" / "met-1001-240.webp", harvest_dir / "img" / "met-9999-240.webp")
    (harvest_dir / "notes.txt").write_text("x", encoding="utf-8")
    (harvest_dir / "extra").mkdir()
    with pytest.raises(dress.DressError) as e:
        dress.check(harvest_dir)
    assert "img/met-9999-240.webp belongs to no item" in str(e.value)
    assert "notes.txt is not a shard" in str(e.value) and "extra/ is not part of a harvest" in str(e.value)


def test_many_problems_are_counted_and_only_a_few_shown(harvest_dir):
    for p in (harvest_dir / "img").iterdir():
        p.unlink()
    with pytest.raises(dress.DressError, match=r"8 clothing data problems: .*; and 3 more"):
        dress.check(harvest_dir)


# --- the budget --------------------------------------------------------------------------------------


def test_the_image_cap_is_200_mb_and_the_harvest_uses_the_same_number():
    assert budget.DRESS_IMAGE_CAP == 200_000_000 and harvest.IMAGE_CAP_BYTES == budget.DRESS_IMAGE_CAP


def test_the_images_are_outside_the_total_cap_and_the_events_room(tmp_path):
    (tmp_path / "dress" / "img").mkdir(parents=True)
    (tmp_path / "dress" / "img" / "met-1-240.webp").write_bytes(b"x" * 5_000)
    (tmp_path / "dress" / "a-0-1000.json").write_bytes(b"y" * 600)
    assert budget.other_bytes(tmp_path) == 600
    assert budget.check(tmp_path, events_cap=10_000, total_cap=1_500)["total"] == 600, "the shard counts, the image does not"
    (tmp_path / "dress" / "b-0-1000.json").write_bytes(b"y" * 1_000)
    with pytest.raises(budget.BudgetError, match="over the 1,500 B cap"):
        budget.check(tmp_path, events_cap=10_000, total_cap=1_500)


def test_the_build_fails_when_the_images_pass_their_budget(tmp_path, monkeypatch):
    monkeypatch.setattr(budget, "DRESS_IMAGE_CAP", 2_000)
    (tmp_path / "dress" / "img").mkdir(parents=True)
    (tmp_path / "dress" / "img" / "a-1-240.webp").write_bytes(b"x" * 2_000)
    budget.check(tmp_path)  # exactly the cap passes
    (tmp_path / "dress" / "img" / "b-2-960.webp").write_bytes(b"x")
    with pytest.raises(budget.BudgetError, match=r"dress/img/ is 2,001 B, over its 2,000 B budget"):
        budget.check(tmp_path)


def test_the_check_of_a_harvest_fails_before_the_copy_when_the_images_pass_the_cap(harvest_dir, monkeypatch):
    monkeypatch.setattr(budget, "DRESS_IMAGE_CAP", 1_000)
    with pytest.raises(dress.DressError, match=r"over the 1,000 B cap"):
        dress.publish(harvest_dir.parent / "out", harvest_dir)
    assert not (harvest_dir.parent / "out").exists()


def test_the_shards_have_their_own_cap(tmp_path, monkeypatch):
    monkeypatch.setattr(budget, "DRESS_JSON_CAP", 100)
    (tmp_path / "dress").mkdir()
    (tmp_path / "dress" / "a-0-1000.json").write_bytes(b"y" * 101)
    with pytest.raises(budget.BudgetError, match=r"dress/ is 101 B without its images, over its 100 B cap"):
        budget.check(tmp_path)


def test_the_real_harvest_fits_the_json_cap():
    """36 shards were 328,886 B on the 2026-12-21 run; the cap is about three times that."""
    assert 328_886 * 2 < budget.DRESS_JSON_CAP


# --- the guard and the fixture build -----------------------------------------------------------------


def test_the_b6_scan_reads_no_pixels_of_the_clothing_images_but_scans_their_shards(tmp_path):
    (tmp_path / "dress" / "img").mkdir(parents=True)
    (tmp_path / "dress" / "img" / "met-1-240.webp").write_bytes(b"RIFF....WEBPVP8 Q123456789")
    (tmp_path / "dress" / "a-0-1000.json").write_text("{}", encoding="utf-8")
    assert guard.scan_barred(tmp_path, {"Q123456789"}) == 1
    (tmp_path / "dress" / "a-0-1000.json").write_text('{"x": "Q123456789"}', encoding="utf-8")
    with pytest.raises(guard.GuardError, match="dress/a-0-1000.json"):
        guard.scan_barred(tmp_path, {"Q123456789"})


def test_the_fixture_build_publishes_the_test_shard_and_credits_both_museums(fixture_build):
    out, written = fixture_build
    assert sorted(f for f in written if f.startswith("dress/") and not f.startswith("dress/img/")) == [f"dress/{SHARD}"]
    assert len([f for f in written if f.startswith("dress/img/")]) == 8
    records = {r["id"]: r for r in json.loads((out / "sources.json").read_text(encoding="utf-8"))["records"]}
    for sid in ("src:met-open-access", "src:cleveland-open-access"):
        assert records[sid]["license"] == "CC0-1.0"
        assert records[sid]["changes"] == ["fixture_cut", "object_images_resized"]
    assert json.loads((out / "dress" / SHARD).read_text(encoding="utf-8"))["items"][0]["source"] in records
