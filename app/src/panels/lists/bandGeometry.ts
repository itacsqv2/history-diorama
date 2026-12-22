import type { RegionLink, RegionPin } from '../../data/regionLinks';
import type { RegionCell } from '../../data/regionDensity';
import { CLAMP_PERCENTILE, percentile } from '../../timeline/density';

/**
 * The geometry of the sheet's region bands (#272, option A). Each region is one strip on the timeline's
 * window `[start, end]`, with the same rules as the density strip under the axis (`timeline/density.ts`): x is
 * linear in time, a bar shows events per year (grid cells are 25, 5 or 1 years wide), its height is the square
 * root of that rate, and it is split into a solid part (certain events) and a stippled part (estimates).
 * All strips share one scale, so a quiet region reads as quiet next to a busy one.
 */

/** A cell clipped to the window, merged with the cells that start in the same whole pixel. */
export interface Merged {
  x0: number;
  x1: number;
  years: number;
  certain: number;
  estimate: number;
}

/** One drawn bar: `[x, x + w)` in px and the height in px of its certain and estimate parts. */
export interface BandBar {
  x: number;
  w: number;
  certain: number;
  estimate: number;
}

/** The cells of one region inside the window, merged per pixel. A cell the window cuts counts its in-window share. */
export function mergeCells(cells: readonly RegionCell[], start: number, end: number, width: number): Merged[] {
  if (!(end > start) || !(width > 0)) return [];
  const px = width / (end - start);
  const out: Merged[] = [];
  for (const c of cells) {
    const cEnd = c.start + c.years;
    if (cEnd <= start) continue;
    if (c.start >= end) break;
    const share = (Math.min(end, cEnd) - Math.max(start, c.start)) / c.years;
    const x0 = Math.max(0, (c.start - start) * px);
    const x1 = Math.min(width, (cEnd - start) * px);
    const last = out.at(-1);
    if (last && Math.floor(last.x0) === Math.floor(x0)) {
      last.x1 = x1;
      last.years += c.years * share;
      last.certain += c.certain * share;
      last.estimate += c.estimate * share;
    } else {
      out.push({ x0, x1, years: c.years * share, certain: c.certain * share, estimate: c.estimate * share });
    }
  }
  return out;
}

const rateOf = (m: Merged) => (m.certain + m.estimate) / m.years;

/** The rate (events per year) that fills a strip's full height: the 95th percentile of every strip's non-empty bars. 0 when there are none. */
export function sharedCap(strips: readonly (readonly Merged[])[]): number {
  return percentile(strips.flatMap((s) => s.map(rateOf)).filter((r) => r > 0), CLAMP_PERCENTILE);
}

/** The bars of one strip, at most `height` px tall, against the shared `cap`. */
export function barsOf(merged: readonly Merged[], cap: number, height: number): BandBar[] {
  if (!(cap > 0) || !(height > 0)) return [];
  const bars: BandBar[] = [];
  for (const m of merged) {
    const total = m.certain + m.estimate;
    if (total <= 0) continue;
    const h = height * Math.sqrt(Math.min(rateOf(m), cap) / cap);
    bars.push({ x: m.x0, w: Math.max(1, m.x1 - m.x0), certain: (h * m.certain) / total, estimate: (h * m.estimate) / total });
  }
  return bars;
}

/**
 * One SVG path per certainty: the certain part sits at the bottom of each bar, the estimate part on top. A bar
 * wider than 3 px keeps a 1 px gap on its right.
 */
export function bandPaths(bars: readonly BandBar[], baseline: number): { certain: string; estimate: string } {
  const certain: string[] = [];
  const estimate: string[] = [];
  const r = (n: number) => Math.round(n * 100) / 100;
  for (const { x, w, certain: c, estimate: e } of bars) {
    const bw = w > 3 ? w - 1 : w;
    if (c > 0) certain.push(`M${r(x)} ${r(baseline - c)}h${r(bw)}v${r(c)}h${r(-bw)}z`);
    if (e > 0) estimate.push(`M${r(x)} ${r(baseline - c - e)}h${r(bw)}v${r(e)}h${r(-bw)}z`);
  }
  return { certain: certain.join(''), estimate: estimate.join('') };
}

/** The events of a region near the date: the cells' counts inside `[from, to]`, each cut cell counted by its in-range share. */
export function eventsBetween(cells: readonly RegionCell[], from: number, to: number): { certain: number; estimate: number } {
  let certain = 0;
  let estimate = 0;
  for (const c of cells) {
    const cEnd = c.start + c.years;
    if (cEnd <= from) continue;
    if (c.start >= to) break;
    const share = (Math.min(to, cEnd) - Math.max(from, c.start)) / c.years;
    certain += c.certain * share;
    estimate += c.estimate * share;
  }
  return { certain, estimate };
}

/** The most pins a strip shows: the design's "3 best events". */
export const MAX_PINS = 3;
/** The most arcs the bands draw at once, the ones nearest the date: more would hide the strips under lines. */
export const MAX_ARCS = 20;

/** The first `n` of a region's pins (best first) that start inside `[start, end]`. */
export function pinsInWindow(pins: readonly RegionPin[], start: number, end: number, n: number = MAX_PINS): RegionPin[] {
  const out: RegionPin[] = [];
  for (const p of pins) {
    if (p.t < start || p.t > end) continue;
    out.push(p);
    if (out.length === n) break;
  }
  return out;
}

/** The pins "verified only" keeps (#156): the events a person reviewed or a second source matched. */
export function verifiedPins(pins: readonly RegionPin[]): RegionPin[] {
  return pins.filter((p) => p.verified);
}

/** The links "verified only" keeps: the certain ones, whose two events are both verified. A link says nothing about one end alone. */
export function verifiedLinks(links: readonly RegionLink[]): RegionLink[] {
  return links.filter((l) => l.certain);
}

/** The links dated inside `[start, end]`, at most `cap`, the nearest to `t` kept, in date order. */
export function linksInWindow(links: readonly RegionLink[], start: number, end: number, t: number, cap: number = MAX_ARCS): RegionLink[] {
  const inside = links.filter((l) => l.t >= start && l.t <= end);
  const nearest = inside.length > cap ? [...inside].sort((x, y) => Math.abs(x.t - t) - Math.abs(y.t - t)).slice(0, cap) : inside;
  return [...nearest].sort((x, y) => x.t - y.t || x.a - y.a || x.b - y.b);
}

/** How many of `links` join each pair of regions, by `"a-b"` with `a` below `b`, in the order the pairs first appear. */
export function pairCounts(links: readonly RegionLink[]): Map<string, { a: number; b: number; count: number }> {
  const out = new Map<string, { a: number; b: number; count: number }>();
  for (const { a, b, n } of links) {
    const key = `${a}-${b}`;
    const seen = out.get(key);
    if (seen) seen.count += n;
    else out.set(key, { a, b, count: n });
  }
  return out;
}

/** The curve of an arc at `x` from row centre `y1` to `y2`, bulging by `bulge` px sideways (negative bulges left). */
export function arcPath(x: number, y1: number, y2: number, bulge: number): string {
  const r = (n: number) => Math.round(n * 100) / 100;
  return `M${r(x)} ${r(y1)}C${r(x + bulge)} ${r(y1)} ${r(x + bulge)} ${r(y2)} ${r(x)} ${r(y2)}`;
}

/**
 * The x of each pin of one strip, left to right, kept at least `gap` px apart and inside `[lo, hi]`: two pins dated close
 * together would otherwise lie on each other, and a touch target must not overlap another (WCAG 2.5.8). A pin that is
 * pushed sideways keeps its place in the order; its button names its date.
 */
export function spreadPins(xs: readonly number[], gap: number, lo: number, hi: number): number[] {
  const out = xs.map((x) => Math.min(hi, Math.max(lo, x)));
  for (let i = 1; i < out.length; i++) out[i] = Math.max(out[i], out[i - 1] + gap);
  for (let i = out.length - 1; i >= 0; i--) {
    const room = i === out.length - 1 ? hi : out[i + 1] - gap;
    out[i] = Math.min(out[i], room);
  }
  return out;
}
