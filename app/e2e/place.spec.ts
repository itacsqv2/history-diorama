import { expect, test, type Page } from '@playwright/test';
import { shardKey } from '@diorama/schema';
import { FILL, mapIdle, pageErrors, politiesAt, rendered, setDate, shot } from './map-helpers';

/**
 * Place squares from zoom 11, filtered by date (#58 PR 1; design 3.5 "Places archive"), on the fixture build.
 *
 * Santa Maria delle Grazie (`wd:Q244952`) is the fixture's place in Milan: `f` 1401 and no `t`, so it
 * has a square in 1500 and none in 1350, when it does not exist yet. The tests read the map through
 * `window.__map` and `window.__places` (TESTING.md).
 */

const SMG = 'wd:Q244952';
const PLACES = '**/data/places.pmtiles';
const SQUARE = 'place-square';
const NAME = 'place-label';

type MapHandle = {
  queryRenderedFeatures(g: unknown, o: { layers: string[] }): { properties: Record<string, unknown> }[];
  querySourceFeatures(source: string, o: { sourceLayer: string }): { properties: Record<string, unknown> }[];
  getLayersOrder(): string[];
  jumpTo(o: { zoom: number }): void;
  getZoom(): number;
};
type PlacesState = { added: boolean; year: number | null; failed: boolean };

/** Where Santa Maria delle Grazie stands: its own detail record. */
async function smgPoint(page: Page): Promise<[number, number]> {
  const doc = (await (await page.request.get(`/data/details/${shardKey(SMG)}.json`)).json()) as { records: { id: string; record: { point: { coordinates: [number, number] } } }[] };
  return doc.records.find((d) => d.id === SMG)!.record.point.coordinates;
}

async function openMilan(page: Page, year: number, zoom: number, lang: 'en' | 'it' = 'en'): Promise<void> {
  const [lon, lat] = await smgPoint(page);
  await page.goto('about:blank');
  await page.goto(`/#t=${year}&s=200&c=${lon.toFixed(5)},${lat.toFixed(5)}&z=${zoom}&lang=${lang}`);
  await mapIdle(page);
}

/** Waits until the place layers are filtered to `year` and the map has drawn them. */
async function placesAt(page: Page, year: number): Promise<void> {
  await page.waitForFunction((y) => (window as unknown as { __places?: PlacesState }).__places?.year === y, year, { timeout: 30_000 });
  await mapIdle(page);
}

/** The place IDs drawn in `layer`. */
function drawn(page: Page, layer: string): Promise<string[]> {
  return page.evaluate((l) => [...new Set((window.__map as unknown as MapHandle).queryRenderedFeatures(undefined, { layers: [l] }).map((f) => String(f.properties.id)))].sort(), layer);
}

/** The place IDs in the loaded tiles, drawn or not. */
function loaded(page: Page): Promise<string[]> {
  return page.evaluate(() => [...new Set((window.__map as unknown as MapHandle).querySourceFeatures('places', { sourceLayer: 'places' }).map((f) => String(f.properties.id)))]);
}

function placesState(page: Page): Promise<PlacesState | null> {
  return page.evaluate(() => (window as unknown as { __places?: PlacesState }).__places ?? null).then((s) => (s ? { ...s } : null));
}

/** Requests for the places archive, by any part of the page, workers included. */
function watchArchive(page: Page): string[] {
  const urls: string[] = [];
  page.context().on('request', (r) => {
    if (new URL(r.url()).pathname === '/data/places.pmtiles') urls.push(r.url());
  });
  return urls;
}

for (const lang of ['en', 'it'] as const) {
  test(`at Milan zoom 11 in 1500 Santa Maria delle Grazie has its square and name, under the event dots (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    await openMilan(page, 1500, 11, lang);
    await politiesAt(page, 1500);
    await placesAt(page, 1500);
    await expect.poll(() => drawn(page, SQUARE), { timeout: 30_000 }).toContain(SMG);
    expect(await drawn(page, NAME)).toContain(SMG);
    // Under the event halo and dot; the selected item's ring stays last (#57).
    const order = await page.evaluate(() => (window.__map as unknown as MapHandle).getLayersOrder());
    expect(order.slice(-5)).toEqual([SQUARE, NAME, 'event-halo', 'event-dot', 'selected-item']);
    expect(await placesState(page)).toEqual({ added: true, year: 1500, failed: false });
    await shot(page, info, `place-milan-1500-${lang}`);
    expect(errors).toEqual([]);
  });
}

test('at zoom 10.5 no place tile is requested; at zoom 11 the archive loads and the square draws', async ({ page }, info) => {
  const archive = watchArchive(page);
  await openMilan(page, 1500, 10.5);
  await politiesAt(page, 1500);
  // The events have answered for this view, so the map has done all it does at this zoom.
  await page.waitForFunction(() => {
    const e = window.__events as unknown as { seq: number; sent: number } | undefined;
    return !!e && e.seq === e.sent;
  }, null, { timeout: 30_000 });
  await mapIdle(page);
  expect(await placesState(page)).toEqual({ added: false, year: null, failed: false });
  expect(archive).toEqual([]);
  await shot(page, info, 'place-milan-z10.5');
  // The control: zoom 11 asks for the archive and draws the square.
  await page.evaluate(() => (window.__map as unknown as MapHandle).jumpTo({ zoom: 11 }));
  await placesAt(page, 1500);
  await expect.poll(() => drawn(page, SQUARE), { timeout: 30_000 }).toContain(SMG);
  expect(archive.length).toBeGreaterThan(0);
  console.log(`[place ${info.project.name}] places.pmtiles requests: 0 at zoom 10.5, ${archive.length} at zoom 11`);
});

test('in 1350 Santa Maria delle Grazie (f 1401) has no square though its tile is loaded; moving to 1500 draws it', async ({ page }, info) => {
  const errors = pageErrors(page);
  await openMilan(page, 1350, 11);
  await placesAt(page, 1350);
  // The tile holding the place is loaded, so only the date filter keeps the square away.
  await expect.poll(() => loaded(page), { timeout: 30_000 }).toContain(SMG);
  expect(await drawn(page, SQUARE)).not.toContain(SMG);
  expect(await drawn(page, NAME)).not.toContain(SMG);
  await shot(page, info, 'place-milan-1350');
  await setDate(page, '1500');
  await placesAt(page, 1500);
  await expect.poll(() => drawn(page, SQUARE), { timeout: 30_000 }).toContain(SMG);
  expect(errors).toEqual([]);
});

test('with places.pmtiles failing (404), polities and events still draw, with no square and no page error', async ({ page, context }, info) => {
  const errors = pageErrors(page);
  await context.route(PLACES, (route) => route.fulfill({ status: 404, body: 'not found' }));
  await openMilan(page, 1500, 11);
  await page.waitForFunction(() => (window as unknown as { __places?: PlacesState }).__places?.failed === true, null, { timeout: 30_000 });
  await politiesAt(page, 1500);
  await page.waitForFunction(() => {
    const e = window.__events as unknown as { seq: number; sent: number; markers: unknown[] } | undefined;
    return !!e && e.seq === e.sent && e.markers.length > 0;
  }, null, { timeout: 30_000 });
  await mapIdle(page);
  expect((await rendered(page, [FILL], 'id')).length).toBeGreaterThan(0);
  await expect.poll(() => drawn(page, 'event-dot'), { timeout: 30_000 }).not.toEqual([]);
  expect(await drawn(page, SQUARE)).toEqual([]);
  await shot(page, info, 'place-archive-404');
  expect(errors).toEqual([]);
});
