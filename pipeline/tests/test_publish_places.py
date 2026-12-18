"""The places archive and the redirect map (issue #53, PR 3; decision B4; design 3.5; AC-21).

One named test per PR 3 item: the `n` order with `n_lang` and `n_it`, the zoom-11-only layer, the places
reserve, the redirect rules on non-empty input, and the B6 byte scan inside a decompressed place tile.
Determinism of the archive is in `test_determinism.py`. Synthetic places use `test:` IDs and "(fixture)"
names; real places come from the committed fixtures' event stage. Everything runs offline.
"""

import gzip
import json
from pathlib import Path

import mapbox_vector_tile
import pytest
from pmtiles.reader import MmapSource, Reader, all_tiles

from pipeline import build, canonical, publish
from pipeline.events import stage
from pipeline.fetch.sources import FIXTURES, read_fixtures_lock
from pipeline.publish import budget, guard, places, redirects
from pipeline.tests.test_publish_events import SANTA_MARIA, run_publish, write_pmtiles

CATANAUAN = "wd:Q103872"  # AC-32: no Italian or English label, only mul and Chinese


def place(n: int, names: dict, interval: dict | None = None) -> dict:
    """A synthetic, schema-valid place with a `test:` ID."""
    return {"id": f"test:pl{n}", "names": names, "point": {"type": "Point", "coordinates": [9.19, 45.46]},
            "placeType": "fixture-place", "eventIds": ["test:e1"], **({"interval": interval} if interval else {})}


def tiles(path: Path) -> dict:
    """`{(z, x, y): {layer: [feature properties]}}` of an archive."""
    out = {}
    with open(path, "rb") as fh:
        source = MmapSource(fh)
        for zxy, data in all_tiles(source):
            layers = mapbox_vector_tile.decode(gzip.decompress(data) if data[:2] == b"\x1f\x8b" else data)
            out[zxy] = {name: [f["properties"] for f in layer["features"]] for name, layer in layers.items()}
    return out


@pytest.fixture(scope="module")
def fixture_published(tmp_path_factory) -> tuple[Path, dict, set[str]]:
    """`(output folder, report, barred values)` of the publish step on the committed fixtures' event stage."""
    folder = tmp_path_factory.mktemp("stage") / "wikidata"
    _, barred = stage.run(FIXTURES, folder)
    out = tmp_path_factory.mktemp("published")
    return out, run_publish(folder, out), barred


def published_places(out: Path) -> dict[str, dict]:
    """`{place id: tile properties}` across every tile of `out/places.pmtiles`."""
    return {p["id"]: p for t in tiles(out / places.PATH).values() for p in t[places.LAYER]}


# --- n, n_lang, n_it --------------------------------------------------------------------------------


@pytest.mark.parametrize("names, n, n_lang, n_it", [
    ({"en": "Place (fixture)", "it": "Luogo (fixture)", "mul": "Mul (fixture)", "fr": "Lieu (fixture)"},
     "Place (fixture)", None, "Luogo (fixture)"),
    ({"mul": "Mul (fixture)"}, "Mul (fixture)", "mul", None),  # a mul-only place
    ({"it": "Luogo (fixture)", "mul": "Mul (fixture)", "es": "Lugar (fixture)"}, "Mul (fixture)", "mul", "Luogo (fixture)"),
    ({"it": "Luogo (fixture)", "es": "Lugar (fixture)"}, "Lugar (fixture)", "es", "Luogo (fixture)"),  # the chain label
    ({"zh-yue": "Edition (fixture)"}, "Edition (fixture)", "zh-yue", None),  # the earliest-edition label
    ({"it": "Luogo (fixture)"}, "Luogo (fixture)", "it", "Luogo (fixture)"),  # Italian is the only edition
], ids=["en", "mul-only", "mul-before-chain", "chain", "earliest-edition", "italian-only"])
def test_n_takes_en_then_mul_then_the_chain_label_then_the_earliest_edition(names, n, n_lang, n_it):
    props = places.properties(place(1, names))
    assert props["n"] == n
    assert props.get("n_lang") == n_lang  # set only when the pick is not en
    assert props.get("n_it") == n_it  # set only when an Italian label exists
    assert props["type"] == "fixture-place" and props["id"] == "test:pl1"


def test_a_place_with_no_label_fails_without_naming_it():
    with pytest.raises(places.PlacesError, match="1 places have no label") as e:
        places.features([place(1, {}), place(2, {"en": "Place (fixture)"})])
    assert "test:pl1" not in str(e.value)


def test_the_report_counts_places_whose_only_label_is_italian(tmp_path):
    rep = places.publish(tmp_path, [place(1, {"it": "Luogo (fixture)"}), place(2, {"en": "Place (fixture)"}),
                                    place(3, {"mul": "Mul (fixture)"})])
    assert (rep["places"], rep["italianOnly"], rep["notEnglish"], rep["byLanguage"]) == (3, 1, 2, {"it": 1, "mul": 1})
    line = publish.report.place_lines({"placeTiles": rep})[0]
    assert line.endswith("n not English: 2 (it 1, mul 1); with an Italian name: 1; only an Italian label: 1")


def test_f_and_t_come_from_the_interval_and_are_absent_without_it():
    assert {k: v for k, v in places.properties(place(1, {"en": "A (fixture)"}, {"start": 1401})).items()
            if k in "ft"} == {"f": 1401}
    assert places.properties(place(1, {"en": "A (fixture)"}, {"start": 1401, "end": 1500.5}))["t"] == 1500.5
    assert not {"f", "t"} & places.properties(place(1, {"en": "A (fixture)"})).keys()


def test_an_invalid_place_feature_fails_before_writing_with_counts_only(tmp_path):
    bad = {**place(1, {"en": "A (fixture)"}, {"start": 1500}), "placeType": "Not A Slug"}
    with pytest.raises(places.PlacesError, match=r"1 place features fail the tile schema, the first schema at '/type'"):
        places.publish(tmp_path, [bad])
    assert not (tmp_path / places.PATH).exists()


def test_the_published_tiles_carry_the_n_rules_on_real_places(fixture_published):
    """Real fixture places, decoded from the archive: Santa Maria delle Grazie is English with an Italian name
    and no end (`f` 1401, design 3.5); Catanauan (AC-32) has only mul and Chinese, so `n` is mul."""
    out, _, _ = fixture_published
    found = published_places(out)
    church = found[SANTA_MARIA]
    assert church["n"] == "Santa Maria delle Grazie" and "n_lang" not in church and church["n_it"]
    assert church["f"] == 1401 and "t" not in church
    catanauan = found[CATANAUAN]
    assert catanauan["n_lang"] == "mul" and "n_it" not in catanauan


# --- The archive: zoom 11 only, every published place -------------------------------------------------


def test_the_places_archive_is_one_point_layer_at_zoom_11_only(fixture_published):
    out, rep, _ = fixture_published
    with open(out / places.PATH, "rb") as fh:
        source = MmapSource(fh)
        header = Reader(source).header()
        assert (header["min_zoom"], header["max_zoom"]) == (11, 11)
        zooms = {z for (z, _, _), _ in all_tiles(source)}
    assert zooms == {11}
    assert {name for t in tiles(out / places.PATH).values() for name in t} == {"places"}
    count = rep["published"]["places"]
    assert count == rep["placeTiles"]["places"] > 0
    assert guard.check_places(out, count) == count == len(published_places(out))  # every published place


def test_check_places_fails_on_another_zoom_a_bad_layer_or_feature_a_missing_place_and_an_empty_or_no_archive(tmp_path):
    from pmtiles.tile import Compression
    good = {"id": "test:pl1", "n": "A (fixture)", "type": "fixture-place"}

    def archive(props: dict, zoom: int = 11, header_zoom: int | None = None, layer: str = "places",
                geometry: str = "POINT(10 10)", extra: tuple = ()) -> None:
        tile = mapbox_vector_tile.encode([{"name": layer, "features": [{"geometry": geometry, "properties": props}]},
                                          *extra])
        write_pmtiles(tmp_path / places.PATH, tile, {}, Compression.GZIP, zoom, header_zoom)

    archive(good)
    assert guard.check_places(tmp_path, 1) == 1
    with pytest.raises(guard.GuardError, match="holds 1 places, not the 2 published"):
        guard.check_places(tmp_path, 2)
    archive(good, zoom=10)
    with pytest.raises(guard.GuardError, match="spans zoom 10 to 10, not 11 only"):
        guard.check_places(tmp_path)
    archive(good, zoom=10, header_zoom=11)  # the header says 11 to 11, the tile is at zoom 10
    with pytest.raises(guard.GuardError, match="holds a tile at zoom 10, not only 11"):
        guard.check_places(tmp_path)
    archive(good, extra=({"name": "other", "features": [{"geometry": "POINT(1 1)", "properties": good}]},))
    with pytest.raises(guard.GuardError, match=r"a tile holds the layers \['other', 'places'\], not only places"):
        guard.check_places(tmp_path)
    archive(good, layer="other")
    with pytest.raises(guard.GuardError, match=r"a tile holds the layers \['other'\], not only places"):
        guard.check_places(tmp_path)
    archive(good, geometry="LINESTRING(0 0, 10 10)")
    with pytest.raises(guard.GuardError, match=r"1 features fail the tile checks, the first schema at '/geometry'"):
        guard.check_places(tmp_path)
    archive({**good, "n_lang": "English"})
    with pytest.raises(guard.GuardError, match=r"1 features fail the tile checks, the first schema at '/n_lang'"):
        guard.check_places(tmp_path)
    (tmp_path / places.PATH).write_bytes(b"")  # F2 of the #102 review: an empty archive never passes
    with pytest.raises(guard.GuardError, match="places.pmtiles is empty"):
        guard.check_places(tmp_path, 1)
    (tmp_path / places.PATH).unlink()
    with pytest.raises(guard.GuardError, match="places.pmtiles is missing"):
        guard.check_places(tmp_path)


def test_the_places_archive_counts_against_its_reserve(fixture_published, tmp_path):
    """The archive is written after the selection, so it has a reserve (budget.PLACES_RESERVE), and the caps
    fail when it outgrows it."""
    out, _, _ = fixture_published
    assert 0 < (out / places.PATH).stat().st_size <= budget.PLACES_RESERVE
    (tmp_path / places.PATH).write_bytes(b"x" * (budget.PLACES_RESERVE + 1))
    with pytest.raises(budget.BudgetError, match=r"places.pmtiles is 1,600,001 B, over its 1,600,000 B reserve"):
        budget.check(tmp_path)


def test_the_inventory_covers_the_places_archive_and_the_redirect_map():
    from pipeline.tests.test_credits import load_inventory, uncovered_data_files
    assert uncovered_data_files([places.PATH, redirects.PATH], load_inventory()) == []


# --- B6 inside a decompressed place tile ------------------------------------------------------------


def test_the_b6_byte_scan_catches_a_barred_id_inside_a_decompressed_place_tile(fixture_published, tmp_path):
    """A place QID shows only once its tile is decompressed. Barring it fails the scan, which names the file
    and the count, never the QID."""
    out, _, barred = fixture_published
    data = tmp_path / "data"
    data.mkdir()
    (data / places.PATH).write_bytes((out / places.PATH).read_bytes())
    assert guard.scan_barred(data, barred) == 1  # the real barred set passes
    qid = SANTA_MARIA.removeprefix("wd:")
    assert qid.encode() not in (data / places.PATH).read_bytes()  # gzip hides it in the raw bytes
    with pytest.raises(guard.GuardError, match=r"places.pmtiles holds 1 link values without a linked-humans row") as e:
        guard.scan_barred(data, barred | {qid})
    assert qid not in str(e.value)


# --- The redirect map -------------------------------------------------------------------------------


def write_reply(raw: Path, name: str, entities: dict) -> None:
    canonical.write(raw / redirects.SOURCE / name, {"entities": entities})


def test_without_the_redirect_source_the_map_is_empty(tmp_path):
    assert redirects.publish(tmp_path / "raw", tmp_path / "out", set(), [])["redirects"] == 0
    assert json.loads((tmp_path / "out" / redirects.PATH).read_text(encoding="utf-8")) == {
        "kind": "Redirect", "records": [], "schemaVersion": 1}


def test_the_redirect_map_reads_the_redirect_notes_of_the_stored_replies(tmp_path):
    """The reply shape of `wbgetentities` for a merged QID (`pipeline/fetch/wikidata.py`). The QIDs are
    placeholders in a temporary folder, not a claim that these items were merged."""
    raw = tmp_path / "raw"
    write_reply(raw, "b.json", {"Q30": {"id": "Q20", "redirects": {"from": "Q30", "to": "Q20"}}})
    write_reply(raw, "a.json", {"Q4": {"id": "Q2", "redirects": {"from": "Q4", "to": "Q2"}},
                                "Q5": {"id": "Q5"}, "Q6": {"id": "Q6", "missing": ""}})
    assert redirects.publish(raw, tmp_path / "out", {"wd:Q2", "wd:Q20"}, [])["redirects"] == 2
    doc = json.loads((tmp_path / "out" / redirects.PATH).read_text(encoding="utf-8"))
    assert doc["records"] == [{"from": "wd:Q4", "to": "wd:Q2"}, {"from": "wd:Q30", "to": "wd:Q20"}]
    write_reply(raw, "c.json", {"Q7": {"id": "Q7", "redirects": {"from": "Q7"}}})
    with pytest.raises(redirects.RedirectError, match="1 redirect notes lack a from or to QID"):
        redirects.read_replies(raw)


@pytest.mark.parametrize("pairs, problem", [
    ([("test:pl1", "test:pl1")], "redirect-self 1"),
    ([("test:pl1", "test:pl2"), ("test:pl2", "test:pl3")], "redirect-chain 1"),
    ([("test:pl1", "test:pl2"), ("test:pl1", "test:pl3")], "duplicate-id 1"),
    ([("test:pl1", "test:pl1"), ("test:pl2", "test:pl1"), ("test:pl3", "test:pl4")], "redirect-chain 1, redirect-self 1"),
], ids=["self", "target-is-a-source", "source-twice", "self-and-chain"])
def test_the_redirect_map_fails_on_a_self_redirect_a_chain_or_a_repeated_source(pairs, problem):
    with pytest.raises(redirects.RedirectError, match=f"breaks the redirect rules: {problem}$") as e:
        redirects.document([{"from": a, "to": b} for a, b in pairs])
    assert "test:" not in str(e.value)  # counts only, never an ID


def test_a_valid_redirect_map_keeps_each_pair_once_in_source_order():
    doc = redirects.document([{"from": "wd:Q30", "to": "wd:Q2"}, {"from": "wd:Q4", "to": "wd:Q2"},
                              {"from": "wd:Q30", "to": "wd:Q2"}])
    assert doc["records"] == [{"from": "wd:Q4", "to": "wd:Q2"}, {"from": "wd:Q30", "to": "wd:Q2"}]


def pairs(*ps):
    return [{"from": a, "to": b} for a, b in ps]


def test_a_chain_collapses_to_its_last_target():
    """#69 plan Q4: A -> B plus B -> C becomes A -> C, so no published target is also a source."""
    records, counts = redirects.resolve(pairs(("wd:Q1", "wd:Q2"), ("wd:Q2", "wd:Q3"), ("wd:Q4", "wd:Q3")), {"wd:Q3"})
    assert records == pairs(("wd:Q1", "wd:Q3"), ("wd:Q2", "wd:Q3"), ("wd:Q4", "wd:Q3"))
    assert counts == {"notes": 3, "collapsed": 1, "cycles": 0, "sourceIsRecord": 0, "targetNotRecord": 0,
                      "targetNotPublished": 0}
    assert redirects.document(records)["records"] == records  # the validators accept the result


def test_a_cycle_or_a_self_redirect_is_dropped_and_counted():
    records, counts = redirects.resolve(
        pairs(("wd:Q1", "wd:Q2"), ("wd:Q2", "wd:Q1"), ("wd:Q5", "wd:Q5"), ("wd:Q6", "wd:Q1"), ("wd:Q7", "wd:Q8")),
        {"wd:Q1", "wd:Q2", "wd:Q5", "wd:Q8"})
    # Q1, Q2 and Q5 loop; Q6 leads into the Q1-Q2 loop.
    assert records == pairs(("wd:Q7", "wd:Q8"))
    assert counts["cycles"] == 4 and counts["collapsed"] == 0


def test_only_pairs_into_a_record_of_this_build_are_kept():
    """#69 plan Q3: a target the stage lacks (a barred value among them, decision B6) is dropped, and so is a
    source that is itself a record. Counts only, never an ID."""
    records, counts = redirects.resolve(
        pairs(("wd:Q1", "wd:Q2"), ("wd:Q3", "wd:Q4"), ("wd:Q5", "wd:Q2")), {"wd:Q2", "wd:Q5"})
    assert records == pairs(("wd:Q1", "wd:Q2"))
    assert counts == {"notes": 3, "collapsed": 0, "cycles": 0, "sourceIsRecord": 1, "targetNotRecord": 1,
                      "targetNotPublished": 0}
    line = redirects.report_line({**counts, "noaa": 2, "redirects": len(records) + 2})
    assert line == ("redirects.json: 3 redirects from 3 notes; 0 chains collapsed; dropped 0 in cycles, "
                    "1 whose source is a record, 1 whose target is not staged and 0 whose target is not published; "
                    "2 from NOAA merges")


def test_a_merged_id_with_two_targets_fails_with_a_count():
    with pytest.raises(redirects.RedirectError, match=r"^redirects.json: 1 merged IDs have two targets$"):
        redirects.resolve(pairs(("wd:Q1", "wd:Q2"), ("wd:Q1", "wd:Q3")), {"wd:Q2", "wd:Q3"})


# The recorded reply (#69, Q7): real merged QIDs whose targets are a fixture polity and the AC-23 event.
# Then the three fixture NOAA rows `dedupe` merges (#52, #118): Istanbul, Shaanxi and Meio (AC-26).
FIXTURE_REDIRECTS = [{"from": "wd:Q19701754", "to": "wd:Q12560"},  # Ottoman Empire, a Cliopatria entity
                     {"from": "wd:Q25487388", "to": "wd:Q273348"},  # Italian Wars, AC-23
                     {"from": "noaa-eq:670", "to": "wd:Q1188930"},
                     {"from": "noaa-eq:732", "to": "wd:Q191293"},
                     {"from": "noaa-eq:7383", "to": "wd:Q4549898"}]


def test_the_build_publishes_the_recorded_redirects_and_prints_the_total_against_the_cap(tmp_path, stub_tiles, capsys):
    written = build.build(read_fixtures_lock(), FIXTURES, tmp_path / "data", tmp_path / "stage")
    assert Path(redirects.PATH) in written and Path(places.PATH) in written
    assert json.loads((tmp_path / "data" / redirects.PATH).read_text(encoding="utf-8"))["records"] == FIXTURE_REDIRECTS
    out = capsys.readouterr().out.splitlines()
    assert ("redirects.json: 5 redirects from 2 notes; 0 chains collapsed; dropped 0 in cycles, 0 whose source is a "
            "record, 0 whose target is not staged and 0 whose target is not published; 3 from NOAA merges") in out
    line = next(l for l in out if l.startswith("public/data: "))
    assert "against the 91,300,000 B cap; places.pmtiles 0 B of its 1,600,000 B reserve" in line
    assert f"redirects.json {(tmp_path / 'data' / redirects.PATH).stat().st_size} B with 5 redirects; " in line
    assert line.endswith(f"regions.json {(tmp_path / 'data' / 'regions.json').stat().st_size:,} B")
    # Both Wikidata targets are records of the build: the polity's entity and the event in the stage.
    staged = {r["id"].partition("#")[0] for r in publish.read_records(tmp_path / "stage" / "events.json")}
    assert "wd:Q273348" in staged and "wd:Q12560" in set(stage.cliopatria(FIXTURES)[1])


def test_the_publish_report_prints_the_places_archive(fixture_published):
    _, rep, _ = fixture_published
    line = next(l for l in publish.report.summary_lines(rep) if "places.pmtiles" in l)
    assert line.startswith(f"  places.pmtiles: {rep['published']['places']:,} places at zoom 11, ")
