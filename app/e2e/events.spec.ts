import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';
import { FILL, mapIdle, pageErrors, rendered, shot } from './map-helpers';

/**
 * Issue #56, slice 2: the engine runs in a same-origin module worker that answers numbered queries
 * (design 3.7, "Latest reply only"). #53 has not published `events/` yet, so these tests serve the
 * stand-in chunks of `app/e2e/fixtures/events/` (re-encoded from the committed Wikidata fixtures by
 * `python -m pipeline.standins`) through a context route, which also catches the worker's requests.
 * Queries go through `window.__engine`; the map's own queries and the markers come in PR 2.
 */

const STANDINS = join(import.meta.dirname, 'fixtures', 'events');
const EVENTS = '**/data/events/**';
const WORLD = [-180, -85, 180, 85] as const;
type Query = { t: number; span: number; bbox: readonly number[]; zoom: number; cap: null; lang: 'en' | 'it' };
type Load = { index: string; ready: boolean; failed: boolean; chunks: { key: string; state: string }[] };
type Reply = { seq: number; query: Query; markers: { id: string; title: string | null }[]; load: Load };
type EngineHandle = { query(q: Query): number; readonly sent: number; readonly reply: Reply | null };

const query = (t: number, extra: Partial<Query> = {}): Query => ({ t, span: 200, bbox: WORLD, zoom: 0, cap: null, lang: 'en', ...extra });
const file = (name: string): string => readFileSync(join(STANDINS, name), 'utf8');

interface Served {
  /** Paths under `/data/`, in request order. */
  requests: { path: string }[];
}

/**
 * Serves the stand-ins at `/data/events/`. `override` may answer a path itself; `n` counts that path's
 * requests from 1.
 */
async function serveStandins(context: BrowserContext, override?: (path: string, n: number, route: Route) => Promise<boolean>): Promise<Served> {
  const served: Served = { requests: [] };
  await context.route(EVENTS, async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/data\//, '');
    served.requests.push({ path });
    const n = served.requests.filter((r) => r.path === path).length;
    if (override && (await override(path, n, route))) return;
    const name = path.replace(/^events\//, '');
    try {
      await route.fulfill({ status: 200, contentType: 'application/json', body: file(name) });
    } catch {
      await route.fulfill({ status: 404, body: 'not found' });
    }
  });
  return served;
}

/** Opens the app and waits for the map and the engine handle. Returns the URLs of the workers started. */
async function open(page: Page): Promise<string[]> {
  const workers: string[] = [];
  page.on('worker', (w) => workers.push(new URL(w.url()).pathname));
  await page.goto('/#t=1500&lang=en');
  await mapIdle(page);
  await page.waitForFunction(() => !!window.__engine, null, { timeout: 30_000 });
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
  // The worker's requests went through the route: the stand-ins answered them.
  const paths = served.requests.map((r) => r.path);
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
