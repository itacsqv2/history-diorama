/** Approximate width of one 9 px uppercase letter in an era band, with its letter spacing. */
export const ERA_CHAR_PX = 6;
const PAD = 5;

/**
 * Whether an era band shows its name. A band too narrow for it shows none, and so does a band where
 * the window bracket or the needle would cross the name (on phones the bracket often sits on
 * "STORIA"). The name stays the band's accessible label either way.
 */
export function eraNameShown(
  band: { left: number; right: number },
  nameLength: number,
  marks: { bracketL: number; bracketR: number; needle: number },
): boolean {
  const textL = band.left + PAD;
  const textR = textL + nameLength * ERA_CHAR_PX;
  if (band.right - band.left < nameLength * ERA_CHAR_PX + 2 * PAD) return false;
  const crosses = (x: number) => x >= textL - 2 && x <= textR + 2;
  // The bracket's edges and the needle are the lines drawn over the band.
  return !crosses(marks.bracketL) && !crosses(marks.bracketR) && !crosses(marks.needle);
}
