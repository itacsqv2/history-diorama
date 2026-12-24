import { readFileSync } from 'node:fs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { PMTiles, type Source } from 'pmtiles';
import { FILL, jump, mapIdle, pageErrors, politiesAt, rendered, setDate, shot, shownEra } from './map-helpers';

/**
 * Issue #12: borders that fail to load (design 2 "Load failure", 3.6 "Failed tiles"; AC-9, AC-24,
 * INV-3). A failed tile is hatched "not loaded", never stippled "no polity recorded"; a failed archive
 * leaves older borders that the notice names as such; with no border data at all the land is hatched.
 * Retry recovers each case. Requests are failed with route blocking, by URL and by byte range.
 */

const EUROPE: [number, number] = [14, 48];
const ARCHIVE_1000 = /\/data\/polities\/era_1000_1500\.pmtiles/;
const ARCHIVE_1500 = /\/data\/polities\/era_1500_1800\.pmtiles/;
/** Every border file: the era index, the archives and their label files. */
const ALL_POLITY_DATA = /\/data\/polities\//;
const HATCH_LAYER = 'not-loaded';

/**
 * The HTTP `Range` header the app sends for tile z/x/y of a built archive. The `pmtiles` library reads
 * the header and directories, then the tile, so the last range it asks of the file is the tile's.
 */
async function tileRange(file: string, z: number, x: number, y: number): Promise<string> {
  const bytes = readFileSync(file);
  const ranges: [number, number][] = [];
  const source: Source = {
    getKey: () => file,
    getBytes: async (offset, length) => {
      ranges.push([offset, length]);
      const b = bytes.subarray(offset, offset + length);
      return { data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer };
    },
  };
  const tile = await new PMTiles(source).getZxy(z, x, y);
  if (!tile) throw new Error(`no tile ${z}/${x}/${y} in ${file}`);
  const [offset, length] = ranges.at(-1)!;
  return `bytes=${offset}-${offset + length - 1}`;
}

/** Fails every request to `url` whose range is one of `ranges`; counts the failures. */
async function blockRanges(page: Page, url: RegExp, ranges: string[]): Promise<{ count: number }> {
  const blocked = { count: 0 };
  await page.route(url, (route) => {
    if (!ranges.includes(route.request().headers()['range'] ?? '')) return route.continue();
    blocked.count++;
    return route.abort('failed');
  });
  return blocked;
}

/** Fails every request to `url`; counts the failures. */
async function block(page: Page, url: RegExp): Promise<{ count: number }> {
  const blocked = { count: 0 };
  await page.route(url, (route) => {
    blocked.count++;
    return route.abort('failed');
  });
  return blocked;
}

/** For each lng/lat point, whether the "not loaded" hatch is drawn there. */
function hatchedAt(page: Page, points: [number, number][]): Promise<boolean[]> {
  return page.evaluate(
    ([pts, layer]) => {
      type M = {
        project(p: [number, number]): { x: number; y: number };
        queryRenderedFeatures(p: [number, number], o: { layers: string[] }): unknown[];
      };
      const map = window.__map as unknown as M;
      return pts.map((p) => {
        const { x, y } = map.project(p);
        return map.queryRenderedFeatures([x, y], { layers: [layer] }).length > 0;
      });
    },
    [points, HATCH_LAYER] as const,
  );
}

const notice = (page: Page) => page.getByTestId('border-notice');

/**
 * The message is in a polite live region, Retry is outside it (it is not read as part of the
 * message), and Retry is at least 44 × 44 px (WCAG 2.5.5).
 */
async function expectAccessibleNotice(page: Page): Promise<void> {
  const region = notice(page).locator('[role="status"][aria-live="polite"]');
  await expect(region).toHaveCount(1);
  await expect(region).toContainText(/\S/);
  await expect(region.getByTestId('border-notice-retry')).toHaveCount(0);
  const box = await page.getByTestId('border-notice-retry').boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);
}

/** Screenshots in English, then switches to Italian, checks the text and screenshots again. */
async function shotsEnIt(page: Page, info: TestInfo, name: string, it: string | RegExp): Promise<void> {
  await shot(page, info, `${name}-en`);
  await page.getByTestId('lang-it').click();
  await expect(notice(page)).toContainText(it);
  await expect(page.getByTestId('border-notice-retry')).toHaveText('Riprova');
  await mapIdle(page); // the labels are placed again in Italian
  await shot(page, info, `${name}-it`);
  await page.getByTestId('lang-en').click();
  await mapIdle(page);
}

/** After a Retry that worked, focus is on the map, not dropped to the page. */
async function expectFocusOnMap(page: Page): Promise<void> {
  await expect(page.locator('canvas.maplibregl-canvas')).toBeFocused();
}

/** The year the polity filter uses at `year` (the last change year at or before it, never before the era). */
async function filterYearAt(page: Page, year: number, eraStart: number): Promise<number> {
  const years = (await (await page.request.get('/data/polities.changes.json')).json()) as number[];
  return Math.max(years.filter((y) => y <= year).at(-1) ?? year, eraStart);
}

test('one blocked tile is hatched "not loaded", never stippled, and Retry loads it (AC-9, AC-24)', async ({ page }, info) => {
  const errors = pageErrors(page);
  // The tiles that hold central Europe at zoom 3 and 4: one of them is the one the map needs at 3.2.
  const file = 'app/public/data/polities/era_1000_1500.pmtiles';
  const blocked = await blockRanges(page, ARCHIVE_1000, [await tileRange(file, 3, 4, 2), await tileRange(file, 4, 8, 5)]);
  await page.goto('/#t=1450&s=200&lang=en');
  await mapIdle(page);
  await jump(page, EUROPE, 3.2);
  await expect.poll(() => blocked.count).toBeGreaterThan(0);

  await expect(notice(page)).toHaveText(/^Some data could not be loaded\.Hatched: not loaded\s*Retry$/);
  await expectAccessibleNotice(page);
  // Inside the failed tile (both candidates hold these points) the hatch is drawn.
  const inside: [number, number][] = [EUROPE, [5, 45], [20, 54]];
  await expect.poll(() => hatchedAt(page, inside)).toEqual([true, true, true]);
  // The hatch lies right on the stipple and under every polity layer, so where the tile left a hole the
  // reader sees "not loaded"; where a coarser tile still draws a polity, the polity covers it.
  const order = await page.evaluate(() => (window.__map as unknown as { getLayersOrder(): string[] }).getLayersOrder());
  expect(order.indexOf(HATCH_LAYER)).toBe(order.indexOf('land-unrecorded') + 1);
  for (const id of order.filter((l) => l.startsWith('polity-'))) expect(order.indexOf(id)).toBeGreaterThan(order.indexOf(HATCH_LAYER));
  // A tile far from the failed one is not hatched.
  expect(await hatchedAt(page, [[-5, 40]])).toEqual([false]);
  await shotsEnIt(page, info, 'failures-tile', /^Non è stato possibile caricare alcuni dati\.Tratteggio: non caricato/);

  // Retry requests the tile again; it loads, so the hatch and the notice go.
  await page.unroute(ARCHIVE_1000);
  await page.getByTestId('border-notice-retry').click();
  await expect(notice(page)).toBeHidden();
  await expectFocusOnMap(page);
  await expect.poll(() => hatchedAt(page, inside)).toEqual([false, false, false]);
  await mapIdle(page);
  expect((await rendered(page, [FILL], 'rk', { w: 5, s: 45, e: 20, n: 54 })).length).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('a failed archive keeps the old borders, and the notice says they are not those of the date (INV-3)', async ({ page }, info) => {
  const errors = pageErrors(page);
  const blocked = await block(page, ARCHIVE_1500);
  await page.goto('/#t=1450&s=200&lang=en');
  await mapIdle(page);
  await jump(page, EUROPE, 3.2);
  const shown = await filterYearAt(page, 1450, 1000);
  await setDate(page, '1550');
  await expect.poll(() => blocked.count).toBeGreaterThan(0);

  await expect(notice(page)).toContainText(`Some data could not be loaded. The borders shown are those of ${shown}, not of 1550.`);
  await expectAccessibleNotice(page);
  expect(await shownEra(page)).toBe(1000);
  await shotsEnIt(page, info, 'failures-stale', `Non è stato possibile caricare alcuni dati. I confini mostrati sono quelli del ${shown}, non del 1550.`);

  // Retry while the archive still fails: it is asked again, and the notice stays.
  const before = blocked.count;
  await page.getByTestId('border-notice-retry').click();
  await expect.poll(() => blocked.count).toBeGreaterThan(before);
  await mapIdle(page);
  await expect(notice(page)).toBeVisible();
  expect(await shownEra(page)).toBe(1000);

  // With the network back, Retry loads it and the borders of the date replace the old ones.
  await page.unroute(ARCHIVE_1500);
  await page.getByTestId('border-notice-retry').click();
  await politiesAt(page, 1550);
  expect(await shownEra(page)).toBe(1500);
  await expect(notice(page)).toBeHidden();
  await expectFocusOnMap(page);
  expect(errors).toEqual([]);
});

test('a pan away drops the marks of failed tiles out of view: the notice goes, and nothing loaded is hatched', async ({ page }) => {
  const errors = pageErrors(page);
  const file = 'app/public/data/polities/era_1000_1500.pmtiles';
  const blocked = await blockRanges(page, ARCHIVE_1000, [await tileRange(file, 3, 4, 2), await tileRange(file, 4, 8, 5)]);
  await page.goto('/#t=1450&s=200&lang=en');
  await mapIdle(page);
  await jump(page, EUROPE, 3.2);
  await expect.poll(() => blocked.count).toBeGreaterThan(0);
  await expect(notice(page)).toBeVisible();
  // Far from Europe and closer in, MapLibre no longer holds the failed tile; it would ask for it afresh
  // on return. (At zoom 3.2 a desktop globe still holds it: it is still on the visible hemisphere.)
  await jump(page, [-100, 40], 5);
  await expect(notice(page)).toBeHidden();
  expect(await hatchedAt(page, [[-100, 40]])).toEqual([false]);
  await jump(page, EUROPE, 3.2); // back: the tile is asked for again, fails again, and is marked again
  await expect(notice(page)).toBeVisible();
  expect(errors).toEqual([]);
});

for (const [name, url] of [
  ['offline: no border file loads', ALL_POLITY_DATA],
  ['the first archive fails', ARCHIVE_1000],
] as const) {
  test(`${name}: the land is hatched, no borders are drawn, and Retry recovers (INV-3)`, async ({ page }, info) => {
    const errors = pageErrors(page);
    const blocked = await block(page, url);
    await page.goto('/#t=1450&s=200&lang=en');
    // The first load: on a cold start the notice was measured up to 7.6 s after the page opened (#356).
    await expect(notice(page)).toContainText('Some data could not be loaded. No borders are shown.', { timeout: 30_000 });
    await mapIdle(page);
    expect(blocked.count).toBeGreaterThan(0);
    await expectAccessibleNotice(page);
    expect(await shownEra(page)).toBeNull();
    await expect.poll(() => hatchedAt(page, [EUROPE, [40, 20], [0, 0]])).toEqual([true, true, true]);
    if (url === ALL_POLITY_DATA) await shotsEnIt(page, info, 'failures-offline', 'Non è stato possibile caricare alcuni dati. La mappa non mostra confini.');

    await page.unroute(url);
    await page.getByTestId('border-notice-retry').click();
    await politiesAt(page, 1450);
    expect(await shownEra(page)).toBe(1000);
    await expect(notice(page)).toBeHidden();
    await expectFocusOnMap(page);
    await expect.poll(() => hatchedAt(page, [EUROPE])).toEqual([false]);
    expect(errors).toEqual([]);
  });
}
