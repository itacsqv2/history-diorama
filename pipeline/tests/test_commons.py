"""#130: the refresh step that fetches photos (`pipeline/fetch/commons.py`). No network: a fake client answers."""

import io
import json

import pytest
from PIL import Image

from pipeline.fetch import commons, http, refresh, sparql
from pipeline.fetch.sources import COMMONS_ID, check_sources


def image(size=(1000, 500), mode="RGB", fmt="JPEG", **save):
    out = io.BytesIO()
    Image.new(mode, size, "red").save(out, fmt, **save)
    return out.getvalue()


def statement(q, name, rank="NormalRank"):
    return {"item": f"http://www.wikidata.org/entity/{q}", "rank": f"http://wikiba.se/ontology#{rank}",
            "file": f"http://commons.wikimedia.org/wiki/Special:FilePath/{name.replace(' ', '%20')}"}


def meta(short="CC BY-SA 4.0", artist="Jane Doe", mime="image/jpeg", **extra):
    return {"mime": mime, "width": 1000, "height": 500, "thumburl": "https://upload.example/thumb.jpg",
            "extmetadata": {"LicenseShortName": {"value": short}, "Artist": {"value": artist}, **extra}}


class FakeClient:
    """Answers the P18 query from `statements` and the Commons API from `files`; counts what it was asked."""

    def __init__(self, statements, files):
        self.statements, self.files, self.asked = statements, files, []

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


def test_the_preferred_statement_wins_deprecated_ones_are_ignored_and_ties_take_the_first_name():
    client = FakeClient([statement("Q1", "B.jpg"), statement("Q1", "A.jpg", "PreferredRank"),
                         statement("Q1", "0.jpg", "PreferredRank"), statement("Q2", "Old.jpg", "DeprecatedRank"),
                         statement("Q3", "Z.jpg"), statement("Q3", "Y.jpg")], {})
    assert commons.p18_files(["Q1", "Q2", "Q3"], client) == {"Q1": "0.jpg", "Q3": "Y.jpg"}


def test_p18_is_asked_in_batches_of_the_set_size(monkeypatch):
    monkeypatch.setattr(commons, "P18_BATCH", 2)
    client = FakeClient([], {})
    commons.p18_files(["Q1", "Q2", "Q3", "Q4", "Q5"], client)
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
    assert summary["candidates"] == 5 and summary["withP18"] == 5 and summary["kept"] == 1 and summary["pool"] == 1
    assert summary["dropped"] == {"missing": 1, "nonFree": 1, "noLicence": 0, "licenceNotAllowed": 0,
                                  "noAuthor": 1, "notRaster": 1}
    assert calls == ["https://upload.example/thumb.jpg"]  # only the kept file is downloaded
    doc = json.loads((tmp_path / commons.PHOTOS_FILE).read_text(encoding="utf-8"))
    [photo] = doc["photos"]
    assert (photo["qid"], photo["title"], photo["author"], photo["license"]) == ("Q1", "Free one.jpg", "Jane Doe", "CC-BY-SA-4.0")
    assert photo["page"] == "https://commons.wikimedia.org/wiki/File:Free_one.jpg"
    assert photo["licenseUrl"] == "https://creativecommons.org/licenses/by-sa/4.0/"
    webp = (tmp_path / photo["thumb"]).read_bytes()
    assert len(webp) == photo["bytes"]
    with Image.open(io.BytesIO(webp)) as im:
        assert im.format == "WEBP" and max(im.size) == commons.THUMB_PX == max(photo["width"], photo["height"])
    assert commons.file_paths(tmp_path) == [commons.PHOTOS_FILE, "commons/thumbs/Q1.webp"]


def test_the_pool_takes_the_best_known_kept_items_only(tmp_path):
    statements = [statement(q, f"{q}.jpg") for q in SITELINKS]
    files = {f"{q}.jpg": meta() for q in SITELINKS}
    summary, _, calls = run(tmp_path, statements, files, pool=2)
    assert summary["kept"] == 5 and summary["pool"] == 2
    assert [p["qid"] for p in json.loads((tmp_path / commons.PHOTOS_FILE).read_text("utf-8"))["photos"]] == ["Q1", "Q2"]
    assert len(calls) == 2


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
    monkeypatch.setattr(commons, "fetch", lambda raw, sitelinks, client, log: seen.update(sitelinks) or {"candidates": 1, "pool": 0})
    assert refresh.fetch_commons(tmp_path, None, "2026-12-31", lambda *_: None) is None
    assert seen == {"Q42": 77}
    assert (tmp_path / refresh.events.EVENTS_DIR / "items-0001.jsonl").read_bytes() == before


def test_refresh_adds_a_commons_entry_only_when_a_photo_passed(tmp_path, monkeypatch):
    monkeypatch.setattr(refresh.events, "item_facts", lambda store: {})
    monkeypatch.setattr(commons, "fetch", lambda raw, sitelinks, client, log: (
        (raw / commons.PHOTOS_FILE).parent.mkdir(parents=True, exist_ok=True),
        (raw / commons.PHOTOS_FILE).write_bytes(b"{}"), {"candidates": 0, "pool": 0})[2])
    assert refresh.fetch_commons(tmp_path, None, "2026-12-31", lambda *_: None) is None
    assert not (tmp_path / commons.PHOTOS_FILE).exists()

    def with_photo(raw, sitelinks, client, log):
        (raw / commons.THUMBS_DIR).mkdir(parents=True, exist_ok=True)
        (raw / commons.THUMBS_DIR / "Q1.webp").write_bytes(b"RIFFx")
        (raw / commons.PHOTOS_FILE).write_bytes(b"{}")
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
