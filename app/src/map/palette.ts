/**
 * Polity fill colours (design 2 "Opening", 3.6 "Colours", INV-6).
 *
 * The pipeline gives every polity one of 12 slots in the tile property `c` (`pipeline/polities/colour.py`),
 * so that neighbours never share a slot. This file maps a slot to a muted print tone.
 *
 * The greedy colouring fills low slots first: on the fixtures slots 0 to 3 hold about 80% of rows and
 * slot 0 alone about 30%. So slots 0 to 3 are four separate hue families (warm tan, slate blue, sage,
 * rose), and tones close to them (taupe, clay) sit in rarely used slots. The tones come from the spike
 * (`spike/app/src/map/MapView.tsx`) plus cornflower and mauve for slots 10 and 11 of the 12-slot palette.
 */
export const POLITY_PALETTE: readonly string[] = [
  '#c9a27e', // 0 tan
  '#8fa7b8', // 1 slate blue
  '#9fb28f', // 2 sage
  '#b9919a', // 3 rose
  '#c8b47a', // 4 ochre
  '#a99bbd', // 5 lavender
  '#90b0a6', // 6 grey teal
  '#a6ad7d', // 7 olive
  '#8e9cc4', // 8 cornflower
  '#c39a85', // 9 clay
  '#b5a08a', // 10 taupe
  '#c7a6b8', // 11 mauve
];

/** Fill of a polity whose feature has no valid slot (before the colour build, or a bad value). */
export const NEUTRAL_FILL = '#c4bcae';

/** The tile property that holds the colour slot (design 3.6, "Era archives"). */
export const COLOUR_PROPERTY = 'c';
