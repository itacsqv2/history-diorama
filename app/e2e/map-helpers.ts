import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { expect, type BrowserContext, type Page, type Route, type TestInfo } from '@playwright/test';

/**
 * Browser-test helpers for the map (TESTING.md: tests read the map through `window.__map`, with
 * read-only queries and camera moves only).
 */

type Feature = { properties: Record<string, unknown> };
type MapHandle = {
  getCenter(): { lng: number; lat: number };
  getZoom(): number;
  jumpTo(o: { center: [number, number]; zoom: number }): void;
  loaded(): boolean;
  areTilesLoaded(): boolean;
  isStyleLoaded(): boolean;
  getLayer(id: string): unknown;
  getFilter(id: string): unknown;
  queryRenderedFeatures(geometry?: unknown, o?: { layers: string[] }): Feature[];
  project(ll: [number, number]): { x: number; y: number };
  once(ev: string, cb: () => void): void;
  triggerRepaint(): void;
  getStyle(): { layers: { id: string; paint?: Record<string, unknown> }[] };
  getSource(id: string): { getData(): Promise<{ features: ({ properties?: Record<string, unknown> } | null)[] }> } | undefined;
};

/** What a polity tile feature carries (`era.TILE_FIELDS`, #107). Anything else comes from the label points. */
export const TILE_FIELDS = ['agg', 'c', 'e', 'f', 'i', 't'] as const;

/**
 * Base IDs of the polity layers. On the map each archive's layers carry its era, as in
 * `polity-fill@1500`, and only the shown archive has opacity 1 (`app/src/map/crossing.ts`). The
 * helpers below always read the shown archive.
 */
export const FILL = 'polity-fill';
export const AGG = 'polity-agg';
export const LABEL = 'polity-label';

/** The era start of the shown archive, or null when none is shown. */
export async function shownEra(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const map = window.__map as unknown as MapHandle;
    const fills = map.getStyle().layers.filter((l) => l.id.startsWith('polity-fill@') && l.paint?.['fill-opacity'] === 1);
    if (fills.length > 1) throw new Error(`two archives shown: ${fills.map((l) => l.id).join(', ')}`);
    return fills.length ? fills[0].id.slice(fills[0].id.indexOf('@')) : null;
  }).then((at) => (at === null ? null : parseInt(at.slice(1), 10)));
}

/** The `@...` suffix of the shown archive's IDs: its era, and the generation of a copy Retry loaded (`crossing.ts`). */
async function shownSuffix(page: Page): Promise<string> {
  const at = await page.evaluate(() => {
    const map = window.__map as unknown as MapHandle;
    const fill = map.getStyle().layers.find((l) => l.id.startsWith('polity-fill@') && l.paint?.['fill-opacity'] === 1);
    return fill ? fill.id.slice(fill.id.indexOf('@')) : null;
  });
  if (at === null) throw new Error('no polity archive is shown');
  return at;
}

/** The ID of base layer `base` in the shown archive, such as `polity-label@1500`. */
export async function shownLayer(page: Page, base: string): Promise<string> {
  return `${base}${await shownSuffix(page)}`;
}

/**
 * How long the early-universe scene may take to replace an open map. Closing the map calls `loseContext`, which blocks
 * the page until the queued frames are drawn. Software WebGL draws them on the CPU: 6 to 14 s with six browsers at once (#335).
 */
export const MAP_CLOSED = { timeout: 30_000 };

/** Waits until the map exists, has loaded every tile it needs, and has drawn an idle frame. */
export async function mapIdle(page: Page): Promise<void> {
  await page.waitForFunction(() => !!window.__map, null, { timeout: 60_000 });
  await page.waitForFunction(
    () => {
      const map = window.__map as unknown as MapHandle;
      return map.loaded() && map.areTilesLoaded() && map.isStyleLoaded();
    },
    null,
    { timeout: 60_000 },
  );
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const map = window.__map as unknown as MapHandle;
        map.once('idle', () => resolve());
        map.triggerRepaint();
      }),
  );
}

/** Waits until the shown polity layers are filtered to `year` (the throttled filter has applied) and the map is idle. */
export async function polityYear(page: Page, year: number): Promise<void> {
  await page.waitForFunction(
    (y) => {
      const map = window.__map as unknown as MapHandle;
      const shown = map.getStyle().layers.filter((l) => l.id.startsWith('polity-fill@') && l.paint?.['fill-opacity'] === 1);
      if (shown.length !== 1) return false;
      const f = map.getFilter(shown[0].id) as unknown[] | undefined;
      return Array.isArray(f) && JSON.stringify(f[1]) === JSON.stringify(['<=', ['get', 'f'], y]);
    },
    year,
    { timeout: 30_000 },
  );
  await mapIdle(page);
}

/**
 * Waits until the polities drawn are those of `year`: the filter uses the last change year at or before
 * it, never before its era's start (`app/src/map/timing.ts`), computed here from the served files.
 */
export async function politiesAt(page: Page, year: number): Promise<void> {
  const years = (await (await page.request.get('/data/polities.changes.json')).json()) as number[];
  const index = (await (await page.request.get('/data/polities/index.json')).json()) as { eras: { start: number; end: number }[] };
  const era = index.eras.find((e) => e.start <= year && year < e.end);
  if (!era) throw new Error(`no era holds ${year}`);
  const key = years.filter((y) => y <= year).at(-1) ?? year;
  await polityYear(page, Math.max(key, era.start));
}

export async function jump(page: Page, center: [number, number], zoom: number): Promise<void> {
  await page.evaluate(([c, z]) => (window.__map as unknown as MapHandle).jumpTo({ center: c as [number, number], zoom: z as number }), [center, zoom] as const);
  await mapIdle(page);
}

export async function camera(page: Page): Promise<{ lng: number; lat: number; zoom: number }> {
  return page.evaluate(() => {
    const map = window.__map as unknown as MapHandle;
    return { ...map.getCenter(), zoom: map.getZoom() };
  });
}

/**
 * Distinct `properties[key]` of the features drawn on the shown archive's `layers` (base IDs), optionally
 * inside a lng/lat box. A feature that carries `key` gives its own value: label points carry `n` and
 * `n_it`. A tile feature that lacks it, such as the row key `rk`, gives the value of the shown archive's
 * label point at its `i`, as the app joins them (#107). A feature with neither reads as "undefined".
 */
export async function rendered(page: Page, bases: string[], key: string, box?: Box): Promise<string[]> {
  if ((await shownEra(page)) === null) return [];
  const at = await shownSuffix(page);
  const layers = bases.map((b) => `${b}${at}`);
  const labels = (TILE_FIELDS as readonly string[]).includes(key) ? null : `polity-labels${at}`;
  return page.evaluate(
    async ([ls, k, b, labelSource]) => {
      const map = window.__map as unknown as MapHandle;
      let geometry: unknown;
      if (b) {
        const corners = [
          [b.w, b.s],
          [b.w, b.n],
          [b.e, b.s],
          [b.e, b.n],
        ].map((c) => map.project(c as [number, number]));
        const xs = corners.map((p) => p.x);
        const ys = corners.map((p) => p.y);
        geometry = [
          [Math.min(...xs), Math.min(...ys)],
          [Math.max(...xs), Math.max(...ys)],
        ];
      }
      const features = geometry ? map.queryRenderedFeatures(geometry, { layers: ls }) : map.queryRenderedFeatures(undefined, { layers: ls });
      const rows = labelSource ? (await map.getSource(labelSource)!.getData()).features : null;
      const value = (p: Record<string, unknown>) => (k in p ? p[k] : rows && typeof p.i === 'number' ? rows[p.i]?.properties?.[k] : undefined);
      return [...new Set(features.map((f) => String(value(f.properties))))].sort();
    },
    [layers, key, box ?? null, labels] as const,
  );
}

/** The distinct sets of property keys of the features drawn on the shown archive's `layers` (base IDs). */
export async function renderedKeys(page: Page, bases: string[]): Promise<string[]> {
  const at = await shownSuffix(page);
  return page.evaluate((ls) => {
    const map = window.__map as unknown as MapHandle;
    return [...new Set(map.queryRenderedFeatures(undefined, { layers: ls }).map((f) => Object.keys(f.properties).sort().join(',')))].sort();
  }, bases.map((b) => `${b}${at}`));
}

/** Sets the date through the timeline's date field, as a reader would. */
export async function setDate(page: Page, text: string): Promise<void> {
  await page.getByTestId('timeline-date').click();
  const input = page.getByTestId('timeline-date-input');
  await input.fill(text);
  await input.press('Enter');
  await expect(page.getByTestId('timeline-date')).toHaveText(text);
}

export function shot(page: Page, info: TestInfo, name: string) {
  return page.screenshot({ path: `test-results/shots/${name}-${info.project.name}.png` });
}

export function pageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

// --- The stand-in event chunks (#56) -------------------------------------------------------------

/**
 * Until #53 publishes `events/`, browser tests serve the stand-in chunks of `app/e2e/fixtures/events/`
 * (written from the committed Wikidata fixtures by `python -m pipeline.standins`) through a context
 * route, which also catches the engine worker's requests.
 */
const STANDINS = join(import.meta.dirname, 'fixtures', 'events');
export const STANDIN_ROUTE = '**/data/events/**';

/** The timeline's density histogram (#60). It sits under `events/`, but the page reads it, never the engine. */
export const DENSITY_PATH = 'events/density.json';
/** The per-region density behind the sheet's bands (#272): read by the page when the sheet opens, never by the engine. */
export const REGION_DENSITY_PATH = 'events/density-regions.json';

/**
 * Whether a data path, with or without its leading `/data/`, is an event chunk: under `events/`, and
 * neither the chunk index nor a density file.
 */
export function isChunkPath(path: string): boolean {
  const p = path.replace(/^\/data\//, '');
  return p.startsWith('events/') && p !== 'events/index.json' && p !== DENSITY_PATH && p !== REGION_DENSITY_PATH;
}

/** A stand-in file, such as `index.json` or `1500-1550.json`. */
export function standinFile(name: string): string {
  return readFileSync(join(STANDINS, name), 'utf8');
}

export interface Served {
  /** Paths under `/data/`, in request order. */
  requests: { path: string }[];
}

/**
 * Serves the stand-ins at `/data/events/`. `override` may answer a path itself; `n` counts that path's
 * requests from 1.
 */
export async function serveStandins(context: BrowserContext, override?: (path: string, n: number, route: Route) => Promise<boolean>): Promise<Served> {
  const served: Served = { requests: [] };
  await context.route(STANDIN_ROUTE, async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/data\//, '');
    served.requests.push({ path });
    const n = served.requests.filter((r) => r.path === path).length;
    if (override && (await override(path, n, route))) return;
    const name = path.replace(/^events\//, '');
    try {
      await route.fulfill({ status: 200, contentType: 'application/json', body: standinFile(name) });
    } catch {
      await route.fulfill({ status: 404, body: 'not found' });
    }
  });
  return served;
}

// --- The modern reference (#61) ------------------------------------------------------------------

/**
 * The SYNTHETIC reference archive (`python -m pipeline.fetch.synthetic_osm`): invented streets near Milan in
 * the Protomaps schema, not OpenStreetMap data. The build never publishes it: until the owner confirms the
 * licence handling there is no real extract, so `/data/osm/milan.pmtiles` is missing from every build.
 */
export const REFERENCE_FIXTURE = join(import.meta.dirname, '..', '..', 'fixtures', 'raw', 'osm', 'milan.pmtiles');
export const REFERENCE_ROUTE = '**/data/osm/milan.pmtiles';

/** The byte ranges asked for the reference archive, in order (`all` for a request without a Range header). */
export interface ReferenceRequests {
  ranges: string[];
  /** The ranges that read tile data: past the header, directories and metadata, or the whole file. */
  tiles(): string[];
}

/**
 * Serves the synthetic reference archive at `/data/osm/milan.pmtiles` for every page of the context, with
 * byte ranges as a static host serves them, and records each request.
 */
export async function serveReference(context: BrowserContext): Promise<ReferenceRequests> {
  const bytes = readFileSync(REFERENCE_FIXTURE);
  // PMTiles v3 header: the tile data offset is the little-endian uint64 at byte 56.
  const tileData = Number(bytes.readBigUInt64LE(56));
  const served: ReferenceRequests = {
    ranges: [],
    tiles: () => served.ranges.filter((r) => r === 'all' || Number(/^bytes=(\d+)/.exec(r)![1]) >= tileData),
  };
  await context.route(REFERENCE_ROUTE, async (route) => {
    const range = /^bytes=(\d+)-(\d*)$/.exec((await route.request().headerValue('range')) ?? '');
    served.ranges.push(range ? range[0] : 'all');
    const headers = { 'Content-Type': 'application/octet-stream', 'Accept-Ranges': 'bytes' };
    if (!range) return route.fulfill({ status: 200, headers, body: bytes });
    const start = Number(range[1]);
    const end = Math.min(range[2] ? Number(range[2]) : bytes.length - 1, bytes.length - 1);
    if (start >= bytes.length) return route.fulfill({ status: 416, headers: { 'Content-Range': `bytes */${bytes.length}` } });
    await route.fulfill({
      status: 206,
      headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${bytes.length}` },
      body: bytes.subarray(start, end + 1),
    });
  });
  return served;
}

// --- The raw Cliopatria fixture, read independently of the pipeline and the tiles ------------------

export interface Box {
  w: number;
  s: number;
  e: number;
  n: number;
}

type Ring = [number, number][];
interface RawRow {
  rk: string;
  agg: boolean;
  from: number;
  to: number;
  polygons: Ring[][];
}

/** The one member of a zip archive with stored sizes (Python's `zipfile.writestr`, deflate or stored). */
function unzipOnly(path: string): Buffer {
  const zip = readFileSync(path);
  expect(zip.readUInt32LE(0)).toBe(0x04034b50);
  const method = zip.readUInt16LE(8);
  const size = zip.readUInt32LE(18);
  const start = 30 + zip.readUInt16LE(26) + zip.readUInt16LE(28);
  expect(size).toBeGreaterThan(0);
  const data = zip.subarray(start, start + size);
  return method === 8 ? inflateRawSync(data) : Buffer.from(data);
}

let rawRows: RawRow[] | null = null;

/**
 * The committed Cliopatria fixture rows (`fixtures/raw/cliopatria/cliopatria.geojson.zip`). The row key is
 * `Name|FromYear|ToYear` with the name in NFC, as the label points' `rk` property (design 3.6).
 */
export function cliopatriaRows(): RawRow[] {
  if (rawRows) return rawRows;
  const doc = JSON.parse(unzipOnly('fixtures/raw/cliopatria/cliopatria.geojson.zip').toString('utf-8')) as {
    features: { properties: { Name: string; FromYear: number; ToYear: number }; geometry: { type: string; coordinates: unknown } }[];
  };
  rawRows = doc.features.map(({ properties: p, geometry: g }) => {
    const name = p.Name.normalize('NFC');
    return {
      rk: `${name}|${p.FromYear}|${p.ToYear}`,
      agg: name.startsWith('(') && name.endsWith(')'),
      from: p.FromYear,
      to: p.ToYear,
      polygons: (g.type === 'Polygon' ? [g.coordinates] : g.coordinates) as Ring[][],
    };
  });
  return rawRows;
}

function inRing([x, y]: [number, number], ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function crosses(a: [number, number], b: [number, number], c: [number, number], d: [number, number]): boolean {
  const o = (p: [number, number], q: [number, number], r: [number, number]) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b);
}

/** True when a polygon (outer ring plus holes) and the box share any area or boundary. */
function intersects(polygon: Ring[], b: Box): boolean {
  const corners: [number, number][] = [
    [b.w, b.s],
    [b.e, b.s],
    [b.e, b.n],
    [b.w, b.n],
  ];
  const inBox = ([x, y]: [number, number]) => x >= b.w && x <= b.e && y >= b.s && y <= b.n;
  for (const ring of polygon) {
    if (ring.some(inBox)) return true;
    for (let i = 0; i + 1 < ring.length; i++) {
      for (let k = 0; k < 4; k++) if (crosses(ring[i], ring[i + 1], corners[k], corners[(k + 1) % 4])) return true;
    }
  }
  // The box lies wholly inside the polygon: inside the outer ring and in no hole.
  const [outer, ...holes] = polygon;
  return inRing(corners[0], outer) && !holes.some((h) => inRing(corners[0], h));
}

/** Row keys of fixture rows valid in `year` (Cliopatria years are inclusive) whose geometry meets the box. */
export function rowsIn(year: number, box: Box): string[] {
  return cliopatriaRows()
    .filter((r) => r.from <= year && year <= r.to && r.polygons.some((p) => intersects(p, box)))
    .map((r) => r.rk)
    .sort();
}

export function grow(b: Box, d: number): Box {
  return { w: b.w - d, s: b.s - d, e: b.e + d, n: b.n + d };
}
