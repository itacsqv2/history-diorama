"""#130: the refresh step that fetches photos (`pipeline/fetch/commons.py`). No network: a fake client answers."""

import io
import json
import re

import pytest
from PIL import Image

from pipeline.fetch import commons, http, refresh, sparql
from pipeline.fetch.sources import COMMONS_ID, check_sources


def image(size=(1000, 500), mode="RGB", fmt="JPEG", **save):
    out = io.BytesIO()
    Image.new(mode, size, "red").save(out, fmt, **save)
    return out.getvalue()


def statement(q, name, rank="NormalRank", prop="P18"):
    return {"item": f"http://www.wikidata.org/entity/{q}", "prop": prop, "rank": f"http://wikiba.se/ontology#{rank}",
            "file": f"http://commons.wikimedia.org/wiki/Special:FilePath/{name.replace(' ', '%20')}"}


def meta(short="CC BY-SA 4.0", artist="Jane Doe", mime="image/jpeg", **extra):
    return {"mime": mime, "width": 1000, "height": 500, "thumburl": "https://upload.wikimedia.org/thumb.jpg",
            "extmetadata": {"LicenseShortName": {"value": short}, "Artist": {"value": artist}, **extra}}


class FakeClient:
    """Answers the P18 query from `statements` and the Commons API from `files`; counts what it was asked."""

    def __init__(self, statements, files):
        self.statements, self.files, self.asked = statements, files, []

    def wait_turn(self):
        pass

    def get_json(self, url, params, *, kind="api", **kw):
        self.asked.append((kind, url, params))
        if url == sparql.ENDPOINT:
            query = params["query"]
            rows = [r for r in self.statements if f"wd:{sparql.qid(r['item'])} " in query]
            body = {"results": {"bindings": [{k: {"value": v} for k, v in r.items()} for r in rows]}}
        else:
            titles = [t.removeprefix("File:") for t in params["titles"].split("|")]
            pages = [{"title": f"File:{t}", "imageinfo": [self.files[t]]} if t in self.files else
                     {"title": f"File:{t}", "missing": True} for t in titles]
            body = {"query": {"pages": pages}}
        return json.dumps(body).encode(), body


def thumbs(calls=None):
    def get(url, dest):
        if calls is not None:
            calls.append(url)
        dest.write_bytes(image((1200, 800)))
    return get


SITELINKS = {"Q1": 300, "Q2": 200, "Q3": 100, "Q4": 50, "Q5": 10}


def test_candidates_are_the_best_known_with_ties_by_qid_number():
    assert commons.candidates({"Q10": 5, "Q9": 5, "Q2": 7, "Q3": 1}, 3) == ["Q2", "Q9", "Q10"]


def test_image_files_gives_every_statement_with_its_role_and_rank_and_drops_deprecated_ones():
    client = FakeClient([statement("Q1", "B.jpg"), statement("Q1", "A.jpg", "PreferredRank"),
                         statement("Q1", "Arms.svg", prop="P94"), statement("Q1", "Map.svg", prop="P242"),
                         statement("Q2", "Old.jpg", "DeprecatedRank"), statement("Q3", "Z.jpg")], {})
    got = commons.image_files(["Q1", "Q2", "Q3"], client)
    assert got == {"Q1": {"p18": [(1, "B.jpg"), (0, "A.jpg")], "p94": [(1, "Arms.svg")], "p242": [(1, "Map.svg")]},
                   "Q3": {"p18": [(1, "Z.jpg")]}}
    assert all(p in client.asked[0][2]["query"] for p in ("p:P18", "p:P94", "p:P242"))


def test_the_images_of_an_item_are_p18_first_then_one_coat_of_arms_then_one_map_and_at_most_four():
    from pipeline.events import photos
    found = {"p18": [(1, "d.jpg"), (0, "b.jpg"), (1, "c.jpg"), (0, "a.jpg"), (1, "e.jpg")],
             "p94": [(1, "arms2.svg"), (0, "arms1.svg")], "p242": [(1, "map.svg")]}
    assert photos.pick_images(found) == [("p18", "a.jpg"), ("p18", "b.jpg"), ("p18", "c.jpg"), ("p94", "arms1.svg")]
    assert photos.pick_images({"p94": [(1, "x.svg")], "p242": [(1, "map.svg")]}) == [("p94", "x.svg"), ("p242", "map.svg")]
    assert photos.pick_images({"p18": [(1, "same.jpg")], "p94": [(1, "same.jpg")]}) == [("p18", "same.jpg")]
    assert photos.pick_images({}) == []


def test_a_file_that_failed_the_licence_gives_its_place_to_the_next_statement():
    from pipeline.events import photos
    found = {"p18": [(0, "nc.jpg"), (1, "b.jpg")]}
    assert photos.pick_images(found, lambda role, name: name != "nc.jpg") == [("p18", "b.jpg")]


def test_p18_is_asked_in_batches_of_the_set_size(monkeypatch):
    monkeypatch.setattr(commons, "P18_BATCH", 2)
    client = FakeClient([], {})
    commons.image_files(["Q1", "Q2", "Q3", "Q4", "Q5"], client)
    assert [c[0] for c in client.asked] == ["sparql"] * 3


def test_title_batches_stop_at_50_names_or_the_url_length():
    short = [f"File {i}.jpg" for i in range(120)]
    assert [len(b) for b in commons.title_batches(short)] == [50, 50, 20]
    long = ["Ж" * 60 + f" {i}.jpg" for i in range(40)]  # about 360 encoded characters each
    batches = commons.title_batches(long)
    assert len(batches) > 1 and [n for b in batches for n in b] == long
    assert all(sum(len(__import__("urllib.parse").parse.quote("File:" + n + "|", safe="")) for n in b) <= commons.TITLES_URL_CHARS
               for b in batches)
    assert commons.title_batches([]) == []


def test_imageinfo_follows_redirects_and_skips_missing_files():
    class Redirecting(FakeClient):
        def get_json(self, url, params, **kw):
            body = {"query": {"redirects": [{"from": "File:Old name.jpg", "to": "File:New name.jpg"}],
                              "pages": [{"title": "File:New name.jpg", "imageinfo": [meta()]},
                                        {"title": "File:Gone.jpg", "missing": True}]}}
            return b"", body

    got = commons.imageinfo(["Old name.jpg", "Gone.jpg"], Redirecting([], {}))
    assert list(got) == ["Old name.jpg"] and got["Old name.jpg"]["mime"] == "image/jpeg"


def run(tmp_path, statements, files, **kw):
    client = FakeClient(statements, files)
    calls = []
    summary = commons.fetch(tmp_path, SITELINKS, client, lambda *_: None, get_thumb=thumbs(calls), **kw)
    return summary, client, calls


def test_fetch_keeps_free_files_counts_every_drop_and_writes_webp_thumbnails(tmp_path):
    statements = [statement("Q1", "Free one.jpg"), statement("Q2", "Nonfree.jpg"), statement("Q3", "Vector.svg"),
                  statement("Q4", "No author.jpg"), statement("Q5", "Gone.jpg")]
    files = {
        "Free one.jpg": meta(),
        "Nonfree.jpg": meta(NonFree={"value": "true"}),
        "Vector.svg": meta(mime="image/svg+xml"),
        "No author.jpg": meta(artist=""),
    }
    summary, client, calls = run(tmp_path, statements, files)
    assert summary["candidates"] == 5 and summary["withImages"] == 5 and summary["kept"] == 1 and summary["pool"] == 1
    assert summary["dropped"] == {"missing": 1, "nonFree": 1, "noLicence": 0, "licenceNotAllowed": 0,
                                  "noAuthor": 1, "authorEmail": 0, "notRaster": 1, "thumbnail": 0}
    assert calls == ["https://upload.wikimedia.org/thumb.jpg"]  # only the kept file is downloaded
    doc = json.loads((tmp_path / commons.PHOTOS_FILE).read_text(encoding="utf-8"))
    [photo] = doc["photos"]
    assert (photo["qid"], photo["title"], photo["author"], photo["license"]) == ("Q1", "Free one.jpg", "Jane Doe", "CC-BY-SA-4.0")
    assert photo["page"] == "https://commons.wikimedia.org/wiki/File:Free_one.jpg"
    assert photo["licenseUrl"] == "https://creativecommons.org/licenses/by-sa/4.0/"
    webp = (tmp_path / photo["thumb"]).read_bytes()
    assert len(webp) == photo["bytes"] and photo["role"] == "p18"
    with Image.open(io.BytesIO(webp)) as im:
        assert im.format == "WEBP" and max(im.size) == commons.THUMB_PX == max(photo["width"], photo["height"])
    big = (tmp_path / photo["large"]["file"]).read_bytes()
    assert len(big) == photo["large"]["bytes"] and photo["large"]["file"] == "commons/thumbs/Q1.960.webp"
    with Image.open(io.BytesIO(big)) as im:
        assert im.format == "WEBP" and max(im.size) == commons.LARGE_PX == max(photo["large"]["width"], photo["large"]["height"])
    assert commons.file_paths(tmp_path) == [commons.PHOTOS_FILE, "commons/thumbs/Q1.960.webp", "commons/thumbs/Q1.webp"]


class Spaced(FakeClient):
    """A client that records when a download waits its turn."""

    def __init__(self, *a):
        super().__init__(*a)
        self.waits = 0

    def wait_turn(self):
        self.waits += 1


def test_each_thumbnail_download_waits_its_turn_like_an_api_call(tmp_path):
    statements = [statement(q, f"{q}.jpg") for q in ("Q1", "Q2")]
    client = Spaced(statements, {f"{q}.jpg": meta() for q in ("Q1", "Q2")})
    commons.fetch(tmp_path, SITELINKS, client, lambda *_: None, get_thumb=thumbs())
    assert client.waits == 2


def test_the_default_download_stops_at_the_image_size_cap(tmp_path, monkeypatch):
    seen = {}
    monkeypatch.setattr(commons, "download", lambda url, dest, **kw: (seen.update(kw), dest.write_bytes(image((900, 600))))[1])
    client = Spaced([statement("Q1", "A.jpg")], {"A.jpg": meta()})
    commons.fetch(tmp_path, SITELINKS, client, lambda *_: None)
    assert commons.LARGE_MAX_BYTES == 3_000_000 and seen["max_bytes"] == 3_000_000


def failing(bad: dict):
    """A thumbnail source that fails for the URLs in `bad` (url -> exception or bytes) and serves a picture otherwise."""
    def get(url, dest):
        what = bad.get(url)
        if isinstance(what, Exception):
            raise what
        dest.write_bytes(what if what is not None else image((1200, 800)))
    return get


def test_one_bad_file_is_counted_and_never_aborts_the_refresh_and_the_next_item_fills_the_pool(tmp_path):
    names = ["Q1", "Q2", "Q3", "Q4"]
    statements = [statement(q, f"{q}.jpg") for q in names]
    files = {f"{q}.jpg": {**meta(), "thumburl": f"https://upload.wikimedia.org/{q}.jpg"} for q in names}
    files["Q2.jpg"] = {k: v for k, v in files["Q2.jpg"].items() if k != "thumburl"}  # no thumbnail URL
    bad = {"https://upload.wikimedia.org/Q1.jpg": http.FetchError("HTTP 404"),
           "https://upload.wikimedia.org/Q3.jpg": b"not an image at all"}
    client = FakeClient(statements, files)
    summary = commons.fetch(tmp_path, SITELINKS, client, lambda *_: None, pool=1, get_thumb=failing(bad))
    assert summary["dropped"]["thumbnail"] == 3 and summary["pool"] == 1 and summary["kept"] == 4
    assert [p["qid"] for p in json.loads((tmp_path / commons.PHOTOS_FILE).read_text("utf-8"))["photos"]] == ["Q4"]
    assert sorted(p.name for p in (tmp_path / commons.THUMBS_DIR).iterdir()) == ["Q4.960.webp", "Q4.json", "Q4.webp"]  # no leftover source file


def test_an_oversized_or_unreadable_download_and_a_decompression_bomb_are_dropped(tmp_path, monkeypatch):
    names = ["Q1", "Q2", "Q3"]
    client = FakeClient([statement(q, f"{q}.jpg") for q in names],
                        {f"{q}.jpg": {**meta(), "thumburl": f"https://upload.wikimedia.org/{q}.jpg"} for q in names})
    bad = {"https://upload.wikimedia.org/Q1.jpg": http.TooLarge("over 200000 bytes"),
           "https://upload.wikimedia.org/Q2.jpg": OSError("disk"),
           "https://upload.wikimedia.org/Q3.jpg": image((300, 200))}
    monkeypatch.setattr(commons, "MAX_PIXELS", 10_000)  # 300 x 200 = 60,000 px is over twice this
    summary = commons.fetch(tmp_path, SITELINKS, client, lambda *_: None, get_thumb=failing(bad))
    assert summary["dropped"]["thumbnail"] == 3 and summary["pool"] == 0


def test_a_request_cap_still_stops_the_refresh(tmp_path):
    client = FakeClient([statement("Q1", "A.jpg")], {"A.jpg": meta()})
    with pytest.raises(http.RequestCap):
        commons.fetch(tmp_path, SITELINKS, client, lambda *_: None, get_thumb=failing({"https://upload.wikimedia.org/thumb.jpg": http.RequestCap("cap")}))


def test_file_paths_lists_the_pool_only_never_a_stale_thumbnail(tmp_path):
    client = FakeClient([statement("Q1", "A.jpg")], {"A.jpg": meta()})
    commons.fetch(tmp_path, SITELINKS, client, lambda *_: None, get_thumb=thumbs())
    (tmp_path / commons.THUMBS_DIR / "Q99.webp").write_bytes(b"RIFFstale")  # left by an interrupted earlier run
    assert commons.file_paths(tmp_path) == [commons.PHOTOS_FILE, "commons/thumbs/Q1.960.webp", "commons/thumbs/Q1.webp"]


def test_the_thumbnail_carries_no_exif_gps_icc_or_xmp(tmp_path):
    exif = Image.Exif()
    exif[0x010F] = "Secret Camera Co"
    exif[0x8825] = {1: "N", 2: (45.0, 27.0, 0.0), 3: "E", 4: (9.0, 11.0, 0.0)}  # GPS IFD
    src = io.BytesIO()
    Image.new("RGB", (900, 600), "blue").save(src, "JPEG", exif=exif, icc_profile=b"\x00" * 128)
    assert b"Exif" in src.getvalue()[:100]
    out, _, _ = commons.to_webp(src.getvalue())
    assert b"EXIF" not in out and b"ICCP" not in out and b"XMP " not in out
    with Image.open(io.BytesIO(out)) as im:
        assert not im.getexif() and "icc_profile" not in im.info and "xmp" not in im.info


def test_a_retried_429_reaches_the_commons_api_and_ends_in_the_answer(monkeypatch):
    """The Commons API call goes through `PoliteClient.get_json`: a 429 with Retry-After waits, then succeeds."""
    import urllib.error

    answers = [urllib.error.HTTPError("u", 429, "Too Many Requests", {"Retry-After": "7"}, None), None]
    slept = []

    class Reply:
        headers = {}

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def read(self):
            return json.dumps({"query": {"pages": [{"title": "File:A.jpg", "imageinfo": [meta()]}]}}).encode()

    def urlopen(request, timeout=None):
        a = answers.pop(0)
        if a:
            raise a
        return Reply()

    monkeypatch.setattr(http, "urlopen", urlopen)
    client = http.PoliteClient(interval=0, sleep=slept.append)
    assert list(commons.imageinfo(["A.jpg"], client)) == ["A.jpg"]
    assert slept == [7.0]
    assert client.counts["api"] == 2


def test_the_pool_takes_the_best_known_kept_items_only(tmp_path):
    statements = [statement(q, f"{q}.jpg") for q in SITELINKS]
    files = {f"{q}.jpg": meta() for q in SITELINKS}
    summary, _, calls = run(tmp_path, statements, files, pool=2)
    assert summary["kept"] == 5 and summary["pool"] == 2
    assert [p["qid"] for p in json.loads((tmp_path / commons.PHOTOS_FILE).read_text("utf-8"))["photos"]] == ["Q1", "Q2"]
    assert len(calls) == 2  # one download an image: the 320 px file is scaled from the 960 px one


def test_two_runs_write_identical_bytes(tmp_path):
    statements = [statement(q, f"{q}.jpg") for q in SITELINKS]
    files = {f"{q}.jpg": meta() for q in SITELINKS}
    a, b = tmp_path / "a", tmp_path / "b"
    run(a, statements, files)
    run(b, statements, files)
    names = commons.file_paths(a)
    assert names == commons.file_paths(b)
    assert all((a / n).read_bytes() == (b / n).read_bytes() for n in names)


def test_the_user_agent_names_no_person():
    assert "@" not in http.USER_AGENT and "github.com/itacsqv2/history-diorama" in http.USER_AGENT


@pytest.mark.parametrize("data", [image((1000, 500)), image((500, 1000)), image((200, 100)),
                                  image((900, 600), "RGBA", "PNG"), image((900, 600), "P", "GIF"),
                                  image((900, 600), "RGB", "TIFF"), image((900, 600), "RGB", "WEBP")])
def test_to_webp_makes_one_webp_with_a_long_side_of_at_most_320_px(data):
    out, w, h = commons.to_webp(data)
    with Image.open(io.BytesIO(out)) as im:
        assert im.format == "WEBP" and im.size == (w, h)
    assert max(w, h) <= commons.THUMB_PX and len(out) < 20_000


def test_to_webp_does_not_enlarge_a_small_picture():
    assert commons.to_webp(image((200, 100)))[1:] == (200, 100)


def test_to_webp_keeps_the_aspect_ratio():
    _, w, h = commons.to_webp(image((1000, 500)))
    assert (w, h) == (320, 160)


def test_to_webp_rejects_what_is_not_an_image():
    with pytest.raises(Exception):
        commons.to_webp(b"not an image")


def test_fetch_commons_reads_the_stored_items_without_rewriting_them(tmp_path, monkeypatch):
    """A `BodyStore` iterated without a plan is compacted to nothing; the photo step must only read the files."""
    import json
    from pipeline.fetch import sparql
    from pipeline.fetch.bodies import BodyStore
    row = {k: {"type": "literal", "value": v} for k, v in {
        "item": "http://www.wikidata.org/entity/Q42", "prop": next(iter(sparql.KIND_OF_PROP)), "time": "1500-01-01T00:00:00Z",
        "sitelinks": "77", "lon": "9.1", "lat": "45.4", "coordRank": "http://wikiba.se/ontology#NormalRank"}.items()}
    BodyStore(tmp_path, refresh.events.EVENTS_DIR, "items").add("items:a", "https://example.org", json.dumps({"results": {"bindings": [row]}}).encode())
    before = (tmp_path / refresh.events.EVENTS_DIR / "items-0001.jsonl").read_bytes()
    seen = {}
    monkeypatch.setattr(commons, "fetch", lambda raw, sitelinks, client, log, **kw: seen.update(sitelinks) or {"candidates": 1, "pool": 0})
    assert refresh.fetch_commons(tmp_path, None, "2026-12-31", lambda *_: None) is None
    assert seen == {"Q42": 77}
    assert (tmp_path / refresh.events.EVENTS_DIR / "items-0001.jsonl").read_bytes() == before


def test_refresh_adds_a_commons_entry_only_when_a_photo_passed(tmp_path, monkeypatch):
    monkeypatch.setattr(refresh.events, "item_facts", lambda store: {})
    monkeypatch.setattr(commons, "fetch", lambda raw, sitelinks, client, log, **kw: (
        (raw / commons.PHOTOS_FILE).parent.mkdir(parents=True, exist_ok=True),
        (raw / commons.PHOTOS_FILE).write_bytes(b"{}"), {"candidates": 0, "pool": 0})[2])
    assert refresh.fetch_commons(tmp_path, None, "2026-12-31", lambda *_: None) is None
    assert not (tmp_path / commons.PHOTOS_FILE).exists()

    def with_photo(raw, sitelinks, client, log, **kw):
        (raw / commons.THUMBS_DIR).mkdir(parents=True, exist_ok=True)
        (raw / commons.THUMBS_DIR / "Q1.webp").write_bytes(b"RIFFx")
        (raw / commons.PHOTOS_FILE).write_text(json.dumps({"photos": [{"thumb": "commons/thumbs/Q1.webp"}]}), encoding="utf-8")
        return {"candidates": 3, "pool": 1}

    monkeypatch.setattr(commons, "fetch", with_photo)
    entry = refresh.fetch_commons(tmp_path, None, "2026-12-31", lambda *_: None)
    assert entry["id"] == COMMONS_ID and [f["path"] for f in entry["files"]] == [commons.PHOTOS_FILE, "commons/thumbs/Q1.webp"]
    assert entry["license"] == "LicenseRef-WikimediaCommons-PerFile" and entry["retrieved"] == "2026-12-31"
    check_sources([entry], "test", ids=[COMMONS_ID])


def test_a_fixture_re_cut_keeps_the_commons_files_and_their_lock_entry(tmp_path):
    from pipeline.fetch import cut_fixtures
    out, tmp = tmp_path / "out", tmp_path / "tmp"
    (out / "commons" / "thumbs").mkdir(parents=True)
    (out / "commons" / "photos.json").write_bytes(b"{}")
    (out / "commons" / "thumbs" / "Q1.webp").write_bytes(b"RIFFx")
    tmp.mkdir()
    seen = []
    assert cut_fixtures.keep_commons(out, tmp, lambda source, rel: seen.append((source, rel)))
    assert seen == [(COMMONS_ID, "commons/photos.json"), (COMMONS_ID, "commons/thumbs/Q1.webp")]
    assert (tmp / "commons" / "thumbs" / "Q1.webp").read_bytes() == b"RIFFx"
    entry = cut_fixtures.commons_entry([], {"retrieved": "2026-12-18", "version": "kept"}, "2030-01-01")
    assert (entry["retrieved"], entry["version"], entry["changes"]) == ("2026-12-18", "kept", ["fixture_cut"])
    assert not cut_fixtures.keep_commons(tmp_path / "none", tmp, lambda *a: None)  # a cut without photos adds no entry


def test_fetch_never_writes_an_e_mail_address_into_the_pool(tmp_path):
    """#210: a name keeps its place without the address; an author that is only an address drops the photo."""
    statements = [statement("Q1", "Named.jpg"), statement("Q2", "Only mail.jpg")]
    files = {"Named.jpg": meta(artist="Jane Doe <jane@example.com>"), "Only mail.jpg": meta(artist="<a href='mailto:x@y.org'>x@y.org</a>")}
    summary, _, _ = run(tmp_path, statements, files)
    text = (tmp_path / commons.PHOTOS_FILE).read_text(encoding="utf-8")
    assert not re.search(r"@[\w-]+\.", text)
    [photo] = json.loads(text)["photos"]
    assert photo["author"] == "Jane Doe" and summary["pool"] == 1 and summary["dropped"]["authorEmail"] == 1


def test_fetch_drops_a_file_whose_name_reads_as_an_address(tmp_path):
    summary, _, _ = run(tmp_path, [statement("Q1", "Tour@eiffel.org.jpg"), statement("Q2", "Fine.jpg")],
                        {"Tour@eiffel.org.jpg": meta(), "Fine.jpg": meta()})
    assert summary["pool"] == 1 and summary["dropped"]["authorEmail"] == 1


def test_fetch_stops_when_an_address_still_gets_through(tmp_path, monkeypatch):
    monkeypatch.setattr(commons.photos, "strip_emails", lambda text: text)
    with pytest.raises(commons.FetchError, match="e-mail"):
        run(tmp_path, [statement("Q1", "A.jpg")], {"A.jpg": meta(artist="Jane (jane@example.com)")})
    assert not (tmp_path / commons.PHOTOS_FILE).exists()


def many(tmp_path, **kw):
    """Q1 with a photo, a coat of arms (SVG) and a locator map (SVG), and Q2 with a photo."""
    statements = [statement("Q1", "Photo.jpg"), statement("Q1", "Arms.svg", prop="P94"),
                  statement("Q1", "Map.svg", prop="P242"), statement("Q2", "Other.jpg")]
    files = {"Photo.jpg": meta(), "Arms.svg": meta(mime="image/svg+xml", artist="Anna"),
             "Map.svg": meta(mime="image/svg+xml", artist="Bruno", short="CC0"), "Other.jpg": meta()}
    return run(tmp_path, statements, files, **kw)


def test_an_item_gets_its_images_with_one_credit_each_and_the_naming_rule(tmp_path):
    summary, _, calls = many(tmp_path)
    doc = json.loads((tmp_path / commons.PHOTOS_FILE).read_text(encoding="utf-8"))
    q1, q2 = doc["photos"]
    assert [q1["role"], *(m["role"] for m in q1["more"])] == ["p18", "p94", "p242"] and "more" not in q2
    assert [m["author"] for m in q1["more"]] == ["Anna", "Bruno"] and q1["more"][1]["license"] == "CC0-1.0"
    assert (q1["thumb"], q1["large"]["file"]) == ("commons/thumbs/Q1.webp", "commons/thumbs/Q1.960.webp")
    assert [m["thumb"] for m in q1["more"]] == ["commons/thumbs/Q1-1.webp", "commons/thumbs/Q1-2.webp"]
    assert q1["more"][1]["large"]["file"] == "commons/thumbs/Q1-2.960.webp"
    assert summary["images"] == 4 and len(calls) == 4
    assert summary["poolBytes"] == sum(commons.entry_bytes(e) for e in doc["photos"])
    assert len(commons.file_paths(tmp_path)) == 1 + 2 * 4


def test_a_p18_that_is_an_svg_is_dropped_but_a_coat_of_arms_that_is_an_svg_is_kept(tmp_path):
    summary, _, _ = run(tmp_path, [statement("Q1", "Draw.svg"), statement("Q2", "Arms.svg", prop="P94")],
                        {"Draw.svg": meta(mime="image/svg+xml"), "Arms.svg": meta(mime="image/svg+xml")})
    assert summary["pool"] == 1 and summary["dropped"]["notRaster"] == 1


@pytest.mark.parametrize("short", ["CC BY-NC 4.0", "CC BY-NC-SA 3.0", "CC BY-ND 4.0", "CC BY-NC-ND 2.0", "GFDL", "All rights reserved"])
def test_a_licence_that_is_not_free_in_the_allowed_sense_excludes_the_image(tmp_path, short):
    """#279: NC and ND never ship, on a photo or on a coat of arms, and a second image does not rescue the first."""
    statements = [statement("Q1", "A.jpg"), statement("Q1", "B.svg", prop="P94")]
    summary, _, calls = run(tmp_path, statements, {"A.jpg": meta(short=short), "B.svg": meta(short=short, mime="image/svg+xml")})
    assert summary["pool"] == 0 and summary["dropped"]["licenceNotAllowed"] == 2 and calls == []


def test_an_image_without_an_author_is_dropped_and_the_others_of_the_item_stay(tmp_path):
    statements = [statement("Q1", "A.jpg"), statement("Q1", "B.jpg", "PreferredRank")]
    summary, _, _ = run(tmp_path, statements, {"A.jpg": meta(), "B.jpg": meta(artist="  ")})
    [entry] = json.loads((tmp_path / commons.PHOTOS_FILE).read_text(encoding="utf-8"))["photos"]
    assert entry["title"] == "A.jpg" and "more" not in entry and summary["dropped"]["noAuthor"] == 1


def test_the_pool_stops_before_the_media_cap_and_says_so(tmp_path):
    one = many(tmp_path / "probe")[0]["poolBytes"]
    summary, _, _ = many(tmp_path / "run", media_cap=one - 1)  # Q1 alone is under it; Q1 and Q2 are not
    assert summary["capped"] is True and summary["pool"] == 1 and summary["poolBytes"] < summary["mediaCap"]
    summary, _, _ = many(tmp_path / "all", media_cap=one)
    assert summary["capped"] is False and summary["pool"] == 2
    small, _, _ = many(tmp_path / "none", media_cap=1)
    assert small["pool"] == 0 and small["capped"] is True


def test_the_media_cap_is_1_5_gb():
    from pipeline.events import photos
    assert photos.MEDIA_CAP == 1_500_000_000 == commons.photos.MEDIA_CAP


def test_a_stopped_run_goes_on_without_downloading_a_finished_image_again(tmp_path):
    first, _, calls = many(tmp_path)
    assert len(calls) == 4
    before = {n: (tmp_path / n).read_bytes() for n in commons.file_paths(tmp_path)}

    def never(url, dest):
        raise AssertionError("a finished image must come from the cache")

    again = commons.fetch(tmp_path, SITELINKS, FakeClient(*many_inputs()), lambda *_: None, get_thumb=never)
    assert again == first
    assert before == {n: (tmp_path / n).read_bytes() for n in commons.file_paths(tmp_path)}
    # an image whose `.json` was never written (stopped between the two files) is made again; the others are not
    (tmp_path / commons.THUMBS_DIR / "Q1-1.json").unlink()
    seen = []
    commons.fetch(tmp_path, SITELINKS, FakeClient(*many_inputs()), lambda *_: None, get_thumb=thumbs(seen))
    assert len(seen) == 1


def test_a_cached_image_of_another_commons_file_is_not_reused(tmp_path):
    many(tmp_path)
    statements, files = many_inputs()
    statements[0] = statement("Q1", "Replaced.jpg")
    files["Replaced.jpg"] = meta()
    seen = []
    commons.fetch(tmp_path, SITELINKS, FakeClient(statements, files), lambda *_: None, get_thumb=thumbs(seen))
    assert len(seen) == 1


def many_inputs():
    return ([statement("Q1", "Photo.jpg"), statement("Q1", "Arms.svg", prop="P94"), statement("Q1", "Map.svg", prop="P242"),
             statement("Q2", "Other.jpg")],
            {"Photo.jpg": meta(), "Arms.svg": meta(mime="image/svg+xml", artist="Anna"),
             "Map.svg": meta(mime="image/svg+xml", artist="Bruno", short="CC0"), "Other.jpg": meta()})


def test_to_webps_makes_960_and_320_px_files_from_one_source_and_never_enlarges():
    (big, bw, bh), (small, sw, sh) = commons.to_webps(image((2000, 1000)))
    assert (bw, bh, sw, sh) == (960, 480, 320, 160) and len(small) < len(big)
    assert [x[1:] for x in commons.to_webps(image((500, 250)))] == [(500, 250), (320, 160)]
    assert [x[1:] for x in commons.to_webps(image((200, 100)))] == [(200, 100), (200, 100)]


def test_images_are_downloaded_two_at_a_time_never_more(tmp_path):
    import threading
    import time
    live, peak, lock = 0, 0, threading.Lock()

    def slow(url, dest):
        nonlocal live, peak
        with lock:
            live += 1
            peak = max(peak, live)
        time.sleep(0.05)
        dest.write_bytes(image((1200, 800)))
        with lock:
            live -= 1

    statements = [statement(q, f"{q}.jpg") for q in SITELINKS]
    commons.fetch(tmp_path, SITELINKS, FakeClient(statements, {f"{q}.jpg": meta() for q in SITELINKS}), lambda *_: None, get_thumb=slow)
    assert commons.DOWNLOADS == 2 and peak == 2


def test_a_429_on_a_download_waits_for_retry_after_then_goes_on(tmp_path, monkeypatch):
    import urllib.error
    calls, slept = [], []

    class Body:
        headers = {}

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def read(self, n=-1):
            return b"" if calls[-1] == "done" else (calls.append("done") or b"xyz")

    def urlopen(request, timeout=None):
        if not calls:
            calls.append("429")
            raise urllib.error.HTTPError("u", 429, "Too Many Requests", {"Retry-After": "7"}, None)
        calls.append("ok")
        return Body()

    monkeypatch.setattr(http, "urlopen", urlopen)
    http.download("https://x.example/a", tmp_path / "a", sleep=slept.append)
    assert slept == [7.0] and (tmp_path / "a").read_bytes() == b"xyz"
    calls.clear()
    slept.clear()

    def too_long(request, timeout=None):
        raise urllib.error.HTTPError("u", 503, "Unavailable", {"Retry-After": "9999"}, None)

    monkeypatch.setattr(http, "urlopen", too_long)
    with pytest.raises(http.FetchError, match="Retry-After"):
        http.download("https://x.example/b", tmp_path / "b", sleep=slept.append)
    assert slept == []


# --- review fixes (#279) ---------------------------------------------------------------------------


def test_an_unknown_or_anonymous_author_is_kept_as_the_token_unknown():
    from pipeline.events import photos
    for artist in ("Unknown", "unknown author", "<b>ANONYMOUS</b>", " Unknown Author "):
        got = photos.classify(meta(artist=artist))
        assert got["ok"] and got["author"] == photos.UNKNOWN_AUTHOR == "unknown"
    assert photos.classify(meta(artist="Unknown photographer"))["author"] == "Unknown photographer"  # only the three names
    assert photos.classify(meta(artist=""))["reason"] == "noAuthor"  # an empty author is still dropped


def test_restrictions_keep_the_file_and_travel_with_the_image(tmp_path):
    from pipeline.events import photos
    got = photos.classify(meta(Restrictions={"value": "Personality|insignia, trademarked"}))
    assert got["ok"] and got["restrictions"] == ["insignia", "personality", "trademarked"]
    assert "restrictions" not in photos.classify(meta())
    summary, _, _ = run(tmp_path, [statement("Q1", "A.jpg"), statement("Q2", "B.jpg")],
                        {"A.jpg": meta(Restrictions={"value": "insignia"}), "B.jpg": meta()})
    entries = json.loads((tmp_path / commons.PHOTOS_FILE).read_text(encoding="utf-8"))["photos"]
    assert summary["pool"] == 2 and entries[0]["restrictions"] == ["insignia"] and "restrictions" not in entries[1]


def test_the_author_html_is_decoded_before_the_tags_go():
    from pipeline.events import photos
    assert photos.author_text("Jane &lt;b&gt;Doe&lt;/b&gt;") == "Jane Doe"
    assert photos.author_text("<a href='x'>Jane</a> &amp; Co") == "Jane & Co"


def test_every_required_entity_is_a_candidate_after_the_top_cut():
    sitelinks = {"Q1": 300, "Q2": 200, "Q3": 100, "Q9": 0, "Q8": 1}
    assert commons.candidates(sitelinks, 2) == ["Q1", "Q2"]
    assert commons.candidates(sitelinks, 2, required=["Q9", "Q2", "Q8", "Q404"]) == ["Q1", "Q2", "Q8", "Q9"]
    asked = []

    class Spy(FakeClient):
        def get_json(self, url, params, **kw):
            asked.append(params.get("query", ""))
            return super().get_json(url, params, **kw)

    client = Spy([statement("Q9", "Arms.svg", prop="P94")], {"Arms.svg": meta(mime="image/svg+xml")})
    import tempfile
    from pathlib import Path
    with tempfile.TemporaryDirectory() as d:
        summary = commons.fetch(Path(d), sitelinks, client, lambda *_: None, get_thumb=thumbs(), candidate_count=1, required=["Q9"])
    assert summary["candidates"] == 2 and "wd:Q9" in asked[0] and summary["pool"] == 1


def test_a_thumbnail_url_outside_wikimedia_or_over_http_is_never_fetched(tmp_path):
    for url in ("https://evil.example/a.jpg", "http://upload.wikimedia.org/a.jpg", "https://upload.wikimedia.org.evil.example/a.jpg"):
        files = {"A.jpg": {**meta(), "thumburl": url}}
        called = []
        summary = commons.fetch(tmp_path / str(len(url)), SITELINKS, FakeClient([statement("Q1", "A.jpg")], files), lambda *_: None,
                                get_thumb=thumbs(called))
        assert called == [] and summary["dropped"]["thumbnail"] == 1 and summary["pool"] == 0
    called = []
    commons.fetch(tmp_path / "ok", SITELINKS, FakeClient([statement("Q1", "A.jpg")],
                  {"A.jpg": {**meta(), "thumburl": "https://thumb.wikimedia.org/x/960px-A.jpg"}}), lambda *_: None, get_thumb=thumbs(called))
    assert len(called) == 1


def test_a_retry_after_holds_back_every_thread_of_the_shared_client():
    now = [100.0]
    slept = []
    client = http.PoliteClient(interval=1.0, sleep=slept.append, clock=lambda: now[0])
    client.wait_turn()
    client.pause(30)
    client.wait_turn()
    assert slept == [31.0]


def test_a_download_reports_its_retry_after_to_the_caller(tmp_path, monkeypatch):
    import urllib.error
    told = []

    def urlopen(request, timeout=None):
        raise urllib.error.HTTPError("u", 429, "Too Many", {"Retry-After": "5"}, None)

    monkeypatch.setattr(http, "urlopen", urlopen)
    with pytest.raises(http.FetchError):
        http.download("https://x.example/a", tmp_path / "a", tries=2, sleep=lambda s: None, on_retry_after=told.append)
    assert told == [5.0]


def test_the_pool_stops_at_the_cap_without_starting_the_items_after_it(tmp_path):
    names = ["Q1", "Q2", "Q3", "Q4", "Q5"]
    import time
    seen = []

    def slow(url, dest):
        time.sleep(0.2)
        thumbs(seen)(url, dest)

    summary = commons.fetch(tmp_path, SITELINKS, FakeClient([statement(q, f"{q}.jpg") for q in names], {f"{q}.jpg": meta() for q in names}),
                            lambda *_: None, get_thumb=slow, media_cap=1)
    assert summary["capped"] and summary["pool"] == 0
    assert len(seen) < len(names)  # the items in flight finish; the ones that had not started are skipped


def test_the_resume_flag_keeps_the_commons_folder_and_without_it_the_folder_goes(tmp_path):
    many(tmp_path)
    before = sorted(p.name for p in (tmp_path / commons.THUMBS_DIR).iterdir())
    refresh.prepare_commons_folder(tmp_path, resume=True)
    assert sorted(p.name for p in (tmp_path / commons.THUMBS_DIR).iterdir()) == before
    statements, files = many_inputs()

    def never(url, dest):
        raise AssertionError("a kept image is not downloaded again")

    commons.fetch(tmp_path, SITELINKS, FakeClient(statements, files), lambda *_: None, get_thumb=never)
    refresh.prepare_commons_folder(tmp_path, resume=False)
    assert not (tmp_path / "commons").exists()


def test_the_lock_version_names_the_three_properties(tmp_path, monkeypatch):
    monkeypatch.setattr(refresh.events, "item_facts", lambda store: {})

    def with_photo(raw, sitelinks, client, log, **kw):
        (raw / commons.THUMBS_DIR).mkdir(parents=True, exist_ok=True)
        (raw / commons.THUMBS_DIR / "Q1.webp").write_bytes(b"RIFFx")
        (raw / commons.PHOTOS_FILE).write_text(json.dumps({"photos": [{"thumb": "commons/thumbs/Q1.webp"}]}), encoding="utf-8")
        return {"candidates": 3, "pool": 1}

    monkeypatch.setattr(commons, "fetch", with_photo)
    entry = refresh.fetch_commons(tmp_path, None, "2026-12-31", lambda *_: None)
    assert "P18, P94 and P242" in entry["version"] and "960 and 320 px" in entry["version"]


# --- Persons (#291) ---------------------------------------------------------------------------------------------------

PEOPLE = {"Q101": 300, "Q102": 250, "Q103": 120, "Q104": 5}


def person_run(tmp_path, statements, files, people=PEOPLE, sitelinks=SITELINKS, **kw):
    client = FakeClient(statements, files)
    calls = []
    summary = commons.fetch(tmp_path, sitelinks, client, lambda *_: None, get_thumb=thumbs(calls), people=people, **kw)
    return summary, client, calls


def pool_ids(tmp_path):
    return [e["qid"] for e in json.loads((tmp_path / commons.PHOTOS_FILE).read_text(encoding="utf-8"))["photos"]]


def test_persons_are_ranked_by_their_sitelinks_and_only_the_best_cut_are_asked(tmp_path):
    statements = [statement(q, f"{q}.jpg") for q in PEOPLE]
    files = {f"{q}.jpg": meta() for q in PEOPLE}
    summary, client, _ = person_run(tmp_path, statements, files, person_candidate_count=3)
    asked = " ".join(p.get("query", "") for _, _, p in client.asked)
    assert all(f"wd:{q} " in asked for q in ("Q101", "Q102", "Q103")) and "wd:Q104 " not in asked
    assert summary["personCandidates"] == 3 and summary["personsWithImages"] == 3 and summary["personPool"] == 3
    assert pool_ids(tmp_path) == ["Q101", "Q102", "Q103"]


def test_a_person_gets_only_the_p18_never_a_coat_of_arms_or_a_map(tmp_path):
    statements = [statement("Q101", "Face.jpg"), statement("Q101", "Arms.svg", prop="P94"),
                  statement("Q101", "Map.svg", prop="P242"), statement("Q102", "Arms2.svg", prop="P94")]
    files = {"Face.jpg": meta(), "Arms.svg": meta(mime="image/svg+xml"), "Map.svg": meta(mime="image/svg+xml"),
             "Arms2.svg": meta(mime="image/svg+xml")}
    summary, client, _ = person_run(tmp_path, statements, files)
    entry = json.loads((tmp_path / commons.PHOTOS_FILE).read_text(encoding="utf-8"))["photos"]
    assert [e["qid"] for e in entry] == ["Q101"] and "more" not in entry[0] and entry[0]["role"] == "p18"
    assert summary["personsWithImages"] == 1


def test_the_persons_have_a_pool_of_their_own_and_never_take_the_room_of_an_item(tmp_path):
    statements = [statement(q, f"{q}.jpg") for q in (*SITELINKS, *PEOPLE)]
    files = {f"{q}.jpg": meta() for q in (*SITELINKS, *PEOPLE)}
    summary, _, _ = person_run(tmp_path, statements, files, pool=2, person_pool=1)
    assert pool_ids(tmp_path) == ["Q1", "Q2", "Q101"]  # the best two items, then the best person
    assert summary["pool"] == 3 and summary["personPool"] == 1


def test_a_person_with_the_same_qid_as_an_item_stays_an_item(tmp_path):
    statements = [statement("Q1", "One.jpg")]
    summary, _, _ = person_run(tmp_path, statements, {"One.jpg": meta()}, people={"Q1": 999})
    assert pool_ids(tmp_path) == ["Q1"] and summary["personCandidates"] == 0 and summary["personPool"] == 0


def test_a_person_image_follows_the_licence_and_credit_rules_of_an_item(tmp_path):
    statements = [statement("Q101", "NC.jpg"), statement("Q102", "Anon.jpg"), statement("Q103", "Free.jpg")]
    files = {"NC.jpg": meta(short="CC BY-NC 4.0"), "Anon.jpg": meta(artist=""), "Free.jpg": meta(short="CC BY 4.0")}
    summary, _, _ = person_run(tmp_path, statements, files)
    assert pool_ids(tmp_path) == ["Q103"]
    assert summary["dropped"]["licenceNotAllowed"] == 1 and summary["dropped"]["noAuthor"] == 1


def test_the_media_cap_counts_the_items_and_the_persons_together(tmp_path):
    statements = [statement(q, f"{q}.jpg") for q in ("Q1", "Q101")]
    files = {f"{q}.jpg": meta() for q in ("Q1", "Q101")}
    one = person_run(tmp_path / "a", statements[:1], files, people={})[0]["poolBytes"]
    summary, _, _ = person_run(tmp_path / "b", statements, files, media_cap=one + 10)
    assert pool_ids(tmp_path / "b") == ["Q1"] and summary["capped"] is True and summary["personPool"] == 0


def test_with_no_people_the_fetch_is_the_one_of_before(tmp_path):
    summary, _, _ = person_run(tmp_path, [statement("Q1", "One.jpg")], {"One.jpg": meta()}, people=None)
    assert summary["personCandidates"] == 0 and summary["personsKept"] == 0 and pool_ids(tmp_path) == ["Q1"]


def stored_people(raw, people: dict[str, tuple[bool, int | None]]):
    """A raw folder with a people store (a P570 row for each person that has one) and an entities store."""
    from pipeline.fetch.bodies import BodyStore
    rows = []
    for q, (dead, _) in people.items():
        rows.append({"person": f"http://www.wikidata.org/entity/{q}", "prop": f"{sparql.ENTITY}P569", "rank": "http://wikiba.se/ontology#NormalRank",
                     "time": "1500-01-01T00:00:00Z", "precision": "9"})
        if dead:
            rows.append({"person": f"http://www.wikidata.org/entity/{q}", "prop": f"{sparql.ENTITY}P570",
                         "rank": "http://wikiba.se/ontology#NormalRank", "time": "1550-01-01T00:00:00Z", "precision": "9"})
    body = {"results": {"bindings": [{k: {"type": "literal", "value": v} for k, v in r.items()} for r in rows]}}
    BodyStore(raw, refresh.events.EVENTS_DIR, refresh.events.PEOPLE_STORE).add("p", "https://example.org", json.dumps(body).encode())
    entities = {q: ({"id": q, "sitelinks": {f"s{i}wiki": {} for i in range(n)}} if n is not None else {"id": q, "missing": ""})
                for q, (_, n) in people.items()}
    BodyStore(raw, refresh.events.EVENTS_DIR, refresh.events.ENTITIES_STORE).add("e", "https://example.org", json.dumps({"entities": entities}).encode())


def test_people_sitelinks_reads_the_stored_persons_and_the_size_of_their_sitelinks_map(tmp_path):
    stored_people(tmp_path, {"Q7": (True, 12), "Q5": (True, 3), "Q6": (True, None), "Q8": (False, 90)})
    # Q8 has no death date that counts (B6), so it is not a stored person; Q6's entity is missing, so it counts 0.
    assert commons.people_sitelinks(tmp_path) == {"Q5": 3, "Q6": 0, "Q7": 12}


def test_people_sitelinks_is_empty_without_a_people_store(tmp_path):
    assert commons.people_sitelinks(tmp_path) == {}


def test_the_refresh_hands_the_stored_persons_to_the_photo_fetch(tmp_path, monkeypatch):
    stored_people(tmp_path, {"Q7": (True, 12)})
    seen = {}
    monkeypatch.setattr(refresh.events, "item_facts", lambda store: {})
    monkeypatch.setattr(commons, "fetch", lambda raw, sitelinks, client, log, **kw: seen.update(kw) or {"candidates": 0, "pool": 0})
    refresh.fetch_commons(tmp_path, None, "2026-12-31", lambda *_: None)
    assert seen["people"] == {"Q7": 12}


# --- Privacy rules for person portraits (#291, the coordinator's decision for the owner) ------------------------------


def person_rows(q, death, precision="9", rank="NormalRank"):
    return [{"person": f"http://www.wikidata.org/entity/{q}", "prop": f"{sparql.ENTITY}P569", "rank": "http://wikiba.se/ontology#NormalRank",
             "time": "1400-01-01T00:00:00Z", "precision": "9"},
            {"person": f"http://www.wikidata.org/entity/{q}", "prop": f"{sparql.ENTITY}P570", "rank": f"http://wikiba.se/ontology#{rank}",
             "time": death, "precision": precision}]


def stored_deaths(raw, deaths: dict):
    """A raw folder whose people store holds the given P570 rows `{QID: (time, precision)}`, each person with 30 sitelinks."""
    from pipeline.fetch.bodies import BodyStore
    rows = [r for q, (t, p) in deaths.items() for r in person_rows(q, t, p)]
    body = {"results": {"bindings": [{k: {"type": "literal", "value": v} for k, v in r.items()} for r in rows]}}
    BodyStore(raw, refresh.events.EVENTS_DIR, refresh.events.PEOPLE_STORE).add("p", "https://example.org", json.dumps(body).encode())
    entities = {q: {"id": q, "sitelinks": {f"s{i}wiki": {} for i in range(30)}} for q in deaths}
    BodyStore(raw, refresh.events.EVENTS_DIR, refresh.events.ENTITIES_STORE).add("e", "https://example.org", json.dumps({"entities": entities}).encode())


def test_a_person_who_died_within_25_years_of_the_snapshot_is_excluded(tmp_path):
    stored_deaths(tmp_path, {"Q1": ("2001-05-05T00:00:00Z", "11"),   # 25 years before 2026: the last year that counts
                             "Q2": ("2002-01-01T00:00:00Z", "9"),    # 24 years: out
                             "Q3": ("1990-01-01T00:00:00Z", "9"),
                             "Q4": ("2026-01-01T00:00:00Z", "11")})
    assert set(commons.people_sitelinks(tmp_path, 2026)) == {"Q1", "Q3"}
    assert set(commons.people_sitelinks(tmp_path)) == {"Q1", "Q2", "Q3", "Q4"}  # no snapshot year, no date rule


def test_the_death_date_counts_with_its_precision_so_a_doubt_keeps_the_person_out(tmp_path):
    stored_deaths(tmp_path, {"Q1": ("1990-01-01T00:00:00Z", "8"),    # the decade 1990 to 1999: may be 1999, 27 years: in
                             "Q2": ("2000-01-01T00:00:00Z", "8"),    # may be 2009: out
                             "Q3": ("1900-01-01T00:00:00Z", "7"),    # the century to 1999: in
                             "Q4": ("1950-01-01T00:00:00Z", "6")})   # the millennium to 2949: out
    assert set(commons.people_sitelinks(tmp_path, 2026)) == {"Q1", "Q3"}


def test_the_latest_of_several_death_statements_decides_and_a_deprecated_one_is_ignored():
    rows = person_rows("Q1", "1700-01-01T00:00:00Z") + person_rows("Q1", "2015-01-01T00:00:00Z")[1:] + person_rows("Q1", "2020-01-01T00:00:00Z", rank="DeprecatedRank")[1:]
    assert commons.latest_death_year(rows) == 2015
    assert commons.latest_death_year(person_rows("Q1", "2020-01-01T00:00:00Z", rank="DeprecatedRank")) is None


def test_a_person_with_fewer_than_20_sitelinks_is_not_a_candidate(tmp_path):
    people = {"Q101": 20, "Q102": 19, "Q103": 300}
    statements = [statement(q, f"{q}.jpg") for q in people]
    summary, client, _ = person_run(tmp_path, statements, {f"{q}.jpg": meta() for q in people}, people=people)
    asked = " ".join(p.get("query", "") for _, _, p in client.asked)
    assert "wd:Q102 " not in asked and summary["personCandidates"] == 2
    assert pool_ids(tmp_path) == ["Q103", "Q101"]


def test_a_person_image_with_personality_rights_is_dropped_and_the_next_image_takes_its_place(tmp_path):
    statements = [statement("Q101", "Face.jpg", "PreferredRank"), statement("Q101", "Other.jpg"), statement("Q102", "Only.jpg")]
    files = {"Face.jpg": meta(Restrictions={"value": "personality"}), "Other.jpg": meta(Restrictions={"value": "insignia"}),
             "Only.jpg": meta(Restrictions={"value": "Personality|trademarked"})}
    summary, _, _ = person_run(tmp_path, statements, files)
    pool = json.loads((tmp_path / commons.PHOTOS_FILE).read_text(encoding="utf-8"))["photos"]
    assert [e["qid"] for e in pool] == ["Q101"] and pool[0]["title"] == "Other.jpg" and "more" not in pool[0]
    assert summary["personalityDropped"] == 2 and summary["personsKept"] == 1


def test_the_same_personality_right_does_not_stop_an_item_photo(tmp_path):
    summary, _, _ = person_run(tmp_path, [statement("Q1", "Face.jpg")], {"Face.jpg": meta(Restrictions={"value": "personality"})}, people={})
    assert pool_ids(tmp_path) == ["Q1"] and summary["personalityDropped"] == 0


def test_only_an_item_that_is_an_item_candidate_hides_a_person_of_the_same_qid(tmp_path):
    items = {"Q1": 500, "Q2": 400}
    statements = [statement("Q2", "Item.jpg"), statement("Q101", "P.jpg")]
    files = {"Item.jpg": meta(), "P.jpg": meta()}
    # Q2 is a stored item, but the cut keeps only Q1: as a person it is still a candidate (here under another QID check).
    summary, client, _ = person_run(tmp_path, statements, files, people={"Q2": 300, "Q101": 200}, sitelinks=items, candidate_count=1)
    assert pool_ids(tmp_path) == ["Q2", "Q101"]  # the persons, best first: Q2 is no item candidate here, so it is a person
    assert summary["personCandidates"] == 2


def test_a_redirected_person_counts_by_the_qid_the_stage_asked_for(tmp_path):
    from pipeline.fetch.bodies import BodyStore
    stored_deaths(tmp_path, {"Q9": ("1500-01-01T00:00:00Z", "9")})
    # Wikidata answers a merged item under the asked key with the target's record: `id` names the target.
    body = {"entities": {"Q9": {"id": "Q500", "sitelinks": {f"s{i}wiki": {} for i in range(44)}, "redirects": {"from": "Q9", "to": "Q500"}}}}
    for f in (tmp_path / refresh.events.EVENTS_DIR).glob(f"{refresh.events.ENTITIES_STORE}-*.jsonl"):
        f.unlink()
    BodyStore(tmp_path, refresh.events.EVENTS_DIR, refresh.events.ENTITIES_STORE).add("e2", "https://example.org", json.dumps(body).encode())
    assert commons.people_sitelinks(tmp_path, 2026) == {"Q9": 44}


def test_the_refresh_gives_the_fetch_the_snapshot_year(tmp_path, monkeypatch):
    stored_deaths(tmp_path, {"Q1": ("2010-01-01T00:00:00Z", "9"), "Q2": ("1500-01-01T00:00:00Z", "9")})
    seen = {}
    monkeypatch.setattr(refresh.events, "item_facts", lambda store: {})
    monkeypatch.setattr(commons, "fetch", lambda raw, sitelinks, client, log, **kw: seen.update(kw) or {"candidates": 0, "pool": 0})
    refresh.fetch_commons(tmp_path, None, "2026-12-31", lambda *_: None)
    assert set(seen["people"]) == {"Q2"}
