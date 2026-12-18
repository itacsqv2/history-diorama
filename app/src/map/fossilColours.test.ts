import { describe, expect, it } from 'vitest';
import { FOSSIL_CLASSES, FOSSIL_FILL_OPACITY } from './fossilClasses';
import { PALEO_LAND } from './paleo';
import { SEA } from './style';

/**
 * The colour numbers in the design (3.67), computed here and not only in the PR: the five classes are read from their
 * colour alone, so each one must stand apart from its neighbour on land and on sea, for a reader with red-green or
 * blue-yellow colour vision, and against the ground. CIEDE2000 is the colour difference, Machado 2009 (severity 1)
 * the colour vision simulation.
 */

type Rgb = [number, number, number];
const hex = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const unlin = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const lum = (rgb: Rgb) => {
  const [r, g, b] = rgb.map(lin) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: Rgb, b: Rgb) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

function lab(rgb: Rgb): Rgb {
  const [r, g, b] = rgb.map(lin) as Rgb;
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

function deltaE00([l1, a1, b1]: Rgb, [l2, a2, b2]: Rgb): number {
  const rad = Math.PI / 180;
  const deg = 180 / Math.PI;
  const cb = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2;
  const g = 0.5 * (1 - Math.sqrt(cb ** 7 / (cb ** 7 + 25 ** 7)));
  const a1p = (1 + g) * a1;
  const a2p = (1 + g) * a2;
  const c1 = Math.hypot(a1p, b1);
  const c2 = Math.hypot(a2p, b2);
  const hue = (b: number, a: number) => {
    const x = Math.atan2(b, a) * deg;
    return x < 0 ? x + 360 : x;
  };
  const h1 = c1 === 0 ? 0 : hue(b1, a1p);
  const h2 = c2 === 0 ? 0 : hue(b2, a2p);
  let dh = 0;
  if (c1 * c2 !== 0) {
    dh = h2 - h1;
    if (dh > 180) dh -= 360;
    else if (dh < -180) dh += 360;
  }
  const dH = 2 * Math.sqrt(c1 * c2) * Math.sin((dh * rad) / 2);
  const lb = (l1 + l2) / 2;
  const cpb = (c1 + c2) / 2;
  let hb = h1 + h2;
  if (c1 * c2 !== 0) hb = Math.abs(h1 - h2) <= 180 ? (h1 + h2) / 2 : h1 + h2 < 360 ? (h1 + h2 + 360) / 2 : (h1 + h2 - 360) / 2;
  const t = 1 - 0.17 * Math.cos((hb - 30) * rad) + 0.24 * Math.cos(2 * hb * rad) + 0.32 * Math.cos((3 * hb + 6) * rad) - 0.2 * Math.cos((4 * hb - 63) * rad);
  const dTheta = 30 * Math.exp(-(((hb - 275) / 25) ** 2));
  const rc = 2 * Math.sqrt(cpb ** 7 / (cpb ** 7 + 25 ** 7));
  const sl = 1 + (0.015 * (lb - 50) ** 2) / Math.sqrt(20 + (lb - 50) ** 2);
  const sc = 1 + 0.045 * cpb;
  const sh = 1 + 0.015 * cpb * t;
  const rt = -Math.sin(2 * dTheta * rad) * rc;
  const dL = (l2 - l1) / sl;
  const dC = (c2 - c1) / sc;
  const dHs = dH / sh;
  return Math.sqrt(dL ** 2 + dC ** 2 + dHs ** 2 + rt * dC * dHs);
}

const CVD: Record<string, number[][]> = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
};
const simulate = (rgb: Rgb, m: number[][]): Rgb => {
  const l = rgb.map(lin);
  return m.map((row) => unlin(Math.max(0, Math.min(1, row[0]! * l[0]! + row[1]! * l[1]! + row[2]! * l[2]!)))) as Rgb;
};
const over = (fg: Rgb, bg: Rgb, a: number): Rgb => fg.map((v, i) => v * a + bg[i]! * (1 - a)) as Rgb;
const neighbours = (cols: Rgb[], f: (c: Rgb) => Rgb = (c) => c) => cols.slice(1).map((c, i) => deltaE00(lab(f(cols[i]!)), lab(f(c))));

const LAND = hex(PALEO_LAND);
const WATER = hex(SEA);
const fills = FOSSIL_CLASSES.map((c) => hex(c.color));

describe('the colours of the five fossil classes', () => {
  it('read against land and sea: contrast at least 3:1 on both', () => {
    for (const ground of [LAND, WATER]) for (const fill of fills) expect(contrast(over(fill, ground, FOSSIL_FILL_OPACITY), ground)).toBeGreaterThanOrEqual(3);
  });

  it('differ from their neighbour by a CIEDE2000 of at least 4.5 on land and on sea', () => {
    for (const ground of [LAND, WATER]) for (const d of neighbours(fills.map((f) => over(f, ground, FOSSIL_FILL_OPACITY)))) expect(d).toBeGreaterThanOrEqual(4.5);
  });

  it('still differ by at least 4 for a reader with protanopia, deuteranopia or tritanopia', () => {
    const onLand = fills.map((f) => over(f, LAND, FOSSIL_FILL_OPACITY));
    for (const [name, m] of Object.entries(CVD)) for (const d of neighbours(onLand, (c) => simulate(c, m))) expect(d, name).toBeGreaterThanOrEqual(4);
  });

  it('measures CIEDE2000 right: the reference pairs of Sharma, Wu and Dalal (2005)', () => {
    expect(deltaE00([50, 2.6772, -79.7751], [50, 0, -82.7485])).toBeCloseTo(2.0425, 3);
    expect(deltaE00([50, 2.5, 0], [73, 25, -18])).toBeCloseTo(27.1492, 3);
  });
});
