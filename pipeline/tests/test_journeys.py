"""The guided journeys (issue #271): the build check, one test per way a path can break, and the real path.

The checks run on a small published folder written here (`folder`), so no test depends on the snapshot. The real path
`journeys/iberia-americas-asia-1494-1521.json` is checked against the folder the build wrote (the fixtures' when only the
fixtures are built, which lack its records, so that test needs the full data and says so when it has none).
"""

import json
from pathlib import Path

import pytest

from pipeline import canonical
from pipeline.publish import budget, journeys, shards
from pipeline.schema import shard_key

ROOT = Path(__file__).resolve().parents[2]
EVENT_A, EVENT_B, EVENT_OPEN = "wd:Q10#P571", "wd:Q11", "wd:Q12"
POLITY, SOURCE = "wd:Q20", "src:wikidata"


def event(event_id: str, start: float, end: float | None, precision: float) -> dict:
    interval = {"start": start} if end is None else {"start": start, "end": end}
    return {"id": event_id, "interval": interval, "precisionYears": precision}


@pytest.fixture
def folder(tmp_path) -> Path:
    """A finished-build folder: three events (a year one, a day one, one still running), a polity, a source and 256 shards."""
    records = [event(EVENT_A, 1496, 1497, 1), event(EVENT_B, 1494.4548, 1494.4575, 0.0027), event(EVENT_OPEN, 1900, None, 1)]
    canonical.write(tmp_path / "events" / "1450-1500.json", {"schemaVersion": 1, "kind": "HistoricalEvent", "records": records})
    canonical.write(tmp_path / "events" / "index.json", {"schemaVersion": 1, "kind": "EventChunkIndex", "records": []})
    canonical.write(tmp_path / "polities" / "era_1000_1500.labels.json",
                    {"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {"e": POLITY}, "geometry": None}]})
    canonical.write(tmp_path / "sources.json", {"schemaVersion": 1, "kind": "Source", "records": [{"id": SOURCE}]})
    details: dict[str, list] = {key: [] for key in shards.SHARD_KEYS}
    for event_id in (EVENT_A, EVENT_B, EVENT_OPEN, POLITY):
        details[shard_key(event_id)].append({"id": event_id, "kind": "event", "record": {}})
    for key, rows in details.items():
        canonical.write(tmp_path / shards.path_of(key), {"schemaVersion": 1, "kind": "DetailShard", "records": rows})
    return tmp_path


def step(t: float = 1496, select: str = EVENT_A, **extra) -> dict:
    return {"t": t, "span": 20, "view": {"center": [-9, 38], "zoom": 4}, "select": select, **extra}


def journey(*steps: dict, id: str = "fixture-path") -> dict:
    return {"schemaVersion": 1, "kind": "Journey", "id": id, "license": "CC-BY-4.0",
            "title": {"en": "A path", "it": "Un percorso"}, "steps": list(steps) or [step()]}


def write_journey(folder: Path, doc: dict, name: str | None = None) -> Path:
    path = folder / (name or f"{doc['id']}.json")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(doc), encoding="utf-8")
    return path


def problems(folder: Path, doc: dict, name: str | None = None) -> list[str]:
    return journeys.check_journey(doc, name or f"{doc['id']}.json", journeys.known_data(folder))


def test_a_path_on_published_records_passes(folder):
    doc = journey(step(1496, EVENT_A, polities=[POLITY], note={"en": "Founded.", "it": "Fondata."}, cites=[EVENT_A, SOURCE]),
                  step(1494.456, EVENT_B), step(1950, EVENT_OPEN))
    assert problems(folder, doc) == []


def test_an_unknown_event_fails_in_select_polities_and_cites(folder):
    doc = journey(step(select="wd:Q99", polities=["wd:Q98"], note={"en": "x", "it": "x"}, cites=["wd:Q97"]))
    found = problems(folder, doc)
    assert [p.split(" is not")[0] for p in found] == [
        "step 1: select wd:Q99", "step 1: polities entry wd:Q98", "step 1: cites entry wd:Q97"]


def test_a_polity_is_not_an_event(folder):
    assert "select wd:Q20 is not a published event" in problems(folder, journey(step(select=POLITY)))[0]


def test_a_date_outside_the_event_interval_fails_on_both_sides(folder):
    # A year event [1496, 1497) with precision 1 reaches 1495 to 1498; a day event reaches only 0.0027 beyond its day.
    assert problems(folder, journey(step(1495, EVENT_A), step(1498, EVENT_A))) == []
    assert "t 1494.9 is outside wd:Q10#P571" in problems(folder, journey(step(1494.9, EVENT_A)))[0]
    assert "t 1498.1 is outside wd:Q10#P571" in problems(folder, journey(step(1498.1, EVENT_A)))[0]
    assert "t 1494.0 is outside" in problems(folder, journey(step(1494.0, EVENT_B)))[0]
    assert "t 1494.5 is outside" in problems(folder, journey(step(1494.5, EVENT_B)))[0]  # the design's first draft, 0.04 past the day


def test_an_event_that_is_still_running_has_no_upper_bound(folder):
    assert problems(folder, journey(step(2400, EVENT_OPEN))) == []
    assert "t 1898.9 is outside" in problems(folder, journey(step(1898.9, EVENT_OPEN)))[0]


def test_a_note_over_140_characters_fails_in_either_language(folder):
    for language in ("en", "it"):
        note = {"en": "ok", "it": "ok", language: "è" * 141}
        found = problems(folder, journey(step(note=note, cites=[EVENT_A])))
        assert found and found[0].startswith("schema at /steps/0/note/")
    assert problems(folder, journey(step(note={"en": "è" * 140, "it": "x" * 140}, cites=[EVENT_A]))) == []


def test_a_note_with_no_cite_fails(folder):
    for extra in ({}, {"cites": []}):
        found = problems(folder, journey(step(note={"en": "x", "it": "x"}, **extra)))
        assert found == ["journey-cite at /steps/0: a step with a note cites no record"]
    assert problems(folder, journey(step())) == []  # no note, no cite: the record's own title and date are the caption


def test_more_than_12_steps_fail(folder):
    assert problems(folder, journey(*[step()] * 12)) == []
    found = problems(folder, journey(*[step()] * 13))
    assert len(found) == 1 and found[0].startswith("schema at /steps:")


def test_a_file_over_8_kb_fails(folder):
    note = {"en": "è" * 140, "it": "è" * 140}
    big = journey(*[step(note=note, cites=[f"wd:Q{i}" for i in range(1, 7)], polities=[POLITY]) for _ in range(12)])
    known = journeys.Known({EVENT_A: (1496, 1497, 1)}, {f"wd:Q{i}" for i in range(1, 7)} | {POLITY, EVENT_A})
    found = journeys.check_journey(big, "fixture-path.json", known)
    assert len(found) == 1 and found[0].endswith(f"over the {journeys.MAX_BYTES:,} B cap") and "B, over" in found[0]
    small = journey(*[step(note={"en": "è" * 20, "it": "è" * 20}, cites=[EVENT_A]) for _ in range(12)])
    assert journeys.check_journey(small, "fixture-path.json", known) == []


def test_the_file_name_is_the_id(folder):
    assert problems(folder, journey(), name="other.json") == ["the file is named other.json, but its id is fixture-path"]


def test_a_third_language_a_fourth_polity_or_an_unknown_key_fail_the_schema(folder):
    doc = journey(step(polities=[POLITY, "wd:Q1", "wd:Q2", "wd:Q3"]))
    assert problems(folder, doc)[0].startswith("schema at /steps/0/polities")
    doc = journey(step(mood="happy"))
    assert problems(folder, doc)[0].startswith("schema at /steps/0")
    doc = journey()
    doc["license"] = "CC0-1.0"
    assert problems(folder, doc)[0].startswith("schema at /license")


def test_publish_writes_the_files_and_a_sorted_index(folder, tmp_path_factory):
    source = tmp_path_factory.mktemp("journeys")
    write_journey(source, journey(step(1496, EVENT_A), step(1950, EVENT_OPEN), id="b-path"))
    write_journey(source, journey(step(1494.456, EVENT_B), id="a-path"))
    counts = journeys.publish(folder, source)
    assert counts["journeys"] == 2 and counts["steps"] == 3
    index = json.loads((folder / journeys.INDEX_PATH).read_text(encoding="utf-8"))
    assert [(j["id"], j["steps"], j["firstYear"], j["lastYear"]) for j in index["journeys"]] == [("a-path", 1, 1494.456, 1494.456), ("b-path", 2, 1496, 1950)]
    assert (folder / "journeys" / "a-path.json").read_bytes() == (canonical.dumps(journey(step(1494.456, EVENT_B), id="a-path")) + "\n").encode("utf-8")


def test_publish_stops_with_every_problem_and_writes_nothing(folder, tmp_path_factory):
    source = tmp_path_factory.mktemp("journeys")
    write_journey(source, journey(step(select="wd:Q99"), id="a-path"))
    write_journey(source, journey(step(1400, EVENT_A), id="b-path"))
    with pytest.raises(journeys.JourneyError, match=r"2 journey problems: a-path.json: step 1: select wd:Q99.*b-path.json: step 1: t 1400"):
        journeys.publish(folder, source)
    assert not (folder / "journeys").exists()


def test_publish_stops_on_a_file_that_is_not_json_or_a_duplicate_id(folder, tmp_path_factory):
    source = tmp_path_factory.mktemp("journeys")
    (source / "broken.json").write_text("{", encoding="utf-8")
    with pytest.raises(journeys.JourneyError, match="broken.json is not UTF-8 JSON"):
        journeys.publish(folder, source)
    twin = tmp_path_factory.mktemp("journeys")
    write_journey(twin, journey(), name="fixture-path.json")
    write_journey(twin, journey(), name="x.json")
    with pytest.raises(journeys.JourneyError, match="the file is named x.json"):
        journeys.publish(folder, twin)


def test_an_empty_folder_writes_an_empty_index(folder, tmp_path_factory):
    counts = journeys.publish(folder, tmp_path_factory.mktemp("none"))
    assert counts == {"journeys": 0, "steps": 0, "bytes": len((folder / journeys.INDEX_PATH).read_bytes())}
    assert json.loads((folder / journeys.INDEX_PATH).read_text(encoding="utf-8"))["journeys"] == []


def test_the_journeys_folder_has_a_size_cap(folder):
    (folder / "journeys").mkdir()
    (folder / "journeys" / "big.json").write_bytes(b"x" * budget.JOURNEYS_CAP)
    budget.check(folder, events_cap=budget.EVENTS_CAP, total_cap=budget.TOTAL_CAP * 2)  # exactly at the cap passes
    (folder / "journeys" / "big.json").write_bytes(b"x" * (budget.JOURNEYS_CAP + 1))
    with pytest.raises(budget.BudgetError, match="journeys/ is 100,001 B, over its 100,000 B cap"):
        budget.check(folder, events_cap=budget.EVENTS_CAP, total_cap=budget.TOTAL_CAP * 2)


def test_the_repository_journeys_are_valid_files_on_their_own(folder):
    """Without the full data: every committed path is a valid `Journey`, named after its id, within 12 steps and 8 KB."""
    from pipeline.schema import validate_file
    files = journeys.read_folder(journeys.SOURCE_DIR)
    assert files, "journeys/ holds no path"
    for name, doc in files:
        assert validate_file("Journey", doc) == [] and name == f"{doc['id']}.json"
        assert len((canonical.dumps(doc) + "\n").encode("utf-8")) <= journeys.MAX_BYTES


def test_the_first_path_names_the_records_the_design_lists():
    doc = json.loads((journeys.SOURCE_DIR / "iberia-americas-asia-1494-1521.json").read_text(encoding="utf-8"))
    assert [s["select"] for s in doc["steps"]] == [
        "wd:Q180897", "wd:Q34820#P571", "wd:Q889394", "wd:Q323904", "wd:Q117040#P571", "wd:Q1563#P571", "wd:Q173270#P571",
        "wd:Q3306#P571", "wd:Q1489"]
    assert doc["license"] == "CC-BY-4.0" and doc["title"]["en"] == "Iberia reaches the Americas and Asia, 1494-1521"


def test_the_first_path_passes_the_build_check_on_the_full_data():
    """The check on the real path needs the full 12-19 data (`npm run data`); the fixtures lack its records."""
    data = ROOT / "app" / "public" / "data"
    known = journeys.known_data(data) if (data / "details" / "00.json").is_file() else None
    if known is None or "wd:Q180897" not in known.events:
        pytest.skip("app/public/data holds the fixtures, not the full data; run `python -m pipeline.publish.journeys <full data folder>`")
    for name, doc in journeys.read_folder(journeys.SOURCE_DIR):
        assert journeys.check_journey(doc, name, known) == []
