"""The committed fixtures (design 3.5): a real, measured subset of the locked snapshot."""

import hashlib
import json
import re
import zipfile

import pytest

from pipeline.fetch import event_sample, events, regions, sparql, wikidata
from pipeline.fetch.bodies import BodyStore
from pipeline.fetch.cut_fixtures import (
    CALENDAR_DIR, FROM_YEAR_MAX, GEOLOGIC_DIR, MAX_BYTES, NOAA_FILE, NOAA_YEARS, SYNTHETIC_DIR, TO_YEAR_MIN, noaa_lines, swap_in,
)
from pipeline.fetch.http import FetchError, sha256_file
from pipeline.fetch.refresh import cliopatria_qids
from pipeline.fetch.sources import (
    CLIOPATRIA_FILE, FIXTURES, LOCK, NOTICE_FILE, PALEO_IDS, ROOT, STAGE_IDS, locked_files, natural_earth_file, read_fixtures_lock,
    read_geojson, read_lock,
    verify_files,
)


@pytest.fixture(scope="module")
def flock():
    return read_fixtures_lock()


@pytest.fixture(scope="module")
def rows():
    return read_geojson(FIXTURES / CLIOPATRIA_FILE)["features"]


def test_under_9_1_mb():
    """Decision B2: all fixtures together, calendar evidence included, stay under 9,100,000 bytes.

    Raised from 8,000,000 as one limit shared by #52 (NOAA rows) and #61 (decision 8 on both issues), to 8,500,000, by
    100 KB for the 51 KB of the first-appearance fixtures (#247: the whole real taxon list and extinction answer), and by
    500 KB for the 960 px photo fixtures (#279)."""
    assert MAX_BYTES == 9_100_000
    total = sum(p.stat().st_size for p in FIXTURES.rglob("*") if p.is_file())
    assert total < MAX_BYTES, f"fixtures measure {total} bytes"


def test_fixture_checksums_match_the_fixtures_lock(flock):
    verify_files(FIXTURES, flock["sources"])
    # `calendar/` and `osm/` are evidence outside the lock. `geologic/` holds Macrostrat's real files, which the lock
    # lists since #202, and `geologic.lock.json`, the fixture's own lock, which it does not.
    on_disk = sorted(p.relative_to(FIXTURES).as_posix() for p in FIXTURES.rglob("*")
                     if p.is_file() and p.relative_to(FIXTURES).parts[0] not in (CALENDAR_DIR, SYNTHETIC_DIR)
                     and p.relative_to(FIXTURES).as_posix() != f"{GEOLOGIC_DIR}/geologic.lock.json")
    assert on_disk == sorted([*locked_files(flock), "fixtures.lock.json"])


def test_calendar_fixtures_match_their_own_lock():
    """`fixtures/raw/calendar/` is evidence for design 3.2, locked by `calendar.lock.json`, not cut from the snapshot."""
    root = FIXTURES / CALENDAR_DIR
    lock = json.loads((root / "calendar.lock.json").read_text(encoding="utf-8"))
    files = {f["path"]: f for s in lock["sources"] for f in s["files"]}
    on_disk = sorted(p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file())
    assert on_disk == sorted([*files, "calendar.lock.json"])
    for rel, f in files.items():
        assert (root / rel).stat().st_size == f["bytes"], rel
        assert sha256_file(root / rel) == f["sha256"], rel
    for s in lock["sources"]:
        assert s["retrieved"] == "2026-12-09" and s["attribution"] and s["url"].startswith("https://")
        assert s["license"] in ("CC0-1.0", "LicenseRef-PublicDomain") and s["licenseUrl"].startswith("https://"), s["id"]
    noaa = next(s for s in lock["sources"] if s["id"] == "src:noaa-ncei-earthquakes")
    assert any("public domain" in e["quote"] for e in noaa["licenseEvidence"])


def test_geologic_fixtures_match_their_own_lock():
    """`fixtures/raw/geologic/` (issue #197) is locked by `geologic.lock.json`, not cut from the snapshot."""
    root = FIXTURES / GEOLOGIC_DIR
    lock = json.loads((root / "geologic.lock.json").read_text(encoding="utf-8"))
    files = {f["path"]: f for s in lock["sources"] for f in s["files"]}
    on_disk = sorted(p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file())
    assert on_disk == sorted([*files, "geologic.lock.json"])
    for rel, f in files.items():
        assert (root / rel).stat().st_size == f["bytes"], rel
        assert sha256_file(root / rel) == f["sha256"], rel


def make_trees(tmp_path):
    """An existing fixtures tree with calendar evidence and a stale file, and a new cut beside it."""
    out, tmp = tmp_path / "raw", tmp_path / "raw.part"
    (out / CALENDAR_DIR / "noaa").mkdir(parents=True)
    (out / CALENDAR_DIR / "noaa" / "x.json").write_bytes(b"{}\r\n")
    (out / SYNTHETIC_DIR).mkdir()
    (out / SYNTHETIC_DIR / "milan.pmtiles").write_bytes(b"PM")
    (out / "stale.json").write_bytes(b"old")
    (tmp / "wikidata").mkdir(parents=True)
    (tmp / "wikidata" / "new.json").write_bytes(b"new")
    return out, tmp


def test_a_new_cut_replaces_the_tree_but_keeps_the_calendar_and_synthetic_fixtures(tmp_path):
    """The last step of `cut()`: the new tree replaces the old one; `calendar/` and the synthetic `osm/` (#61)
    survive byte for byte."""
    out, tmp = make_trees(tmp_path)
    swap_in(tmp, out)
    assert not tmp.exists()
    files = sorted(p.relative_to(out).as_posix() for p in out.rglob("*") if p.is_file())
    assert files == ["calendar/noaa/x.json", "osm/milan.pmtiles", "wikidata/new.json"]
    assert (out / CALENDAR_DIR / "noaa" / "x.json").read_bytes() == b"{}\r\n"
    assert (out / SYNTHETIC_DIR / "milan.pmtiles").read_bytes() == b"PM"


def test_a_cut_over_the_cap_counts_the_calendar_fixtures_and_leaves_the_tree(tmp_path, monkeypatch):
    out, tmp = make_trees(tmp_path)
    monkeypatch.setattr("pipeline.fetch.cut_fixtures.MAX_BYTES", 6)  # "new" is 3 bytes; calendar adds 4, osm 2
    with pytest.raises(FetchError, match=r"Lower --events.*Largest files: calendar/noaa/x.json 4, wikidata/new.json 3, "
                                         r"osm/milan.pmtiles 2"):
        swap_in(tmp, out)
    assert not tmp.exists()
    assert (out / "stale.json").exists() and (out / CALENDAR_DIR / "noaa" / "x.json").exists()


def test_fixtures_were_cut_from_the_locked_snapshot(flock):
    lock = read_lock(LOCK)
    assert flock["snapshot"]["id"] == lock["snapshot"]["id"]
    assert flock["snapshot"]["sha256"] == lock["snapshot"]["sha256"]
    # `src:commons` (#130) is a different set in each lock: the snapshot's 600-photo pool and the fixtures' three photos.
    cut = [e for e in flock["sources"] if e["id"] != "src:commons"]
    # `src:osm-protomaps` (#61) is never cut: the fixtures hold no OpenStreetMap data.
    cut_from = [e for e in lock["sources"] if e["id"] not in ("src:commons", "src:osm-protomaps")]
    for fe, se in zip(sorted(cut, key=lambda e: e["id"]), sorted(cut_from, key=lambda e: e["id"])):
        same = ("id", "title", "url", "license", "attribution", "retrieved", "version")
        assert fe.get("citation") == se.get("citation")
        assert {k: fe[k] for k in same} == {k: se[k] for k in same}
        # Issue #34. Macrostrat's files are the real ones kept since #197, not a cut, so it has no `changes` (#202).
        assert fe.get("changes") == (None if fe["id"] == "src:macrostrat-intervals" else ["fixture_cut"])
        assert "modified" not in fe


def test_every_polity_row_overlaps_1400_to_1600(flock, rows):
    assert len(rows) == flock["cut"]["cliopatria"]["rows"] > 1000
    for f in rows:
        p = f["properties"]
        assert p["FromYear"] <= FROM_YEAR_MAX and p["ToYear"] >= TO_YEAR_MIN, p["Name"]
    # The cut spans the 1500 era boundary (design 3.6), so both archives have rows.
    assert any(f["properties"]["FromYear"] < 1500 for f in rows)
    assert any(f["properties"]["ToYear"] >= 1500 for f in rows)


def test_polity_rows_keep_every_cliopatria_column(rows):
    expected = {"Name", "FromYear", "ToYear", "Area", "Type", "Wikipedia", "Wikidata", "SeshatID", "Components", "MemberOf"}
    assert all(set(f["properties"]) == expected for f in rows)


def test_every_fixture_qid_has_its_wikidata_entity(rows):
    entities = {}
    for p in sorted((FIXTURES / "wikidata").glob("wbgetentities-*.json")):
        entities.update(json.loads(p.read_text(encoding="utf-8"))["entities"])
    qids = cliopatria_qids({"features": rows})
    assert sorted(entities, key=wikidata.qid_key) == qids
    for e in entities.values():
        if "missing" in e or wikidata.needs_fallback(e):
            continue
        assert set(e["labels"]) <= set(wikidata.LABEL_LANGUAGES)


# Issue #49: the event sample.

EVENTS = FIXTURES / "wikidata" / "events"
EVENT_FILES = ("items", "links", "people", "classes", "entities", event_sample.HUMANS_FILE)


def event_records(name: str) -> dict[str, dict]:
    return {r["id"]: r for r in event_sample.iter_zip_lines(EVENTS / f"{name}.jsonl.zip")}


@pytest.fixture(scope="module")
def sample():
    return {name: event_records(name) for name in EVENT_FILES}


def admin0():
    return read_geojson(FIXTURES / f"{natural_earth_file(regions.ADMIN0_LAYER)}.zip")["features"]


def test_one_item_per_line_zip():
    for name in EVENT_FILES:
        path = EVENTS / f"{name}.jsonl.zip"
        with zipfile.ZipFile(path) as z:
            assert z.namelist() == [f"{name}.jsonl"], path
            text = z.read(f"{name}.jsonl").decode("utf-8")
        lines = text.splitlines()
        assert text.endswith("\n") and lines, path
        ids = [json.loads(line)["id"] for line in lines]
        assert ids == sparql.sorted_qids(ids), f"{path}: one line per QID, in QID order"
        if name != "entities":
            for line in lines:
                record = json.loads(line)
                assert set(record) == {"id", "rows"} and record["rows"]
                assert record["rows"] == sorted(record["rows"], key=lambda r: sorted(r.items()))


def test_ac_items_present(flock, sample):
    """Every item an acceptance criterion names is in the sample, with the property it was chosen for."""
    ac = flock["cut"]["events"]["acItems"]
    assert set(event_sample.AC_ITEMS) == set(ac) and set(event_sample.AC_CHECKS) <= set(ac)
    for q in ac:
        assert q in sample["items"] and q in sample["entities"], q
    event_sample.check_ac_items(event_sample.AC_CHECKS, {q: r["rows"] for q, r in sample["items"].items()},
                                {q: r["rows"] for q, r in sample["links"].items()}, sample["entities"])
    # AC-6: The Last Supper is located in Santa Maria delle Grazie.
    assert any(r["prop"].endswith("/P276") and r["value"].endswith("/Q244952") for r in sample["links"]["Q128910"]["rows"])


def test_events_are_dated_1400_to_1600(flock, sample):
    ac = set(flock["cut"]["events"]["acItems"])
    for q, record in sample["items"].items():
        if q not in ac:
            assert any(1400 <= event_sample.year_of(r["time"]) <= 1600 for r in record["rows"]), q
    assert len(sample["items"]) == flock["cut"]["events"]["items"]


def test_ten_regions(flock, sample):
    counts = flock["cut"]["events"]["regions"]
    assert set(counts) == set(regions.REGIONS) and all(n > 0 for n in counts.values()), counts
    index = regions.RegionIndex(admin0())
    found = {index.region_of(*event_sample.best_coordinate(r["rows"])) for r in sample["items"].values()}
    assert found == set(regions.REGIONS)


def test_no_person_without_death(sample):
    """B6: every person record in the fixtures has a P570 that counts: a date value, not deprecated.
    `check_people` proves the rest on the archive the fixtures are cut from."""
    for q, record in sample["people"].items():
        assert events.has_death_date(record["rows"]), q


def test_entity_labels_are_cut_to_the_chain(sample):
    for q, e in sample["entities"].items():
        if "missing" in e:
            continue
        assert set(e.get("descriptions") or {}) <= set(wikidata.LABEL_LANGUAGES), q
        if set(e.get("labels") or {}) & set(wikidata.LABEL_LANGUAGES):
            assert set(e["labels"]) <= set(wikidata.LABEL_LANGUAGES), q


def test_the_region_table_covers_natural_earth_and_the_schema():
    subs = {f["properties"]["SUBREGION"] for f in admin0()}
    assert subs <= set(regions.SUBREGION_TO_REGION)
    schema = json.loads((ROOT / "packages/schema/json/HistoricalEvent.schema.json").read_text(encoding="utf-8"))
    assert list(regions.REGIONS) == schema_regions(schema)
    assert {r for r in regions.SUBREGION_TO_REGION.values() if r} == set(regions.REGIONS)


def schema_regions(node):
    if isinstance(node, dict):
        if "west-asia-north-africa" in (node.get("enum") or []):
            return node["enum"]
        for v in node.values():
            if (found := schema_regions(v)) is not None:
                return found
    if isinstance(node, list):
        for v in node:
            if (found := schema_regions(v)) is not None:
                return found
    return None


# Real places, one per region; Milan twice so Europe has a second item to offer.
PLACES = {"Q1": (9.19, 45.46), "Q2": (9.19, 45.47), "Q3": (135.77, 35.01), "Q4": (31.24, 30.04), "Q5": (-3.0, 16.77),
          "Q6": (66.96, 39.65), "Q7": (77.2, 28.6), "Q8": (102.25, 2.19), "Q9": (-71.2, 46.8), "Q10": (-71.97, -13.53),
          "Q11": (151.2, -33.87)}


def test_round_robin_across_regions_by_sitelinks():
    index = regions.RegionIndex(admin0())
    items = {q: [{"item": sparql.ENTITY + q, "sitelinks": str(100 - int(q[1:])), "coordRank": "x",
                  "lon": str(lon), "lat": str(lat)}] for q, (lon, lat) in PLACES.items()}
    chosen, counts = event_sample.select(items, index, 11, ["Q11"])
    assert set(chosen) == set(PLACES) and counts == {r: (2 if r == "europe" else 1) for r in regions.REGIONS}
    # With room for 3, the AC item stays and the first round takes Europe's best (more sitelinks) and the next region.
    chosen, _ = event_sample.select(items, index, 3, ["Q11"])
    assert chosen == ["Q1", "Q4", "Q11"]
    # The open Atlantic takes the nearest country's region.
    assert index.region_of(-30.0, 30.0) in regions.REGIONS
    assert index.region_of(12.5, 41.9) == "europe" and index.region_of(-60.0, -80.0) == "latin-america-caribbean"


def write_store(raw, name, bodies):
    store = BodyStore(raw, "wikidata/events", name).load()
    for i, body in enumerate(bodies):
        store.add(f"{name}:{i}", "https://query.wikidata.org/sparql", body)
    return store.files()


# The AC items the small snapshot holds; the chosen AC-23, AC-25 and AC-32 items are not in it.
SMALL_AC_ITEMS = {q: d for q, d in events.AC_ITEMS.items() if q in ("Q244952", "Q128910", "Q4549898")}


def small_snapshot(tmp_path):
    """A snapshot with the three AC items, one more 1450 item in Cairo, one 1700 item, a dead creator and a
    living participant. Rows have the query service's shape (see test_wikidata.py)."""
    raw = tmp_path / "raw"
    ne = raw / natural_earth_file(regions.ADMIN0_LAYER)
    ne.parent.mkdir(parents=True)
    ne.write_text(json.dumps({"type": "FeatureCollection", "features": admin0()}), encoding="utf-8")
    items = [item_row("Q244952", "1497-01-01T00:00:00Z", "P571", "40", lon="9.17", lat="45.47"),
             item_row("Q128910", "1495-01-01T00:00:00Z", "P571", "90", via="Q244952", lon="9.17", lat="45.47"),
             item_row("Q4549898", "1498-09-29T00:00:00Z"),
             item_row("Q100", "1450-01-01T00:00:00Z", sitelinks="40", lon="31.24", lat="30.04"),
             item_row("Q101", "1700-01-01T00:00:00Z", lon="31.24", lat="30.04")]
    # Q901 is a P84 value whose linked-humans query was skipped: it could be a living person.
    links = [claim("Q128910", "P276", "Q244952"), claim("Q128910", "P170", "Q762"), claim("Q128910", "P84", "Q901"),
             claim("Q100", "P710", "Q900"), claim("Q100", "P31", "Q16970")]
    # The shape 4 linked-humans answer: the values the refresh may fetch. The living participant (Q900)
    # and the unchecked value (Q901) have no row.
    humans = [{"value": sparql.ENTITY + "Q244952", "deadHuman": "false"},
              {"value": sparql.ENTITY + "Q762", "deadHuman": "true"}]
    people = [{**claim("Q762", "P570", "Q1", var="person"), "value": "1519-05-02T00:00:00Z",
               "time": "1519-05-02T00:00:00Z", "precision": "11", "calendar": sparql.ENTITY + "Q1985727"}]
    supers = [{"class": sparql.ENTITY + "Q16970", "superclass": sparql.ENTITY + "Q44539"}]
    entities = {q: {"id": q, "labels": {"en": {"language": "en", "value": f"{q}'s"}, "ko": {"language": "ko", "value": "x"}},
                    "descriptions": {}, "sitelinks": {}} for q in ("Q244952", "Q128910", "Q4549898", "Q100", "Q762", "Q101", "Q901")}
    # A store of query shape 1 with a confusable name: the cut must not read it.
    write_store(raw, "item-links", [results([claim("Q128910", "P710", "Q902")])])
    files = (write_store(raw, "items", [results(items)]) + write_store(raw, events.LINKS_STORE, [results(links)])
             + write_store(raw, events.HUMANS_STORE, [results(humans)])
             + write_store(raw, events.PEOPLE_STORE, [results(people)]) + write_store(raw, "classes", [results(supers)])
             + write_store(raw, events.ENTITIES_STORE, [json.dumps({"entities": entities}).encode()]))
    (raw / events.MANIFEST_FILE).write_text(json.dumps(events.manifest(5, [
        {"qid": "Q128910", "property": "P84", "stage": events.HUMANS_STAGE, "reason": "timed out"}])), encoding="utf-8")
    files.append(events.MANIFEST_FILE)
    files.append("wikidata/events/item-links-0001.jsonl")  # listed, to prove the exact name match
    lock = {"sources": [{"id": "src:wikidata", "files": [{"path": f} for f in files]}]}
    return lock, raw


def item_row(q, time, prop="P585", sitelinks="11", via=None, lon="138.0", lat="34.0"):
    row = {"item": sparql.ENTITY + q, "sitelinks": sitelinks, "prop": prop, "rank": "http://wikiba.se/ontology#NormalRank",
           "time": time, "precision": "9", "calendar": sparql.ENTITY + "Q1985727",
           "coordRank": "http://wikiba.se/ontology#NormalRank", "lat": lat, "lon": lon}
    if via:
        row["via"] = sparql.ENTITY + via
    return row


def claim(subject, prop, value, var="item"):
    return {var: sparql.ENTITY + subject, "prop": sparql.ENTITY + prop, "rank": "http://wikiba.se/ontology#NormalRank",
            "value": sparql.ENTITY + value}


def results(rows):
    return json.dumps({"head": {"vars": []}, "results": {"bindings": [
        {k: {"type": "literal", "value": v} for k, v in r.items()} for r in rows]}}).encode()


def test_the_event_cut_keeps_ac_items_and_people_with_a_death_date_only(tmp_path, monkeypatch):
    monkeypatch.setattr(event_sample, "AC_ITEMS", SMALL_AC_ITEMS)
    monkeypatch.setattr(event_sample, "AC_CHECKS", {})
    lock, raw = small_snapshot(tmp_path)
    recorded = []
    summary = event_sample.cut(lock, raw, tmp_path / "out", 4, lambda source, rel: recorded.append(rel))
    assert summary["items"] == 4 and summary["regions"]["west-asia-north-africa"] == 1
    got = {name: {r["id"]: r for r in event_sample.iter_zip_lines(tmp_path / "out" / "wikidata/events" / f"{name}.jsonl.zip")}
           for name in EVENT_FILES}
    assert sorted(got["items"], key=sparql.qid_key) == ["Q100", "Q128910", "Q244952", "Q4549898"]  # not the 1700 item
    assert set(got["people"]) == {"Q762"}
    assert "Q900" not in got["entities"] and "Q762" in got["entities"]  # B6: the living participant has only a QID
    assert "Q901" not in got["entities"]  # B6: never checked for being a human, so never labelled
    assert "Q902" not in json.dumps(got)  # the shape 1 store is not read
    assert set(got["classes"]) == {"Q16970"}
    assert set(got["entities"]["Q100"]["labels"]) == {"en"}  # cut to the chain
    assert recorded == [f"wikidata/events/{n}.jsonl.zip" for n in EVENT_FILES] + ["wikidata/events/first-revisions.json"]
    # Issue #50: the linked-humans rows of the sampled items' link values. The living participant (Q900) and
    # the unchecked value (Q901) have no row in the archive, so they have none here.
    assert got[event_sample.HUMANS_FILE] == {
        "Q244952": {"id": "Q244952", "rows": [{"deadHuman": "false", "value": sparql.ENTITY + "Q244952"}]},
        "Q762": {"id": "Q762", "rows": [{"deadHuman": "true", "value": sparql.ENTITY + "Q762"}]}}
    assert summary["linkedHumans"] == 2


def test_the_event_cut_fails_without_an_ac_item(tmp_path, monkeypatch):
    monkeypatch.setattr(event_sample, "AC_ITEMS", {**SMALL_AC_ITEMS, "Q193515": "AC-26: Acts of Union 1707"})
    monkeypatch.setattr(event_sample, "AC_CHECKS", {})
    lock, raw = small_snapshot(tmp_path)
    with pytest.raises(FetchError, match="no item rows for the AC items Q193515"):
        event_sample.cut(lock, raw, tmp_path / "out", 4, lambda *a: None)


# Issue #50, PR 2: the linked-humans file and the re-cut.

# Every fixture file of the #49 cut (the lock of main at dc254d8), path -> (sha256, bytes). The re-cut
# that added `linked-humans.jsonl.zip` must leave each of them byte for byte.
CUT_49 = {
    "LICENSES/ATTRIBUTION.md": ("4bcf2cd96d096b2437faeb58a32979b7ef7183d78bca642b5de731a023ecf63b", 2869),
    "cliopatria/cliopatria.geojson.zip": ("afc5f50cb4d4271cf2937bbc6b7304d7d68fcf551818bab17f81a1b185c12348", 2236028),
    "naturalearth/ne_50m_land.geojson.zip": ("09f1e03a0167062ff8328fcedd698ae533d122fd2b8427d510efbe519909b485", 366578),
    "naturalearth/ne_50m_lakes.geojson.zip": ("3df279a6de0519296a22955dbfcf0ab9c942cc217cc8a436e05883f35ceb9bab", 182237),
    "naturalearth/ne_50m_rivers_lake_centerlines.geojson.zip":
        ("05d63f8111cf917e4546482e03945049add30936ba766e714888bc6384e59bc4", 183145),
    "naturalearth/ne_110m_admin_0_countries.geojson.zip":
        ("a0c5355288afd2a89890cc2b68fd57533bd4ea73623fb9bf245119786d38f7c9", 188060),
    "wikidata/wbgetentities-001.json": ("7a5aa2a4ab4c0e063b4b96aabc7391319fb0c4e914d680eccb1e04ba1d903f6c", 402084),
    "wikidata/wbgetentities-002.json": ("75ac27c1854d0711d05daa9f2d7acebd3e7488c24e456ebf7d209db92ec10cf7", 271179),
    "wikidata/wbgetentities-003.json": ("856a1bcda617923fa138db188314bf7abab14f78a4ef09f56629be6fa581566d", 183773),
    "wikidata/wbgetentities-004.json": ("87ad12438b5a038df1641577e608296faae7d3f8f0628774b6ab0095b8405e04", 144292),
    "wikidata/wbgetentities-005.json": ("4f85fa1a05f7c4a4b367efc889b545c3080f215fae84a17ce068f843893d6e7e", 101784),
    "wikidata/wbgetentities-006.json": ("aa67ee99e59ae6a1a9da7d05e178e66be9956f0bd3356cb1db9258222d2ee519", 53817),
    "wikidata/first-revisions.json": ("ca3d163bab055381827226140568f3bef7eaac187cebd76878e0b63e9e442356", 3),
    "wikidata/events/items.jsonl.zip": ("c66c192bf012790d9d95acd38bf56be98d454c675379b053abad30b8a829a9f5", 89631),
    "wikidata/events/links.jsonl.zip": ("5ad6d4f3c515f32825a9f7f7a5b77434aee2d639011746a7c3ec4588b389a31a", 285987),
    "wikidata/events/people.jsonl.zip": ("f3faf7f701f3501e52c21de6662b062b053ea967a714e2bcac404230578df504", 17387),
    "wikidata/events/classes.jsonl.zip": ("3a52925fa485d9f2a02adb3a17b556d48b5f790d4fd9dd43ad488ee972350bf4", 43471),
    "wikidata/events/entities.jsonl.zip": ("da60bd77ebfd7b03ac1814804f9256631333f4f247fa2d16698c8652614fad8a", 3157715),
    "wikidata/events/first-revisions.json": ("ca3d163bab055381827226140568f3bef7eaac187cebd76878e0b63e9e442356", 3),
}
HUMANS_PATH = f"wikidata/events/{event_sample.HUMANS_FILE}.jsonl.zip"
NOTICE_LINE_49, NOTICE_LINE_NOW = b"- Files: 13 files under wikidata/", b"- Files: 16 files under wikidata/"  # 15, and the extinction answer of #247
# Issue #69: the recorded props=info reply, kept across cuts, and the sentence the notice gains for it.
REDIRECTS_REPLY = "wikidata/redirects/wbgetentities-001.json"
REDIRECTS_SENTENCE = b" One recorded props=info reply for two merged QIDs, unchanged."
# Issue #247: the sentence the Wikidata section gains for the extinction answer.
EXTINCTIONS_SENTENCE = b" The query answer for the extinction events (`wikidata/extinctions.json`, #247), unchanged."


# The linked-humans file as the #50 re-cut wrote it (main at 4f68866). Issue #52's cut must keep it too.
HUMANS_50 = ("f0e0b4b04d700e6c553ac2961db70493024d2108c761159e58aa80c1ab701485", 16148)


def test_the_re_cut_leaves_every_other_fixture_file_byte_identical(flock):
    """Issue #50, open question 7: the re-cut adds only the linked-humans file. Issue #52 (decision 6): the cut
    from the carried snapshot adds only the NOAA rows, so every #49 and #50 file stays byte for byte. The notice
    is rewritten: it names the new snapshot and the NOAA source. Issue #69 adds only the recorded redirect
    reply, and the notice names it and counts 15 Wikidata files."""
    locked = {f["path"]: (f["sha256"], f["bytes"]) for f in [*flock["snapshot"]["files"],
                                                             *(f for e in flock["sources"] for f in e["files"])]}
    # Issues #200 and #202 add the plate-model, fossil and stage fixtures, added by `cut_fixtures --paleo-only`, and
    # nothing else.
    added = {f["path"] for e in flock["sources"] if e["id"] in (*PALEO_IDS, *STAGE_IDS) for f in e["files"]}
    # Issue #247 adds the three PBDB first-appearance files and the whole Wikidata extinction answer
    # (`cut_fixtures --life-from`), and nothing else.
    assert len(added) == 9 + 2 + 5 + 3 and {p.split("/")[0] for p in added} == {"paleo", "pbdb", "geologic"}
    extinctions = {"wikidata/extinctions.json"}
    # Issue #130 adds the photo fixtures and their notice section, and #279 their 960 px files and second images, and nothing else.
    commons = {f["path"] for e in flock["sources"] if e["id"] == "src:commons" for f in e["files"]}
    assert commons == {"commons/photos.json", *(f"commons/thumbs/{stem}{large}.webp" for stem in (
        "Q1489", "Q1489-1", "Q1489-2", "Q1522", "Q1757", "Q1757-1", "Q47551") for large in ("", ".960"))}
    assert set(locked) == {*CUT_49, HUMANS_PATH, NOAA_FILE, REDIRECTS_REPLY, *added, *commons, *extinctions}
    assert locked[HUMANS_PATH] == HUMANS_50
    for rel, (sha, size) in CUT_49.items():
        if rel == NOTICE_FILE:
            # Take out what #52 added (the NOAA section and the new snapshot id) and the #50 Wikidata file count:
            # what is left must be the #49 notice, byte for byte.
            text = (FIXTURES / rel).read_bytes()
            noaa_section = re.compile(rb"## NCEI/WDS Global Significant Earthquake Database\n.*?\n\n", re.DOTALL)
            assert len(noaa_section.findall(text)) == 1 and text.count(NOTICE_LINE_NOW) == 1, rel
            assert text.count(REDIRECTS_SENTENCE) == 1, rel
            assert text.count(EXTINCTIONS_SENTENCE) == 1, rel
            text = text.replace(EXTINCTIONS_SENTENCE, b"").replace(REDIRECTS_SENTENCE, b"")
            # Issues #200 and #202: the sections of the two plate models, Macrostrat and the Paleobiology Database,
            # and the new snapshot id.
            added_sections = re.compile(rb"## (GPlates plate model of|Macrostrat|Paleobiology Database).*?\n\n.*?\n\n",
                                        re.DOTALL)
            assert len(added_sections.findall(text)) == 4, rel
            commons_section = re.compile(rb"## Wikimedia Commons photos of places and events.*?\n\n.*?\n\n", re.DOTALL)
            assert len(commons_section.findall(text)) == 1, rel  # #130
            text = commons_section.sub(b"", text)
            text = added_sections.sub(b"", text)
            text = noaa_section.sub(b"", text).replace(flock["snapshot"]["id"].encode(), b"diorama-raw-2026-12-10")
            # The 2026-12-22 refresh stamps Wikidata with its own date; the #49 notice had the 2026-12-10 one.
            wikidata = next(e for e in flock["sources"] if e["id"] == "src:wikidata")
            text = text.replace(b"- Retrieved: " + wikidata["retrieved"].encode() + b"\n- Source: https://www.wikidata.org/",
                                b"- Retrieved: 2026-12-10\n- Source: https://www.wikidata.org/")
            text = text.replace(NOTICE_LINE_NOW, NOTICE_LINE_49)
            assert hashlib.sha256(text).hexdigest() == sha and len(text) == size, rel
            continue
        assert locked[rel] == (sha, size), rel
        assert (FIXTURES / rel).stat().st_size == size and sha256_file(FIXTURES / rel) == sha, rel


def test_the_linked_humans_file_holds_only_rows_for_link_values(sample):
    """B6: one line per human-link value of the sampled items that the archive's linked-humans store answers,
    holding only `deadHuman` and `value`. A value with no row there stays a bare QID in the links file."""
    values = {sparql.qid(r["value"]) for record in sample["links"].values() for r in record["rows"]
              if r["prop"].removeprefix(sparql.ENTITY) in sparql.HUMAN_LINK_PROPERTIES and sparql.qid(r.get("value", ""))}
    humans = sample[event_sample.HUMANS_FILE]
    assert humans and set(humans) <= values
    for q, record in humans.items():
        assert [r["value"] for r in record["rows"]] == [sparql.ENTITY + q], q
        assert all(set(r) == {"deadHuman", "value"} and r["deadHuman"] in ("true", "false") for r in record["rows"]), q
    # Every person record and every labelled link target has a row: the cut only keeps what B6 allows.
    assert set(sample["people"]) <= {q for q, r in humans.items() if r["rows"][0]["deadHuman"] == "true"}
    unanswered = values - set(humans)
    assert not unanswered & set(sample["entities"]) and not unanswered & set(sample["people"])


# Issue #52: the NOAA NCEI earthquake rows.

def noaa_fixture_rows() -> list[dict]:
    with zipfile.ZipFile(FIXTURES / NOAA_FILE) as z:
        assert z.namelist() == ["earthquakes.jsonl"]
        lines = z.read("earthquakes.jsonl").decode("utf-8").splitlines()
    return [json.loads(line) for line in lines]


def test_noaa_rows_are_dated_1400_to_1600_one_per_line_in_id_order(flock):
    rows = noaa_fixture_rows()
    assert flock["cut"]["noaa"] == {"years": list(NOAA_YEARS), "rows": len(rows)} and len(rows) > 0
    assert all(NOAA_YEARS[0] <= r["year"] <= NOAA_YEARS[1] for r in rows)
    ids = [r["id"] for r in rows]
    assert ids == sorted(set(ids))


def test_noaa_rows_are_the_snapshot_rows_unchanged():
    """The recorded HazEL answers of issue #5 hold the same rows, field for field, for 1498 and 1580."""
    by_id = {r["id"]: r for r in noaa_fixture_rows()}
    for year in (1498, 1580):
        recorded = json.loads((FIXTURES / CALENDAR_DIR / "noaa" / f"earthquakes-{year}.json").read_bytes())["items"]
        for row in recorded:
            assert by_id[row["id"]] == row, row["id"]
    assert {653, 7383} <= set(by_id)  # both Meiō rows (AC-26)


def test_noaa_cut_keeps_only_the_window_in_id_order():
    rows = [{"id": 9, "year": 1601}, {"id": 3, "year": 1600}, {"id": 2, "year": 1400}, {"id": 1, "year": 1399},
            {"id": 5}]
    assert noaa_lines(rows) == b'{"id":2,"year":1400}\n{"id":3,"year":1600}\n'
