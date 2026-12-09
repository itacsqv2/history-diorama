/**
 * Polity fill colours (design 2 "Opening", 3.6 "Colours", INV-6).
 *
 * The pipeline gives every polity one of 12 slots in the tile property `c` (`pipeline/polities/colour.py`),
 * so that neighbours never share a slot. This file maps a slot to a muted print tone. The first ten tones
 * are the spike's (`spike/app/src/map/MapView.tsx`); the last two were added for the 12-slot palette.
 */
export const POLITY_PALETTE: readonly string[] = [
  '#c9a27e', // 0 tan
  '#9fb28f', // 1 sage
  '#b9919a', // 2 rose
  '#8fa7b8', // 3 slate blue
  '#c8b47a', // 4 ochre
  '#a99bbd', // 5 lavender
  '#b5a08a', // 6 taupe
  '#90b0a6', // 7 grey teal
  '#c39a85', // 8 clay
  '#a6ad7d', // 9 olive
  '#8e9cc4', // 10 cornflower
  '#c7a6b8', // 11 mauve
];

/** Fill of a polity whose feature has no valid slot (before the colour build, or a bad value). */
export const NEUTRAL_FILL = '#c4bcae';

/** The tile property that holds the colour slot (design 3.6, "Era archives"). */
export const COLOUR_PROPERTY = 'c';
