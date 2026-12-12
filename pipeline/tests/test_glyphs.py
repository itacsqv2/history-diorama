"""Glyph coverage of the map labels (issue #63, AC-35, design 3.10 "Fonts").

Every character of a label the map can draw must be in a shipped label file (`app/src/map/fonts.ts`),
or the label must be one the app leaves off the map: an event title (`coveredByLabelFont`).
"""

import json
import shutil
from pathlib import Path

import pytest

from pipeline import glyphs
from pipeline.glyphs import Label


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
