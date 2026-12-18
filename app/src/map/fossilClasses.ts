/**
 * The count classes of the fossil layer (#203), apart from the map code so the legend, which is in the initial JS, can
 * name them without importing MapLibre's layer code.
 */

import type { Translate } from '../i18n/catalogue';
import type { Lang } from '../state/lang';

export interface FossilClass {
  /** The least count in the class. */
  min: number;
  /** The greatest count, or null for the last, open class. */
  max: number | null;
  color: string;
}

/**
 * Five classes by order of magnitude of the count in a cell, one purple from lighter to darker. The values come from a
 * measurement (#203): composited over the paleogeography land `#ddd6c1` and the sea `#c7d3d4` at the layer's 0.8
 * opacity, each class has a contrast of 3.2:1 or more against both (WCAG 1.4.11), adjacent classes differ by
 * CIEDE2000 4.7 or more, and by 4.1 or more under protanopia, deuteranopia and tritanopia (Machado 2009). The
 * legend names the ranges, so colour is never the only channel. The darkest class stays lighter than the event dots.
 */
export const FOSSIL_CLASSES: readonly FossilClass[] = [
  { min: 1, max: 1, color: '#704d79' },
  { min: 2, max: 9, color: '#6a3e77' },
  { min: 10, max: 99, color: '#632d74' },
  { min: 100, max: 999, color: '#5c1a72' },
  { min: 1000, max: null, color: '#55006f' },
];
export const FOSSIL_FILL_OPACITY = 0.8;

/** The class of a count: 0 for 1, 1 for 2 to 9, 2 for 10 to 99, 3 for 100 to 999, 4 from 1000. */
export function classOf(n: number): number {
  let i = 0;
  for (let k = 1; k < FOSSIL_CLASSES.length; k++) if (n >= FOSSIL_CLASSES[k]!.min) i = k;
  return i;
}

/** The legend text of each class: its range, in the reader's number format. */
export function fossilClassLabels(lang: Lang, tr: Translate): string[] {
  const n = new Intl.NumberFormat(lang);
  return FOSSIL_CLASSES.map((c) => {
    if (c.max === null) return tr('legend.life.open', { from: n.format(c.min) });
    if (c.max === c.min) return tr('legend.life.one', { n: n.format(c.min) });
    return tr('legend.life.range', { from: n.format(c.min), to: n.format(c.max) });
  });
}
