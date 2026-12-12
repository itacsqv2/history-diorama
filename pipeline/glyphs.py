"""Glyph coverage of the map labels (issue #63, AC-35, design 3.10 "Fonts").

The map draws its labels from the Inter 600 files listed in `app/src/map/fonts.ts`, through the style's
`font-faces`. A character outside their ranges is not drawn from a shipped file. This module collects every
label the map can draw from a published `public/data` folder and lists the characters the files do not cover.

The labels the map can draw (lead's amendment of 2026-12-10 on #63):

- polity label points: `n` and `n_it`, upper-cased as the style draws them (`text-transform: uppercase`);
- event titles: the `pickLabel` result for `it` and `en`, with its fallback marker (" ZH");
- places: `n` and `n_it`, with the marker of `n_lang` (" ZH-YUE").

The app gives an event title with an uncovered character no map label (`coveredByLabelFont` in
`app/src/map/events.ts`); the panel still shows it with system fonts. So an uncovered event title is
excluded, and only uncovered polity and place names are failures.

The build runs `check_build` on its temporary output before the swap (`pipeline/build.py`, `check_output`), so a
build with an uncovered polity or place name fails and keeps the previous output. Covered means inside a declared
`unicode-range`: invisible format characters in those ranges, such as U+200E, pass.

Run `python -m pipeline.glyphs [public/data folder]` to print the report with the labels.
"""

import gzip
import json
import re
import sys
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path

import mapbox_vector_tile
from pmtiles.reader import MmapSource, all_tiles

from pipeline.events import labels
from pipeline.fetch.sources import ROOT
from pipeline.publish.guard import GuardError

FONTS_TS = ROOT / "app" / "src" / "map" / "fonts.ts"
DATA = ROOT / "app" / "public" / "data"
READERS = ("it", "en")
_RANGE = re.compile(r"'U\+([0-9A-Fa-f]{1,6})(?:-([0-9A-Fa-f]{1,6}))?'")


def label_ranges(source: str | None = None) -> list[tuple[int, int]]:
    """The inclusive code point ranges of the shipped label files, read from `app/src/map/fonts.ts`."""
    text = FONTS_TS.read_text(encoding="utf-8") if source is None else source
    ranges = [(int(a, 16), int(b or a, 16)) for a, b in _RANGE.findall(text)]
    if not ranges:
        raise ValueError("no unicode ranges found in app/src/map/fonts.ts")
    return ranges


def pick_label(names: dict[str, str] | None, reader: str) -> tuple[str, str] | None:
    """`(text, language)` as `pickLabel` in `packages/schema/src/labels.ts` picks it, or None."""
    if not names:
        return None
    order = list(dict.fromkeys([reader, "en", "mul", *labels.CHAIN]))
    lang = next((l for l in order if names.get(l)), None)
    if lang is None:
        lang = next((l for l in sorted(names) if names[l]), None)
    return None if lang is None else (names[lang], lang)


def marker(lang: str) -> str:
    """The fallback marker after a label in another language (`fallbackMarker`, `placeLabelText`)."""
    return f" {lang.upper()}"


@dataclass(frozen=True)
class Label:
    kind: str  # "polity", "event" or "place"
    id: str
    text: str


def polity_labels(data: Path) -> list[Label]:
    out = []
    for path in sorted((data / "polities").glob("*.labels.json")):
        for feature in json.loads(path.read_text(encoding="utf-8"))["features"]:
            p = feature["properties"]
            for key in ("n", "n_it"):
                if p.get(key):
                    text = p[key] + (marker("en") if key == "n" else "")
                    out.append(Label("polity", p["id"], text.upper()))
    return out


def event_labels(data: Path) -> list[Label]:
    out = []
    for path in sorted((data / "events").glob("*.json")):
        doc = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(doc, dict) or doc.get("kind") != "HistoricalEvent":
            continue
        for record in doc["records"]:
            for reader in READERS:
                picked = pick_label(record.get("title"), reader)
                if picked:
                    text, lang = picked
                    out.append(Label("event", record["id"], text + (marker(lang) if lang != reader else "")))
    return out


def place_labels(data: Path) -> list[Label]:
    path = data / "places.pmtiles"
    if not path.exists() or path.stat().st_size == 0:  # guard.check_places fails a missing or empty archive
        return []
    out = []
    with open(path, "rb") as fh:
        for _, tile in all_tiles(MmapSource(fh)):
            layers = mapbox_vector_tile.decode(gzip.decompress(tile) if tile[:2] == b"\x1f\x8b" else tile)
            for layer in layers.values():
                for f in layer["features"]:
                    p = f["properties"]
                    out.append(Label("place", p["id"], p["n"] + marker(p.get("n_lang") or "en")))
                    if p.get("n_it"):
                        out.append(Label("place", p["id"], p["n_it"]))
    return out


@dataclass
class Coverage:
    labels: int = 0
    code_points: set[int] = field(default_factory=set)
    # Uncovered code point -> the labels that use it.
    failures: dict[int, list[Label]] = field(default_factory=lambda: defaultdict(list))
    excluded: dict[int, list[Label]] = field(default_factory=lambda: defaultdict(list))


def coverage(items: list[Label], ranges: list[tuple[int, int]]) -> Coverage:
    """Every code point of `items`; the uncovered ones split into failures and excluded event titles."""
    result = Coverage(labels=len(items))
    for item in items:
        for ch in set(item.text):
            cp = ord(ch)
            result.code_points.add(cp)
            if any(a <= cp <= b for a, b in ranges):
                continue
            (result.excluded if item.kind == "event" else result.failures)[cp].append(item)
    return result


def check(data: Path, ranges: list[tuple[int, int]] | None = None) -> Coverage:
    items = polity_labels(data) + event_labels(data) + place_labels(data)
    return coverage(items, label_ranges() if ranges is None else ranges)


class GlyphError(GuardError):
    pass


def check_build(data: Path) -> int:
    """Fails when a polity or place name in `data` has a character no shipped label file covers (AC-35).
    The message gives counts and code points, never an ID (decision B6). Returns the number of labels read."""
    result = check(data)
    if result.failures:
        names = sum(len(set(v)) for v in result.failures.values())
        points = ", ".join(f"U+{cp:04X}" for cp in sorted(result.failures))
        raise GlyphError(f"{len(result.failures)} characters in polity or place names have no shipped label glyph "
                         f"({names} label uses): {points}; run python -m pipeline.glyphs on the output to list them")
    return result.labels


def describe(uncovered: dict[int, list[Label]], limit: int = 3) -> list[str]:
    lines = []
    for cp in sorted(uncovered):
        found = sorted(set(uncovered[cp]), key=lambda l: (l.kind, l.id, l.text))
        shown = "; ".join(f"{l.kind} {l.id} {l.text!r}" for l in found[:limit])
        more = f" and {len(found) - limit} more" if len(found) > limit else ""
        lines.append(f"U+{cp:04X} {chr(cp)!r} in {len(found)} labels: {shown}{more}")
    return lines


def main(argv: list[str]) -> int:
    data = Path(argv[0]) if argv else DATA
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")  # labels in any script, on any console code page
    result = check(data)
    print(f"{result.labels:,} map labels, {len(result.code_points):,} distinct code points")
    print(f"uncovered polity and place names (failures): {len(result.failures)} code points")
    for line in describe(result.failures):
        print("  " + line)
    print(f"uncovered event titles (no map label, panel only): {len(result.excluded)} code points")
    for line in describe(result.excluded):
        print("  " + line)
    return 1 if result.failures else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
