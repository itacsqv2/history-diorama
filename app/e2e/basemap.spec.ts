import { expect, test, type Page } from '@playwright/test';
import { mapIdle } from './map-helpers';

/**
 * Issue #240: a world view starts with a coarse land outline (`land.lo.geojson`) and empty lakes and rivers, and
 * loads the full basemap once a polity archive shows. A link at zoom 4 or closer starts with the full files.
 */

const BASEMAP = '/data/basemap/';

interface Seen {
  file: string;
  /** Epoch milliseconds the request started, by the browser's clock. */
  start: number;
}

/** Every basemap request of the page and its worker, in the order they started. */
function watchBasemap(page: Page): { seen: Seen[]; settled(): Promise<void>; waitFor(count: number): Promise<void> } {
  const seen: Seen[] = [];
  const pending: Promise<void>[] = [];
  page.context().on('requestfinished', (request) => {
    const path = new URL(request.url()).pathname;
    if (!path.startsWith(BASEMAP)) return;
    pending.push(Promise.resolve().then(() => void seen.push({ file: path.slice(BASEMAP.length), start: request.timing().startTime })));
  });
  return { seen, settled: async () => {
    await Promise.all(pending);
    seen.sort((a, b) => a.start - b.start); // requests finish in any order: compare them by when they started
  }, waitFor: async (count) => {
    await expect.poll(async () => {
      await Promise.all(pending);
      return seen.length;
    }, { timeout: 30_000 }).toBeGreaterThanOrEqual(count);
    await Promise.all(pending);
    seen.sort((a, b) => a.start - b.start);
  } };
}

async function markFirstMap(page: Page) {
  await page.addInitScript(() => {
    type M = { getStyle(): { layers: { id: string; paint?: Record<string, unknown> }[] }; on(t: string, f: () => void): void };
    const w = window as unknown as { __firstMap?: number; __map?: M };
    const watch = () => {
      const map = w.__map;
      if (!map) return requestAnimationFrame(watch);
      map.on('idle', () => {
        const shown = map.getStyle().layers.some((l) => l.id.startsWith('polity-fill@') && l.paint?.['fill-opacity'] === 1);
        if (shown && w.__firstMap === undefined) w.__firstMap = performance.timeOrigin + performance.now();
      });
    };
    requestAnimationFrame(watch);
  });
}

/** Waits until a basemap source holds at least one feature, and returns how many. */
function featuresIn(page: Page, source: string): Promise<number> {
  return page.evaluate(async (id) => {
    const map = window.__map as unknown as { getSource(id: string): { getData(): Promise<{ features: unknown[] }> } | undefined };
    return (await map.getSource(id)!.getData()).features.length;
  }, source);
}

test('a world view draws the preview land first and swaps in the full basemap after the first map', async ({ page }) => {
  const basemap = watchBasemap(page);
  await markFirstMap(page);
  await page.goto('/#t=1500&lang=en');
  await mapIdle(page);
  await page.waitForFunction(() => (window as unknown as { __firstMap?: number }).__firstMap !== undefined, null, { timeout: 60_000 });
  const firstMap = await page.evaluate(() => (window as unknown as { __firstMap: number }).__firstMap);
  // The swap: the full land, lakes and rivers load, and the lakes source goes from empty to filled.
  await expect.poll(() => featuresIn(page, 'lakes'), { timeout: 30_000 }).toBeGreaterThan(0);
  await basemap.waitFor(4); // the preview, then the full land, lakes and rivers

  const files = basemap.seen.map((s) => s.file);
  expect(files[0], 'the first basemap request is the preview').toBe('land.lo.geojson');
  expect([...files].sort()).toEqual(['lakes.geojson', 'land.geojson', 'land.lo.geojson', 'rivers.geojson']);
  const startOf = (f: string) => basemap.seen.find((s) => s.file === f)!.start;
  for (const f of ['land.geojson', 'lakes.geojson', 'rivers.geojson']) {
    expect(startOf(f), `${f} starts after the first map`).toBeGreaterThanOrEqual(firstMap - 100);
  }
  // `setData` replaced the preview: the land source now holds the full file's features, not the preview's.
  const full = (await (await page.request.get(`${BASEMAP}land.geojson`)).json()) as { features: unknown[] };
  const preview = (await (await page.request.get(`${BASEMAP}land.lo.geojson`)).json()) as { features: unknown[] };
  expect(preview.features.length).toBeLessThan(full.features.length);
  expect(await featuresIn(page, 'land')).toBe(full.features.length);
});

for (const zoom of [4, 6, 11]) {
  test(`a link at zoom ${zoom} loads the full basemap at once and never the preview`, async ({ page }) => {
    const basemap = watchBasemap(page);
    await page.goto(`/#t=1500&s=100&c=10,45&z=${zoom}&lang=en`);
    await mapIdle(page);
    await expect.poll(() => featuresIn(page, 'lakes'), { timeout: 30_000 }).toBeGreaterThan(0);
    await basemap.waitFor(3);
    expect(basemap.seen.map((s) => s.file).sort()).toEqual(['lakes.geojson', 'land.geojson', 'rivers.geojson']);
  });
}

test('a link just under zoom 4 still starts with the preview', async ({ page }) => {
  const basemap = watchBasemap(page);
  await page.goto('/#t=1500&s=100&c=10,45&z=3.9&lang=en');
  await mapIdle(page);
  await expect.poll(() => featuresIn(page, 'lakes'), { timeout: 30_000 }).toBeGreaterThan(0);
  await basemap.settled();
  expect(basemap.seen[0].file).toBe('land.lo.geojson');
});

// The release must not depend on a polity archive showing (#240): a failure or a date without borders still gets the full basemap.
const FULL_WITHIN_MS = 30_000;

test('with the era index failing, the full basemap still loads', async ({ page }) => {
  await page.route('**/data/polities/index.json', (route) => route.abort());
  await page.goto('/#t=1500&lang=en');
  await mapIdle(page);
  await expect.poll(() => featuresIn(page, 'lakes'), { timeout: FULL_WITHIN_MS }).toBeGreaterThan(0);
});

test('with the polity archive failing, the full basemap still loads', async ({ page }) => {
  await page.route('**/data/polities/era_*.pmtiles', (route) => route.fulfill({ status: 404, body: '' }));
  await page.goto('/#t=1500&lang=en');
  await mapIdle(page);
  await expect.poll(() => featuresIn(page, 'lakes'), { timeout: FULL_WITHIN_MS }).toBeGreaterThan(0);
});

test('on a date with no borders (deep time) the full basemap still loads', async ({ page }) => {
  await page.goto('/#t=-100000000&s=20000000&lang=en');
  await mapIdle(page);
  await expect.poll(() => featuresIn(page, 'lakes'), { timeout: FULL_WITHIN_MS }).toBeGreaterThan(0);
});
