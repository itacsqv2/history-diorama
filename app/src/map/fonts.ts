import type { FontFacesSpecification } from 'maplibre-gl';
import cyrillicItalic from '@fontsource/inter/files/inter-cyrillic-600-italic.woff2?url';
import cyrillic from '@fontsource/inter/files/inter-cyrillic-600-normal.woff2?url';
import greekItalic from '@fontsource/inter/files/inter-greek-600-italic.woff2?url';
import greek from '@fontsource/inter/files/inter-greek-600-normal.woff2?url';
import latinExtItalic from '@fontsource/inter/files/inter-latin-ext-600-italic.woff2?url';
import latinExt from '@fontsource/inter/files/inter-latin-ext-600-normal.woff2?url';
import latinItalic from '@fontsource/inter/files/inter-latin-600-italic.woff2?url';
import latin from '@fontsource/inter/files/inter-latin-600-normal.woff2?url';
import vietnameseItalic from '@fontsource/inter/files/inter-vietnamese-600-italic.woff2?url';
import vietnamese from '@fontsource/inter/files/inter-vietnamese-600-normal.woff2?url';
import { EVENT_LABEL_FONT, LABEL_FONT } from './style';

/**
 * Map label glyphs come from the Inter 600 files the UI already ships (`@fontsource/inter`, OFL 1.1,
 * listed in the credits as `inter-*.woff2`). MapLibre draws them through the style's `font-faces`, so
 * the app ships no glyph PBFs. A file is fetched only when a label needs a character in its range. The
 * ranges are fontsource's own (`@fontsource/inter/600.css`; `600-italic.css` lists the same ranges).
 * Polity names use the upright files, event titles the italic ones (design 2, "dots with italic
 * labels"). Polity names with characters outside the ranges (CJK, Arabic) fall back to MapLibre's local
 * font; an event title with such a character gets no map label (design 3.10, "Fonts").
 */
const SUBSETS: readonly { upright: string; italic: string; ranges: readonly string[] }[] = [
  {
    upright: latin,
    italic: latinItalic,
    ranges: ['U+0000-00FF', 'U+0131', 'U+0152-0153', 'U+02BB-02BC', 'U+02C6', 'U+02DA', 'U+02DC', 'U+0304', 'U+0308', 'U+0329', 'U+2000-206F', 'U+20AC', 'U+2122', 'U+2191', 'U+2193', 'U+2212', 'U+2215', 'U+FEFF', 'U+FFFD'],
  },
  {
    upright: latinExt,
    italic: latinExtItalic,
    ranges: ['U+0100-02BA', 'U+02BD-02C5', 'U+02C7-02CC', 'U+02CE-02D7', 'U+02DD-02FF', 'U+1D00-1DBF', 'U+1E00-1E9F', 'U+1EF2-1EFF', 'U+2020', 'U+20A0-20AB', 'U+20AD-20C0', 'U+2113', 'U+2C60-2C7F', 'U+A720-A7FF'],
  },
  {
    upright: vietnamese,
    italic: vietnameseItalic,
    ranges: ['U+0102-0103', 'U+0110-0111', 'U+0128-0129', 'U+0168-0169', 'U+01A0-01A1', 'U+01AF-01B0', 'U+0300-0301', 'U+0303-0304', 'U+0308-0309', 'U+0323', 'U+0329', 'U+1EA0-1EF9', 'U+20AB'],
  },
  { upright: greek, italic: greekItalic, ranges: ['U+0370-0377', 'U+037A-037F', 'U+0384-038A', 'U+038C', 'U+038E-03A1', 'U+03A3-03FF'] },
  { upright: cyrillic, italic: cyrillicItalic, ranges: ['U+0301', 'U+0400-045F', 'U+0490-0491', 'U+04B0-04B1', 'U+2116'] },
];

export const LABEL_FONT_FACES: FontFacesSpecification = {
  [LABEL_FONT]: SUBSETS.map((s) => ({ url: s.upright, 'unicode-range': [...s.ranges] })),
  [EVENT_LABEL_FONT]: SUBSETS.map((s) => ({ url: s.italic, 'unicode-range': [...s.ranges] })),
};

/** The code points the shipped label files cover, as inclusive `[start, end]` pairs. */
export const LABEL_CODE_POINTS: readonly (readonly [number, number])[] = SUBSETS.flatMap((s) =>
  s.ranges.map((r): [number, number] => {
    const [a, b = a] = r.slice(2).split('-');
    return [parseInt(a, 16), parseInt(b, 16)];
  }),
);

/** True when a shipped label file covers every character of `text`, so MapLibre draws all of it in Inter. */
export function coveredByLabelFont(text: string): boolean {
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (!LABEL_CODE_POINTS.some(([a, b]) => cp >= a && cp <= b)) return false;
  }
  return true;
}
