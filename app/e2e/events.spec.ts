import { expect, test, type Page } from '@playwright/test';
import { selectChunks, SpatiotemporalEngine, type Bbox } from '@diorama/engine';
import type { HistoricalEvent } from '@diorama/schema';
import { DENSITY_PATH, FILL, isChunkPath, jump, LABEL, mapIdle, pageErrors, politiesAt, REGION_DENSITY_PATH, rendered, serveStandins, setDate, shot, shownEra, STANDIN_ROUTE, standinFile } from './map-helpers';

/**
 * Issue #56: the engine runs in a same-origin module worker that answers numbered queries (design 3.7,
 * "Latest reply only"). Two data sources:
 * - The real fixture build (`npm run data:fixtures`, served at `/data/events/`) for AC-23, AC-25 and
 *   the world-zoom titles (#56 PR 3, "on the real fixture build" below). Their expected markers come
 *   from the served chunks, run through `SpatiotemporalEngine` with the map's own query.
 * - The stand-in chunks of `app/e2e/fixtures/events/` (re-encoded from the committed Wikidata fixtures
 *   by `python -m pipeline.standins`, with test values for `relevance`, `minZoom` and `domain`), served
 *   through a context route that also catches the worker's requests. They stay where the real build
 *   cannot prove the point: the worker's failure and staleness paths, which rewrite what the server
 *   answers; AC-5's city items, which the real build cannot show (no minZoom-10 item in Milan); a halo
 *   with a known hidden count; the EN and MUL fallback markers; and the globe horizon and layer order.
 *   The real build does prove AC-5's upper limit of 14 markers (#115), below.
 * The worker tests send queries through `window.__engine`. The drawing tests let the map send its own
 * queries from the camera, the date and the language, and read `window.__events` and the rendered
 * event layers.
 */

const EVENTS = STANDIN_ROUTE;
const WORLD = [-180, -85, 180, 85] as const;
type Query = { t: number; span: number; bbox: readonly number[]; zoom: number; cap: { lon: number; lat: number; radius: number } | null; lang: 'en' | 'it' };
type Load = { index: string; ready: boolean; failed: boolean; chunks: { key: string; state: string }[] };
type Reply = { seq: number; query: Query; markers: { id: string; title: string | null }[]; load: Load };
type EngineHandle = { query(q: Query): number; readonly sent: number; readonly reply: Reply | null };

const query = (t: number, extra: Partial<Query> = {}): Query => ({ t, span: 200, bbox: WORLD, zoom: 0, cap: null, lang: 'en', ...extra });
const file = standinFile;


/** Opens the app and waits for the map and the engine handle. Returns the URLs of the workers started. */
async function open(page: Page): Promise<string[]> {
  const workers: string[] = [];
  page.on('worker', (w) => workers.push(new URL(w.url()).pathname));
  await page.goto('/#t=1500&lang=en');
  await mapIdle(page);
  await page.waitForFunction(() => !!window.__engine, null, { timeout: 30_000 });
  // #154's first-idle region grid load sends one query; wait for it, so a test's burst starts on a quiet engine.
  const zoom = await page.evaluate(() => (window.__map as unknown as { getZoom(): number }).getZoom());
  expect(zoom, 'the grid query carries a region only below zoom 3').toBeLessThan(3);
  await page.waitForFunction(
    () => !!(window.__engine as unknown as { reply: { query: { region?: string | null } } | null }).reply?.query.region,
    null,
    { timeout: 10_000 },
  );
  return workers;
}

/** Sends queries in one task, as a burst, and returns the last `seq`. */
function send(page: Page, ...queries: Query[]): Promise<number> {
  return page.evaluate((qs) => {
    const engine = window.__engine as unknown as EngineHandle;
    let seq = 0;
    for (const q of qs) seq = engine.query(q);
    return seq;
  }, queries);
}

/** Waits for the applied reply to `seq` that `done` accepts, and returns it. */
async function replyTo(page: Page, seq: number, done: 'ready' | 'settled' = 'ready'): Promise<Reply> {
  await page.waitForFunction(
    ([s, d]) => {
      const r = (window.__engine as unknown as EngineHandle).reply;
      return !!r && r.seq === s && (d === 'settled' ? r.load.index !== 'loading' : r.load.ready);
    },
    [seq, done] as const,
    { timeout: 30_000 },
  );
  return page.evaluate(() => (window.__engine as unknown as EngineHandle).reply as Reply);
}

test('the engine worker starts from the map chunk and answers a query (#56)', async ({ page, context }, info) => {
  const errors = pageErrors(page);
  const served = await serveStandins(context);
  const workers = await open(page);
  // One worker is MapLibre's, the other the engine: a same-origin module Vite emits, not a blob: URL.
  await expect.poll(() => workers.filter((w) => /^\/assets\/engine\.worker-[\w-]+\.js$/.test(w)).length).toBe(1);

  const seq = await send(page, query(1500));
  const reply = await replyTo(page, seq);
  expect(reply.load).toMatchObject({ index: 'loaded', ready: true, failed: false });
  expect(reply.markers.length).toBeGreaterThan(0);
  expect(reply.markers.every((m) => typeof m.title === 'string' && !m.title.startsWith('wd:'))).toBe(true);
  // The worker's requests went through the route: the stand-ins answered them. The timeline's density
  // strip reads `events/density.json` from the page (#60); it is not an engine request.
  const paths = served.requests.map((r) => r.path).filter((p) => p !== DENSITY_PATH && p !== REGION_DENSITY_PATH);
  expect(paths[0]).toBe('events/index.json');
  expect(paths).toContain('events/1500-1550.json');
  expect(errors).toEqual([]);
  await shot(page, info, 'events-worker');
});

test('a burst of queries ends on the newest: the applied seq equals the sent seq (#56)', async ({ page, context }) => {
  // The first chunk answers late, so the burst arrives while loads are in flight.
  await serveStandins(context, async (path, n, route) => {
    if (path !== 'events/1450-1500.json' || n !== 1) return false;
    await new Promise((r) => setTimeout(r, 800));
    await route.fulfill({ status: 200, contentType: 'application/json', body: file('1450-1500.json') });
    return true;
  });
  await open(page);
  const first = await send(page, query(1450));
  const last = await send(page, query(1500), query(1525), query(1575));
  expect(last).toBe(first + 3);
  const reply = await replyTo(page, last);
  expect(reply.query.t).toBe(1575);
  // Nothing older lands afterwards.
  await page.waitForTimeout(1200);
  const after = await page.evaluate(() => {
    const e = window.__engine as unknown as EngineHandle;
    return { sent: e.sent, seq: e.reply?.seq, t: e.reply?.query.t };
  });
  expect(after).toEqual({ sent: last, seq: last, t: 1575 });
});

test('with no events/index.json the reply says failed, nothing throws, and the borders still draw (#56)', async ({ page, context }, info) => {
  const errors = pageErrors(page);
  await serveStandins(context, async (path, _n, route) => {
    if (path !== 'events/index.json') return false;
    await route.fulfill({ status: 404, body: 'not found' });
    return true;
  });
  await open(page);
  const reply = await replyTo(page, await send(page, query(1500)), 'settled');
  expect(reply.markers).toEqual([]);
  expect(reply.load).toMatchObject({ index: 'failed', ready: false, failed: true, chunks: [] });
  await expect.poll(async () => (await rendered(page, [FILL], 'id')).length, { timeout: 30_000 }).toBeGreaterThan(0);
  expect(errors).toEqual([]);
  await shot(page, info, 'events-no-index');
});

test('a stale index is fetched again, then the chunk against it, and the markers load (#56, design 3.7)', async ({ page, context }) => {
  // The first index is an older build's: it lists one record more for 1500-1550 than the chunk holds.
  const stale = JSON.parse(file('index.json')) as { records: { key: string; count: number }[] };
  for (const r of stale.records) if (r.key === '1500-1550') r.count += 1;
  const served = await serveStandins(context, async (path, n, route) => {
    if (path !== 'events/index.json' || n !== 1) return false;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(stale) });
    return true;
  });
  await open(page);
  const reply = await replyTo(page, await send(page, query(1500)));
  expect(reply.load.failed).toBe(false);
  expect(reply.load.chunks).toContainEqual(expect.objectContaining({ key: '1500-1550', state: 'loaded' }));
  // The index once more, and the chunk once more against it. That both bypass the HTTP cache cannot be
  // read here: with routes on, Playwright turns the browser cache off and a route sees the request before
  // the network stack adds its cache headers. `fetchJson.test.ts` proves `cache: 'reload'` reaches `fetch`.
  expect(served.requests.filter((r) => r.path === 'events/index.json').length).toBe(2);
  expect(served.requests.filter((r) => r.path === 'events/1500-1550.json').length).toBe(2);
});

// --- Drawing (#56 PR 2): the map's own queries, the markers, the halos and the titles -----------------

const LAYERS = { halo: 'event-halo', dot: 'event-dot', label: 'event-label' } as const;
type Marker = { id: string; lon: number; lat: number; hidden: number; title: string | null; titleLang: string | null; fallback: boolean };
type EventsState = { seq: number; sent: number; query: Query | null; focus: { start: number; end: number } | null; markers: Marker[]; load: Load | null; draws: number };
type Props = { id: string; hidden: number; rank: number; title?: string; marker?: string };
type MapLike = {
  queryRenderedFeatures(g?: unknown, o?: { layers: string[] }): { properties: Props }[];
  project(ll: [number, number]): { x: number; y: number };
  getLayersOrder(): string[];
};

// Stand-in IDs (the AC items of the fixture cut and the stand-in picks in `pipeline/standins.py`).
const EN_ONLY = 'wd:Q4187393#P571'; // of the chain languages only an English label; 1130
const MUL_ONLY = 'wd:Q103872#P571'; // only a `mul` label; 1686
const FAR_SIDE = 'wd:Q837829#P571'; // the stand-in at 1500 farthest from the world view centre (Melbourne)
const LAST_SUPPER = 'wd:Q128910#P571'; // Milan, 1490-1500, minZoom 8
const MARRIAGE = 'wd:Q2030685#P571'; // Milan (Brera), 1504, minZoom 10: a city item
const ITALY_BOX = { w: 6, s: 36, e: 19, n: 47.5 };
const MILAN_BOX = { w: 9.1, s: 45.42, e: 9.26, n: 45.52 };

/** The title map of a stand-in event, read from the files, never typed in. */
function titleOf(id: string): Record<string, string> {
  const index = JSON.parse(file('index.json')) as { records: { path: string }[] };
  for (const name of index.records.map((r) => r.path.replace(/^events\//, ''))) {
    const hit = (JSON.parse(file(name)) as { records: { id: string; title: Record<string, string> }[] }).records.find((r) => r.id === id);
    if (hit) return hit.title;
  }
  throw new Error(`no stand-in event ${id}`);
}

/** Opens the app on `hash` with the stand-ins served, and waits until the map's own query has its markers drawn. */
async function openAt(page: Page, hash: string): Promise<EventsState> {
  await page.goto(`/#${hash}`);
  await mapIdle(page);
  return settled(page);
}

/**
 * Waits until the newest query has a settled reply, for the date or zoom in `want` when given, then for
 * an idle frame that draws it.
 */
async function settled(page: Page, want: { t?: number; zoom?: number; cap?: boolean } = {}): Promise<EventsState> {
  await page.waitForFunction(
    (w) => {
      const e = window.__events as unknown as EventsState | undefined;
      if (!e || !e.load || !e.query || e.seq !== e.sent || e.load.index === 'loading') return false;
      if (e.load.index === 'loaded' && !e.load.ready && !e.load.failed) return false;
      return (w.t === undefined || e.query.t === w.t) && (w.zoom === undefined || e.query.zoom === w.zoom)
        && (w.cap === undefined || (e.query.cap !== null) === w.cap);
    },
    want,
    { timeout: 30_000 },
  );
  await mapIdle(page);
  return page.evaluate(() => JSON.parse(JSON.stringify(window.__events)) as EventsState);
}

/** The `properties` of the features drawn on an event layer, optionally inside a lng/lat box. */
function drawn(page: Page, layer: string, box?: { w: number; s: number; e: number; n: number }): Promise<Props[]> {
  return page.evaluate(
    ([l, b]) => {
      const map = window.__map as unknown as MapLike;
      let geometry: unknown;
      if (b) {
        const pts = [[b.w, b.s], [b.w, b.n], [b.e, b.s], [b.e, b.n]].map((c) => map.project(c as [number, number]));
        geometry = [[Math.min(...pts.map((p) => p.x)), Math.min(...pts.map((p) => p.y))], [Math.max(...pts.map((p) => p.x)), Math.max(...pts.map((p) => p.y))]];
      }
      const fs = geometry ? map.queryRenderedFeatures(geometry, { layers: [l] }) : map.queryRenderedFeatures(undefined, { layers: [l] });
      const seen = new Map<string, Props>();
      for (const f of fs) seen.set(f.properties.id, f.properties);
      return [...seen.values()];
    },
    [layer, box ?? null] as const,
  );
}

const ids = (ps: Props[]) => ps.map((p) => p.id).sort();

/** The great-circle distance from a cap's centre to a marker, in degrees of arc. */
function arc(c: { lon: number; lat: number }, m: { lon: number; lat: number }): number {
  const r = Math.PI / 180;
  const cos = Math.sin(c.lat * r) * Math.sin(m.lat * r) + Math.cos(c.lat * r) * Math.cos(m.lat * r) * Math.cos((m.lon - c.lon) * r);
  return Math.acos(Math.max(-1, Math.min(1, cos))) / r;
}

/**
 * The markers with no dark dot pixel at their projected point in a screenshot. The dot is ink (#2b2621)
 * with a 4.2 px radius, so a 3 × 3 CSS px square at its centre holds a pixel darker than any map tone.
 */
async function undrawnDots(page: Page, markers: Marker[]): Promise<string[]> {
  const points = await page.evaluate((ms) => {
    const map = window.__map as unknown as MapLike;
    return ms.map((m) => ({ id: m.id, ...map.project([m.lon, m.lat]) }));
  }, markers);
  const png = (await page.screenshot()).toString('base64');
  const viewport = page.viewportSize()!;
  // Decoded in a blank page, so the app's own content security policy plays no part.
  const blank = await page.context().newPage();
  try {
    return await blank.evaluate(
      async ([data, pts, width]) => {
        const img = new Image();
        img.src = `data:image/png;base64,${data}`;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        const scale = img.width / width;
        const dark = (x: number, y: number) => {
          const px = ctx.getImageData(Math.round((x - 1) * scale), Math.round((y - 1) * scale), Math.max(1, Math.round(3 * scale)), Math.max(1, Math.round(3 * scale))).data;
          for (let i = 0; i < px.length; i += 4) if (px[i] + px[i + 1] + px[i + 2] < 3 * 70) return true;
          return false;
        };
        return pts.filter((p) => !dark(p.x, p.y)).map((p) => p.id);
      },
      [png, points, viewport.width] as const,
    );
  } finally {
    await blank.close();
  }
}
const inBox = (m: Marker, b: { w: number; s: number; e: number; n: number }) => m.lon >= b.w && m.lon <= b.e && m.lat >= b.s && m.lat <= b.n;

test.describe('event markers (#56 PR 2)', () => {
  test.beforeEach(async ({ context }) => {
    await serveStandins(context);
  });

  test('about a dozen markers at 1500, more for Italy and again for Milan; city items only at city zoom (AC-5)', async ({ page }, info) => {
    const errors = pageErrors(page);
    const world = await openAt(page, 't=1500&s=200&p=flat&lang=en');
    // About a dozen on a wide screen. A phone's world view holds far fewer 128 px density cells (on the
    // Pixel 7 profile, 5 markers), so there it only has some, and never more than a dozen and a bit.
    const wide = page.viewportSize()!.width >= 1024;
    expect(world.markers.length).toBeGreaterThanOrEqual(wide ? 10 : 1);
    expect(world.markers.length).toBeLessThanOrEqual(14);
    expect(ids(await drawn(page, LAYERS.dot))).toEqual(world.markers.map((m) => m.id).sort());
    expect((await drawn(page, LAYERS.label)).length).toBeGreaterThan(0);
    expect(world.markers.some((m) => m.id === MARRIAGE)).toBe(false);
    await shot(page, info, 'events-1-world');

    await jump(page, [12.5, 42], 5);
    const italy = await settled(page, { zoom: 5 });
    expect(italy.markers.filter((m) => inBox(m, ITALY_BOX)).length).toBeGreaterThan(world.markers.filter((m) => inBox(m, ITALY_BOX)).length);
    expect(italy.markers.some((m) => m.id === MARRIAGE)).toBe(false);
    await shot(page, info, 'events-1-italy');

    // Between The Last Supper and Brera, at a zoom where the phone's narrow map holds both.
    await jump(page, [9.1795, 45.4693], 13);
    const milan = await settled(page, { zoom: 13 });
    expect(milan.markers.map((m) => m.id)).toContain(LAST_SUPPER);
    expect(milan.markers.filter((m) => inBox(m, MILAN_BOX)).length).toBeGreaterThan(italy.markers.filter((m) => inBox(m, MILAN_BOX)).length);
    expect(ids(await drawn(page, LAYERS.dot))).toContain(MARRIAGE);
    expect(errors).toEqual([]);
    await shot(page, info, 'events-1-milan');
  });

  test('a marker that hides others has a halo wider than its dot (PRD-EVT-04)', async ({ page }, info) => {
    // Centred on The Last Supper, so the phone's narrow map shows it too.
    const state = await openAt(page, 't=1500&s=200&c=9.1708,45.4667&z=14&p=flat&lang=en');
    const hiding = state.markers.find((m) => m.id === LAST_SUPPER);
    expect(hiding?.hidden).toBeGreaterThan(0);
    expect(ids(await drawn(page, LAYERS.halo))).toContain(LAST_SUPPER);
    // 7 px from the centre: outside the dot (4.2 px plus a 1.5 px stroke), inside the halo (at least 8 px).
    const hits = await page.evaluate(([lon, lat]) => {
      const map = window.__map as unknown as MapLike;
      const p = map.project([lon, lat]);
      const at = (dx: number, layer: string) => map.queryRenderedFeatures([p.x + dx, p.y], { layers: [layer] }).length;
      return { dotCentre: at(0, 'event-dot'), dotAt7: at(7, 'event-dot'), haloAt7: at(7, 'event-halo') };
    }, [hiding!.lon, hiding!.lat] as const);
    expect(hits).toEqual({ dotCentre: 1, dotAt7: 0, haloAt7: 1 });
    await shot(page, info, 'events-4-halo');
  });

  test('in Italian, an English-only title shows the EN marker and a mul-only title shows MUL (design 3.10)', async ({ page }, info) => {
    // Each camera faces its event, so the phone's narrow map shows it too.
    await openAt(page, 't=1130&s=200&c=-77,38.9&z=3&p=flat&lang=it');
    const en = (await drawn(page, LAYERS.label)).find((p) => p.id === EN_ONLY);
    expect(en).toMatchObject({ title: titleOf(EN_ONLY).en, marker: ' EN' });
    await shot(page, info, 'events-6-en-marker');
    await setDate(page, '1686');
    await jump(page, [122.3, 13.6], 3);
    await settled(page, { t: 1686, zoom: 3 });
    const mul = (await drawn(page, LAYERS.label)).find((p) => p.id === MUL_ONLY);
    expect(mul).toMatchObject({ title: titleOf(MUL_ONLY).mul, marker: ' MUL' });
    for (const p of await drawn(page, LAYERS.label)) expect(p.title).not.toMatch(/^wd:Q/);
    await shot(page, info, 'events-6-mul-marker');
  });

  test('on the globe the far side is left out and every marker in the reply renders; facing it on the flat map it is in (#56 horizon)', async ({ page }, info) => {
    const globe = await openAt(page, 't=1500&s=200&lang=en');
    const cap = globe.query!.cap!;
    // The cap is the visible disc, read from the camera: less than a hemisphere.
    expect(cap.radius).toBeGreaterThan(30);
    expect(cap.radius).toBeLessThan(90);
    expect(globe.markers.map((m) => m.id)).not.toContain(FAR_SIDE);
    expect(globe.markers.length).toBeGreaterThan(0);
    // Every marker of the reply is drawn on the disc: a dark dot pixel at its projected point. On the
    // globe `queryRenderedFeatures` misses circles, so the screenshot pixels are the proof.
    const missing = await undrawnDots(page, globe.markers);
    expect(missing).toEqual([]);
    await shot(page, info, 'events-7-globe');
    // The cap does the work: the map's own reply holds no marker past the cap, and the same query with no
    // cap, sent through the worker handle, holds at least one.
    expect(globe.markers.filter((m) => arc(cap, m) > cap.radius).map((m) => m.id)).toEqual([]);
    const seq = await send(page, { ...globe.query!, cap: null });
    const uncapped = await replyTo(page, seq);
    expect(uncapped.markers.filter((m) => arc(cap, m as Marker) > cap.radius).length).toBeGreaterThan(0);

    await page.goto('about:blank');
    // The same event is drawn where the camera faces it: on the flat map over Australia. (At the flat
    // world view it is not, for relevance: a dozen better-ranked events fill the map before it.)
    const flat = await openAt(page, 't=1500&s=200&c=145,-30&z=3&p=flat&lang=en');
    expect(flat.query?.cap).toBeNull();
    expect(flat.markers.map((m) => m.id)).toContain(FAR_SIDE);
    expect(await undrawnDots(page, flat.markers)).toEqual([]);
    await shot(page, info, 'events-7-flat');
  });

  test('switching between flat and globe sends a query: a cap on the globe, none on the flat map (#56 horizon)', async ({ page }, info) => {
    const flat = await openAt(page, 't=1500&s=200&p=flat&lang=en');
    expect(flat.query?.cap).toBeNull();
    // The camera does not move; only the projection changes.
    await page.getByRole('button', { name: 'Globe', exact: true }).click();
    const globe = await settled(page, { cap: true });
    expect(globe.seq).toBeGreaterThan(flat.seq);
    const cap = globe.query!.cap!;
    expect(cap.radius).toBeLessThanOrEqual(90);
    expect(globe.markers.length).toBeGreaterThan(0);
    expect(globe.markers.filter((m) => arc(cap, m) > cap.radius).map((m) => m.id)).toEqual([]);
    await shot(page, info, 'events-projection-globe');
    await page.getByRole('button', { name: 'Flat map', exact: true }).click();
    const back = await settled(page, { cap: false });
    expect(back.seq).toBeGreaterThan(globe.seq);
    expect(back.query?.cap).toBeNull();
    await shot(page, info, 'events-projection-flat');
  });

  test('after an era crossing at 1500 the event layers are still the last layers', async ({ page }, info) => {
    await openAt(page, 't=1499&s=200&c=15,42&z=3.2&p=flat&lang=en');
    await setDate(page, '1500');
    await politiesAt(page, 1500);
    await settled(page, { t: 1500 });
    const order = await page.evaluate(() => (window.__map as unknown as MapLike).getLayersOrder());
    // Halo and dot last, under only the selected event's ring (#57); the titles directly under the shown
    // polity names, so the names win collisions.
    const shown = (await shownEra(page))!;
    expect(shown).toBe(1500);
    expect(order.slice(-3)).toEqual([LAYERS.halo, LAYERS.dot, 'selected-item']);
    expect(order[order.indexOf(`polity-label@${shown}`) - 1]).toBe(LAYERS.label);
    await shot(page, info, 'events-crossing-order');
  });
});

// --- On the real fixture build (#56 PR 3): no route, the app reads the pipeline's own events/ ------------

// IDs of the real build (`app/public/data/events/`). Their titles and dates are read from the served
// chunks, never typed in.
const ITALIAN_WARS = 'wd:Q273348'; // P580 1494, P582 1559 (AC-23)
const ST_JOHNS = 'wd:Q2082#P571'; // English title with an apostrophe, 1497 (AC-25)
const SLAVE_TRADE = 'wd:Q10701282'; // 1526 to 1868, centred in the Atlantic: in view at 1800 on the globe and the flat map

type Built = { index: Parameters<typeof selectChunks>[0]; events: HistoricalEvent[] };
let built: Built | null = null;

/** The served events/ of the real build: its index and every record of every chunk. */
async function servedBuild(page: Page): Promise<Built> {
  if (built) return built;
  const index = (await (await page.request.get('/data/events/index.json')).json()) as { records: Built['index'] };
  const events: HistoricalEvent[] = [];
  for (const r of index.records) {
    const res = await page.request.get(`/data/${r.path}`);
    expect(res.status(), r.path).toBe(200);
    events.push(...((await res.json()) as { records: HistoricalEvent[] }).records);
  }
  expect(events.length).toBeGreaterThan(0);
  built = { index: index.records, events };
  return built;
}

/** The markers `SpatiotemporalEngine` gives for the map's own query on the whole served build, sorted by ID. */
function expectedIds(events: HistoricalEvent[], q: Query): string[] {
  const result = new SpatiotemporalEngine(events).query({ t: q.t, span: q.span, bbox: q.bbox as unknown as Bbox, zoom: q.zoom, ...(q.cap ? { cap: q.cap } : {}) });
  return result.markers.map((m) => m.event.id).sort();
}

/**
 * The built events the map's query discloses, counted apart from the engine: unique IDs with a point
 * inside the bbox, meeting the focus window (half-open), dated to at most half the window, with
 * `minZoom` at most the zoom. Only for a flat query whose bbox does not cross the antimeridian.
 */
function disclosed(events: HistoricalEvent[], q: Query, focus: { start: number; end: number }): string[] {
  const [w, s, e, n] = q.bbox;
  expect(q.cap).toBeNull();
  expect(w >= -180 && e <= 180 && w < e).toBe(true);
  const out = new Set<string>();
  for (const ev of events) {
    if (ev.geometry.type !== 'Point') continue;
    const [lon, lat] = ev.geometry.coordinates as [number, number];
    const end = ev.interval.end ?? Infinity;
    if (lon >= w && lon <= e && lat >= s && lat <= n && ev.interval.start < focus.end && focus.start < end
      && ev.precisionYears <= q.span / 2 && ev.minZoom <= q.zoom) out.add(ev.id);
  }
  return [...out];
}

/** The English title of a built event, as the chunk holds it. */
function builtTitle(events: HistoricalEvent[], id: string): string {
  const hit = events.find((e) => e.id === id);
  if (!hit) throw new Error(`${id} is not in the real build`);
  return (hit.title as Record<string, string>).en;
}

test.describe('on the real fixture build (#56 PR 3)', () => {
  test('the Italian Wars show at 1550 with a 20-year window; a 5,000-year window loads only the chunks around the needle (AC-23)', async ({ page, context }, info) => {
    const requests: string[] = [];
    context.on('request', (r) => {
      const m = /\/data\/(events\/[^?#]+)/.exec(r.url());
      if (m) requests.push(m[1]);
    });
    const { index, events } = await servedBuild(page);
    const state = await openAt(page, 't=1550&s=20&c=14,42&z=5&p=flat&lang=en');
    const expected = expectedIds(events, state.query!);
    expect(expected).toContain(ITALIAN_WARS);
    expect(state.markers.map((m) => m.id).sort()).toEqual(expected);
    expect(ids(await drawn(page, LAYERS.dot))).toEqual(expected);
    await shot(page, info, 'events-2-italian-wars');

    requests.length = 0;
    await page.goto('about:blank');
    const wide = await openAt(page, 't=1300&s=5000&p=flat&lang=en');
    expect(wide.query?.span).toBeGreaterThanOrEqual(5000);
    const sel = selectChunks(index, wide.focus!);
    const wanted = [...sel.focus, ...sel.long, ...sel.neighbours].map((c) => c.path).sort();
    const far = index.map((c) => c.path).filter((p) => !wanted.includes(p));
    expect(far.length).toBeGreaterThan(0);
    // The neighbour chunks wait for the first map (#240), so on a busy machine their requests follow the settled reply.
    await expect.poll(() => [...new Set(requests.filter(isChunkPath))].sort(), { timeout: 30_000 }).toEqual(wanted);
    expect(wide.load!.chunks.map((c) => `events/${c.key}.json`).sort()).toEqual(wanted);
    await shot(page, info, 'events-2-wide-window');
  });

  test('the desktop world view at 1500 holds at most 14 markers, each drawn, and the halos count every disclosed event (AC-5, #115)', async ({ page }, info) => {
    // A phone's world view holds fewer 128 px cells, so it has fewer markers than the limit (#115 Q1).
    test.skip(page.viewportSize()!.width < 1024, 'the desktop world view');
    const { events } = await servedBuild(page);
    const state = await openAt(page, 't=1500&s=200&p=flat&lang=en');
    const q = state.query!;
    expect(q.zoom).toBe(2);
    console.log(`[events ${info.project.name}] world z2 at 1500 on the fixture build: ${state.markers.length} markers, ${state.markers.reduce((n, m) => n + m.hidden, 0)} hidden`);
    // 18 before the limit (#56, #114).
    expect(state.markers.length).toBeLessThanOrEqual(14);
    expect(state.markers.length).toBeGreaterThanOrEqual(10);
    expect(state.markers.map((m) => m.id).sort()).toEqual(expectedIds(events, q));
    expect(ids(await drawn(page, LAYERS.dot))).toEqual(state.markers.map((m) => m.id).sort());
    expect(ids(await drawn(page, LAYERS.halo))).toEqual(state.markers.filter((m) => m.hidden > 0).map((m) => m.id).sort());
    // A dropped marker's events join a kept marker's halo, so markers plus hidden still count every disclosed event.
    expect(state.markers.reduce((n, m) => n + 1 + m.hidden, 0)).toBe(disclosed(events, q, state.focus!).length);
    await shot(page, info, 'events-limit-1500');
  });

  test("a title with an apostrophe reads ' on the map (AC-25)", async ({ page }, info) => {
    const { events } = await servedBuild(page);
    const title = builtTitle(events, ST_JOHNS);
    expect(title).toContain("'");
    const state = await openAt(page, 't=1500&s=200&c=-52.71,47.56&z=8&p=flat&lang=en');
    expect(state.markers.map((m) => m.id).sort()).toEqual(expectedIds(events, state.query!));
    const label = (await drawn(page, LAYERS.label)).find((p) => p.id === ST_JOHNS);
    expect(label?.title).toBe(title);
    await shot(page, info, 'events-3-apostrophe');
  });
});

test.describe('event labels and polity names at world zoom (#56 review condition)', () => {
  for (const year of [1500, 1800]) {
    test(`event labels push no polity name off at ${year}`, async ({ page, context }, info) => {
      // First without events (no index), then with the real build's: the same polity names must be drawn.
      await context.route(EVENTS, (route) => route.fulfill({ status: 404, body: 'not found' }));
      await openAt(page, `t=${year}&s=200&lang=en`);
      const without = await rendered(page, [LABEL], 'n');
      await shot(page, info, `events-world-${year}-without`);
      await context.unroute(EVENTS);
      const { events } = await servedBuild(page);
      await page.goto('about:blank');
      const state = await openAt(page, `t=${year}&s=200&lang=en`);
      const withEvents = await rendered(page, [LABEL], 'n');
      const labels = await drawn(page, LAYERS.label);
      await shot(page, info, `events-world-${year}-with`);
      console.log(`[events ${info.project.name}] ${year}: ${state.markers.length} markers, ${labels.length} event labels; polity names ${without.length} without, ${withEvents.length} with`);
      // Label points carry their own names: an undefined one would make the comparison vacuous (#107 review).
      expect([...without, ...withEvents].filter((n) => n === 'undefined')).toEqual([]);
      expect(withEvents).toEqual(without);
      // The map's markers are the engine's answer on the whole build, and each is drawn on the globe.
      expect(state.markers.map((m) => m.id).sort()).toEqual(expectedIds(events, state.query!));
      expect(await undrawnDots(page, state.markers)).toEqual([]);
      if (year === 1500) {
        // At 1500 the fixture world view has polity names (11 on desktop) for the titles to compete with.
        expect(without.length).toBeGreaterThan(0);
        expect(state.markers.length).toBeGreaterThan(0);
      } else {
        // At 1800 the fixtures hold only 4 small polities (Palembang, Banjar, Ragusa, Andorra), all below
        // the label size at world zoom, so the names above compare nothing. The check that can fail: the
        // Atlantic slave trade, one of the 4 built events in the 1795-1805 focus window, has a marker
        // and its built title on the map.
        expect(state.markers.map((m) => m.id)).toContain(SLAVE_TRADE);
        expect(labels.find((p) => p.id === SLAVE_TRADE)?.title).toBe(builtTitle(events, SLAVE_TRADE));
      }
    });
  }
});
