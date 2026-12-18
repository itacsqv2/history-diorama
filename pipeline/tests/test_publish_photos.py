"""#130: which records get a photo, the files and fields that ship, the budget and the guard."""

import json
import shutil
from pathlib import Path

import pytest

from pipeline import publish
from pipeline.events import stage
from pipeline.fetch.sources import FIXTURES
from pipeline.publish import budget, guard, photos, shards
from pipeline.schema import shard_key, validate_document
from pipeline.tests.test_publish_events import published, run_publish


def ev(i: str, score: float, place: str | None = None) -> dict:
    return {"id": i, "relevance": {"score": score}, **({"placeId": place} if place else {})}


def pl(i: str, events: list[str]) -> dict:
    return {"id": i, "eventIds": events}


def entry(q: str, size: int = 1000) -> dict:
    return {"qid": q, "bytes": size, "dir": "x", "thumb": f"commons/thumbs/{q}.webp", "width": 320, "height": 200,
            "author": "A", "license": "CC0-1.0", "licenseName": "CC0 1.0", "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
            "page": "https://commons.wikimedia.org/wiki/File:A.jpg", "title": "A.jpg"}


def pool_of(*qs: str, size: int = 1000) -> dict[str, dict]:
    return {q: entry(q, size) for q in qs}


# --- who is eligible ---------------------------------------------------------------------------------


def test_only_places_and_events_with_an_item_of_their_own_are_eligible():
    kept = [ev("wd:Q1", 0.9), ev("wd:Q2#P571", 0.99, "wd:Q3"), ev("wd:Q4#P580", 0.5), ev("wd:Q5#P585", 0.5),
            ev("noaa-eq:1", 0.8), ev("test:e1", 0.8)]
    got = photos.eligible(kept, [pl("wd:Q3", ["wd:Q2#P571"]), pl("wd:Q9", ["wd:Q404#P571"])])
    assert [i for _, i in got["event"]] == ["wd:Q1"]
    assert [i for _, i in got["place"]] == ["wd:Q3"]  # Q9 has no event to publish


def test_a_place_takes_the_best_score_of_its_events():
    kept = [ev("wd:Q2#P571", 0.2, "wd:Q3"), ev("wd:Q7#P585", 0.8, "wd:Q3")]
    assert photos.eligible(kept, [pl("wd:Q3", ["wd:Q2#P571", "wd:Q7#P585"])])["place"] == [(0.8, "wd:Q3")]


# --- which are chosen --------------------------------------------------------------------------------


def world(n_places: int, n_events: int):
    kept = [ev(f"wd:Q{100 + i}", 0.9 - i / 1000) for i in range(n_events)]
    places = [pl(f"wd:Q{1000 + i}", [f"wd:Q{2000 + i}#P571"]) for i in range(n_places)]
    kept += [ev(f"wd:Q{2000 + i}#P571", 0.8 - i / 1000, f"wd:Q{1000 + i}") for i in range(n_places)]
    return kept, places


def test_no_pool_chooses_nothing():
    kept, places = world(3, 3)
    got = photos.choose({}, kept, places)
    assert got["chosen"] == {} and got["report"]["bytes"] == 0


def test_the_kinds_share_the_budget_in_proportion_to_their_eligible_records():
    kept, places = world(n_places=30, n_events=10)  # 75% places, 25% events
    pool = pool_of(*[f"Q{1000 + i}" for i in range(30)], *[f"Q{100 + i}" for i in range(10)])
    got = photos.choose(pool, kept, places, limit=8_000)  # 8 thumbnails of 1 KB
    kinds = [e["kind"] for e in got["chosen"].values()]
    assert (kinds.count("place"), kinds.count("event")) == (6, 2)
    assert got["report"]["bytes"] == 8_000 and got["report"]["chosen"] == {"event": 2, "place": 6}


def test_each_kind_takes_its_best_records_first():
    kept, places = world(n_places=4, n_events=4)
    pool = pool_of(*[f"Q{1000 + i}" for i in range(4)], *[f"Q{100 + i}" for i in range(4)])
    got = photos.choose(pool, kept, places, limit=4_000)
    assert sorted(got["chosen"]) == sorted(["wd:Q100", "wd:Q101", "wd:Q1000", "wd:Q1001"])


def test_a_kind_without_photos_gives_its_share_to_the_other():
    kept, places = world(n_places=5, n_events=5)
    pool = pool_of(*[f"Q{1000 + i}" for i in range(5)])  # no event has a photo
    got = photos.choose(pool, kept, places, limit=4_000)
    assert len(got["chosen"]) == 4 and {e["kind"] for e in got["chosen"].values()} == {"place"}


def test_a_thumbnail_that_does_not_fit_is_passed_over_for_a_smaller_one():
    kept, places = world(n_places=3, n_events=0)
    pool = {"Q1000": entry("Q1000", 900), "Q1001": entry("Q1001", 5000), "Q1002": entry("Q1002", 400)}
    got = photos.choose(pool, kept, places, limit=1_500)
    assert sorted(got["chosen"]) == ["wd:Q1000", "wd:Q1002"] and got["report"]["bytes"] == 1_300


def test_the_choice_never_passes_the_limit_and_is_the_same_on_a_rerun():
    kept, places = world(40, 20)
    pool = {q: entry(q, 700 + 37 * i) for i, q in enumerate([f"Q{1000 + i}" for i in range(40)] + [f"Q{100 + i}" for i in range(20)])}
    a, b = photos.choose(pool, kept, places, limit=9_999), photos.choose(pool, kept, places, limit=9_999)
    assert a["report"]["bytes"] <= 9_999 and list(a["chosen"]) == list(b["chosen"])


def test_the_photo_object_carries_what_the_panel_credits():
    p = photos.photo_of(entry("Q5"))
    assert p["file"] == "media/Q5.webp" and set(p) == {"file", "width", "height", "author", "license", "licenseName",
                                                        "licenseUrl", "page", "title"}


# --- the budget --------------------------------------------------------------------------------------


def test_the_photos_take_no_reserve_from_the_events_cap_and_the_total_cap_still_fails_the_build(tmp_path):
    other = 30_000_000
    room = budget.TOTAL_CAP - other - budget.APP_BUILD_RESERVE - budget.PLACES_RESERVE - budget.SEARCH_RESERVE
    assert budget.events_cap(other) == min(budget.EVENTS_CAP, room)  # lead's ruling on #130
    assert budget.PHOTO_BUDGET == 2_000_000
    (tmp_path / "media").mkdir()
    (tmp_path / "media" / "Q1.webp").write_bytes(b"x" * 1_000)
    assert budget.check(tmp_path, events_cap=10_000, total_cap=1_500)["total"] == 1_000
    (tmp_path / "x.json").write_bytes(b"y" * 600)
    with pytest.raises(budget.BudgetError, match="over the 1,500 B cap"):
        budget.check(tmp_path, events_cap=10_000, total_cap=1_500)


def test_the_build_fails_when_media_passes_its_budget(tmp_path):
    (tmp_path / "media").mkdir()
    (tmp_path / "media" / "Q1.webp").write_bytes(b"x" * budget.PHOTO_BUDGET)
    assert budget.check(tmp_path)["total"] == budget.PHOTO_BUDGET  # exactly the budget passes
    (tmp_path / "media" / "Q2.webp").write_bytes(b"x")
    with pytest.raises(budget.BudgetError, match=r"media/ is 2,000,001 B, over its 2,000,000 B budget"):
        budget.check(tmp_path)


# --- the build on the fixtures -----------------------------------------------------------------------


@pytest.fixture(scope="module")
def stage_dir(tmp_path_factory) -> Path:
    folder = tmp_path_factory.mktemp("photostage") / "wikidata"
    stage.run(FIXTURES, folder)
    return folder


@pytest.fixture
def out(stage_dir, tmp_path) -> Path:
    run_publish(stage_dir, tmp_path, photo_pool=photos.read_pool(FIXTURES))
    return tmp_path


def details(out: Path) -> dict[str, dict]:
    return {d["id"]: d for key in shards.SHARD_KEYS
            for d in json.loads((out / shards.path_of(key)).read_text(encoding="utf-8"))["records"]}


def test_the_fixture_build_ships_three_photos_in_the_detail_records_and_media_files(out):
    with_photo = {i: d for i, d in details(out).items() if "photo" in d["record"]}
    assert sorted(with_photo) == ["wd:Q1489", "wd:Q1522", "wd:Q1757"]
    assert {with_photo[i]["kind"] for i in with_photo} == {"event", "place"}
    for i, d in with_photo.items():
        photo = d["record"]["photo"]
        assert photo["file"] == f"media/{i.removeprefix('wd:')}.webp"
        assert (out / photo["file"]).read_bytes() == (FIXTURES / "commons" / "thumbs" / Path(photo["file"]).name).read_bytes()
        assert photo["page"].startswith("https://commons.wikimedia.org/wiki/File:") and photo["author"]
    assert sorted(p.name for p in (out / "media").glob("*")) == ["Q1489.webp", "Q1522.webp", "Q1757.webp"]
    for i in with_photo:
        assert validate_document(json.loads((out / shards.path_of(shard_key(i))).read_text(encoding="utf-8"))) == []
    guard.check_details(out)
    assert guard.check_photos(out) == 3


def test_a_photo_is_in_the_detail_shards_and_never_in_the_chunks(out):
    assert not any("photo" in r for records in published(out).values() for r in records)


def test_a_snapshot_with_no_photos_ships_no_media_and_no_photo_fields(stage_dir, tmp_path):
    run_publish(stage_dir, tmp_path)
    assert not (tmp_path / "media").exists()
    assert not any("photo" in d["record"] for d in details(tmp_path).values())
    assert guard.check_photos(tmp_path) == 0


def test_the_publish_report_counts_the_photos(stage_dir, tmp_path):
    rep = run_publish(stage_dir, tmp_path, photo_pool=photos.read_pool(FIXTURES))["photos"]
    assert rep["pool"] == 3 and rep["written"] == {"files": 3, "bytes": rep["bytes"], "byKind": {"event": 2, "place": 1}}
    assert rep["budget"] == budget.PHOTO_BUDGET
    assert "3 of 3 in the pool published, 1 places and 2 events" in photos.report_line(rep)


def test_a_subject_the_cap_drops_loses_its_thumbnail(stage_dir, tmp_path):
    pool = photos.read_pool(FIXTURES)
    rep = run_publish(stage_dir, tmp_path, photo_pool=pool, events_cap=1_000_000)["photos"]
    shipped = {d["id"] for d in details(tmp_path).values() if "photo" in d["record"]}
    assert rep["written"]["files"] == len(shipped) == len(list((tmp_path / "media").glob("*"))) if shipped else True
    assert guard.check_photos(tmp_path) == len(shipped)


# --- the guard ---------------------------------------------------------------------------------------


def edit_photo(out: Path, record_id: str, **change) -> None:
    path = out / shards.path_of(shard_key(record_id))
    doc = json.loads(path.read_text(encoding="utf-8"))
    for d in doc["records"]:
        if d["id"] == record_id:
            d["record"]["photo"] = {**d["record"]["photo"], **change}
    path.write_text(json.dumps(doc, separators=(",", ":")), encoding="utf-8")


@pytest.mark.parametrize("change, message", [
    ({"license": "GFDL-1.3"}, "1 with a licence that is not allowed"),
    ({"license": "CC-BY-NC-4.0"}, "1 with a licence that is not allowed"),
    ({"page": "https://example.org/wiki/File:A.jpg"}, "1 with a bad Commons or licence link"),
    ({"licenseUrl": "https://example.org/license"}, "1 with a bad Commons or licence link"),
    ({"license": "CC-BY-4.0-NC"}, "1 with a licence that is not allowed"),
    ({"license": "CC-BY-SA-4.0-ND"}, "1 with a licence that is not allowed"),
    # The code CC BY-SA 4.0 with the NC page, or with another licence's name, is a mismatch (the table of `licence_facts`).
    ({"licenseUrl": "https://creativecommons.org/licenses/by-nc/4.0/"}, "1 with a licence that is not allowed"),
    ({"licenseName": "CC BY 4.0"}, "1 with a licence that is not allowed"),
    ({"file": "media/Other.webp"}, "1 without a WebP file"),
])
def test_the_guard_fails_on_a_photo_that_breaks_a_rule(out, change, message):
    edit_photo(out, "wd:Q1757", **change)
    with pytest.raises(guard.GuardError, match=message):
        guard.check_photos(out)


def test_the_guard_fails_on_an_orphan_file_and_on_a_file_that_is_not_a_webp(out):
    (out / "media" / "Q9.webp").write_bytes(b"RIFF\0\0\0\0WEBPx")
    with pytest.raises(guard.GuardError, match="1 files in media/ that no record uses"):
        guard.check_photos(out)
    (out / "media" / "Q9.webp").unlink()
    (out / "media" / "Q1757.webp").write_bytes(b"not a webp at all")
    with pytest.raises(guard.GuardError, match="1 without a WebP file"):
        guard.check_photos(out)


@pytest.mark.parametrize("new_id", ["wd:Q1522#P571", "wd:Q1522#P580", "wd:Q1522#P585", "noaa-eq:1522", "test:e1522"])
def test_the_guard_fails_on_a_photo_of_a_founding_point_or_noaa_record(out, new_id):
    # Q1522 is an event with its own item; renaming its record makes it a founding, point-in-time or NOAA record,
    # which shows its item and never a photo of its own.
    for key in shards.SHARD_KEYS:
        path = out / shards.path_of(key)
        text = path.read_text(encoding="utf-8")
        if '"id":"wd:Q1522","kind":"event"' in text:
            path.write_text(text.replace('"id":"wd:Q1522","kind":"event"', f'"id":"{new_id}","kind":"event"'), encoding="utf-8")
    with pytest.raises(guard.GuardError, match="1 on a record that may not have one"):
        guard.check_photos(out)


def test_the_barred_value_scan_skips_the_thumbnails_of_media_and_nothing_else(tmp_path):
    barred = {"Q4242"}
    (tmp_path / "media").mkdir()
    (tmp_path / "media" / "Q1.webp").write_bytes(b"RIFF....WEBP pixels Q4242 pixels")  # pixels may spell anything
    assert guard.scan_barred(tmp_path, barred) == 0  # the thumbnail is not scanned, so nothing counts
    (tmp_path / "details").mkdir()
    (tmp_path / "details" / "00.json").write_text('{"x":"Q4242"}', encoding="utf-8")
    with pytest.raises(guard.GuardError, match="details/00.json"):
        guard.scan_barred(tmp_path, barred)
    (tmp_path / "details" / "00.json").unlink()
    (tmp_path / "cosmos" / "img").mkdir(parents=True)
    (tmp_path / "cosmos" / "img" / "x.webp").write_bytes(b"RIFF....WEBP Q4242")  # a WebP outside media/ is scanned
    with pytest.raises(guard.GuardError, match="cosmos/img/x.webp"):
        guard.scan_barred(tmp_path, barred)


def test_a_thumbnail_of_another_size_than_the_snapshot_lists_fails(tmp_path):
    shutil.copytree(FIXTURES / "commons", tmp_path / "commons")
    (tmp_path / "commons" / "thumbs" / "Q1757.webp").write_bytes(b"short")
    pool = photos.read_pool(tmp_path)
    with pytest.raises(photos.PhotoError, match="not the .* B the snapshot lists"):
        photos.write(tmp_path / "out", {"wd:Q1757": {**pool["Q1757"], "kind": "place"}}, {"wd:Q1757"})


def test_read_pool_rejects_a_snapshot_whose_photos_carry_an_e_mail_address(tmp_path):
    """#210: the build refuses a snapshot that holds one, whoever made it."""
    (tmp_path / "commons").mkdir()
    (tmp_path / "commons" / "photos.json").write_text(
        json.dumps({"photos": [{"qid": "Q1", "author": "Jane <jane@example.com>"}]}), encoding="utf-8")
    with pytest.raises(photos.PhotoError, match="e-mail"):
        photos.read_pool(tmp_path)
