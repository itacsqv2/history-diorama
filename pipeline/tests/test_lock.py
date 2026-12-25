"""`data/sources.lock.json` (design 3.5; issue #4): fields, and every entry a valid `Source` record."""

import copy
import json
import re

import pytest

from pipeline.fetch import noaa
from pipeline.fetch.sources import (
    LOCK, NOAA_ID, PALEO_IDS, SOURCES, STAGE_IDS, LockError, noaa_citation, read_lock, snapshot_names, source_record, write_json,
)
from pipeline.schema import validate_document

LICENCES = {"src:cliopatria": "CC-BY-4.0", "src:naturalearth": "LicenseRef-PublicDomain", "src:wikidata": "CC0-1.0",
            NOAA_ID: "LicenseRef-PublicDomain", "src:gplates-muller2019": "CC-BY-4.0",
            "src:gplates-merdith2021": "CC-BY-4.0", "src:macrostrat-intervals": "CC-BY-4.0", "src:pbdb": "CC0-1.0",
            "src:commons": "LicenseRef-WikimediaCommons-PerFile"}


@pytest.fixture
def lock():
    return read_lock(LOCK)


def test_the_snapshot_fields_name_a_release_asset_of_this_repository(lock):
    snap = lock["snapshot"]
    # A date, or a date and the short suffix of a second snapshot of the same day (refresh --suffix, #313).
    date = re.fullmatch(r"diorama-raw-(\d{4}-\d{2}-\d{2}[a-z0-9]{0,4})", snap["id"]).group(1)
    assert {k: snap[k] for k in ("id", "tag", "asset", "url")} == snapshot_names(date)
    assert snap["url"].startswith("https://github.com/itacsqv2/history-diorama/releases/download/")
    assert re.fullmatch(r"[0-9a-f]{64}", snap["sha256"]) and snap["bytes"] > 0
    assert [f["path"] for f in snap["files"]] == ["LICENSES/ATTRIBUTION.md"]


def test_only_the_nine_licensed_sources_are_locked(lock):
    # Issues #4, #52, #200, #202 and #130: Cliopatria, Natural Earth, Wikidata, NOAA NCEI, the two plate models, Macrostrat's
    # stage table, the Paleobiology Database and the Commons photos; nothing from Aligned Cliopatria or GVP.
    # The OpenStreetMap extract of Milan (#61, ODbL accepted on 2026-12-25) is optional until a snapshot holds it.
    locked = {e["id"]: e["license"] for e in lock["sources"]}
    assert locked.pop("src:osm-protomaps", "ODbL-1.0") == "ODbL-1.0"
    assert locked == LICENCES
    text = json.dumps(lock).lower()
    assert "aligned" not in text and "volcano.si.edu" not in text


def test_every_entry_is_a_valid_source_record(lock):
    records = [source_record(e) for e in lock["sources"]]
    assert validate_document({"schemaVersion": 1, "kind": "Source", "records": records}) == []
    # The snapshot's date, without the suffix of a second snapshot of the same day (#313): `retrieved` is always a date.
    date = re.fullmatch(r"diorama-raw-(\d{4}-\d{2}-\d{2})[a-z0-9]{0,4}", lock["snapshot"]["id"]).group(1)
    for e in lock["sources"]:
        # Issue #52, decision 6: entries carried from an earlier snapshot keep their own retrieval date, the plate models
        # (#200), the stage table and the fossil list (#202) included. The photo pool (#130) is fetched again for every
        # snapshot, so it carries the snapshot's date.
        assert e["retrieved"] == date if e["id"] == "src:commons" else e["retrieved"] <= date
        assert e["attribution"] == SOURCES[e["id"]]["attribution"]


def test_the_noaa_entry_pins_every_page_with_licence_and_citation(lock):
    """Issue #52: one file per HazEL page, each with its URL, sha256 and size; NCEI's citation dated with the snapshot."""
    e = next(e for e in lock["sources"] if e["id"] == NOAA_ID)
    assert e["license"] == "LicenseRef-PublicDomain"
    assert e["citation"] == noaa_citation(e["retrieved"])
    assert e["version"] == f"HazEL API v1, retrieved {e['retrieved']}"
    year = int(e["retrieved"][:4])
    assert [f["path"] for f in e["files"]] == [noaa.page_file(n) for n in range(1, len(e["files"]) + 1)]
    assert [f["url"] for f in e["files"]] == [noaa.page_url(year, n) for n in range(1, len(e["files"]) + 1)]
    assert 1 <= len(e["files"]) <= noaa.REQUEST_CAP


def test_every_file_has_a_path_checksum_and_size(lock):
    for e in lock["sources"]:
        for f in e["files"]:
            assert re.fullmatch(r"[a-z]+(/[a-z0-9-]+)*/[A-Za-z0-9_.-]+", f["path"])
            assert re.fullmatch(r"[0-9a-f]{64}", f["sha256"]) and f["bytes"] > 0
            assert "url" not in f or f["url"].startswith("https://")
    by_id = {e["id"]: [f["path"] for f in e["files"]] for e in lock["sources"]}
    assert by_id["src:cliopatria"] == ["cliopatria/cliopatria.geojson.zip"]
    assert len(by_id["src:naturalearth"]) == 4  # three drawn layers and the admin-0 lookup layer (issue #49)


def test_the_cliopatria_attribution_cites_the_data_paper_by_doi(lock):
    entry = next(e for e in lock["sources"] if e["id"] == "src:cliopatria")
    assert "https://doi.org/10.1038/s41597-025-04516-9" in entry["attribution"]
    assert "Creative Commons Attribution 4.0" in entry["attribution"]


@pytest.mark.parametrize("change,message", [
    (lambda lock: lock["snapshot"].pop("sha256"), "snapshot.sha256 is missing"),
    (lambda lock: lock["sources"][0].update(url="http://example.org/"), "invalid Source records"),
    (lambda lock: lock["sources"][0].update(license=" "), "invalid Source records"),
    (lambda lock: lock["sources"].pop(0), "sources are"),
    (lambda lock: lock["sources"][0].update(files=[]), "lists no files"),
    (lambda lock: lock["sources"][0]["files"][0].pop("sha256"), "without path, sha256 and bytes"),
    (lambda lock: lock.update(lockVersion=2), "lockVersion"),
])
def test_a_damaged_lock_is_rejected_with_its_cause(tmp_path, lock, change, message):
    bad = copy.deepcopy(lock)
    change(bad)
    write_json(tmp_path / "lock.json", bad)
    with pytest.raises(LockError, match=message):
        read_lock(tmp_path / "lock.json")


def test_a_missing_lock_names_the_refresh_command(tmp_path):
    with pytest.raises(LockError, match="npm run data:refresh"):
        read_lock(tmp_path / "absent.json")


def test_the_notice_rebuilt_from_the_lock_is_the_archived_one(lock):
    # The lock records the sha256 of LICENSES/ATTRIBUTION.md inside the archive. Code changes to the notice
    # must not change it. This snapshot holds first-revision timestamps, so the notice names Wikipedia.
    import hashlib
    from pipeline.fetch.sources import notice_text
    text = notice_text(lock["sources"], f"Sources in {lock['snapshot']['id']}").encode("utf-8")
    archived = next(f for f in lock["snapshot"]["files"] if f["path"] == "LICENSES/ATTRIBUTION.md")
    assert hashlib.sha256(text).hexdigest() == archived["sha256"] and len(text) == archived["bytes"]
    assert "first-revision timestamps of Wikipedia sitelinks" in text.decode("utf-8")


def test_the_notice_names_the_wikipedia_api_when_revisions_were_fetched(lock):
    from pipeline.fetch.sources import WIKIPEDIA_REVISIONS_ORIGIN, notice_text
    entries = copy.deepcopy(lock["sources"])
    next(e for e in entries if e["id"] == "src:wikidata")["origins"] = [WIKIPEDIA_REVISIONS_ORIGIN]
    text = notice_text(entries, "Sources")
    assert "- Also from: wikidata/first-revisions.json: first-revision timestamps of Wikipedia sitelinks, " \
           "from each Wikipedia's MediaWiki API" in text
    # `origins` stays out of the Source record.
    assert validate_document({"schemaVersion": 1, "kind": "Source", "records": [source_record(e) for e in entries]}) == []


def test_the_release_command_makes_a_prerelease_that_is_never_latest(lock, tmp_path):
    from pipeline.fetch.refresh import release_command
    names = snapshot_names("2026-12-09")
    cmd = release_command(names, tmp_path / names["asset"], tmp_path / "notes.md")
    assert cmd[:4] == ["gh", "release", "create", "data-2026-12-09"]
    assert ["--repo", "itacsqv2/history-diorama"] == cmd[cmd.index("--repo"):cmd.index("--repo") + 2]
    assert "--prerelease" in cmd and "--latest=false" in cmd and "--notes-file" in cmd


def test_the_notice_lists_every_source_with_licence_and_retrieval_date(lock):
    from pipeline.fetch.refresh import release_notes
    notes = release_notes(lock["sources"], lock["snapshot"])
    for line in ("Licence: CC BY 4.0 (CC-BY-4.0)", "Licence: Public domain (LicenseRef-PublicDomain)",
                 "Licence: CC0 1.0 (CC0-1.0)", f"sha256: {lock['snapshot']['sha256']}"):
        assert line in notes
    assert notes.count("Retrieved: ") == len(lock["sources"]) >= 9


CITATION = "Bennett et al. (2025), Scientific Data 12, 247, https://doi.org/10.1038/s41597-025-04516-9"


def test_the_release_notes_for_the_current_lock_cite_cliopatria(lock):
    # Issue #27: the line sits last in the Cliopatria section. The 2026-12-10 lock records the citation.
    from pipeline.fetch.refresh import release_notes
    assert SOURCES["src:cliopatria"]["citation"] == CITATION
    noaa_entry = next(e for e in lock["sources"] if e["id"] == NOAA_ID)
    sources = [e for e in lock["sources"] if e["id"] != "src:osm-protomaps"]  # #61: optional, no citation
    assert {e["id"]: e.get("citation") for e in sources} == {
        "src:cliopatria": CITATION, "src:naturalearth": None, "src:wikidata": None,
        NOAA_ID: noaa_citation(noaa_entry["retrieved"]),
        "src:gplates-muller2019": SOURCES["src:gplates-muller2019"]["citation"],
        "src:gplates-merdith2021": SOURCES["src:gplates-merdith2021"]["citation"],
        "src:macrostrat-intervals": None, "src:pbdb": None, "src:commons": None}
    notes = release_notes(sources, lock["snapshot"])
    assert notes.count("- Citation: ") == 4
    assert f"- Files: cliopatria/cliopatria.geojson.zip\n- Citation: {CITATION}\n\n## Wikimedia Commons photos" in notes
    # The intro counts the sections: the photo pool makes nine (#210).
    assert "raw files from nine sources, unchanged" in notes and notes.count("\n## ") - 2 == 9  # nine sources, Archive and Skipped queries


def test_a_new_snapshot_notice_carries_the_citation(lock):
    from pipeline.fetch.refresh import release_notes, source_entry
    from pipeline.fetch.sources import notice_text
    entries = [source_entry(e["id"], e["retrieved"], e["files"], e.get("version")) for e in lock["sources"]
               if e["id"] != NOAA_ID]
    entry = next(e for e in entries if e["id"] == "src:cliopatria")
    assert entry["citation"] == CITATION
    assert source_record(entry)["citation"] == CITATION  # issue #29: the Source record carries it
    assert f"- Citation: {CITATION}" in notice_text(entries, "Sources")
    assert release_notes(entries, lock["snapshot"]).count("- Citation: ") == 3  # Cliopatria and the two plate models
