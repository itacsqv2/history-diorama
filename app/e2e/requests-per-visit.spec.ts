import { expect, test, type Page, type Request } from '@playwright/test';
import { jump, MAP_CLOSED, mapIdle, politiesAt, setDate } from './map-helpers';
import { openPanel } from './lists-helpers';

/**
 * Requests per visit (issue #278, M7 step 4). Opt-in: the spec is skipped unless `DIORAMA_MEASURE_REQUESTS=1`, so
 * the normal e2e run is unchanged. Run it on the full data (`npm run data`), never on fixtures:
 *
 *   DIORAMA_MEASURE_REQUESTS=1 npx playwright test app/e2e/requests-per-visit.spec.ts --project=desktop --project=mobile
 *
 * On Cloudflare every `/data/*` request goes through the Pages Function that reads the private R2 bucket, and each
 * one counts against the 100,000 Function requests a day of Workers Free (docs/COSTS.md). The spec counts the
 * requests whose URL path starts with `/data/` in three visits and the bytes of their response bodies:
 *
 * - journey: the PRODUCT.md journey in one page load (world at 1500, Europe, Italy, Milan, search to the church,
 *   1450 to 1550, Meanwhile, deep time at 270 Ma and back);
 * - phone: open, scrub the timeline, tap (click on desktop) an event;
 * - deep: open, then four deep-time dates.
 *
 * Each visit runs RUNS times, each on a fresh browser context (empty HTTP cache), so every run is a first visit.
 * The page is served by the gzip static host (PW_PORT + 500), which applies the `vercel.json` cache headers and
 * compresses text like the production host, so the byte counts are transfer sizes. Requests come from the context,
 * so the engine worker's requests count too. A request counts when the browser sends it: a cache hit the browser
 * reports anyway would add to the count, which keeps the figure on the safe side.
 */

const RUNS = 3;
const GZIP_PORT = Number(process.env.PW_PORT ?? 4173) + 500;
const EUROPE: [number, number] = [14, 48];
const ITALY: [number, number] = [10.25, 45.25];
const MILAN: [number, number] = [9.17111, 45.46583];
const SMG = 'wd:Q244952';

test.skip(!process.env.DIORAMA_MEASURE_REQUESTS, 'opt-in measurement: set DIORAMA_MEASURE_REQUESTS=1 (full data only)');
test.use({ baseURL: `http://localhost:${GZIP_PORT}` });

interface Result {
  visit: string;
  project: string;
  run: number;
  requests: number;
  unique: number;
  json: number;
  pmtiles: number;
  bytes: number;
  byFolder: Record<string, number>;
}

const results: Result[] = [];

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** Counts the `/data/` requests of a page's context until `finish()`. */
function recorder(page: Page) {
  const seen: { url: string; range: string; bytes: Promise<number> }[] = [];
  let pending = 0;
  const onRequest = (req: Request) => {
    const u = new URL(req.url());
    if (!u.pathname.startsWith('/data/')) return;
    pending++;
    const done = (async () => {
      const res = await req.response().catch(() => null);
      if (!res) return 0;
      await res.finished().catch(() => undefined);
      return (await req.sizes().catch(() => ({ responseBodySize: 0 }))).responseBodySize;
    })();
    seen.push({ url: u.pathname, range: req.headers()['range'] ?? '', bytes: done });
    void done.finally(() => pending--);
  };
  page.context().on('request', onRequest);
  return {
    /** Waits until no `/data/` request has been in flight for 600 ms. */
    async quiet() {
      if (!(await page.getByTestId('cosmos').isVisible())) await mapIdle(page);
      for (let calm = 0; calm < 3; ) {
        await page.waitForTimeout(200);
        calm = pending === 0 ? calm + 1 : 0;
      }
    },
    async finish(visit: string, project: string, run: number): Promise<Result> {
      page.context().off('request', onRequest);
      const bytes = await Promise.all(seen.map((s) => s.bytes));
      const folder = (p: string) => (p.split('/').length > 3 ? p.split('/').slice(0, 3).join('/') : p);
      const byFolder: Record<string, number> = {};
      for (const s of seen) byFolder[folder(s.url)] = (byFolder[folder(s.url)] ?? 0) + 1;
      return {
        visit,
        project,
        run,
        requests: seen.length,
        unique: new Set(seen.map((s) => `${s.url}|${s.range}`)).size,
        json: seen.filter((s) => s.url.endsWith('.json')).length,
        pmtiles: seen.filter((s) => s.url.endsWith('.pmtiles')).length,
        bytes: bytes.reduce((a, b) => a + b, 0),
        byFolder,
      };
    },
  };
}

/** The measurement means nothing on fixtures: fail unless the build serves the full snapshot output. */
async function requireFullData(page: Page): Promise<void> {
  const doc = (await (await page.request.get('/data/sources.json')).json()) as { records: { changes?: string[] }[] };
  expect(doc.records.length).toBeGreaterThan(0);
  expect(doc.records.some((s) => s.changes?.includes('fixture_cut')), 'this build serves fixtures; run npm run data first').toBe(false);
}

async function typeDate(page: Page, text: string): Promise<void> {
  await page.getByTestId('timeline-date').click();
  const input = page.getByTestId('timeline-date-input');
  await input.fill(text);
  await input.press('Enter');
}

/** The drawn event marker nearest the map's clear centre, in page pixels. */
async function nearestMarker(page: Page): Promise<{ x: number; y: number }> {
  await page.waitForFunction(() => {
    const e = window.__events as unknown as { seq: number; sent: number; load: { index: string; ready: boolean; failed: boolean } | null; markers: unknown[] } | undefined;
    return !!e && !!e.load && e.seq === e.sent && e.load.index !== 'loading' && e.load.ready && e.markers.length > 0;
  }, null, { timeout: 30_000 });
  await mapIdle(page);
  return page.evaluate(() => {
    const map = window.__map as unknown as { project(ll: [number, number]): { x: number; y: number }; getCanvas(): HTMLCanvasElement };
    const canvas = map.getCanvas().getBoundingClientRect();
    const markers = (window.__events as unknown as { markers: { lon: number; lat: number }[] }).markers;
    const centre = { x: canvas.width / 2, y: canvas.height / 3 };
    const ranked = markers
      .map((m) => map.project([m.lon, m.lat]))
      .filter((p) => p.x > 20 && p.y > 20 && p.x < canvas.width - 20 && p.y < canvas.height * 0.5)
      .sort((a, b) => Math.hypot(a.x - centre.x, a.y - centre.y) - Math.hypot(b.x - centre.x, b.y - centre.y));
    return { x: canvas.left + ranked[0].x, y: canvas.top + ranked[0].y };
  });
}

const VISITS: Record<string, (page: Page, phone: boolean, quiet: () => Promise<void>) => Promise<void>> = {
  journey: async (page, phone, quiet) => {
    await page.goto('/#t=1500&lang=en');
    await quiet();
    await politiesAt(page, 1500);
    await jump(page, EUROPE, 3.2);
    await quiet();
    await jump(page, ITALY, 5.6);
    await quiet();
    await jump(page, MILAN, 13);
    await quiet();
    if (phone) await page.getByTestId('search-toggle').click();
    const input = page.getByTestId('search-input');
    await input.focus();
    await input.pressSequentially('santa maria delle', { delay: 30 });
    await page.locator(`[data-testid="search-option"][data-id="${SMG}"]`).click();
    await expect(page.getByTestId('event-title')).toBeFocused({ timeout: 30_000 });
    await quiet();
    for (const year of ['1450', '1525', '1550']) {
      await setDate(page, year);
      await quiet();
    }
    await page.getByTestId('event-clear').click();
    await openPanel(page);
    await expect(page.getByTestId('list-meanwhile').getByTestId('list-row').first()).toBeVisible({ timeout: 30_000 });
    await quiet();
    await typeDate(page, '270 Ma');
    await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-renderer', 'paleogeography');
    await quiet();
    await typeDate(page, '1500');
    await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-renderer', 'political');
    await quiet();
  },
  phone: async (page, phone, quiet) => {
    await page.goto('/#t=1500&lang=en');
    await quiet();
    const axis = page.getByTestId('timeline-axis');
    await axis.focus();
    for (const key of ['PageDown', 'PageDown', 'PageUp', 'PageUp', 'ArrowRight', 'ArrowLeft']) {
      await page.keyboard.press(key);
      await quiet();
    }
    await jump(page, ITALY, 5.6);
    const at = await nearestMarker(page);
    if (phone) await page.touchscreen.tap(at.x, at.y);
    else await page.mouse.click(at.x, at.y);
    await expect(page.getByTestId('event-title')).toBeVisible({ timeout: 30_000 });
    await quiet();
  },
  deep: async (page, _phone, quiet) => {
    await page.goto('/#t=1500&lang=en');
    await quiet();
    for (const [text, renderer] of [['270 Ma', 'paleogeography'], ['66 Ma', 'paleogeography'], ['540 Ma', 'paleogeography'], ['9 Ga', 'cosmos']] as const) {
      await typeDate(page, text);
      if (renderer === 'cosmos') await expect(page.getByTestId('cosmos')).toBeVisible(MAP_CLOSED);
      else await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-renderer', renderer);
      await quiet();
    }
  },
};

for (const visit of Object.keys(VISITS)) {
  for (let run = 1; run <= RUNS; run++) {
    test(`${visit} visit, run ${run}`, async ({ page }, info) => {
      test.skip(info.project.name === 'desktop-gpu', 'the count does not depend on the renderer; desktop and mobile run it');
      test.setTimeout(240_000);
      const phone = info.project.name === 'mobile';
      await requireFullData(page);
      const rec = recorder(page);
      await VISITS[visit](page, phone, rec.quiet);
      const r = await rec.finish(visit, info.project.name, run);
      results.push(r);
      console.log(`[requests ${r.project} ${r.visit} run ${r.run}] ${JSON.stringify(r)}`);
      expect(r.requests).toBeGreaterThan(0);
    });
  }
}

test.afterAll(() => {
  for (const key of new Set(results.map((r) => `${r.project} ${r.visit}`))) {
    const rs = results.filter((r) => `${r.project} ${r.visit}` === key);
    const n = (f: (r: Result) => number) => `${median(rs.map(f))} / ${Math.max(...rs.map(f))}`;
    console.log(`[requests summary] ${key}: runs ${rs.length}, requests median/max ${n((r) => r.requests)}, unique ${n((r) => r.unique)}, json ${n((r) => r.json)}, pmtiles ${n((r) => r.pmtiles)}, KB ${n((r) => Math.round(r.bytes / 1000))}`);
  }
});
