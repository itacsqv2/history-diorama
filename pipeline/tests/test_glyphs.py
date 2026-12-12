"""Glyph coverage of the map labels (issue #63, AC-35, design 3.10 "Fonts").

Every character of a label the map can draw must be in a shipped label file (`app/src/map/fonts.ts`),
or the label must be one the app leaves off the map: an event title (`coveredByLabelFont`).
"""

import json
import shutil
from pathlib import Path

import pytest

from pipeline import build, glyphs
from pipeline.fetch.sources import FIXTURES, read_fixtures_lock
from pipeline.glyphs import Label
from pipeline.polities import era


@pytest.fixture(scope="module")
def ranges() -> list[tuple[int, int]]:
    return glyphs.label_ranges()


def covered(text: str, ranges) -> bool:
    return not glyphs.coverage([Label("polity", "test:p1", text)], ranges).failures


def test_the_ranges_are_every_unicode_range_of_fonts_ts(ranges):
    # The parser reads each quoted 'U+…' of the file; a range written another way would be missed.
    assert len(ranges) == glyphs.FONTS_TS.read_text(encoding="utf-8").count("'U+")
    assert len(ranges) > 0


@pytest.mark.parametrize("text", ["Impero russo", "Đại Việt", "ĐẠI VIỆT", "Βυζάντιο", "Московское царство", "Ōshū"])
def test_latin_vietnamese_greek_and_cyrillic_names_are_covered(text, ranges):
    assert covered(text, ranges)


@pytest.mark.parametrize("text", ["大清", "الدولة العثمانية", "ქართლი", "Ἀθῆναι"])
def test_cjk_arabic_georgian_and_polytonic_greek_are_not_covered(text, ranges):
    assert not covered(text, ranges)


@pytest.mark.parametrize("names, reader, picked", [
    ({"it": "it", "en": "en", "mul": "mul"}, "it", ("it", "it")),
    ({"it": "it", "en": "en"}, "en", ("en", "en")),
    ({"en": "en"}, "it", ("en", "en")),
    ({"mul": "Angola", "fr": "Angola (fr)"}, "it", ("Angola", "mul")),
    ({"zh": "zh", "ar": "ar", "ja": "ja"}, "it", ("zh", "zh")),
    ({"it": "Italiano", "fr": "Français"}, "en", ("Français", "fr")),
    ({"it": "Italiano"}, "en", ("Italiano", "it")),
    ({"sw": "Jina"}, "it", ("Jina", "sw")),
    ({"en": "", "fr": "Nom"}, "en", ("Nom", "fr")),
    ({}, "en", None),
], ids=["reader", "en-reader", "en-fallback", "mul", "chain-order", "chain-before-it", "it-only", "edition", "empty-skipped", "none"])
def test_pick_label_follows_the_app(names, reader, picked):
    # The cases of packages/schema/src/labels.test.ts.
    assert glyphs.pick_label(names, reader) == picked


def test_an_uncovered_polity_or_place_name_fails_and_names_the_character_and_label(ranges):
    result = glyphs.coverage([
        Label("polity", "geo:1", "大清 EN".upper()),
        Label("place", "wd:Q1", "Kraków"),
        Label("event", "wd:Q2", "الفتح ZH"),
    ], ranges)
    assert sorted(result.failures) == [0x5927, 0x6E05]
    assert sorted(result.excluded) == [ord(c) for c in sorted(set("الفتح"))]
    lines = glyphs.describe(result.failures)
    assert lines[0] == "U+5927 '大' in 1 labels: polity geo:1 '大清 EN'"


def test_ac35_every_map_label_character_of_the_fixture_build_has_a_glyph(fixture_build, ranges):
    out, _ = fixture_build
    items = glyphs.polity_labels(out) + glyphs.event_labels(out) + glyphs.place_labels(out)
    assert {i.kind for i in items} == {"polity", "event", "place"}
    result = glyphs.coverage(items, ranges)
    assert not result.failures, "\n".join(glyphs.describe(result.failures))
    # The fixture set is fully covered, so no event title loses its map label either.
    assert not result.excluded, "\n".join(glyphs.describe(result.excluded))


def test_an_injected_uncovered_character_fails_the_check_on_the_fixture_build(fixture_build, tmp_path, capsys):
    out, _ = fixture_build
    data = tmp_path / "data"
    shutil.copytree(out / "polities", data / "polities")
    shutil.copytree(out / "events", data / "events")
    shutil.copy(out / "places.pmtiles", data / "places.pmtiles")
    docs = {p: json.loads(p.read_text(encoding="utf-8")) for p in sorted((data / "polities").glob("*.labels.json"))}
    labels, doc = next((p, d) for p, d in docs.items() if d["features"])
    feature = doc["features"][0]["properties"]
    feature["n"] = feature["n"] + " 長安"
    labels.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")

    assert glyphs.main([str(data)]) == 1
    printed = capsys.readouterr().out
    assert f"U+9577 '長' in 1 labels: polity {feature['id']}" in printed
    assert "U+5B89" in printed
    assert glyphs.main([str(out)]) == 0


def test_a_build_with_an_uncovered_polity_name_fails_before_the_swap_and_keeps_the_previous_output(
        tmp_path, stub_tiles, monkeypatch):
    # AC-35 in the real build path: `check_output` runs the glyph check on the temporary output.
    out = tmp_path / "data"
    out.mkdir()
    (out / "sources.json").write_text("previous", encoding="utf-8")
    label_feature = era.label_feature

    def injected(*args, **kwargs):
        feature = label_feature(*args, **kwargs)
        feature["properties"]["n"] += " 長安"
        return feature

    monkeypatch.setattr(era, "label_feature", injected)
    with pytest.raises(glyphs.GlyphError, match=r"2 characters in polity or place names .*: U\+5B89, U\+9577;") as e:
        build.build(read_fixtures_lock(), FIXTURES, out, tmp_path / "stage")
    assert "geo:" not in str(e.value)  # counts and code points only, never an ID
    assert [p.name for p in out.iterdir()] == ["sources.json"]
    assert (out / "sources.json").read_text(encoding="utf-8") == "previous"
    assert not out.with_name(f".{out.name}.build").exists()


def test_check_build_passes_a_covered_output_and_ignores_an_empty_places_archive(tmp_path):
    (tmp_path / "polities").mkdir()
    (tmp_path / "polities" / "era_a.labels.json").write_text(json.dumps({"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": None, "properties": {"id": "geo:1", "n": "Đại Việt‎", "n_it": "Regno"}}]}),
        encoding="utf-8")
    (tmp_path / "places.pmtiles").write_bytes(b"")
    # U+200E (left-to-right mark) is inside the declared latin range, U+2000-206F, so it passes.
    assert glyphs.check_build(tmp_path) == 2
