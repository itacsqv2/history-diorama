/**
 * The polity era archives (design 3.6, "Era archives"), listed in `polities/index.json`.
 *
 * Each era covers the astronomical years [start, end). Its `tiles` (PMTiles) is missing when the era
 * has no rows; its `labels` (GeoJSON label points) always exists. Paths are relative to `/data/`.
 */
export const DATA_ROOT = '/data/';
export const ERA_INDEX_URL = `${DATA_ROOT}polities/index.json`;

export interface Era {
  start: number;
  end: number;
  rows: number;
  /** Absolute URL path of the label points, e.g. `/data/polities/era_1000_1500.labels.json`. */
  labels: string;
  /** Absolute URL path of the PMTiles archive; null for an era without rows. */
  tiles: string | null;
}

/** The fields every polity row shares, written once in the index instead of in every tile (#107). */
export interface RowFields {
  status: string;
  /** Dataset key and version, such as `cliopatria` and `v0.2.2`. */
  ds: string;
  v: string;
}

export interface EraIndex {
  eras: readonly Era[];
  /** The vector layer inside every archive. */
  layer: string;
  /** Null when the index lacks them: the borders still draw, and a click opens no panel. */
  row: RowFields | null;
}

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

function isPath(v: unknown): v is string {
  // Relative paths under /data only: no scheme, no leading slash, no parent segment.
  return typeof v === 'string' && /^[\w./-]+$/.test(v) && !v.startsWith('/') && !v.split('/').includes('..');
}

const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';

function parseRowFields(doc: unknown): RowFields | null {
  if (typeof doc !== 'object' || doc === null) return null;
  const { status, ds, v } = doc as Record<string, unknown>;
  return isText(status) && isText(ds) && isText(v) ? { status, ds, v } : null;
}

/** The index if `doc` has the documented shape, else null. Eras come back sorted by start. */
export function parseEraIndex(doc: unknown): EraIndex | null {
  if (typeof doc !== 'object' || doc === null) return null;
  const { eras, layer, row } = doc as { eras?: unknown; layer?: unknown; row?: unknown };
  if (!Array.isArray(eras) || typeof layer !== 'string' || layer === '') return null;
  const out: Era[] = [];
  for (const e of eras as unknown[]) {
    if (typeof e !== 'object' || e === null) return null;
    const { start, end, rows, labels, tiles } = e as Record<string, unknown>;
    if (!isInt(start) || !isInt(end) || start >= end || !isInt(rows) || !isPath(labels)) return null;
    if (tiles !== undefined && !isPath(tiles)) return null;
    out.push({ start, end, rows, labels: DATA_ROOT + labels, tiles: tiles === undefined ? null : DATA_ROOT + tiles });
  }
  out.sort((a, b) => a.start - b.start);
  return { eras: out, layer, row: parseRowFields(row) };
}

/**
 * The era whose [start, end) holds the year of `t`, or null outside every era (before the first
 * polity or after the last). Row years are integers, so `floor(t)` selects the same rows as `t`.
 */
export function eraAt(index: EraIndex, t: number): Era | null {
  const year = Math.floor(t);
  return index.eras.find((e) => e.start <= year && year < e.end) ?? null;
}

let shared: Promise<EraIndex> | null = null;

/**
 * Loads and checks the index. Rejects on a network error, an HTTP error or a wrong shape. The default load is shared: the map and
 * the journey card read the same file once, and a failure is forgotten so that Retry reads it again.
 */
export function loadEraIndex(url: string = ERA_INDEX_URL, fetchFn: typeof fetch = fetch): Promise<EraIndex> {
  if (url !== ERA_INDEX_URL || fetchFn !== fetch) return readEraIndex(url, fetchFn);
  shared ??= readEraIndex(url, fetchFn).catch((error: unknown) => {
    shared = null;
    throw error;
  });
  return shared;
}

async function readEraIndex(url: string, fetchFn: typeof fetch): Promise<EraIndex> {
  const response = await fetchFn(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const index = parseEraIndex(await response.json());
  if (!index) throw new Error(`${url}: not a polity era index`);
  return index;
}
