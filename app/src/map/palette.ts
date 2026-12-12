/**
 * Polity fill colours (design 2 "Opening", 3.6 "Colours", INV-6).
 *
 * The pipeline gives every polity one of 12 slots in the tile property `c` (`pipeline/polities/colour.py`),
 * so that neighbours never share a slot. This file maps a slot to a muted print tone.
 *
 * The greedy colouring fills low slots first: on the fixtures slots 0 to 3 hold about 80% of rows and
 * slot 0 alone about 30%. So slots 0 to 3 are four separate hue families (warm tan, plum, sage, rose),
 * and tones close to them (taupe, clay) sit in rarely used slots. The tones come from the spike
 * (`spike/app/src/map/MapView.tsx`) plus mauve for slot 11 of the 12-slot palette.
 *
 * No tone is blue (#116). Close in, one polity can fill the whole screen with no coast in view, and a
 * blue fill then reads as sea: the Duchy of Milan in slate blue did at zoom 9. `WATER_HUES` is the
 * band no tone may enter; slot 1 (was slate blue #8fa7b8) is plum and slot 8 (was cornflower
 * #8e9cc4) is brick. Each new tone is at least as far from every other tone (CIELAB ΔE) as the
 * closest pair of the old palette (tan and clay, 8.2).
 */
export const POLITY_PALETTE: readonly string[] = [
  '#c9a27e', // 0 tan
  '#a58aa0', // 1 plum
  '#9fb28f', // 2 sage
  '#b9919a', // 3 rose
  '#c8b47a', // 4 ochre
  '#a99bbd', // 5 lavender
  '#90b0a6', // 6 grey teal
  '#a6ad7d', // 7 olive
  '#b5806c', // 8 brick
  '#c39a85', // 9 clay
  '#b5a08a', // 10 taupe
  '#c7a6b8', // 11 mauve
];

/** HSL hues (degrees) that read as water next to the sea colour; no palette tone may fall inside. */
export const WATER_HUES = [180, 250] as const;

/** Fill of a polity whose feature has no valid slot (before the colour build, or a bad value). */
export const NEUTRAL_FILL = '#c4bcae';

/** The tile property that holds the colour slot (design 3.6, "Era archives"). */
export const COLOUR_PROPERTY = 'c';
