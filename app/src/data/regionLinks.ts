/**
 * The pins and links of the sheet's bands (#272, PR 3). `events/region-links.json` (`RegionLinks`, written by
 * `pipeline/publish/region_links.py`) has one record per region: its best events with a point (`pins`, best first)
 * and the links its events have with events of regions after it in the list (`links`). Like the density file, it is read
 * only by the page, when the sheet opens, and never rejects: a failure gives no pins and no links, and a console warning.
 * A 404 is the file not being there (older data): no pins and no links, no warning and no retry.
 */
export const REGION_LINKS_URL = '/data/events/region-links.json';

/** An event pinned on its region's strip. */
export interface RegionPin {
  id: string;
  /** The event's start, in astronomical years. */
  t: number;
  lon: number;
  lat: number;
  /** The label map, as published; the reader's label comes from `pickLabel`. */
  title: Readonly<Record<string, string>>;
  /** The precision of the date, in years: 100 reads "14th century", not "1301". */
  precisionYears: number;
  /** A person reviewed it or a second source matched it: what "verified only" keeps. */
  verified: boolean;
  /** Dated to the year or finer and verified (`certaintyOf`). */
  certain: boolean;
}

/** A link between two regions, by their positions in the region list, `a` below `b`. */
export interface RegionLink {
  a: number;
  b: number;
  /** The later of the two starts. */
  t: number;
  /** Both events are certain (`certaintyOf`). */
  certain: boolean;
  /** How many event pairs this row stands for. */
  n: number;
}

export interface RegionLinksData {
  /** Each region's pins, best first. */
  pins: ReadonlyMap<string, readonly RegionPin[]>;
  /** Every link, by date. */
  links: readonly RegionLink[];
  /** The file could not be loaded: the sheet offers a retry. */
  failed?: boolean;
}

export const NO_LINKS: RegionLinksData = { pins: new Map(), links: [] };
const FAILED: RegionLinksData = { pins: new Map(), links: [], failed: true };

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function pinOf(v: unknown): RegionPin | null {
  if (!isObject(v)) return null;
  const { id, t, lon, lat, title, precisionYears, verified, certain } = v;
  if (typeof id !== 'string' || !isNumber(t) || !isNumber(lon) || !isNumber(lat) || !isObject(title)) return null;
  if (!isNumber(precisionYears) || precisionYears <= 0 || (verified !== 0 && verified !== 1) || (certain !== 0 && certain !== 1)) return null;
  const labels = Object.entries(title);
  if (labels.length === 0 || labels.some(([, text]) => typeof text !== 'string')) return null;
  return { id, t, lon, lat, title: title as Record<string, string>, precisionYears, verified: verified === 1, certain: certain === 1 };
}

/** The data if `data` is a `RegionLinks` envelope with one record per region of `regions`, in order, else null. */
export function parseRegionLinks(data: unknown, regions: readonly string[]): RegionLinksData | null {
  if (!isObject(data) || data.schemaVersion !== 1 || data.kind !== 'RegionLinks' || !Array.isArray(data.records)) return null;
  if (data.records.length !== regions.length) return null;
  const pins = new Map<string, readonly RegionPin[]>();
  const links: RegionLink[] = [];
  for (const [i, r] of (data.records as unknown[]).entries()) {
    if (!isObject(r) || r.region !== regions[i] || !Array.isArray(r.pins) || !Array.isArray(r.links)) return null;
    const list: RegionPin[] = [];
    for (const p of r.pins as unknown[]) {
      const pin = pinOf(p);
      if (!pin) return null;
      list.push(pin);
    }
    pins.set(regions[i], list);
    for (const l of r.links as unknown[]) {
      if (!Array.isArray(l) || l.length !== 4) return null;
      const [other, t, certain, n] = l as unknown[];
      if (!Number.isInteger(other) || (other as number) <= i || (other as number) >= regions.length) return null;
      if (!isNumber(t) || (certain !== 0 && certain !== 1) || !Number.isInteger(n) || (n as number) < 1) return null;
      links.push({ a: i, b: other as number, t, certain: certain === 1, n: n as number });
    }
  }
  links.sort((x, y) => x.t - y.t || x.a - y.a || x.b - y.b);
  return { pins, links };
}

/** Loads the file for `regions`. It never rejects: any failure gives no pins, no links, `failed` and a console warning. */
export async function loadRegionLinks(regions: readonly string[], url: string = REGION_LINKS_URL, fetchFn: typeof fetch = fetch): Promise<RegionLinksData> {
  try {
    const response = await fetchFn(url);
    // Data published before the file existed has none: no pins and no arcs, which is not a failure to retry.
    if (response.status === 404) return NO_LINKS;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const parsed = parseRegionLinks(await response.json(), regions);
    if (!parsed) throw new Error('not a RegionLinks of one record per region');
    return parsed;
  } catch (error) {
    console.warn(`DIORAMA: region pins and links unavailable (${url}); the bands show no pins and no arcs.`, error);
    return FAILED;
  }
}

let shared: Promise<RegionLinksData> | null = null;

/** `loadRegionLinks` once per page; a failure is not kept, so the next call tries again (the sheet's retry). */
export function regionLinksOnce(regions: readonly string[]): Promise<RegionLinksData> {
  if (!shared) {
    const load = loadRegionLinks(regions).then((data) => {
      if (data.failed && shared === load) shared = null;
      return data;
    });
    shared = load;
  }
  return shared;
}
