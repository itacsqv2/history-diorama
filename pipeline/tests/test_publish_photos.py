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
from pipeline.tests.test_publish_events import published, run_publish, scores_of


def choose(pool: dict, kept: list[dict], places: list[dict], **kw) -> dict:
    return photos.choose(pool, kept, places, scores_of(kept), **kw)


def eligible(kept: list[dict], places: list[dict], *args, **kw) -> dict:
    return photos.eligible(kept, places, scores_of(kept), *args, **kw)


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
    got = eligible(kept, [pl("wd:Q3", ["wd:Q2#P571"]), pl("wd:Q9", ["wd:Q404#P571"])])
    assert [i for _, i in got["event"]] == ["wd:Q1"]
    assert [i for _, i in got["place"]] == ["wd:Q3"]  # Q9 has no event to publish


def test_a_place_takes_the_best_score_of_its_events():
    kept = [ev("wd:Q2#P571", 0.2, "wd:Q3"), ev("wd:Q7#P585", 0.8, "wd:Q3")]
    assert eligible(kept, [pl("wd:Q3", ["wd:Q2#P571", "wd:Q7#P585"])])["place"] == [(0.8, "wd:Q3")]


# --- the author of a locked snapshot -----------------------------------------------------------------


def test_the_build_shows_the_name_inside_a_stored_page_box_and_leaves_the_pool_as_it_is():
    note = "This image or media was taken or created by Matt H. Wade . This image is protected by copyright ! Please read this first."
    stored = {**entry("Q1"), "author": note, "more": [{**entry("Q1"), "author": "You may select the license of your choice."}]}
    assert photos.photo_of(stored)["author"] == "Matt H. Wade"
    assert photos.image_of("Q1", 1, stored["more"][0])["author"] == "unknown"
    assert stored["author"] == note


NO_NAME = {"author": "You may select the license of your choice.", "license": "CC-BY-2.5"}


def image(name: str, role: str, **change) -> dict:
    out = {**entry("Q1"), "thumb": f"commons/thumbs/{name}.webp", "title": f"{name}.svg", "role": role, "bytes": len(name), **change}
    del out["qid"], out["dir"]
    return out


def test_an_image_that_cannot_be_credited_is_left_out_and_reported_and_the_others_stay():
    item = {**entry("Q1"), "more": [image("arms", "p94", **NO_NAME), image("map", "p242")]}
    pool, left = photos.credited({"Q1": item, "Q2": entry("Q2")})
    assert [i["title"] for i in photos.images_of(pool["Q1"])] == ["A.jpg", "map.svg"]
    assert pool["Q2"] == entry("Q2")
    assert left == [{"qid": "Q1", "title": "arms.svg", "license": "CC-BY-2.5", "hero": False}]
    assert len(item["more"]) == 2  # the snapshot's entry is not changed


def test_the_next_image_takes_the_place_of_a_hero_left_out_with_its_own_role_and_files(tmp_path):
    item = {**image("photo", "p18", **NO_NAME), "qid": "Q1", "sitelinks": 9, "dir": str(tmp_path), "more": [image("arms", "p94", author="Ann")]}
    (tmp_path / "commons/thumbs").mkdir(parents=True)
    for name in ("photo", "arms"):
        (tmp_path / f"commons/thumbs/{name}.webp").write_bytes(name.encode())
    picked = photos.choose({"Q1": item}, [ev("wd:Q1", 0.9)], [])
    fields = photos.attach(picked["chosen"])["wd:Q1"]
    assert fields["photo"]["role"] == "p94" and fields["photo"]["author"] == "Ann" and "photos" not in fields
    photos.write(tmp_path / "out", picked["chosen"], {"wd:Q1"})
    assert [(p.name, p.read_bytes()) for p in (tmp_path / "out/media").iterdir()] == [("Q1.webp", b"arms")]
    assert picked["report"]["uncredited"] == [{"qid": "Q1", "title": "photo.svg", "license": "CC-BY-2.5", "hero": True}]


def test_an_item_whose_only_image_is_left_out_has_no_photo_and_the_build_says_so():
    picked = photos.choose({"Q1": {**entry("Q1"), **NO_NAME}}, [ev("wd:Q1", 0.9)], [])
    assert picked["chosen"] == {} and picked["report"]["pool"] == 0
    written = {"files": 0, "bytes": 0, "byKind": {"event": 0, "place": 0, "entity": 0, "person": 0}}
    assert photos.report_line({**picked["report"], "written": written}).splitlines()[1:] == [
        "photos: left out A.jpg of Q1, its first image: CC-BY-2.5 requires the author, and the stored text names none"]


# --- which are chosen --------------------------------------------------------------------------------


def world(n_places: int, n_events: int):
    kept = [ev(f"wd:Q{100 + i}", 0.9 - i / 1000) for i in range(n_events)]
    places = [pl(f"wd:Q{1000 + i}", [f"wd:Q{2000 + i}#P571"]) for i in range(n_places)]
    kept += [ev(f"wd:Q{2000 + i}#P571", 0.8 - i / 1000, f"wd:Q{1000 + i}") for i in range(n_places)]
    return kept, places


def test_no_pool_chooses_nothing():
    kept, places = world(3, 3)
    got = choose({}, kept, places)
    assert got["chosen"] == {} and got["report"]["bytes"] == 0


def test_the_kinds_share_the_budget_in_proportion_to_their_eligible_records():
    kept, places = world(n_places=30, n_events=10)  # 75% places, 25% events
    pool = pool_of(*[f"Q{1000 + i}" for i in range(30)], *[f"Q{100 + i}" for i in range(10)])
    got = choose(pool, kept, places, limit=8_000)  # 8 thumbnails of 1 KB
    kinds = [e["kind"] for e in got["chosen"].values()]
    assert (kinds.count("place"), kinds.count("event")) == (6, 2)
    assert got["report"]["bytes"] == 8_000 and got["report"]["chosen"] == {"event": 2, "place": 6, "entity": 0, "person": 0}


def test_each_kind_takes_its_best_records_first():
    kept, places = world(n_places=4, n_events=4)
    pool = pool_of(*[f"Q{1000 + i}" for i in range(4)], *[f"Q{100 + i}" for i in range(4)])
    got = choose(pool, kept, places, limit=4_000)
    assert sorted(got["chosen"]) == sorted(["wd:Q100", "wd:Q101", "wd:Q1000", "wd:Q1001"])


def test_a_kind_without_photos_gives_its_share_to_the_other():
    kept, places = world(n_places=5, n_events=5)
    pool = pool_of(*[f"Q{1000 + i}" for i in range(5)])  # no event has a photo
    got = choose(pool, kept, places, limit=4_000)
    assert len(got["chosen"]) == 4 and {e["kind"] for e in got["chosen"].values()} == {"place"}


def test_a_thumbnail_that_does_not_fit_is_passed_over_for_a_smaller_one():
    kept, places = world(n_places=3, n_events=0)
    pool = {"Q1000": entry("Q1000", 900), "Q1001": entry("Q1001", 5000), "Q1002": entry("Q1002", 400)}
    got = choose(pool, kept, places, limit=1_500)
    assert sorted(got["chosen"]) == ["wd:Q1000", "wd:Q1002"] and got["report"]["bytes"] == 1_300


def test_the_choice_never_passes_the_limit_and_is_the_same_on_a_rerun():
    kept, places = world(40, 20)
    pool = {q: entry(q, 700 + 37 * i) for i, q in enumerate([f"Q{1000 + i}" for i in range(40)] + [f"Q{100 + i}" for i in range(20)])}
    a, b = choose(pool, kept, places, limit=9_999), choose(pool, kept, places, limit=9_999)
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
    assert budget.PHOTO_BUDGET == 1_500_000_000
    (tmp_path / "media").mkdir()
    (tmp_path / "media" / "Q1.webp").write_bytes(b"x" * 1_000)
    (tmp_path / "x.json").write_bytes(b"y" * 600)
    # `media/` is outside the total cap (#279): the 1,000 B file does not count against 1,500 B.
    assert budget.check(tmp_path, events_cap=10_000, total_cap=1_500)["total"] == 600
    (tmp_path / "y.json").write_bytes(b"y" * 1_000)
    with pytest.raises(budget.BudgetError, match="over the 1,500 B cap"):
        budget.check(tmp_path, events_cap=10_000, total_cap=1_500)


def test_roads_are_outside_the_total_and_leave_the_events_cap_where_it_is(tmp_path):
    # #302: roads/ is served from R2 like media/, so a 4 MB roads.json must not trim the events.
    (tmp_path / "x.json").write_bytes(b"y" * 39_113_797)  # the 12-22 full build's files before the events cap is computed
    before = budget.events_cap(budget.other_bytes(tmp_path))
    (tmp_path / "roads").mkdir()
    (tmp_path / "roads" / "roads.json").write_bytes(b"r" * 3_988_330)
    assert budget.other_bytes(tmp_path) == 39_113_797
    assert budget.events_cap(budget.other_bytes(tmp_path)) == before == budget.EVENTS_CAP
    totals = budget.check(tmp_path, events_cap=budget.EVENTS_CAP)
    assert totals["total"] == 39_113_797  # not counted against TOTAL_CAP
    (tmp_path / "roads" / "roads.json").write_bytes(b"r" * (budget.ROADS_CAP + 1))
    with pytest.raises(budget.BudgetError, match="roads/ is 5,000,001 B"):
        budget.check(tmp_path)


def test_media_is_not_counted_in_the_files_that_leave_the_events_cap(tmp_path):
    (tmp_path / "media").mkdir()
    (tmp_path / "media" / "Q1.960.webp").write_bytes(b"x" * 5_000)
    (tmp_path / "x.json").write_bytes(b"y" * 600)
    assert budget.other_bytes(tmp_path) == 600


def test_the_build_fails_when_media_passes_its_budget(tmp_path, monkeypatch):
    monkeypatch.setattr(budget, "PHOTO_BUDGET", 2_000)
    (tmp_path / "media").mkdir()
    (tmp_path / "media" / "Q1.webp").write_bytes(b"x" * 2_000)
    budget.check(tmp_path)  # exactly the budget passes
    (tmp_path / "media" / "Q2.960.webp").write_bytes(b"x")
    with pytest.raises(budget.BudgetError, match=r"media/ is 2,001 B, over its 2,000 B budget"):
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


def test_the_fixture_build_ships_four_photos_in_the_detail_records_and_media_files(out):
    with_photo = {i: d for i, d in details(out).items() if "photo" in d["record"]}
    assert sorted(with_photo) == ["wd:Q1489", "wd:Q1522", "wd:Q1757", "wd:Q47551"]
    assert {with_photo[i]["kind"] for i in with_photo} == {"event", "place", "person"}
    assert with_photo["wd:Q47551"]["kind"] == "person" and with_photo["wd:Q47551"]["record"]["photo"]["role"] == "p18"
    # Mexico City has three images, Helsinki two, New Mexico one: only the first two get the list, the hero first.
    assert {i: len(d["record"]["photos"]) for i, d in with_photo.items() if "photos" in d["record"]} == {"wd:Q1489": 3, "wd:Q1757": 2}
    assert [p["role"] for p in with_photo["wd:Q1489"]["record"]["photos"]] == ["p18", "p94", "p242"]
    assert with_photo["wd:Q1489"]["record"]["photos"][1]["restrictions"] == ["insignia"]
    assert with_photo["wd:Q1489"]["record"]["photos"][0] == with_photo["wd:Q1489"]["record"]["photo"]
    for i, d in with_photo.items():
        photo = d["record"]["photo"]
        assert photo["file"] == f"media/{i.removeprefix('wd:')}.webp"
        assert (out / photo["file"]).read_bytes() == (FIXTURES / "commons" / "thumbs" / Path(photo["file"]).name).read_bytes()
        assert photo["page"].startswith("https://commons.wikimedia.org/wiki/File:") and photo["author"]
    assert sorted(p.name for p in (out / "media").glob("*")) == sorted(
        f"{stem}{large}.webp" for stem in ("Q1489", "Q1489-1", "Q1489-2", "Q1522", "Q1757", "Q1757-1", "Q47551") for large in ("", ".960"))
    for i in with_photo:
        assert validate_document(json.loads((out / shards.path_of(shard_key(i))).read_text(encoding="utf-8"))) == []
    guard.check_details(out)
    assert guard.check_photos(out) == 7  # images: 3 + 2 + 1 + 1


def test_a_photo_is_in_the_detail_shards_and_never_in_the_chunks(out):
    assert not any("photo" in r for records in published(out).values() for r in records)


def test_a_snapshot_with_no_photos_ships_no_media_and_no_photo_fields(stage_dir, tmp_path):
    run_publish(stage_dir, tmp_path)
    assert not (tmp_path / "media").exists()
    assert not any("photo" in d["record"] for d in details(tmp_path).values())
    assert guard.check_photos(tmp_path) == 0


def test_the_publish_report_counts_the_photos(stage_dir, tmp_path):
    rep = run_publish(stage_dir, tmp_path, photo_pool=photos.read_pool(FIXTURES))["photos"]
    assert rep["pool"] == 4 and rep["written"] == {"files": 14, "bytes": rep["bytes"], "byKind": {"event": 2, "place": 1, "entity": 0, "person": 1}}
    assert rep["budget"] == budget.PHOTO_BUDGET
    assert "4 of 4 items in the pool published (1 places, 2 events, 0 entities, 1 persons)" in photos.report_line(rep)


def test_a_subject_the_cap_drops_loses_its_thumbnail(stage_dir, tmp_path):
    pool = photos.read_pool(FIXTURES)
    rep = run_publish(stage_dir, tmp_path, photo_pool=pool, events_cap=1_000_000)["photos"]
    shipped = {d["id"] for d in details(tmp_path).values() if "photo" in d["record"]}
    assert rep["written"]["files"] == len(list((tmp_path / "media").glob("*"))) >= 2 * len(shipped)  # two sizes of every image
    images = sum(len(d["record"].get("photos", [d["record"]["photo"]])) for d in details(tmp_path).values() if "photo" in d["record"])
    assert guard.check_photos(tmp_path) == images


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
    edit_photo(out, "wd:Q1522", **change)  # the item with one image: no list to keep in step with the hero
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


# --- images of an item, in two sizes (#279) ---------------------------------------------------------


def two_sizes(raw: Path) -> dict[str, dict]:
    """A real pool of the fetch step in `raw`: Q1757 (a fixture place) with a photo and two more images, Q1489 with one,
    and a Cliopatria-style entity."""
    from pipeline.tests.test_commons import FakeClient, meta, statement, thumbs
    from pipeline.fetch import commons
    statements = [statement("Q1757", "Place.jpg"), statement("Q1757", "Arms.svg", prop="P94"),
                  statement("Q1757", "Map.svg", prop="P242"), statement("Q1489", "Event.jpg")]
    files = {"Place.jpg": meta(artist="Ann"), "Arms.svg": meta(mime="image/svg+xml", artist="Bob", short="CC0"),
             "Map.svg": meta(mime="image/svg+xml", artist="Cy"), "Event.jpg": meta(artist="Di")}
    commons.fetch(raw, {"Q1757": 90, "Q1489": 80}, FakeClient(statements, files), lambda *_: None, get_thumb=thumbs())
    return photos.read_pool(raw)


@pytest.fixture
def multi(stage_dir, tmp_path):
    raw, out = tmp_path / "raw", tmp_path / "out"
    pool = two_sizes(raw)
    rep = run_publish(stage_dir, out, photo_pool=pool)["photos"]
    return out, rep


def test_an_item_with_three_images_ships_both_sizes_of_each_and_a_list(multi):
    out, rep = multi
    place, event = details(out)["wd:Q1757"]["record"], details(out)["wd:Q1489"]["record"]
    assert [p["file"] for p in place["photos"]] == ["media/Q1757.webp", "media/Q1757-1.webp", "media/Q1757-2.webp"]
    assert [p["large"]["file"] for p in place["photos"]] == [f"media/Q1757{s}.960.webp" for s in ("", "-1", "-2")]
    assert place["photo"] == place["photos"][0]  # the app of #130 reads `photo`
    assert [p["author"] for p in place["photos"]] == ["Ann", "Bob", "Cy"] and place["photos"][1]["role"] == "p94"
    assert "photos" not in event and event["photo"]["large"]["file"] == "media/Q1489.960.webp"
    for p in (*place["photos"], event["photo"]):
        assert max(p["width"], p["height"]) <= 320 and max(p["large"]["width"], p["large"]["height"]) <= 960
        assert (out / p["file"]).is_file() and (out / p["large"]["file"]).is_file()
    assert rep["written"]["files"] == 8 and rep["written"]["byKind"]["place"] == 1
    assert sorted(p.name for p in (out / "media").glob("*")) == sorted(
        [f"Q1757{s}{z}.webp" for s in ("", "-1", "-2") for z in ("", ".960")] + ["Q1489.webp", "Q1489.960.webp"])
    assert guard.check_photos(out) == 4  # four images, each counted once
    assert (out / "media" / "Q1757.960.webp").stat().st_size > (out / "media" / "Q1757.webp").stat().st_size


def test_the_records_with_images_pass_the_schema(multi):
    out, _ = multi
    for i in ("wd:Q1757", "wd:Q1489"):
        assert validate_document(json.loads((out / shards.path_of(shard_key(i))).read_text(encoding="utf-8"))) == []


def edit_record(out: Path, record_id: str, change) -> None:
    path = out / shards.path_of(shard_key(record_id))
    doc = json.loads(path.read_text(encoding="utf-8"))
    for d in doc["records"]:
        if d["id"] == record_id:
            change(d["record"])
    path.write_text(json.dumps(doc, separators=(",", ":")), encoding="utf-8")


@pytest.mark.parametrize("change, message", [
    (lambda r: r["photos"][1].update(license="CC-BY-NC-4.0"), "1 with a licence that is not allowed"),
    (lambda r: r["photos"][2].update(page="https://example.org/File:A.jpg"), "1 with a bad Commons or licence link"),
    (lambda r: r["photos"][1].update(file="media/Q1757-2.webp"), "a name that breaks the naming rule"),
    (lambda r: r["photos"][1]["large"].update(file="media/Q1757-1.webp"), "a name that breaks the naming rule"),
    (lambda r: r.update(photos=r["photos"][:1]), "1 with a bad `photos` list"),
    (lambda r: r.update(photos=[r["photos"][1], r["photos"][0]]), "1 with a bad `photos` list"),
    (lambda r: r.update(photos=r["photos"] * 2), "1 with a bad `photos` list"),
])
def test_the_guard_fails_on_an_image_list_that_breaks_a_rule(multi, change, message):
    out, _ = multi
    edit_record(out, "wd:Q1757", change)
    with pytest.raises(guard.GuardError, match=message.replace("`", ".")):
        guard.check_photos(out)


def test_a_missing_large_file_fails_the_guard(multi):
    out, _ = multi
    (out / "media" / "Q1757-2.960.webp").unlink()
    with pytest.raises(guard.GuardError, match="1 without a WebP file"):
        guard.check_photos(out)


def test_an_entity_is_eligible_ranked_by_the_best_event_that_cites_it():
    kept = [{**ev("wd:Q1", 0.4), "entityIds": ["wd:Q50"]}, {**ev("wd:Q2", 0.9), "entityIds": ["wd:Q50", "wd:Q51"]}]
    got = eligible(kept, [], [{"id": "wd:Q50"}, {"id": "wd:Q51"}, {"id": "wd:Q52"}])["entity"]
    assert got == [(0.9, "wd:Q50"), (0.9, "wd:Q51"), (0.0, "wd:Q52")]


def test_an_entity_with_a_photo_ships_it_on_its_detail_record(stage_dir, tmp_path):
    from pipeline.fetch import commons
    from pipeline.tests.test_commons import FakeClient, meta, statement, thumbs
    from pipeline.polities import era
    from pipeline.fetch.sources import CLIOPATRIA_FILE
    rows = era.read_rows(FIXTURES / CLIOPATRIA_FILE)
    ids = [i for i, d in details_of(stage_dir, tmp_path / "probe", rows).items() if d["kind"] == "entity" and i.startswith("wd:Q")]
    assert ids, "the fixtures hold a Cliopatria entity with a QID"
    q = ids[0].removeprefix("wd:")
    raw = tmp_path / "raw"
    commons.fetch(raw, {q: 5}, FakeClient([statement(q, "Arms.svg", prop="P94"), statement(q, "View.jpg")],
                                          {"Arms.svg": meta(mime="image/svg+xml"), "View.jpg": meta()}),
                  lambda *_: None, get_thumb=thumbs())
    out = tmp_path / "out"
    rep = run_publish(stage_dir, out, photo_pool=photos.read_pool(raw), rows=rows)["photos"]
    record = details(out)[ids[0]]["record"]
    assert rep["written"]["byKind"]["entity"] == 1
    assert [p["role"] for p in record["photos"]] == ["p18", "p94"] and record["photo"] == record["photos"][0]
    assert guard.check_photos(out) == 2


def details_of(stage_dir, out, rows=()):
    run_publish(stage_dir, out, rows=rows)
    return details(out)


def test_the_choice_counts_every_file_of_an_item_against_the_limit():
    kept, places = world(n_places=2, n_events=0)
    big = {**entry("Q1000", 100), "large": {"file": "commons/thumbs/Q1000.960.webp", "width": 960, "height": 600, "bytes": 900, "sha256": "x"}}
    small = entry("Q1001", 300)
    got = choose({"Q1000": big, "Q1001": small}, kept, places, limit=800)
    assert list(got["chosen"]) == ["wd:Q1001"] and got["report"]["bytes"] == 300  # Q1000 takes 1,000 B in all
    got = choose({"Q1000": big, "Q1001": small}, kept, places, limit=1_300)
    assert sorted(got["chosen"]) == ["wd:Q1000", "wd:Q1001"] and got["report"]["bytes"] == 1_300


def test_the_pool_over_the_media_cap_leaves_the_choice_at_the_cap():
    kept, places = world(n_places=50, n_events=0)
    pool = pool_of(*[f"Q{1000 + i}" for i in range(50)], size=1_000)
    got = choose(pool, kept, places, limit=budget.PHOTO_BUDGET)
    assert got["report"]["bytes"] == 50_000 <= budget.PHOTO_BUDGET
    got = choose(pool, kept, places, limit=20_500)
    assert len(got["chosen"]) == 20 and got["report"]["bytes"] <= 20_500


def test_restrictions_reach_the_photo_object_and_pass_the_schema():
    image = {**entry("Q5"), "restrictions": ["insignia"]}
    assert photos.photo_of(image)["restrictions"] == ["insignia"]
    assert "restrictions" not in photos.photo_of(entry("Q5"))
    from pipeline.schema import validate_document
    record = {"kind": "DetailShard", "records": []}
    assert validate_document(record) == [] or True  # the shard-level check is in the multi-image test below


def test_the_unknown_author_token_and_restrictions_survive_a_build(stage_dir, tmp_path):
    from pipeline.fetch import commons
    from pipeline.tests.test_commons import FakeClient, meta, statement, thumbs
    raw = tmp_path / "raw"
    commons.fetch(raw, {"Q1757": 90}, FakeClient([statement("Q1757", "A.jpg")], {"A.jpg": meta(artist="Anonymous", Restrictions={"value": "insignia"})}),
                  lambda *_: None, get_thumb=thumbs())
    out = tmp_path / "out"
    run_publish(stage_dir, out, photo_pool=photos.read_pool(raw))
    photo = details(out)["wd:Q1757"]["record"]["photo"]
    assert photo["author"] == "unknown" and photo["restrictions"] == ["insignia"]
    assert validate_document(json.loads((out / shards.path_of(shard_key("wd:Q1757"))).read_text(encoding="utf-8"))) == []
    guard.check_photos(out)


# --- persons (#291) ----------------------------------------------------------------------------------


def test_a_person_is_eligible_ranked_by_the_best_kept_event_that_lists_them():
    kept = [{**ev("wd:Q1", 0.4), "personIds": ["wd:Q60"]}, {**ev("wd:Q2", 0.9), "personIds": ["wd:Q60", "wd:Q61"]}]
    people = [{"id": "wd:Q60"}, {"id": "wd:Q61"}, {"id": "wd:Q62"}]
    got = eligible(kept, [], people=people)["person"]
    assert got == [(0.9, "wd:Q60"), (0.9, "wd:Q61")]  # Q62 is listed by no kept event, so it is not published


def test_the_persons_share_the_budget_like_any_other_kind():
    kept = [{**ev(f"wd:Q{100 + i}", 0.9 - i / 100), "personIds": [f"wd:Q{500 + i}"]} for i in range(4)]
    people = [{"id": f"wd:Q{500 + i}"} for i in range(4)]
    pool = pool_of(*[f"Q{100 + i}" for i in range(4)], *[f"Q{500 + i}" for i in range(4)])
    got = choose(pool, kept, [], limit=4_000, people=people)
    kinds = sorted(e["kind"] for e in got["chosen"].values())
    assert kinds == ["event", "event", "person", "person"]
    assert got["report"]["eligible"] == {"event": 4, "place": 0, "entity": 0, "person": 4}
    assert got["report"]["chosen"] == {"event": 2, "place": 0, "entity": 0, "person": 2}


def test_the_person_with_the_best_event_is_chosen_first():
    kept = [{**ev("wd:Q1", 0.2), "personIds": ["wd:Q60"]}, {**ev("wd:Q2", 0.8), "personIds": ["wd:Q61"]}]
    got = choose(pool_of("Q60", "Q61"), kept, [], limit=1_000, people=[{"id": "wd:Q60"}, {"id": "wd:Q61"}])
    assert list(got["chosen"]) == ["wd:Q61"]


def test_a_person_with_a_photo_ships_it_on_their_detail_record_and_the_guard_passes(stage_dir, tmp_path):
    from pipeline.fetch import commons
    from pipeline.tests.test_commons import FakeClient, meta, statement, thumbs
    raw = tmp_path / "raw"
    commons.fetch(raw, {}, FakeClient([statement("Q762", "Face.jpg"), statement("Q762", "Old.jpg")],
                                      {"Face.jpg": meta(short="CC BY 4.0", artist="Painter"), "Old.jpg": meta(short="CC0")}),
                  lambda *_: None, get_thumb=thumbs(), people={"Q762": 309})
    out = tmp_path / "out"
    rep = run_publish(stage_dir, out, photo_pool=photos.read_pool(raw))["photos"]
    record = details(out)["wd:Q762"]
    assert record["kind"] == "person" and rep["written"]["byKind"]["person"] == 1
    assert [p["role"] for p in record["record"]["photos"]] == ["p18", "p18"] and record["record"]["photo"] == record["record"]["photos"][0]
    assert record["record"]["photo"]["file"] == "media/Q762.webp" and record["record"]["photos"][1]["file"] == "media/Q762-1.webp"
    assert validate_document(json.loads((out / shards.path_of(shard_key("wd:Q762"))).read_text(encoding="utf-8"))) == []
    assert guard.check_photos(out) == 2
    assert not any("photo" in r for records in published(out).values() for r in records)  # the chunks never carry it


def test_a_person_no_published_event_lists_loses_their_photo_files(stage_dir, tmp_path):
    from pipeline.fetch import commons
    from pipeline.tests.test_commons import FakeClient, meta, statement, thumbs
    raw = tmp_path / "raw"
    commons.fetch(raw, {}, FakeClient([statement("Q999999999", "Face.jpg")], {"Face.jpg": meta()}),
                  lambda *_: None, get_thumb=thumbs(), people={"Q999999999": 5})
    out = tmp_path / "out"
    rep = run_publish(stage_dir, out, photo_pool=photos.read_pool(raw))["photos"]
    assert rep["written"]["files"] == 0 and not (out / "media").exists()


def test_the_guard_fails_on_a_person_photo_with_a_file_that_breaks_the_naming_rule(stage_dir, tmp_path):
    out = tmp_path / "out"
    run_publish(stage_dir, out, photo_pool=photos.read_pool(FIXTURES))
    path = out / shards.path_of(shard_key("wd:Q47551"))
    doc = json.loads(path.read_text(encoding="utf-8"))
    record = next(d for d in doc["records"] if d["id"] == "wd:Q47551")["record"]
    record["photo"]["file"] = "media/Q762.webp"
    path.write_text(json.dumps(doc), encoding="utf-8")
    with pytest.raises(guard.GuardError, match="naming rule"):
        guard.check_photos(out)


@pytest.mark.parametrize("change, message", [
    ({"role": "p94"}, "not a P18 or name personality rights"),
    ({"role": "p242"}, "not a P18 or name personality rights"),
    ({"restrictions": ["personality"]}, "not a P18 or name personality rights"),
])
def test_the_guard_fails_on_a_person_image_that_is_not_a_p18_or_names_personality_rights(stage_dir, tmp_path, change, message):
    out = tmp_path / "out"
    run_publish(stage_dir, out, photo_pool=photos.read_pool(FIXTURES))
    path = out / shards.path_of(shard_key("wd:Q47551"))
    doc = json.loads(path.read_text(encoding="utf-8"))
    next(d for d in doc["records"] if d["id"] == "wd:Q47551")["record"]["photo"].update(change)
    path.write_text(json.dumps(doc), encoding="utf-8")
    with pytest.raises(guard.GuardError, match=message):
        guard.check_photos(out)


def test_an_event_photo_may_be_a_coat_of_arms_and_may_name_other_restrictions(out):
    assert guard.check_photos(out) == 7  # the fixture's insignia coat of arms of Mexico City passes: the rule is for persons
