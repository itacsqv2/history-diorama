/**
 * The event density per region under the sheet's bands (#272, design "Here & meanwhile", option A).
 *
 * `events/density-regions.json` (`RegionDensity`, written by `pipeline/publish/histogram.py`) has one record per
 * region: the cells of the timeline's density grid in which the region has events, as
 * `[start, years, certain, estimate]`. Like `timeline/density.ts`, this reads only that file, never an event
 * chunk, and never rejects: a failure gives no rows and a console warning, and the sheet shows no bands.
 */
export const REGION_DENSITY_URL = '/data/events/density-regions.json';

/** One cell of one region: `[start, start + years)` and its events by certainty (`certaintyOf`). */
export interface RegionCell {
  start: number;
  years: number;
  certain: number;
  estimate: number;
}

/** The cells of each region, ascending and not overlapping. A region with no events has none. */
export type RegionDensity = ReadonlyMap<string, readonly RegionCell[]>;

const isInt = (v: unknown): v is number => Number.isSafeInteger(v);
const isCount = (v: unknown): v is number => isInt(v) && v >= 0;

/**
 * The cells if `data` is a `RegionDensity` envelope with one record for each of `regions`, in order, each with
 * ascending, non-overlapping cells of integers, else null. `regions` is the region list of the caller, so the
 * schema barrel stays out of the initial JS.
 */
export function parseRegionDensity(data: unknown, regions: readonly string[]): RegionDensity | null {
  if (typeof data !== 'object' || data === null) return null;
  const doc = data as { schemaVersion?: unknown; kind?: unknown; records?: unknown };
  if (doc.schemaVersion !== 1 || doc.kind !== 'RegionDensity' || !Array.isArray(doc.records)) return null;
  if (doc.records.length !== regions.length) return null;
  const out = new Map<string, readonly RegionCell[]>();
  for (const [i, r] of (doc.records as unknown[]).entries()) {
    if (typeof r !== 'object' || r === null) return null;
    const { region, buckets } = r as { region?: unknown; buckets?: unknown };
    if (region !== regions[i] || !Array.isArray(buckets)) return null;
    const cells: RegionCell[] = [];
    for (const b of buckets as unknown[]) {
      if (!Array.isArray(b) || b.length !== 4) return null;
      const [start, years, certain, estimate] = b as unknown[];
      if (!isInt(start) || !isInt(years) || years < 1 || !isCount(certain) || !isCount(estimate)) return null;
      const prev = cells.at(-1);
      if (prev && start < prev.start + prev.years) return null;
      cells.push({ start, years, certain, estimate });
    }
    out.set(region, cells);
  }
  return out;
}

/** Loads the file for `regions`. It never rejects: any failure gives an empty map and a console warning. */
export async function loadRegionDensity(
  regions: readonly string[],
  url: string = REGION_DENSITY_URL,
  fetchFn: typeof fetch = fetch,
): Promise<RegionDensity> {
  try {
    const response = await fetchFn(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const density = parseRegionDensity(await response.json(), regions);
    if (!density) throw new Error('not a RegionDensity of one record per region');
    return density;
  } catch (error) {
    console.warn(`DIORAMA: region density unavailable (${url}); the sheet shows no bands.`, error);
    return new Map();
  }
}

let shared: Promise<RegionDensity> | null = null;

/** `loadRegionDensity` once per page: the bands open and close without fetching it again. */
export function regionDensityOnce(regions: readonly string[]): Promise<RegionDensity> {
  return (shared ??= loadRegionDensity(regions));
}
