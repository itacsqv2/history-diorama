"""The clothing harvest (issue #280): the certainty rules, the licence filter, the region table, the era bins and a
whole run on a tiny local copy of the sources. Every test runs offline; the run uses a server on 127.0.0.1."""

import csv
import io
import json
from pathlib import Path

import pytest
from PIL import Image

from pipeline.dress import certainty, cleveland, eras, harvest, licence, met, places, report
from pipeline.dress.certainty import certainty_of
from pipeline.dress.classify import classify
from pipeline.fetch import regions
from pipeline.fetch.http import FetchError, PoliteClient
from pipeline.fetch.sources import FIXTURES, read_geojson
from pipeline.schema import validate_file
from pipeline.tests.loopback import Loopback


# --- Certainty ---------------------------------------------------------------------------------------------------

def met_rec(**over) -> dict:
    rec = {"source": "met", "sourceId": "1", "title": "Coat", "classification": "Costumes", "department": "Costume Institute",
           "medium": "silk", "credit": "Gift of X, 1950", "dateText": "ca. 1750", "begin": 1740, "end": 1760, "tags": [],
           "place": ("France", "", "", ""), "licenceField": "True", "objectUrl": "https://www.metmuseum.org/art/collection/search/1",
           "wikidata": "", "museum": met.MUSEUM}
    return {**rec, **over}


def cle_rec(**over) -> dict:
    rec = {"source": "cleveland", "sourceId": "9", "title": "Panel", "classification": "Textile", "department": "Textiles",
           "medium": "wool", "credit": "Fund", "dateText": "1700s", "begin": 1700, "end": 1799, "tags": [],
           "place": ("France, 18th century",), "licenceField": "CC0", "objectUrl": "https://clevelandart.org/art/1.1",
           "wikidata": "", "museum": cleveland.MUSEUM, "images": {"print": "https://openaccess-cdn.clevelandart.org/1.1/p.jpg", "web": None}}
    return {**rec, **over}


@pytest.mark.parametrize("rec", [
    met_rec(),                                                                        # Costume Institute, empty classification
    met_rec(department="Islamic Art", classification="Textiles-Woven"),
    met_rec(department="Greek and Roman Art", classification="Jewelry"),
    met_rec(department="Greek and Roman Art", classification="Metalwork-Gold and Platinum|Jewelry"),
    met_rec(department="European Sculpture and Decorative Arts", classification="Accessory-Headwear-Womenswear"),
    cle_rec(classification="Lace"), cle_rec(classification="Jewelry"), cle_rec(classification="Garment"),
])
def test_an_artefact_is_a_garment_textile_jewel_or_accessory(rec):
    assert certainty_of(rec) == "artefact"


@pytest.mark.parametrize("rec", [
    met_rec(department="European Paintings", classification="Paintings", tags=["Women", "Trees"]),
    met_rec(department="Drawings and Prints", classification="Prints", tags=["Portraits"]),
    met_rec(department="Drawings and Prints", classification="Drawings|Ephemera", tags=["Men"]),
    cle_rec(classification="Portrait Miniature", title="Portrait of a Lady"),
    cle_rec(classification="Painting", title="A Man in Armor"),
])
def test_a_depiction_is_an_artwork_of_people(rec):
    assert certainty_of(rec) == "depiction"


@pytest.mark.parametrize("rec", [
    met_rec(title="Replica of a robe"), met_rec(medium="Modern reproduction, cotton"),
    met_rec(credit="Facsimile made for the museum"), met_rec(dateText="modern copy after 1750"),
    met_rec(title="Restored model of a coat"),
    met_rec(department="European Paintings", classification="Paintings", tags=["Men"], title="Reproduction of a portrait"),
    cle_rec(title="Reconstruction of a tunic"),
])
def test_a_reconstruction_says_so_in_its_own_fields(rec):
    assert certainty_of(rec) == "reconstruction"


def test_the_reconstruction_test_comes_before_the_other_two():
    rec = met_rec(classification="Paintings", department="European Paintings", tags=["Men"], title="Replica portrait")
    assert certainty.is_depiction(rec) and certainty_of(rec) == "reconstruction"


@pytest.mark.parametrize("rec", [
    met_rec(department="Arms and Armor", classification="Costumes"),                  # armour is not dress
    met_rec(department="Islamic Art", classification="Textiles-Rugs"),
    met_rec(department="Medieval Art", classification="Textiles-Tapestries"),
    met_rec(department="Greek and Roman Art", classification="Vases"),
    met_rec(department="European Paintings", classification="Paintings", tags=["Landscapes"]),
    met_rec(department="European Paintings", classification="Paintings", tags=["Women", "Female Nudes"]),
    met_rec(department="Photographs", classification="Photographs", tags=["Men"]),
    cle_rec(classification="Painting", title="Still Life with Fruit"),
    cle_rec(classification="Ceramic"), cle_rec(classification="Tapestry"), cle_rec(classification="Carpet"),
    {"source": "rijks", "classification": "clothing"},
])
def test_anything_else_is_dropped(rec):
    assert certainty_of(rec) is None


def test_a_replica_of_something_that_is_not_dress_is_dropped_not_a_reconstruction():
    assert certainty_of(met_rec(department="Greek and Roman Art", classification="Vases", title="Replica vase")) is None


# --- The licence filter ------------------------------------------------------------------------------------------

@pytest.mark.parametrize("value,kept", [("True", True), ("true", True), (True, True), ("False", False), ("", False), (None, False)])
def test_met_keeps_only_a_record_that_says_public_domain(value, kept):
    assert (licence.met_licence(value) is not None) is kept


@pytest.mark.parametrize("value,kept", [("CC0", True), (" cc0 ", True), ("Copyrighted", False), ("", False), (None, False), ("CC BY", False)])
def test_cleveland_keeps_only_a_record_that_says_cc0(value, kept):
    assert (licence.cleveland_licence(value) is not None) is kept


def test_a_record_that_is_not_cc0_or_public_domain_is_dropped_whatever_else_it_has():
    assert classify(met_rec(licenceField="False")) == {"drop": "licence"}
    assert classify(cle_rec(licenceField="Copyrighted")) == {"drop": "licence"}
    assert classify(cle_rec(licenceField=None)) == {"drop": "licence"}


def test_a_kept_record_carries_its_licence_and_the_licence_page():
    got = classify(met_rec())
    assert (got["license"], got["licenseUrl"]) == licence.CC0
    got = classify(cle_rec())
    assert (got["license"], got["licenseUrl"]) == licence.CC0


# --- Place, era and the drop order ---------------------------------------------------------------------------------

def test_an_unmapped_place_is_dropped_never_guessed():
    assert classify(met_rec(place=("", "", "", ""))) == {"drop": "no_place"}
    assert classify(met_rec(place=("", "Unknown", "", ""))) == {"drop": "no_place"}
    assert classify(met_rec(place=("", "Atlantean", "", ""))) == {"drop": "no_place"}


def test_a_field_that_names_two_regions_is_dropped_not_resolved():
    assert places.region_of("Iran|present-day Uzbekistan") is None
    assert places.region_of("India|Egypt") is None
    assert classify(met_rec(place=("India|Egypt", "", "", ""))) == {"drop": "no_place"}


def test_a_field_with_no_match_falls_through_to_the_next_one():
    assert places.region_of("", "Unknown", "Peruvian") == "latin-america-caribbean"
    assert places.region_of("Peru", "France") == "latin-america-caribbean"      # the first field with a match decides
    assert places.region_of("Iran|present-day Uzbekistan", "France") is None   # an ambiguous first match does not fall through


@pytest.mark.parametrize("text,region", [
    ("France", "europe"), ("Japan, Edo period (1615-1868)", "east-asia"), ("Egypt, Byzantine period", "west-asia-north-africa"),
    ("Papua New Guinea", "oceania"), ("South Africa", "sub-saharan-africa"), ("Indigenous American (Olmec peoples)", "latin-america-caribbean"),
    ("United States", "northern-america"), ("Peruvian", "latin-america-caribbean"), ("Indiana", None), ("Indigenous American", None),
    ("American or European", None), ("Persian", "south-asia"), ("Mongolia", "east-asia"), ("Cyprus", "west-asia-north-africa"),
])
def test_region_table_samples(text, region):
    assert places.region_of(text) == region


def test_the_table_is_sound():
    assert places.check_table() == []
    assert set(places.KEYWORDS) == set(regions.REGIONS)


def test_every_country_of_natural_earth_maps_to_the_pipelines_region():
    features = read_geojson(FIXTURES / "naturalearth" / "ne_110m_admin_0_countries.geojson.zip")["features"]
    wrong = []
    for f in features:
        p = f["properties"]
        want = regions.SUBREGION_TO_REGION[p["SUBREGION"]]
        if want is not None and places.region_of(p["ADMIN"]) != want:
            wrong.append((p["ADMIN"], want, places.region_of(p["ADMIN"])))
    assert wrong == []


@pytest.mark.parametrize("begin,end,want", [
    (-500, -400, ("before-0", None)), (-50, 50, ("0-1000", None)), (0, 0, ("0-1000", None)), (999, 1001, ("1000-1500", None)),
    (1700, 1700, ("1500-1800", None)), (1790, 1830, ("1800-on", None)), (1900, 1900, ("1800-on", None)),
    (1500, 1699, ("1500-1800", None)), (1000, 1200, ("1000-1500", None)), (1500, 1899, (None, "date_too_wide")),
    (1000, 1201, (None, "date_too_wide")), (-1000, 500, (None, "date_too_wide")),
    (None, 1700, (None, "no_date")), (1700, None, (None, "no_date")), (-99999, -99990, (None, "bad_date")), (2500, 2500, (None, "bad_date")),
])
def test_an_object_is_binned_by_the_mid_point_of_its_own_range(begin, end, want):
    assert eras.era_of(begin, end) == want


def test_the_drop_reason_is_the_first_test_that_fails():
    assert classify(met_rec(licenceField="False", classification="Vases", department="X", place=("", "", "", ""))) == {"drop": "licence"}
    assert classify(met_rec(classification="Vases", department="X", place=("", "", "", ""))) == {"drop": "not_dress"}
    assert classify(met_rec(place=("", "", "", ""), begin=None)) == {"drop": "no_place"}
    assert classify(met_rec(begin=None)) == {"drop": "no_date"}
    assert classify(met_rec(begin=1000, end=1600)) == {"drop": "date_too_wide"}
    assert classify(met_rec(licenceField="False", title="")) == {"drop": "bad_record"}


def test_the_met_csv_row_becomes_a_record_with_the_department_region_last():
    row = {k: "" for k in ("Object ID", "Title", "Object Name", "Classification", "Department", "Medium", "Credit Line", "Object Date",
                           "Object Begin Date", "Object End Date", "Tags", "Country", "Culture", "Region", "Is Public Domain", "Object Wikidata URL")}
    row.update({"Object ID": "5", "Title": "Pectoral", "Department": "Egyptian Art", "Classification": "Jewelry",
                "Object Begin Date": "-1500", "Object End Date": "-1400", "Is Public Domain": "True",
                "Object Wikidata URL": "http://www.wikidata.org/wiki/Q1"})
    rec = met.normalise(row)
    assert rec["place"][-1] == "Egypt" and rec["wikidata"] == "https://www.wikidata.org/wiki/Q1"
    assert classify(rec)["region"] == "west-asia-north-africa"
    assert classify({**rec, "place": ("France", "", "", "Egypt")})["region"] == "europe"


# --- A whole run on a tiny local copy ----------------------------------------------------------------------------

CSV_COLUMNS = ["Object Number", "Is Highlight", "Is Timeline Work", "Is Public Domain", "Object ID", "Gallery Number", "Department",
               "AccessionYear", "Object Name", "Title", "Culture", "Period", "Dynasty", "Reign", "Portfolio", "Constituent ID",
               "Artist Role", "Artist Prefix", "Artist Display Name", "Artist Display Bio", "Artist Suffix", "Artist Alpha Sort",
               "Artist Nationality", "Artist Begin Date", "Artist End Date", "Artist Gender", "Artist ULAN URL", "Artist Wikidata URL",
               "Object Date", "Object Begin Date", "Object End Date", "Medium", "Dimensions", "Credit Line", "Geography Type", "City",
               "State", "County", "Country", "Region", "Subregion", "Locale", "Locus", "Excavation", "River", "Classification",
               "Rights and Reproduction", "Link Resource", "Object Wikidata URL", "Metadata Date", "Repository", "Tags", "Tags AAT URL",
               "Tags Wikidata URL"]


def write_csv(path: Path, rows: list[dict]) -> None:
    with open(path, "w", encoding="utf-8", newline="") as fh:
        w = csv.DictWriter(fh, CSV_COLUMNS)
        w.writeheader()
        for r in rows:
            w.writerow({c: r.get(c, "") for c in CSV_COLUMNS})


def met_row(i: int, **over) -> dict:
    row = {"Object ID": str(i), "Is Public Domain": "True", "Department": "Costume Institute", "Title": f"Coat {i}",
           "Object Date": "ca. 1750", "Object Begin Date": "1740", "Object End Date": "1760", "Country": "France",
           "Credit Line": "Gift", "Classification": "", "Medium": "silk"}
    return {**row, **over}


def png(w=1400, h=900) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (w, h), (120, 40, 40)).save(buf, "PNG")
    return buf.getvalue()


def cle_raw(i: int, **over) -> dict:
    row = {"id": i, "title": f"Panel {i}", "creation_date": "1700s", "creation_date_earliest": 1700, "creation_date_latest": 1799,
           "culture": ["France, 18th century"], "type": "Textile", "technique": "wool", "department": "Textiles",
           "share_license_status": "CC0", "url": f"https://clevelandart.org/art/1967.{i}", "creditline": "Fund",
           "images": {"print": {"url": f"https://openaccess-cdn.clevelandart.org/{i}/p.jpg"}, "web": {"url": None}}}
    return {**row, **over}


@pytest.fixture
def sources(tmp_path, monkeypatch):
    """A loopback server for the Met object API and the Cleveland pages, and a CSV of eight rows in two cells."""
    rows = [met_row(i) for i in range(1, 6)]                                     # five artefacts, europe 1500-1800
    rows += [met_row(6, **{"Is Public Domain": "False"}),                         # not public domain
             met_row(7, Country="", Culture="Atlantean"),                         # no place
             met_row(8, **{"Object Begin Date": "1000", "Object End Date": "1700"})]  # date too wide
    rows += [met_row(i, Country="Japan", Department="Asian Art", Classification="Textiles-Woven",
                     **{"Object Begin Date": "1800", "Object End Date": "1850"}) for i in (11, 12)]  # a cell of two: hidden
    csv_path = tmp_path / "MetObjects.csv"
    write_csv(csv_path, rows)
    routes = {f"/met/{i}": [(200, {"Content-Type": "application/json"}, json.dumps({
        "isPublicDomain": i != 4, "primaryImage": f"https://images.metmuseum.org/x/original/{i}.jpg"}).encode())] for i in range(1, 13)}
    routes["/cleveland"] = [(200, {"Content-Type": "application/json"}, json.dumps({"data": [
        cle_raw(100), cle_raw(101), cle_raw(102, share_license_status="Copyrighted")]}).encode())]
    with Loopback(routes) as server:
        monkeypatch.setattr(met, "API", f"{server.url}/met/")
        monkeypatch.setattr(cleveland, "API", f"{server.url}/cleveland")
        monkeypatch.setattr(cleveland, "TYPES", ("Textile",))
        yield csv_path, server


def run_it(tmp_path, csv_path, **kw):
    client = PoliteClient(interval=0, sleep=lambda s: None)
    served = []

    def get_file(url, dest):
        served.append(url)
        dest.write_bytes(png())

    cov = harvest.run(tmp_path / "out", tmp_path / "cache", "2026-12-21", csv_path=csv_path, client=client, get_file=get_file,
                      log=lambda *a: None, **kw)
    return cov, served


def test_a_run_writes_the_shard_the_images_the_credits_and_the_report(sources, tmp_path):
    csv_path, _ = sources
    cov, served = run_it(tmp_path, csv_path, report_path=tmp_path / "report.md")
    dress = tmp_path / "out" / "dress"
    shard = json.loads((dress / "europe-1500-1800.json").read_text(encoding="utf-8"))
    assert validate_file("DressShard", shard) == []
    ids = [i["id"] for i in shard["items"]]
    assert ids == sorted(ids) == ["cleveland:100", "cleveland:101", "met:1", "met:2", "met:3", "met:5"]
    assert "met:4" not in ids                                                    # the object API said it is not public domain
    assert shard["eligible"] == 7 and shard["sources"] == ["src:cleveland-open-access", "src:met-open-access"]
    first = next(i for i in shard["items"] if i["id"] == "met:1")
    assert first["license"] == "CC0-1.0" and first["objectUrl"].endswith("/search/1") and first["certainty"] == "artefact"
    assert {p.name for p in (dress / "img").iterdir()} == {Path(i[k]).name for i in shard["items"] for k in ("thumb", "image")}
    with Image.open(dress / first["thumb"]) as t, Image.open(dress / first["image"]) as f:
        assert max(t.size) == 240 and max(f.size) == 960 and f.size == (first["width"], first["height"])
    assert not (dress / "east-asia-1800-on.json").exists()                       # two objects: hidden
    assert not list((dress / "img").glob("met-11-*")) and not list((dress / "img").glob("met-12-*"))
    assert not any("/11.jpg" in u or "/12.jpg" in u for u in served)             # a cell that cannot reach 3 gets no downloads
    credits = json.loads((dress / "sources.json").read_text(encoding="utf-8"))
    assert [r["id"] for r in credits["records"]] == ["src:cleveland-open-access", "src:met-open-access"]
    assert all(r["changes"] == ["object_images_resized"] and r["license"] == "CC0-1.0" for r in credits["records"])
    assert cov["drops"] == {"cleveland/licence": 1, "met/date_too_wide": 1, "met/licence": 1, "met/no_place": 1}
    assert cov["imageSkips"] == {"met/no_image": 1}
    assert cov["shards"] == 1 and cov["objects"] == 6 and cov["imageBytes"] == sum(p.stat().st_size for p in (dress / "img").iterdir())
    text = (tmp_path / "report.md").read_text(encoding="utf-8")
    assert "1 of 50 cells show a section" in text and "Customs beyond clothing" in text and "met/licence" in text
    assert len(served) == 6


def test_a_second_run_reuses_the_images_and_gives_the_same_bytes(sources, tmp_path):
    csv_path, server = sources
    run_it(tmp_path, csv_path)
    before = {p.name: p.read_bytes() for p in (tmp_path / "out" / "dress").rglob("*") if p.is_file()}
    requests_before = len(server.requests)
    _, served = run_it(tmp_path, csv_path)
    assert served == []                                                          # every image was already there
    assert len(server.requests) == requests_before                               # every page and object came from the cache
    assert {p.name: p.read_bytes() for p in (tmp_path / "out" / "dress").rglob("*") if p.is_file()} == before


def test_a_cell_under_three_objects_is_hidden_and_its_files_are_removed(sources, tmp_path):
    csv_path, _ = sources
    run_it(tmp_path, csv_path)
    run_it(tmp_path, csv_path, cap=2)                                            # two objects fit the cell: under the minimum
    dress = tmp_path / "out" / "dress"
    assert not list(dress.glob("*-*.json")) and not list((dress / "img").iterdir())
    cov = json.loads((dress / "coverage.json").read_text(encoding="utf-8"))
    assert [c["shown"] for c in cov["cells"]] == [False, False] and cov["shards"] == 0


def test_the_image_cap_fails_the_run(sources, tmp_path, monkeypatch):
    csv_path, _ = sources
    monkeypatch.setattr(harvest, "IMAGE_CAP_BYTES", 1000)
    with pytest.raises(harvest.DressError, match="over the 1,000 cap"):
        run_it(tmp_path, csv_path)


def test_a_slice_keeps_only_the_named_cells(sources, tmp_path):
    csv_path, _ = sources
    cov, _ = run_it(tmp_path, csv_path, only={"east-asia-1800-on"})
    assert [(c["region"], c["era"]) for c in cov["cells"]] == [("east-asia", "1800-on")] and cov["objects"] == 0
    assert cov["slice"] == ["east-asia-1800-on"]


def test_the_report_names_every_cell_and_the_known_gaps():
    cells = [{"region": "europe", "era": "1500-1800", "eligible": 9, "kept": 5, "shown": True, "keptByCertainty": {"artefact": 5},
              "keptBySource": {"src:met-open-access": 5}, "eligibleByCertainty": {"artefact": 9}},
             {"region": "oceania", "era": "1800-on", "eligible": 2, "kept": 0, "shown": False, "keptByCertainty": {}, "keptBySource": {},
              "eligibleByCertainty": {"artefact": 2}}]
    text = report.markdown({"retrieved": "2026-12-21", "minCell": 3, "capPerCell": 16, "imageCapBytes": 200_000_000, "records": {"met": 10},
                            "drops": {"met/licence": 3}, "imageSkips": {}, "cells": cells, "shards": 1, "objects": 5,
                            "objectsBySource": {"src:met-open-access": 5}, "imageBytes": 1000, "shardBytes": 500,
                            "knownGaps": list(harvest.KNOWN_GAPS), "slice": None})
    assert "| Europe | 0 | 0 | 0 | 5 / 9 | 0 |" in text and "| Oceania | 0 | 0 | 0 | 0 | - / 2 |" in text
    assert "1 of 50 cells show a section. 1 cells hold objects" in text and "Customs beyond clothing" in text


# --- Review fixes (#283) -------------------------------------------------------------------------------------------

def test_a_met_date_of_zero_to_zero_is_a_blank_unless_the_text_names_year_0_or_1():
    chasuble = met_rec(title="Chasuble", dateText="ca. 1720", begin=0, end=0)
    assert classify(chasuble) == {"drop": "no_date"}
    assert classify({**chasuble, "dateText": ""}) == {"drop": "no_date"}
    assert classify({**chasuble, "dateText": "1 A.D."})["era"] == "0-1000"
    assert classify({**chasuble, "dateText": "A.D. 0"})["era"] == "0-1000"
    assert classify({**chasuble, "dateText": "1900"}) == {"drop": "no_date"}
    assert classify(met_rec(begin=0, end=50))["era"] == "0-1000"                       # a real range that starts at 0


@pytest.mark.parametrize("classification", [
    "Textiles-Woven|Textiles-Ecclesiastical", "Textiles-Ecclesiastical|Textiles-Woven", "Textiles-Woven|Textiles-Rugs",
    "Costumes|Textiles-Upholstery", "Textiles-Upholstery"])
def test_an_excluded_class_in_any_part_rejects_the_record(classification):
    assert certainty_of(met_rec(department="Islamic Art", classification=classification)) is None


def test_new_mexico_and_new_jersey_are_northern_america_and_mexico_is_not():
    assert places.region_of("New Mexico") == "northern-america" and places.region_of("New Jersey") == "northern-america"
    assert places.region_of("Mexico") == "latin-america-caribbean" and places.region_of("Mexican, Oaxaca") == "latin-america-caribbean"
    assert places.region_of("United States, New Mexico, Navajo") == "northern-america"


def test_reconstructed_alone_is_not_a_replica_but_reconstruction_is():
    assert certainty_of(met_rec(title="Fragments, reconstructed from the original pieces")) == "artefact"
    assert certainty_of(met_rec(title="Reconstruction of a tunic")) == "reconstruction"


@pytest.mark.parametrize("field,text", [("title", "Copy of a doublet"), ("title", "Doublet (copy)"), ("medium", "copy after an original"),
                                        ("credit", "Gift of X; imitation of a Sasanian silk"), ("title", "複製 coat")])
def test_copies_are_reconstructions(field, text):
    assert certainty_of(met_rec(**{field: text})) == "reconstruction"


def test_bare_imitation_and_copyright_words_are_not_copies():
    assert certainty_of(met_rec(title="Imitation pearl necklace", classification="Jewelry")) == "artefact"
    assert certainty_of(met_rec(credit="Copyright the museum")) == "artefact"


@pytest.mark.parametrize("begin,end", [(1700, 1750), (1900, 1950), (1990, 2000)])
def test_every_reconstruction_is_dropped_whatever_its_date(begin, end):
    assert classify(met_rec(title="Replica of a robe", begin=begin, end=end)) == {"drop": "reconstruction"}
    assert certainty_of(met_rec(title="Replica of a robe")) == "reconstruction"      # the label still exists for later


@pytest.mark.parametrize("title", ["Cushion Cover", "Wall Hanging", "Bed Curtain", "Coverlet", "Tent Hanging", "Upholstery fabric",
                                   "Carpet fragment", "Prayer Rug", "Curtain of the Ka'ba", "Pair of Hangings", "Hand Towel", "Sampler", "Valance", "Dinner Napkin", "Pillow Cover",
                                   "Bed", "Altar Frontal", "Antependium", "Ship Cloth", "Tampan", "Banner", "Palepai"])
def test_furnishing_textiles_are_not_clothing(title):
    assert certainty_of(met_rec(title=title, classification="Textiles-Woven", department="Islamic Art")) is None
    assert certainty_of(cle_rec(title=title)) is None


def test_a_bed_jacket_is_clothing_and_tapestry_is_not_a_furnishing_word():
    assert certainty_of(met_rec(title="Bed jacket")) == "artefact" and certainty_of(met_rec(title="Bed Gown")) == "artefact"
    assert certainty_of(met_rec(title="Tapestry-woven sash", classification="Textiles-Woven", department="Arts of Africa")) == "artefact"


@pytest.mark.parametrize("title", ["Hat", "Coat", "Court Coat", "Patent leather shoes", "Discover cap", "Hatband", "Hood", "Ruger glove"])
def test_clothing_titles_that_hold_a_furnishing_substring_are_kept(title):
    assert certainty_of(met_rec(title=title)) == "artefact"
    assert certainty_of(cle_rec(title=title)) == "artefact"


def test_the_maker_is_the_first_artist_and_the_first_creator_without_the_parenthesis():
    row = {k: "" for k in ("Object ID", "Title", "Object Name", "Classification", "Department", "Medium", "Credit Line", "Object Date",
                           "Object Begin Date", "Object End Date", "Tags", "Country", "Culture", "Region", "Is Public Domain",
                           "Object Wikidata URL", "Artist Display Name")}
    row.update({"Object ID": "5", "Title": "Dress", "Artist Display Name": "House of Worth|Charles Worth", "Credit Line": "Gift,\r\n1950"})
    rec = met.normalise(row)
    assert rec["maker"] == "House of Worth" and rec["credit"] == "Gift, 1950"
    assert cleveland.maker_of({"creators": [{"description": "John Copley (American, 1738-1815)"}]}) == "John Copley"
    assert cleveland.maker_of({"creators": []}) == "" and cleveland.maker_of({}) == ""


@pytest.mark.parametrize("over", [
    {"title": ""}, {"title": "   "}, {"sourceId": "12x"}, {"sourceId": "../1"}, {"title": "bad\u0007title"}, {"credit": "bad\u202etext"},
    {"objectUrl": ""}, {"objectUrl": "http://www.metmuseum.org/art/collection/search/1"},
    {"objectUrl": "https://evil.example/art/collection/search/1"}, {"objectUrl": "https://www.metmuseum.org/art/collection/search/1/../x"},
    {"classification": "", "department": ""},
])
def test_a_record_that_cannot_be_published_is_dropped_before_any_download(over):
    assert classify(met_rec(**over)) == {"drop": "bad_record"}


def test_the_cleveland_page_url_must_be_the_museums_own():
    assert classify(cle_rec(objectUrl="https://example.org/art/1"))["drop"] == "bad_record"
    assert "drop" not in classify(cle_rec(objectUrl="https://www.clevelandart.org/art/1967.144"))


def test_a_cleveland_object_whose_culture_entries_name_two_regions_is_dropped():
    assert classify(cle_rec(place=("France, 18th century", "Japan, Edo period"))) == {"drop": "no_place"}
    assert classify(cle_rec(place=("France, 18th century", "Italy, Florence")))["region"] == "europe"
    assert classify(cle_rec(place=("Unknown", "France")))["region"] == "europe"


def test_a_truncated_csv_download_is_refused_and_resumes(tmp_path):
    body = b"a,b\n1,2\n" * 50
    with Loopback({"/csv": [(200, {}, body[:100], len(body)), (206, {}, body[100:])]}) as server:
        with pytest.raises(FetchError, match="expected"):
            met.download_csv(tmp_path, log=lambda *a: None, url=f"{server.url}/csv")
        assert not (tmp_path / met.CSV_NAME).exists() and (tmp_path / f"{met.CSV_NAME}.part").stat().st_size == 100
        got = met.download_csv(tmp_path, log=lambda *a: None, url=f"{server.url}/csv")
    assert got.read_bytes() == body and server.requests[1]["headers"].get("Range") == "bytes=100-"


def test_an_image_that_fails_is_skipped_the_next_candidate_takes_its_place_and_nothing_is_left_behind(sources, tmp_path):
    csv_path, _ = sources
    client = PoliteClient(interval=0, sleep=lambda s: None)
    calls = []

    def get_file(url, dest):
        calls.append(url)
        if len(calls) == 1:
            dest.write_bytes(b"not an image")        # garbage bytes
        elif len(calls) == 2:
            raise FetchError("HTTP 503")              # a raised fetch error
        else:
            dest.write_bytes(png())

    cov = harvest.run(tmp_path / "out", tmp_path / "cache", "2026-12-21", cap=4, csv_path=csv_path, client=client, get_file=get_file,
                      log=lambda *a: None)
    dress = tmp_path / "out" / "dress"
    assert sum(n for k, n in cov["imageSkips"].items() if k.endswith("image_failed")) == 2
    shard = json.loads((dress / "europe-1500-1800.json").read_text(encoding="utf-8"))
    ids = [i["id"] for i in shard["items"]]
    assert len(ids) == 4                                                                # the cap is filled by replacements
    assert not [p for p in (dress / "img").iterdir() if p.suffix in (".src", ".part")]
    assert {p.name for p in (dress / "img").iterdir()} == {Path(i[k]).name for i in shard["items"] for k in ("thumb", "image")}


# --- Review round 2 (#283) -----------------------------------------------------------------------------------------

def met_row_of(**over) -> dict:
    row = {k: "" for k in ("Object ID", "Title", "Object Name", "Classification", "Department", "Medium", "Credit Line", "Object Date",
                           "Object Begin Date", "Object End Date", "Tags", "Country", "Culture", "Region", "Is Public Domain",
                           "Object Wikidata URL", "Artist Display Name", "Artist Prefix")}
    row.update({"Object ID": "5", "Title": "Dress"})
    return {**row, **over}


@pytest.mark.parametrize("over,maker", [
    ({"Artist Display Name": "Suzuki Harunobu", "Artist Prefix": "After"}, ""),                              # met:45092
    ({"Artist Display Name": "Shitao (Zhu Ruoji)", "Artist Prefix": "In the Style of"}, ""),                # met:36018
    ({"Artist Display Name": "Wang Gong|Unidentified artist", "Artist Prefix": "Formerly attributed to| "}, ""),  # met:36146
    ({"Artist Display Name": "Unidentified artist"}, ""), ({"Artist Display Name": "Unknown"}, ""), ({"Artist Display Name": "Anonymous"}, ""),
    ({"Artist Display Name": "Yoruba artist"}, ""), ({"Artist Display Name": "Edo artists"}, ""),
    ({"Artist Display Name": "House of Worth|Charles Worth"}, "House of Worth"),
    ({"Artist Display Name": "Charles Worth", "Artist Prefix": ""}, "Charles Worth"), ({}, ""),
])
def test_a_maker_is_a_named_first_artist_with_no_qualifier(over, maker):
    assert met.normalise(met_row_of(**over))["maker"] == maker


@pytest.mark.parametrize("rec", [
    met_rec(classification="Textiles-Painted|Textiles-Reproductions", title="Fragment reproducing 12th century design"),   # met:216590
    met_rec(makerPrefix="After", title="Print", classification="Prints", department="Drawings and Prints", tags=["Men"]),  # met:37181
    met_rec(makerPrefix="Imitator of", classification="Sculpture", department="European Sculpture", tags=["Men"], dateText="20th century"),
    met_rec(makerPrefix="Copy after"),
    met_rec(dateText="20th century, after 18th century model"),                                                          # met:198912
    met_rec(dateText="Probably early 20th century, based on 1770 original"),                                              # met:45092
    met_rec(title="Fragment reproducing a design"),
])
def test_copy_signals_make_a_reconstruction(rec):
    assert certainty_of(rec) == "reconstruction" and classify(rec) == {"drop": "reconstruction"}


def test_a_work_after_a_date_or_a_follower_prefix_is_not_a_copy_signal():
    assert certainty_of(met_rec(dateText="after 1750")) == "artefact"
    assert certainty_of(met_rec(makerPrefix="Attributed to")) == "artefact"
    assert certainty_of(met_rec(makerPrefix="Possibly by")) == "artefact"


def test_the_deities_tag_is_not_a_depiction_of_dress():
    rec = met_rec(department="Asian Art", classification="Sculpture", tags=["Men", "Deities"])
    assert certainty_of(rec) is None
    assert certainty_of({**rec, "tags": ["Men"]}) == "depiction"


def test_a_bilingual_title_keeps_the_text_after_the_last_bar_and_an_empty_title_falls_back_to_the_object_name():
    assert met.normalise(met_row_of(Title="清 佚名 十六羅漢圖|The Sixteen Luohan"))["title"] == "The Sixteen Luohan"
    assert met.normalise(met_row_of(Title="Court Dress"))["title"] == "Court Dress"
    assert met.normalise(met_row_of(Title="Trailing bar|"))["title"] == "Trailing bar"
    row = met.normalise(met_row_of(Title="", **{"Object Name": "Doublet"}))
    assert row["title"] == "Doublet" and row["titleEmpty"] is True


def test_the_cached_api_title_is_used_before_the_object_name(tmp_path):
    rec = met.normalise(met_row_of(**{"Object ID": "7", "Title": "", "Object Name": "Doublet"}))
    harvest.apply_api_title(rec, tmp_path)                                         # no cached record yet
    assert rec["title"] == "Doublet"
    path = harvest.met_cache_path(tmp_path, rec)
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({"title": "Doublet with slashed sleeves"}), encoding="utf-8")
    harvest.apply_api_title(rec, tmp_path)
    assert rec["title"] == "Doublet with slashed sleeves"
    path.write_text(json.dumps({"title": ""}), encoding="utf-8")
    other = met.normalise(met_row_of(**{"Object ID": "7", "Title": "", "Object Name": "Doublet"}))
    harvest.apply_api_title(other, tmp_path)
    assert other["title"] == "Doublet"


def test_a_download_with_no_content_length_has_its_own_error(tmp_path):
    with Loopback({"/csv": [(200, {}, b"a,b\n1,2\n", None)]}) as server:
        with pytest.raises(FetchError, match="no usable Content-Length"):
            met.download_csv(tmp_path, log=lambda *a: None, url=f"{server.url}/csv")
    assert not (tmp_path / met.CSV_NAME).exists()


def test_the_image_cap_is_checked_before_anything_is_cleaned_up(sources, tmp_path, monkeypatch):
    csv_path, _ = sources
    run_it(tmp_path, csv_path)
    stray = tmp_path / "out" / "dress" / "img" / "stray.webp"
    stray.write_bytes(b"x")
    monkeypatch.setattr(harvest, "IMAGE_CAP_BYTES", 1000)
    with pytest.raises(harvest.DressError, match="over the 1,000 cap"):
        run_it(tmp_path, csv_path)
    assert stray.exists() and (tmp_path / "out" / "dress" / "europe-1500-1800.json").exists()   # nothing was removed or rewritten
