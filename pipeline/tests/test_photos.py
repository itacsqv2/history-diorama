"""#130: the licence rules for photos (`pipeline/events/photos.py`): each allowed licence, each drop reason."""

import pytest

from pipeline.events import photos


def info(short="CC BY-SA 4.0", artist="<a href='//commons.wikimedia.org/wiki/User:X'>Jane Doe</a>", mime="image/jpeg",
         nonfree=None, copyrighted=None, width=800, height=600, **extra):
    meta = {"LicenseShortName": {"value": short}, "Artist": {"value": artist}}
    if nonfree is not None:
        meta["NonFree"] = {"value": nonfree}
    if copyrighted is not None:
        meta["Copyrighted"] = {"value": copyrighted}
    meta.update(extra)
    return {"mime": mime, "width": width, "height": height, "extmetadata": meta}


@pytest.mark.parametrize("short, spdx, name, url", [
    ("CC0", "CC0-1.0", "CC0 1.0", "https://creativecommons.org/publicdomain/zero/1.0/"),
    ("CC0 1.0", "CC0-1.0", "CC0 1.0", "https://creativecommons.org/publicdomain/zero/1.0/"),
    ("Public domain", "LicenseRef-PublicDomain", "Public domain", "https://creativecommons.org/publicdomain/mark/1.0/"),
    ("CC BY 1.0", "CC-BY-1.0", "CC BY 1.0", "https://creativecommons.org/licenses/by/1.0/"),
    ("CC BY 2.0", "CC-BY-2.0", "CC BY 2.0", "https://creativecommons.org/licenses/by/2.0/"),
    ("CC BY 2.5", "CC-BY-2.5", "CC BY 2.5", "https://creativecommons.org/licenses/by/2.5/"),
    ("CC BY 3.0", "CC-BY-3.0", "CC BY 3.0", "https://creativecommons.org/licenses/by/3.0/"),
    ("CC BY 4.0", "CC-BY-4.0", "CC BY 4.0", "https://creativecommons.org/licenses/by/4.0/"),
    ("CC BY-SA 2.0", "CC-BY-SA-2.0", "CC BY-SA 2.0", "https://creativecommons.org/licenses/by-sa/2.0/"),
    ("CC BY-SA 3.0", "CC-BY-SA-3.0", "CC BY-SA 3.0", "https://creativecommons.org/licenses/by-sa/3.0/"),
    ("CC BY-SA 4.0", "CC-BY-SA-4.0", "CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0/"),
    ("CC BY-SA 3.0 de", "CC-BY-SA-3.0-DE", "CC BY-SA 3.0 DE", "https://creativecommons.org/licenses/by-sa/3.0/de/"),
    ("CC BY-SA 3.0 pl", "CC-BY-SA-3.0-PL", "CC BY-SA 3.0 PL", "https://creativecommons.org/licenses/by-sa/3.0/pl/"),
    ("CC BY-SA 3.0 igo", "CC-BY-SA-3.0-IGO", "CC BY-SA 3.0 IGO", "https://creativecommons.org/licenses/by-sa/3.0/igo/"),
    ("CC BY 3.0 br", "CC-BY-3.0-BR", "CC BY 3.0 BR", "https://creativecommons.org/licenses/by/3.0/br/"),
    ("  cc by-sa 4.0 ", "CC-BY-SA-4.0", "CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0/"),
])
def test_an_allowed_licence_is_kept_with_its_id_name_and_url(short, spdx, name, url):
    got = photos.classify(info(short=short))
    assert got["ok"] is True
    assert (got["license"], got["licenseName"], got["licenseUrl"]) == (spdx, name, url)
    assert got["author"] == "Jane Doe"


@pytest.mark.parametrize("short, reason", [
    ("CC BY-NC 4.0", "licenceNotAllowed"),
    ("CC BY-ND 2.0", "licenceNotAllowed"),
    ("CC BY-NC-SA 3.0", "licenceNotAllowed"),
    ("GFDL", "licenceNotAllowed"),
    ("GFDL 1.2", "licenceNotAllowed"),
    ("FAL", "licenceNotAllowed"),
    ("Attribution", "licenceNotAllowed"),
    ("Copyrighted free use", "licenceNotAllowed"),
    ("Fair use", "licenceNotAllowed"),
    ("CC BY-SA 5.0", "licenceNotAllowed"),
    ("CC BY 4.0 NC", "licenceNotAllowed"),
    ("CC BY-SA 4.0 ND", "licenceNotAllowed"),
    ("CC BY-SA 3.0 d", "licenceNotAllowed"),
    ("CC BY 4.0 International licence of the day", "licenceNotAllowed"),
    ("", "noLicence"),
])
def test_other_licences_are_dropped_with_their_reason(short, reason):
    assert photos.classify(info(short=short)) == {"ok": False, "reason": reason}


@pytest.mark.parametrize("spdx, ok", [
    ("CC0-1.0", True), ("LicenseRef-PublicDomain", True), ("CC-BY-4.0", True), ("CC-BY-SA-3.0-DE", True),
    ("CC-BY-SA-3.0-IGO", True), ("CC-BY-4.0-NC", False), ("CC-BY-SA-4.0-ND", False), ("CC-BY-4.0-N", False),
    ("CC-BY-NC-4.0", False), ("CC-BY-5.0", False), ("GFDL-1.3", False), ("CC-BY-4.0-DEU", False), ("", False),
])
def test_the_spdx_allow_list_has_no_nc_or_nd_port(spdx, ok):
    assert photos.spdx_allowed(spdx) is ok
    assert (photos.licence_facts(spdx) is not None) is ok


@pytest.mark.parametrize("short", ["CC0", "Public domain", "CC BY 4.0", "CC BY-SA 3.0 de", "CC BY-SA 3.0 igo", "CC BY 2.5"])
def test_the_licence_table_is_one_the_name_and_url_of_a_code_are_the_ones_classify_gives(short):
    spdx, name, url = photos.licence(short, "False")
    assert photos.licence_facts(spdx) == (name, url)


def test_a_non_free_file_is_dropped_whatever_its_licence_says():
    assert photos.classify(info(short="CC BY-SA 4.0", nonfree="true")) == {"ok": False, "reason": "nonFree"}
    assert photos.classify(info(short="Public domain", nonfree="1"))["reason"] == "nonFree"
    assert photos.classify(info(nonfree="false"))["ok"] is True


def test_public_domain_with_a_copyright_flag_is_dropped():
    assert photos.classify(info(short="Public domain", copyrighted="True"))["reason"] == "licenceNotAllowed"
    assert photos.classify(info(short="Public domain", copyrighted="False"))["ok"] is True


@pytest.mark.parametrize("mime", ["image/svg+xml", "application/pdf", "image/vnd.djvu", "video/webm", ""])
def test_a_file_that_is_not_a_raster_image_is_dropped(mime):
    assert photos.classify(info(mime=mime)) == {"ok": False, "reason": "notRaster"}


@pytest.mark.parametrize("mime", ["image/jpeg", "image/png", "image/tiff", "image/gif", "image/webp"])
def test_the_raster_types_are_kept(mime):
    assert photos.classify(info(mime=mime))["ok"] is True


@pytest.mark.parametrize("short", ["CC BY-SA 4.0", "CC BY 3.0", "CC0", "Public domain"])
@pytest.mark.parametrize("artist", ["", "   ", "<span></span>", "<a href='x'> </a>", "&nbsp;", "\u202e\u202c"])
def test_a_file_with_no_author_is_dropped_for_every_licence(short, artist):
    assert photos.classify(info(short=short, artist=artist)) == {"ok": False, "reason": "noAuthor"}


@pytest.mark.parametrize("artist,expected", [
    ("Mario Rossi <mario@example.com>", "Mario Rossi"),
    ("Mario Rossi (mario.rossi@mail.example.it)", "Mario Rossi"),
    ("<a href='x'>Ann Lee</a> lee+photos@x.org", "Ann Lee"),
    ("Ann @ann.bsky.social", "Ann"),
    ("Bo user @ host.org", "Bo user"),
    ("Cy a@b.c", "Cy"),
    ("Tim, send me an email t@yahoo.com or write on my talk page", "Tim, send me an email or write on my talk page"),
])
def test_an_e_mail_address_is_cut_from_the_author_and_the_name_stays(artist, expected):
    got = photos.classify(info(artist=artist))
    assert got["ok"] and got["author"] == expected and "@" not in got["author"]


@pytest.mark.parametrize("artist", ["mailto:a@b.com", "<a href='mailto:a@b.com'>a@b.com</a>", "(x@y.co.uk)"])
def test_an_author_that_is_only_an_e_mail_drops_the_photo(artist):
    assert photos.classify(info(artist=artist)) == {"ok": False, "reason": "authorEmail"}


def test_a_missing_file_is_dropped():
    assert photos.classify(None) == {"ok": False, "reason": "missing"}
    assert photos.classify({}) == {"ok": False, "reason": "missing"}


def test_the_author_becomes_plain_text():
    artist = ("<a href=\"//commons.wikimedia.org/wiki/User:A\" title=\"User:A\">Ann &amp; Bo</a><script>alert(1)</script>"
              "  <br> \u202eevil\u202c &lt;b&gt;")
    got = photos.classify(info(artist=artist))
    assert got["author"] == "Ann & Bo alert(1) evil"  # an escaped tag is decoded first, then stripped (#279)
    assert "<" not in got["author"] and "\u202e" not in got["author"] and "<a" not in got["author"] and "&amp;" not in got["author"]


def test_a_kept_file_keeps_its_size_and_type():
    got = photos.classify(info(width=1234, height=567, mime="image/png"))
    assert (got["width"], got["height"], got["mime"]) == (1234, 567, "image/png")


def test_every_drop_reason_is_one_of_the_documented_ones():
    reasons = {photos.classify(i)["reason"] for i in (None, info(nonfree="true"), info(short=""), info(short="GFDL"),
                                                       info(artist=""), info(artist="(a@b.com)"), info(mime="image/svg+xml"))}
    assert reasons == set(photos.REASONS)


# --- authors that are a page box ---------------------------------------------------------------------

CSS = ".mw-parser-output .messagebox{margin:4px 0;width:auto}@media screen{html .messagebox{color:#202122}}"
CBS = ("Michiel1972 using data from CBS. The copyright holder of this file, Centraal Bureau voor de Statistiek , allows anyone to use it "
       "for any purpose, provided that the copyright holder is properly attributed. Redistribution, derivative work, commercial use, and "
       "all other use is permitted. Attribution: Bron: \u00a9 2015, Centraal Bureau voor de Statistiek / Topografische Dienst Kadaster "
       f"Attribution {CSS} This work is free and may be used by anyone for any purpose.")
CBS_CREDIT = ("Michiel1972 using data from CBS. Bron: \u00a9 2015, Centraal Bureau voor de Statistiek / Topografische Dienst Kadaster")
WADE = ("This image or media was taken or created by Matt H. Wade . To see his entire portfolio, click here . @ thatmattwade "
        "This image is protected by copyright ! If you would like to use it, please read this first.")


@pytest.mark.parametrize(("stored", "shown"), [
    (CBS, CBS_CREDIT),
    (CBS.replace(CSS + " ", ""), CBS_CREDIT),  # as a new fetch gives it
    (WADE, "Matt H. Wade"),
    ("This Photo was taken by Wolfgang Moroder . Feel free to use my photos, but please mention me as the author .", "Wolfgang Moroder"),
    ("Description Sedan OSM 01.png This map may contain errors. Source OpenStreetMap.org Creator OpenStreetMap contributors "
     "Permission ( Reusing this file ) OpenStreetMap data is available under the Open Database License", "OpenStreetMap contributors"),
    ("You may select the license of your choice.", photos.UNKNOWN_AUTHOR),
    (f"Attribution {CSS}", photos.UNKNOWN_AUTHOR),  # a style sheet and no name this module can tell
    ("sea each photo for its author and license.", photos.UNKNOWN_AUTHOR),  # Q283368, a collage
    ("{{Creator:Jane Doe}}", "{{Creator:Jane Doe}}"),  # braces that are not a style sheet
    ("{{User:Foo/Credit}}", "{{User:Foo/Credit}}"),
    ("Jane Doe {CC: BY}", "Jane Doe {CC: BY}"),
])
def test_the_author_inside_a_page_box_is_shown_and_nothing_is_made_up(stored, shown):
    assert photos.credit(stored) == shown
    assert photos.credit(shown) == shown  # a second pass changes nothing


@pytest.mark.parametrize("author", [
    "Jane Doe", "unknown", "Thomas Wolf , www.foto-tw.de", "Picture taken by Marcus Cyron", "\u00a9 Ra Boe / Wikipedia",
    "This photograph was made by Rowland Scherman at the March on Washington. The negatives are in the custody of the National Archives.",
    "No machine-readable author provided. Per Palmkvist Knudsen assumed (based on copyright claims).",
])
def test_an_ordinary_author_is_left_as_it_is(author):
    assert photos.credit(author) == author


def test_the_fetch_drops_style_sheets_and_page_boxes_too():
    assert photos.author_text(f"<b>Jane</b> <style data-x='1'>{CSS}</style> Doe") == "Jane Doe"
    info = {"mime": "image/jpeg", "width": 10, "height": 10,
            "extmetadata": {"LicenseShortName": {"value": "CC BY 3.0"}, "Artist": {"value": WADE}}}
    assert photos.classify(info)["author"] == "Matt H. Wade"


@pytest.mark.parametrize(("author", "spdx", "left_out"), [
    ("You may select the license of your choice.", "CC-BY-2.5", True),
    ("You may select the license of your choice.", "CC-BY-SA-3.0-DE", True),
    ("You may select the license of your choice.", "CC0-1.0", False),  # no attribution required
    ("You may select the license of your choice.", photos.SPDX_PD, False),
    (photos.UNKNOWN_AUTHOR, "CC-BY-2.5", False),  # Commons itself says unknown
    (WADE, "CC-BY-3.0", False),
    ("Jane Doe", "CC-BY-3.0", False),
])
def test_an_image_whose_licence_requires_a_name_the_text_does_not_hold_is_uncredited(author, spdx, left_out):
    assert photos.uncredited(author, spdx) is left_out


def test_the_fetch_does_not_store_as_unknown_what_the_build_would_leave_out():
    note = "You may select the license of your choice."
    assert photos.classify(info(short="CC BY 2.5", artist=note)) == {"ok": False, "reason": "noAuthor"}
    assert photos.classify(info(short="CC0", artist=note))["author"] == photos.UNKNOWN_AUTHOR
    assert photos.classify(info(short="CC BY 2.5", artist="Unknown author"))["author"] == photos.UNKNOWN_AUTHOR
