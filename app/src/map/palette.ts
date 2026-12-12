/**
 * Polity fill colours (design 2 "Opening", 3.6 "Colours", INV-6).
 *
 * The pipeline gives every polity one of 12 slots in the tile property `c` (`pipeline/polities/colour.py`),
 * so that neighbours never share a slot. This file maps a slot to a muted print tone.
 *
 * The greedy colouring fills low slots first: on the fixtures slots 0 to 3 hold about 80% of rows and
 * slot 0 alone about 30%. So slots 0 to 3 are four separate hue families (warm tan, lilac, sage, rose),
 * and tones close to them (taupe, clay) sit in rarely used slots. The tones come from the spike
 * (`spike/app/src/map/MapView.tsx`) plus mauve for slot 11, except the three #116 chose.
 *
 * No tone may read as sea (#116). Close in, one polity can fill the whole screen with no coast in view:
 * in slate blue the Duchy of Milan read as sea at zoom 9. So no tone has a hue in `WATER_HUES`, and every
 * tone is at least `MIN_SEA_DELTA_E` (CIEDE2000, ΔE00) from the sea colour. #116 replaced three tones,
 * chosen by measurement, not by eye:
 * - slot 1: slate blue #8fa7b8 (hue 205°) became lilac #caacde. It is ΔE00 ≥ 15 from tan, sage and rose
 *   with normal vision and with simulated deuteranopia and protanopia (Machado 2009), so the four most
 *   used slots stay distinct; their closest pair is now 15.7 (was 19.5).
 * - slot 6: grey teal #90b0a6 (13.9 from sea) became green #70947e.
 * - slot 8: cornflower #8e9cc4 (hue 224°) became khaki #948e72.
 * Each new tone is ΔE00 ≥ 20 from the rust selection ring (`items.ts`), and the event halo still shifts
 * it by ΔE00 ≥ 4.4. The closest pair of all 12 tones is unchanged: 5.57 with normal vision, and 1.42, 1.19
 * and 2.09 with simulated deuteranopia, protanopia and tritanopia.
 */
export const POLITY_PALETTE: readonly string[] = [
  '#c9a27e', // 0 tan
  '#caacde', // 1 lilac
  '#9fb28f', // 2 sage
  '#b9919a', // 3 rose
  '#c8b47a', // 4 ochre
  '#a99bbd', // 5 lavender
  '#70947e', // 6 green
  '#a6ad7d', // 7 olive
  '#948e72', // 8 khaki
  '#c39a85', // 9 clay
  '#b5a08a', // 10 taupe
  '#c7a6b8', // 11 mauve
];

/** HSL hues (degrees) that read as water next to the sea colour; no palette tone may fall inside. */
export const WATER_HUES = [180, 250] as const;
/** The least CIEDE2000 distance (ΔE00) from any palette tone to the sea colour. */
export const MIN_SEA_DELTA_E = 15;

/** Fill of a polity whose feature has no valid slot (before the colour build, or a bad value). */
export const NEUTRAL_FILL = '#c4bcae';

/** The tile property that holds the colour slot (design 3.6, "Era archives"). */
export const COLOUR_PROPERTY = 'c';
