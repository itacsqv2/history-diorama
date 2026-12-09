/**
 * The "no polity recorded in the sources" pattern (design 2, INV-3): paper with sparse dots, so
 * unrecorded land never reads as plain, empty land. The legend draws the same swatch (`.legend-stipple`
 * in styles.css). The "not loaded" hatch of failed tiles (#12) must use a different pattern.
 */
export const STIPPLE_SIZE = 8;
export const STIPPLE_PAPER: readonly [number, number, number] = [0xe6, 0xdf, 0xcf];
export const STIPPLE_DOT: readonly [number, number, number] = [0xb3, 0xa9, 0x95];
/** Dot positions in the 8 × 8 tile. */
export const STIPPLE_DOTS: readonly (readonly [number, number])[] = [
  [1, 1],
  [5, 5],
];

/** RGBA pixels of the pattern tile. */
export function stipplePixels(): { width: number; height: number; data: Uint8Array } {
  const data = new Uint8Array(STIPPLE_SIZE * STIPPLE_SIZE * 4);
  for (let i = 0; i < STIPPLE_SIZE * STIPPLE_SIZE; i++) data.set([...STIPPLE_PAPER, 255], i * 4);
  for (const [x, y] of STIPPLE_DOTS) data.set([...STIPPLE_DOT, 255], (y * STIPPLE_SIZE + x) * 4);
  return { width: STIPPLE_SIZE, height: STIPPLE_SIZE, data };
}
