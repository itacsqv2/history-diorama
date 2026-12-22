"""The first-appearance fetch (issue #247): the licence tripwire, the oldest-occurrence rule and the lock entries.

No test reaches the network: the downloads and the polite client are replaced by local answers.
"""

import json
from pathlib import Path

import pytest

from pipeline.fetch import life, refresh
from pipeline.fetch.http import FetchError
from pipeline.fetch.sources import PBDB_ID

FETCH_LIFE = refresh.fetch_life  # conftest swaps the module attribute for the fixtures
CC0 = {"data_license": "Creative Commons CC0", "license_url": "https://creativecommons.org/publicdomain/zero/1.0/"}
TAXA_HEADER = ('"orig_no","taxon_no","record_type","flags","taxon_rank","taxon_name","difference","accepted_no","accepted_rank",'
               '"accepted_name","parent_no","parent_name","reference_no","is_extant","n_occs","firstapp_max_ma","firstapp_min_ma",'
               '"lastapp_max_ma","lastapp_min_ma","early_interval","late_interval"')


def taxa_csv(rank: str, rows: list[tuple], licence: str = "Creative Commons CC0") -> str:
    """A PBDB taxon list answer: the metadata block, then the table."""
    lines = ['"Data Provider","The Paleobiology Database"', f'"Data License","{licence}"',
             '"License URL","https://creativecommons.org/publicdomain/zero/1.0/"',
             '"Access Time","Mon 2026-12-21 18:21:50 GMT"', f'"Records Found","{len(rows)}"', '"Records:"', TAXA_HEADER]
    for no, name, extant, top, bottom in rows:
        lines.append(f'"{no}","{no}","txn","","{rank}","{name}","","{no}","{rank}","{name}","1","Eukaryota","1","{extant}","5",'
                     f'"{top}","{bottom}","","","Cambrian",""')
    return "\n".join(lines) + "\n"


def record(no: str, top: float, bottom: float, lng="10.5", lat="40.25") -> dict:
    return {"occurrence_no": "1", "collection_no": no, "lng": lng, "lat": lat, "max_ma": top, "min_ma": bottom}


class FakeClient:
    """Answers `get_json` from a function of the request's parameters and counts what it was asked."""

    def __init__(self, answer):
        self.answer, self.asked, self.counts = answer, [], {"pbdb": 0, "sparql": 0, "api": 0}

    def get_json(self, url, params, *, kind="api", **_):
        self.asked.append((url, dict(params), kind))
        self.counts[kind] += 1
        answer = self.answer(url, params)
        return json.dumps(answer).encode("utf-8"), answer


# --- The oldest occurrence ---------------------------------------------------------------------------

def test_the_oldest_occurrence_has_the_highest_upper_age_bound():
    rows = [record("3", 500, 490), record("4", 538.8, 486.85), record("5", 520, 510)]
    assert life.oldest_occurrence(rows)["collection_no"] == "4"


def test_among_equal_upper_bounds_the_narrowest_range_wins():
    rows = [record("3", 538.8, 486.85), record("4", 538.8, 521), record("5", 538.8, 500)]
    assert life.oldest_occurrence(rows)["collection_no"] == "4"


def test_a_tie_on_both_goes_to_the_lowest_collection_number():
    rows = [record("30", 538.8, 521), record("4", 538.8, 521), record("100", 538.8, 521)]
    assert life.oldest_occurrence(rows)["collection_no"] == "4"


def test_the_numbers_are_kept_as_the_service_wrote_them():
    found = life.oldest_occurrence([record("4", 538.8, 521, lng="-75.456108", lat="43.212776")])
    assert found == {"collection_no": "4", "lng": "-75.456108", "lat": "43.212776", "max_ma": 538.8, "min_ma": 521}


def test_a_record_without_a_place_or_age_is_skipped():
    skipped = {"occurrence_no": "9", "collection_no": "1", "max_ma": 600, "min_ma": 590}  # no lng, lat
    assert life.oldest_occurrence([skipped, record("2", 500, 490)])["collection_no"] == "2"
    assert life.oldest_occurrence([skipped]) is None
    assert life.oldest_occurrence([]) is None


def test_a_value_that_is_not_a_number_stops_the_refresh():
    with pytest.raises(FetchError, match="could not convert"):
        life.oldest_occurrence([record("2", "old", 490)])


# --- The licence tripwire ----------------------------------------------------------------------------

def test_an_answer_with_another_licence_is_refused():
    life.check_licence("x", CC0)
    with pytest.raises(FetchError, match="expected 'Creative Commons CC0'"):
        life.check_licence("x", {**CC0, "data_license": "Creative Commons BY 4.0"})
    with pytest.raises(FetchError, match="License URL"):
        life.check_licence("x", {**CC0, "license_url": "https://example.org/terms"})
    with pytest.raises(FetchError):
        life.check_licence("x", {})


def test_a_taxon_list_with_another_licence_is_refused(tmp_path, monkeypatch):
    def download(url, dest, **_):
        Path(dest).write_text(taxa_csv("phylum", [("1", "A", "", "500", "490")], licence="Creative Commons BY"), encoding="utf-8")

    monkeypatch.setattr(life, "download", download)
    with pytest.raises(FetchError, match="Data License is 'Creative Commons BY'"):
        life.fetch_taxa(tmp_path)


def test_an_occurrence_answer_with_another_licence_stores_nothing(tmp_path, monkeypatch):
    taxa = [["1", "A", "phylum", "", "500", "490", "Cambrian", "Eukaryota"]]
    client = FakeClient(lambda url, params: {**CC0, "data_license": "all rights reserved", "records": [record("2", 500, 490)]})
    with pytest.raises(FetchError, match=r"base_id=txn:1 \(A\)"):
        life.fetch_oldest(taxa, client)


# --- The requests ------------------------------------------------------------------------------------

def test_a_taxon_without_an_age_costs_no_request_and_one_without_an_occurrence_has_no_row():
    taxa = [["1", "Aged", "phylum", "", "500", "490", "Cambrian", ""], ["2", "Undated", "phylum", "", "", "", "", ""],
            ["3", "Empty", "class", "extant", "300", "290", "Pennsylvanian", "Aged"]]
    client = FakeClient(lambda url, params: {**CC0, "access_time": "t", "records": [] if params["base_id"] == "txn:3" else [record("7", 500, 490)]})
    rows, stamps = life.fetch_oldest(taxa, client)
    assert rows == [["1", "7", "10.5", "40.25", 500, 490]]
    assert [p["base_id"] for _, p, _ in client.asked] == ["txn:1", "txn:3"]
    assert all(p["order"] == "max_ma.desc,agespan.asc,coll_id.asc" and p["limit"] == 1 and p["show"] == "coords"
               for _, p, _ in client.asked)
    assert all(kind == life.KIND for _, _, kind in client.asked)
    assert stamps == ["t", "t"]


def test_the_client_has_pbdbs_pace_and_request_cap():
    c = life.client()
    assert c.interval == 1.0 and c.limits == {"pbdb": life.REQUEST_CAP} and c.counts["pbdb"] == 0


def test_the_taxa_come_phyla_first_then_classes_and_a_row_of_the_wrong_rank_is_refused(tmp_path, monkeypatch):
    answers = {"phylum": taxa_csv("phylum", [("1", "Porifera", "extant", "1000", "720")]),
               "class": taxa_csv("class", [("9", "Trilobita", "", "521", "514.5"), ("10", "Undated", "", "", "")])}

    def download(url, dest, **_):
        Path(dest).write_text(answers["phylum" if "rank=phylum" in url else "class"], encoding="utf-8")

    monkeypatch.setattr(life, "download", download)
    rows, times = life.fetch_taxa(tmp_path)
    assert [(r[0], r[1], r[2]) for r in rows] == [("1", "Porifera", "phylum"), ("9", "Trilobita", "class"), ("10", "Undated", "class")]
    assert rows[0] == ["1", "Porifera", "phylum", "extant", "1000", "720", "Cambrian", "Eukaryota"]
    assert times == {"phylum": "Mon 2026-12-21 18:21:50 GMT", "class": "Mon 2026-12-21 18:21:50 GMT"}
    answers["class"] = taxa_csv("phylum", [("9", "Trilobita", "", "521", "514.5")])
    with pytest.raises(FetchError, match="not of the rank class"):
        life.fetch_taxa(tmp_path)


def test_the_extinction_query_asks_for_instances_of_extinction_event_and_keeps_the_answer_byte_for_byte():
    answer = {"results": {"bindings": [{"item": {"value": "http://www.wikidata.org/entity/Q1"}}]}}
    client = FakeClient(lambda url, params: answer)
    body = life.fetch_extinctions(client, log=lambda *_: None)
    assert body == json.dumps(answer).encode("utf-8")
    url, params, kind = client.asked[0]
    assert url == "https://query.wikidata.org/sparql" and kind == "sparql" and params["format"] == "json"
    assert "wdt:P31 wd:Q55814" in params["query"]
    with pytest.raises(FetchError, match="no results.bindings"):
        life.fetch_extinctions(FakeClient(lambda url, params: {"head": {}}))


def test_fetch_writes_the_four_files_and_lists_each_under_its_source(tmp_path, monkeypatch):
    def download(url, dest, **_):
        rank = "phylum" if "rank=phylum" in url else "class"
        rows = {"phylum": [("1", "Porifera", "extant", "1000", "720")], "class": [("9", "Trilobita", "", "521", "514.5")]}[rank]
        Path(dest).write_text(taxa_csv(rank, rows), encoding="utf-8")

    monkeypatch.setattr(life, "download", download)
    pbdb = FakeClient(lambda url, params: {**CC0, "access_time": "now", "records": [record("7", 521, 514.5)]})
    wikidata = FakeClient(lambda url, params: {"results": {"bindings": []}})
    raw, work = tmp_path / "raw", tmp_path / "work"
    files = life.fetch(raw, work, wikidata, pbdb, log=lambda *_: None)
    assert sorted(files) == [PBDB_ID, "src:wikidata"]
    assert [f["path"] for f in files[PBDB_ID]] == ["pbdb/taxa.csv", "pbdb/oldest-occurrences.csv", "pbdb/taxa-datainfo.json"]
    assert [f["path"] for f in files["src:wikidata"]] == ["wikidata/extinctions.json"]
    assert (raw / "pbdb/taxa.csv").read_text(encoding="utf-8").splitlines()[:2] == [
        "orig_no,taxon_name,taxon_rank,is_extant,firstapp_max_ma,firstapp_min_ma,early_interval,parent_name",
        "1,Porifera,phylum,extant,1000,720,Cambrian,Eukaryota"]
    assert (raw / "pbdb/oldest-occurrences.csv").read_text(encoding="utf-8").splitlines() == [
        "orig_no,collection_no,lng,lat,max_ma,min_ma", "1,7,10.5,40.25,521,514.5", "9,7,10.5,40.25,521,514.5"]
    info = json.loads((raw / "pbdb/taxa-datainfo.json").read_text(encoding="utf-8"))
    assert info["dataLicense"] == "Creative Commons CC0" and info["taxa"] == 2 and info["withOccurrence"] == 2
    assert info["requests"] == {"taxa": 2, "occurrences": 2}
    assert info["occurrenceRule"] == life.OCCURRENCE_RULE
    for entry in [*files[PBDB_ID], *files["src:wikidata"]]:
        p = raw / entry["path"]
        assert entry["bytes"] == p.stat().st_size and len(entry["sha256"]) == 64


# --- The lock entries --------------------------------------------------------------------------------

def entry(source_id: str, *paths: str) -> dict:
    return {"id": source_id, "files": [{"path": p, "sha256": "0" * 64, "bytes": 1} for p in paths]}


def test_attach_adds_files_to_the_named_entries_and_replaces_a_file_of_the_same_path():
    entries = [entry("src:other", "a"), entry(PBDB_ID, "pbdb/collections.csv", "pbdb/taxa.csv"), entry("src:wikidata", "w")]
    new = {PBDB_ID: [{"path": "pbdb/taxa.csv", "sha256": "1" * 64, "bytes": 2}], "src:wikidata": [{"path": "wikidata/extinctions.json", "sha256": "2" * 64, "bytes": 3}]}
    out = life.attach(entries, new)
    assert [f["path"] for f in out[1]["files"]] == ["pbdb/collections.csv", "pbdb/taxa.csv"]
    assert out[1]["files"][1]["sha256"] == "1" * 64
    assert [f["path"] for f in out[2]["files"]] == ["w", "wikidata/extinctions.json"]
    assert out[0] == entries[0]
    assert entries[1]["files"][1]["sha256"] == "0" * 64  # the input is not changed


def test_a_refresh_knows_whether_the_lock_lists_the_first_appearance_files():
    listed = [entry(PBDB_ID, *life.PBDB_FILES), entry("src:wikidata", *life.WIKIDATA_FILES)]
    assert refresh.life_in(listed)
    assert not refresh.life_in([entry(PBDB_ID, "pbdb/collections.csv"), entry("src:wikidata", "w")])
    assert not refresh.life_in([entry(PBDB_ID, *life.PBDB_FILES)])


def test_a_refresh_adds_the_files_through_fetch_life(tmp_path, monkeypatch):
    """`refresh.fetch_life` hands the entries to `life.attach` with what `life.fetch` wrote."""
    seen = {}

    def fake(raw, work, wikidata, **_):
        seen["work"] = work
        return {PBDB_ID: [{"path": "pbdb/taxa.csv", "sha256": "3" * 64, "bytes": 1}]}

    monkeypatch.setattr(life, "fetch", fake)
    out = FETCH_LIFE(tmp_path, tmp_path / "w", object(), [entry(PBDB_ID, "pbdb/collections.csv")])
    assert [f["path"] for f in out[0]["files"]] == ["pbdb/collections.csv", "pbdb/taxa.csv"]
    assert seen["work"] == tmp_path / "w" / "life-download"


def test_two_taxa_that_share_a_name_are_asked_for_by_number_never_by_name():
    """The rotifer class Bdelloidea (txn:374055) and a mite of the same name: `base_name=Bdelloidea` returned the mite's
    amber. The request must carry the number of the taxon and no name."""
    taxa = [["374055", "Bdelloidea", "class", "extant", "20.4", "13.8", "Burdigalian", "Rotifera"],
            ["999", "Bdelloidea", "class", "extinct", "200", "190", "Pliensbachian", "Acari"]]
    client = FakeClient(lambda url, params: {**CC0, "access_time": "t", "records": [record(params["base_id"].split(":")[1], 20, 10)]})
    rows, _ = life.fetch_oldest(taxa, client)
    assert [p["base_id"] for _, p, _ in client.asked] == ["txn:374055", "txn:999"]
    assert all("base_name" not in p and "taxon_name" not in p for _, p, _ in client.asked)
    assert [r[1] for r in rows] == ["374055", "999"]
    assert life.occurrence_params("754")["base_id"] == "txn:754"


def test_the_service_picks_the_occurrence_and_the_request_waits_for_a_slow_answer():
    seen = {}

    class Slow(FakeClient):
        def get_json(self, url, params, *, kind="api", **options):
            seen.update(options)
            return super().get_json(url, params, kind=kind)

    life.fetch_oldest([["1", "Mollusca", "phylum", "extant", "538", "530", "Terreneuvian", ""]],
                      Slow(lambda url, params: {**CC0, "access_time": "t", "records": [record("2", 538, 530)]}))
    assert seen["timeout"] >= 120


def test_a_carried_entry_takes_the_date_of_the_new_files_when_that_is_later():
    entries = [entry(PBDB_ID, "pbdb/collections.csv"), entry("src:wikidata", "w")]
    for e in entries:
        e["retrieved"] = "2026-12-10"
    new = {PBDB_ID: [{"path": "pbdb/taxa.csv", "sha256": "1" * 64, "bytes": 2}]}
    out = life.attach(entries, new, "2026-12-22")
    assert [e["retrieved"] for e in out] == ["2026-12-22", "2026-12-10"]  # only the entry that gained files
    assert [e["retrieved"] for e in life.attach(entries, new)] == ["2026-12-10", "2026-12-10"]
    assert out[0]["retrieved"] != entries[0]["retrieved"]
    assert life.attach([{**entries[0], "retrieved": "2026-12-30"}], new, "2026-12-22")[0]["retrieved"] == "2026-12-30"
