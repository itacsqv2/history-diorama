/**
 * The event density strip under the detail axis (design 2, "Timeline"; design 3.7).
 *
 * The strip reads only the precomputed histogram, `events/density.json`, never the loaded events, so
 * drawing it loads no event chunk. The pipeline (`pipeline/publish/histogram.py`) writes one bucket per
 * year-grid cell, `[start, start + years)`, with the event count in each relevance band: scores below
 * 0.33, below 0.66, and from 0.66 (`RELEVANCE_BAND_LIMITS`). Without the file the strip stays empty.
 */
export const DENSITY_URL = '/data/events/density.json';

/** One histogram bucket: `[start, start + years)` and its counts per relevance band, low to high. */
export interface Bucket {
  start: number;
  years: number;
  counts: readonly [number, number, number];
}

/** One drawn bar: `[x, x + w)` in px, and the height in px of each relevance band, low to high. */
export interface Bar {
  x: number;
  w: number;
  heights: readonly [number, number, number];
}

/** The percentile of the window's bars that fills the strip's full height; taller bars are clamped. */
export const CLAMP_PERCENTILE = 0.95;

const isInt = (v: unknown): v is number => Number.isSafeInteger(v);
const isCount = (v: unknown): v is number => isInt(v) && v >= 0;

/**
 * The buckets if `data` is a `DensityHistogram` envelope whose buckets are in ascending order and do
 * not overlap, else null.
 */
export function parseDensity(data: unknown): readonly Bucket[] | null {
  if (typeof data !== 'object' || data === null) return null;
  const doc = data as { schemaVersion?: unknown; kind?: unknown; records?: unknown };
  if (doc.schemaVersion !== 1 || doc.kind !== 'DensityHistogram' || !Array.isArray(doc.records)) return null;
  const out: Bucket[] = [];
  for (const r of doc.records as unknown[]) {
    if (typeof r !== 'object' || r === null) return null;
    const { start, years, counts } = r as { start?: unknown; years?: unknown; counts?: unknown };
    if (!isInt(start) || !isInt(years) || years < 1) return null;
    if (!Array.isArray(counts) || counts.length !== 3 || !counts.every(isCount)) return null;
    const prev = out.at(-1);
    if (prev && start < prev.start + prev.years) return null;
    out.push({ start, years, counts: [counts[0], counts[1], counts[2]] });
  }
  return out;
}

/**
 * Loads the histogram. It never rejects: a network error, an HTTP error, invalid JSON or a file of the
 * wrong shape all give no buckets (an empty strip) and a console warning, as the change ticks do.
 */
export async function loadDensity(url: string = DENSITY_URL, fetchFn: typeof fetch = fetch): Promise<readonly Bucket[]> {
  try {
    const response = await fetchFn(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const buckets = parseDensity(await response.json());
    if (!buckets) throw new Error('not a DensityHistogram of ascending buckets');
    return buckets;
  } catch (error) {
    console.warn(`DIORAMA: event density histogram unavailable (${url}); the timeline shows an empty density strip.`, error);
    return [];
  }
}

let shared: Promise<readonly Bucket[]> | null = null;

/** `loadDensity` once per page: zooming or moving the timeline never fetches it again. */
export function densityOnce(): Promise<readonly Bucket[]> {
  return (shared ??= loadDensity());
}

/**
 * The bars for the window `[start, end]` drawn `width` px wide, each at most `height` px tall. A bar's
 * height shows events per year, not events per bucket: grid cells are 25, 5 or 1 years wide, and era
 * boundaries cut some shorter, so raw counts would step at 1000 and 1800.
 *
 * - x is linear in time, as on the detail axis. Buckets are clipped to the window. Buckets whose left
 *   edges fall in the same whole pixel merge into one bar, so a wide window draws at most one bar per pixel.
 * - A bar's rate is its in-window events over its in-window years. A bucket the window cuts counts the
 *   in-window fraction of its events and of its years, so it shows its own rate.
 * - Height is the square root of the rate, so one dense century does not flatten the rest. The scale
 *   tops out at the 95th percentile of the window's non-empty bars (nearest rank): a taller bar is
 *   drawn at full height.
 * - A bar's height is split between the relevance bands in proportion to their counts.
 */
export function densityBars(buckets: readonly Bucket[], start: number, end: number, width: number, height: number): Bar[] {
  if (!(end > start) || !(width > 0) || !(height > 0)) return [];
  const px = width / (end - start);
  const merged: { x0: number; x1: number; years: number; counts: [number, number, number] }[] = [];
  for (const b of buckets) {
    const bEnd = b.start + b.years;
    if (bEnd <= start) continue;
    if (b.start >= end) break;
    // The share of the bucket inside the window: 1 unless the window cuts it.
    const share = (Math.min(end, bEnd) - Math.max(start, b.start)) / b.years;
    const x0 = Math.max(0, (b.start - start) * px);
    const x1 = Math.min(width, (bEnd - start) * px);
    const last = merged.at(-1);
    if (last && Math.floor(last.x0) === Math.floor(x0)) {
      last.x1 = x1;
      last.years += b.years * share;
      for (let i = 0; i < 3; i++) last.counts[i] += b.counts[i] * share;
    } else {
      merged.push({ x0, x1, years: b.years * share, counts: [b.counts[0] * share, b.counts[1] * share, b.counts[2] * share] });
    }
  }
  const totals = merged.map((m) => m.counts[0] + m.counts[1] + m.counts[2]);
  const rates = merged.map((m, i) => totals[i] / m.years);
  const cap = percentile(rates.filter((r) => r > 0), CLAMP_PERCENTILE);
  if (cap === 0) return [];
  const bars: Bar[] = [];
  merged.forEach((m, i) => {
    if (totals[i] === 0) return;
    const h = height * Math.sqrt(Math.min(rates[i], cap) / cap);
    const heights = m.counts.map((c) => (h * c) / totals[i]) as [number, number, number];
    bars.push({ x: m.x0, w: Math.max(1, m.x1 - m.x0), heights });
  });
  return bars;
}

/** The nearest-rank percentile `p` of `values`, or 0 when there are none. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}

/**
 * One SVG path per relevance band, low to high, with each bar's bands stacked on `baseline`: the most
 * relevant band sits at the bottom, the least relevant on top. A bar wider than 3 px keeps a 1 px gap
 * on its right so neighbours stay apart.
 */
export function densityPaths(bars: readonly Bar[], baseline: number): [string, string, string] {
  const paths: [string[], string[], string[]] = [[], [], []];
  const r = (n: number) => Math.round(n * 100) / 100;
  for (const { x, w, heights } of bars) {
    const bw = w > 3 ? w - 1 : w;
    let y = baseline;
    for (const band of [2, 1, 0] as const) {
      const h = heights[band];
      if (h <= 0) continue;
      y -= h;
      paths[band].push(`M${r(x)} ${r(y)}h${r(bw)}v${r(h)}h${r(-bw)}z`);
    }
  }
  return [paths[0].join(''), paths[1].join(''), paths[2].join('')];
}
