import type { FontFacesSpecification } from 'maplibre-gl';
import cyrillic from '@fontsource/inter/files/inter-cyrillic-600-normal.woff2?url';
import greek from '@fontsource/inter/files/inter-greek-600-normal.woff2?url';
import latinExt from '@fontsource/inter/files/inter-latin-ext-600-normal.woff2?url';
import latin from '@fontsource/inter/files/inter-latin-600-normal.woff2?url';
import vietnamese from '@fontsource/inter/files/inter-vietnamese-600-normal.woff2?url';
import { LABEL_FONT } from './style';

/**
 * Map label glyphs come from the Inter 600 files the UI already ships (`@fontsource/inter`, OFL 1.1,
 * listed in the credits). MapLibre draws them through the style's `font-faces`, so the app ships no
 * glyph PBFs. A file is fetched only when a label needs a character in its range. The ranges are
 * fontsource's own (`@fontsource/inter/600.css`). Characters outside them (CJK, Arabic) are left
 * to MapLibre's local font fallback; the M2 labels task decides the full glyph set (design 3.10).
 */
export const LABEL_FONT_FACES: FontFacesSpecification = {
  [LABEL_FONT]: [
    {
      url: latin,
      'unicode-range': ['U+0000-00FF', 'U+0131', 'U+0152-0153', 'U+02BB-02BC', 'U+02C6', 'U+02DA', 'U+02DC', 'U+0304', 'U+0308', 'U+0329', 'U+2000-206F', 'U+20AC', 'U+2122', 'U+2191', 'U+2193', 'U+2212', 'U+2215', 'U+FEFF', 'U+FFFD'],
    },
    {
      url: latinExt,
      'unicode-range': ['U+0100-02BA', 'U+02BD-02C5', 'U+02C7-02CC', 'U+02CE-02D7', 'U+02DD-02FF', 'U+1D00-1DBF', 'U+1E00-1E9F', 'U+1EF2-1EFF', 'U+2020', 'U+20A0-20AB', 'U+20AD-20C0', 'U+2113', 'U+2C60-2C7F', 'U+A720-A7FF'],
    },
    {
      url: vietnamese,
      'unicode-range': ['U+0102-0103', 'U+0110-0111', 'U+0128-0129', 'U+0168-0169', 'U+01A0-01A1', 'U+01AF-01B0', 'U+0300-0301', 'U+0303-0304', 'U+0308-0309', 'U+0323', 'U+0329', 'U+1EA0-1EF9', 'U+20AB'],
    },
    { url: greek, 'unicode-range': ['U+0370-0377', 'U+037A-037F', 'U+0384-038A', 'U+038C', 'U+038E-03A1', 'U+03A3-03FF'] },
    { url: cyrillic, 'unicode-range': ['U+0301', 'U+0400-045F', 'U+0490-0491', 'U+04B0-04B1', 'U+2116'] },
  ],
};
