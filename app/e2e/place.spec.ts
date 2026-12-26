import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { shardKey } from '@diorama/schema';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { FILL, camera, isChunkPath, mapIdle, pageErrors, politiesAt, rendered, setDate, shot } from './map-helpers';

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
  queryRenderedFeatures(g: unknown, o: { layers: string[] }): { properties: Record<string, unknown>; geometry: { coordinates: [number, number] } }[];
  project(ll: [number, number]): { x: number; y: number };
  getCanvas(): HTMLCanvasElement;
  easeTo(o: { center: [number, number]; zoom: number; offset: [number, number]; duration: number }): void;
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

// --- #58 PR 2: open a place and its history ---------------------------------------------------------------

/**
 * The place view on the real fixture build. Santa Maria delle Grazie's detail lists two events: its
 * construction (`wd:Q244952#P571`, 15th century) and The Last Supper (`wd:Q128910`, 1490s). The panel
 * steps run on desktop and mobile; desktop-gpu runs the budgets.
 */

const SUPPER = 'wd:Q128910';
const BUILT = 'wd:Q244952#P571';
const DUCHY = 'wd:Q153529'; // the Duchy of Milan, drawn under the church in 1500
const catalogues = { en, it } as const;
const NAMES = { en: 'Santa Maria delle Grazie', it: 'chiesa di Santa Maria delle Grazie' } as const;
const SUPPER_TITLE = { en: 'The Last Supper', it: 'Ultima Cena' } as const;
const CENTURY = { en: '15th century', it: 'XV secolo' } as const;

const panelOnly = (info: TestInfo) => test.skip(info.project.name === 'desktop-gpu', 'the place view is proven on desktop and mobile; desktop-gpu runs the budgets');

/** The value of `name` in the page's hash, as written. */
async function hashKey(page: Page, name: string): Promise<string | null> {
  const hash = await page.evaluate(() => window.location.hash);
  for (const part of hash.replace(/^#/, '').split('&')) if (part.startsWith(`${name}=`)) return part.slice(name.length + 1);
  return null;
}

/**
 * Waits a fixed 400 ms, past the 150 ms URL writer: for example, for a check that a value already in the
 * hash stays there, or to let requests finish. To wait for a value the writer must still put there, poll
 * `sel` instead: under load the writer's timer fires
 * late (661–950 ms seen, #172), well past this wait.
 */
const settle = (page: Page) => page.waitForTimeout(400);

/** The history needs the engine worker, which starts once the map has loaded; the lookup fails after 10 s. */
const HISTORY_TIMEOUT = 30_000;

async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include('[data-testid="panel"]').analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
}

/** The ring's drawn features: their points and whether each is the wider place ring. */
function ringFeatures(page: Page): Promise<{ at: [number, number]; place: boolean }[]> {
  return page.evaluate(() =>
    (window.__map as unknown as MapHandle).queryRenderedFeatures(undefined, { layers: ['selected-item'] }).map((f) => ({ at: f.geometry.coordinates, place: f.properties.place === true })),
  );
}

/** Puts Santa Maria delle Grazie at the centre the panel leaves clear, at `zoom`. */
async function centreOnSmg(page: Page, zoom: number): Promise<void> {
  const point = await smgPoint(page);
  const covered = await page.evaluate(() => {
    const c = (window.__map as unknown as MapHandle).getCanvas().getBoundingClientRect();
    const p = document.querySelector('[data-testid="panel"]')!.getBoundingClientRect();
    const across = Math.min(c.right, p.right) - Math.max(c.left, p.left);
    return across < c.width / 2 || p.top >= c.bottom || p.bottom <= c.top ? 0 : c.bottom - Math.max(p.top, c.top);
  });
  await page.evaluate(([c, z, off]) => (window.__map as unknown as MapHandle).easeTo({ center: c, zoom: z, offset: [0, -off / 2], duration: 0 }), [point, zoom, covered] as const);
  await mapIdle(page);
}

/**
 * Clicks, or taps on the phone, the church's square, once the map draws it. A dot of one of the church's
 * own events is drawn within a click's reach of that point (radius 4.2 plus 4 px), so the place winning
 * is the hit order (Q1: a square wins over its own events' dots, M1).
 */
async function pickSquare(page: Page, info: TestInfo): Promise<void> {
  await expect.poll(() => drawn(page, SQUARE), { timeout: 30_000 }).toContain(SMG);
  const point = await smgPoint(page);
  const { x, y } = await page.evaluate((p) => (window.__map as unknown as MapHandle).project(p), point);
  await expect
    .poll(
      () =>
        page.evaluate(([px, py]) => {
          const map = window.__map as unknown as MapHandle;
          const own = map.queryRenderedFeatures(undefined, { layers: ['event-dot'] }).filter((f) => f.properties.placeId === 'wd:Q244952');
          const dots = own.map((f) => map.project(f.geometry.coordinates));
          return Math.min(Infinity, ...dots.map((d) => Math.hypot(d.x - px, d.y - py)));
        }, [x, y] as const),
      { timeout: 30_000 },
    )
    .toBeLessThan(4.2 + 4);
  const box = (await page.getByTestId('map-canvas').boundingBox())!;
  if (info.project.name === 'mobile') await page.touchscreen.tap(box.x + x, box.y + y);
  else await page.mouse.click(box.x + x, box.y + y);
}

/** The place view of the church with its history loaded, in `lang`. */
async function expectPlaceView(page: Page, lang: 'en' | 'it'): Promise<void> {
  const c = catalogues[lang];
  await expect(page.getByTestId('event').locator('h2')).toHaveText(c['place.heading']);
  await expect(page.getByTestId('event-title')).toHaveText(NAMES[lang]);
  await expect(page.getByTestId('place-type')).toHaveText(c['place.type.religious-building']);
  const rows = page.getByTestId('place-history-row');
  await expect(rows).toHaveCount(2, { timeout: HISTORY_TIMEOUT });
  // Oldest first: the construction at the century, then The Last Supper.
  await expect(rows.nth(0)).toHaveAttribute('data-id', BUILT);
  await expect(rows.nth(0).getByTestId('place-history-when')).toHaveText(CENTURY[lang]);
  await expect(rows.nth(1)).toHaveAttribute('data-id', SUPPER);
  await expect(rows.nth(1)).toContainText(SUPPER_TITLE[lang]);
  const item = page.getByTestId('place-sources').getByRole('link').last();
  await expect(item).toHaveText('Q244952');
  await expect(item).toHaveAttribute('href', 'https://www.wikidata.org/wiki/Q244952');
  for (const link of await page.getByTestId('place-sources').getByRole('link').all()) {
    await expect(link).toHaveAttribute('href', /^https:\/\/[^/]+/);
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  }
  // The people of the history, by name from their own shards: never an ID.
  await expect(page.getByTestId('place-people')).toBeVisible({ timeout: HISTORY_TIMEOUT });
  await expect(page.getByTestId('place-people')).not.toContainText('wd:Q');
  // The place's own interval (f 1401) is not printed (Q4).
  await expect(page.getByTestId('event')).not.toContainText('1401');
}

for (const lang of ['en', 'it'] as const) {
  test(`step 1: a click or tap on the church's square opens the place view with its history (${lang})`, async ({ page }, info) => {
    panelOnly(info);
    const errors = pageErrors(page);
    await openMilan(page, 1500, 11, lang);
    await politiesAt(page, 1500);
    await placesAt(page, 1500);
    await pickSquare(page, info);
    await expectPlaceView(page, lang);
    await expect(page.getByTestId('event-title')).not.toBeFocused(); // a pointer selection leaves focus where it was
    await expect(page.getByTestId('polity-name')).toHaveCount(0); // the polity under the square is not selected
    await expect(page.getByTestId('place-polity-button')).toHaveAttribute('data-id', DUCHY);
    await expect(page.getByTestId('place-polity-button')).toContainText(lang === 'it' ? 'Ducato di Milano' : 'Duchy of Milan');
    await expect.poll(() => hashKey(page, 'sel'), { timeout: 5_000 }).toBe(SMG);
    await mapIdle(page);
    const ring = await ringFeatures(page);
    expect(ring.length).toBeGreaterThan(0);
    const point = await smgPoint(page);
    for (const f of ring) {
      expect(f.place).toBe(true);
      expect(f.at[0]).toBeCloseTo(point[0], 4);
      expect(f.at[1]).toBeCloseTo(point[1], 4);
    }
    await axe(page);
    await shot(page, info, `place-view-${lang}`);

    // The selection does not follow the date: in 1350 the square hides, the view and the ring stay.
    await setDate(page, '1350');
    await placesAt(page, 1350);
    expect(await drawn(page, SQUARE)).not.toContain(SMG);
    await expect(page.getByTestId('event-title')).toHaveText(NAMES[lang]);
    expect((await ringFeatures(page)).length).toBeGreaterThan(0);
    await shot(page, info, `place-view-1350-${lang}`);
    expect(errors).toEqual([]);
  });

  test(`step 2: a history row opens its event; Back returns to the place and focuses that row (${lang})`, async ({ page }, info) => {
    panelOnly(info);
    const errors = pageErrors(page);
    await page.goto(`/#t=1500&s=200&lang=${lang}&sel=${SMG}`);
    await expectPlaceView(page, lang);
    const row = page.locator(`[data-testid="place-history-row"][data-id="${SUPPER}"]`);
    await row.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('event-title')).toHaveText(SUPPER_TITLE[lang]);
    await expect(page.getByTestId('event-title')).toBeFocused(); // a panel selection focuses the title (#78)
    await expect.poll(() => hashKey(page, 'sel'), { timeout: 5_000 }).toBe(SUPPER);
    const back = page.getByTestId('event-back');
    await expect(back).toHaveText(catalogues[lang]['event.back']);
    await axe(page);
    await shot(page, info, `place-row-event-${lang}`);
    // Focus never drops to the page between Back and the row (m2): sample it on every frame.
    await page.evaluate(() => {
      const w = window as unknown as { __onBody: boolean; __sampling: boolean };
      w.__onBody = false;
      w.__sampling = true;
      const tick = () => {
        if (document.activeElement === document.body || document.activeElement === null) w.__onBody = true;
        if (w.__sampling) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await back.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('event-title')).toHaveText(NAMES[lang]);
    await expect(row).toBeFocused({ timeout: HISTORY_TIMEOUT });
    expect(await page.evaluate(() => {
      const w = window as unknown as { __onBody: boolean; __sampling: boolean };
      w.__sampling = false;
      return w.__onBody;
    })).toBe(false);
    // Back is not in the URL: the hash names the place only.
    await expect.poll(() => hashKey(page, 'sel'), { timeout: 5_000 }).toBe(SMG);
    expect(await page.evaluate(() => window.location.hash)).not.toMatch(/back/i);
    await expect(page.getByTestId('event-back')).toHaveCount(0); // one level (Q7)
    expect(errors).toEqual([]);
  });
}

test('step 3: sel=wd:Q244952 opens the place at zoom 3 and moves neither the camera nor the date', async ({ page }, info) => {
  panelOnly(info);
  const errors = pageErrors(page);
  const [lon, lat] = await smgPoint(page);
  const c = `${lon.toFixed(5)},${lat.toFixed(5)}`;
  await page.goto(`/#t=1500&s=200&c=${c}&z=3&lang=en&sel=${SMG}`);
  await expectPlaceView(page, 'en');
  await mapIdle(page);
  const cam = await camera(page);
  expect(cam.zoom).toBeCloseTo(3, 5);
  expect(cam.lng).toBeCloseTo(Number(lon.toFixed(5)), 4);
  expect(cam.lat).toBeCloseTo(Number(lat.toFixed(5)), 4);
  await settle(page);
  expect(await hashKey(page, 't')).toBe('1500');
  expect(await hashKey(page, 'z')).toBe('3');
  expect(await hashKey(page, 'sel')).toBe(SMG);
  await expect(page.getByTestId('timeline-date')).toHaveText('1500');
  // No square below zoom 11, but the ring marks the place.
  expect((await placesState(page))?.added).toBe(false);
  // MapLibre's globe at zoom 3 draws the ring but does not report it to queryRenderedFeatures: read its source.
  const ring = await page.evaluate(() => (window.__map as unknown as { getSource(id: string): { getData(): Promise<unknown> } }).getSource('selected-item').getData());
  expect(ring).toEqual({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { place: true }, geometry: { type: 'Point', coordinates: [lon, lat] } }] });
  await shot(page, info, 'place-link-z3');
  expect(errors).toEqual([]);
});

test('step 3b: with the church off screen, the view says "not on the map now"', async ({ page }, info) => {
  panelOnly(info);
  await page.goto(`/#t=1500&s=200&c=139.69,35.69&z=3&p=flat&lang=it&sel=${SMG}`);
  await expect(page.getByTestId('event-title')).toHaveText(NAMES.it);
  await mapIdle(page);
  await expect(page.getByTestId('place-polity-off')).toHaveText(it['place.polity.off']);
  await shot(page, info, 'place-polity-off-it');
});

test('"In {polity}" selects the polity under the place; the place is replaced quietly', async ({ page }, info) => {
  panelOnly(info);
  const errors = pageErrors(page);
  await openMilan(page, 1500, 11);
  await politiesAt(page, 1500);
  await page.evaluate((id) => {
    window.location.hash = `${window.location.hash.replace(/&sel=[^&]*/, '')}&sel=${id}`;
  }, SMG);
  await expect(page.getByTestId('event-title')).toHaveText(NAMES.en);
  const button = page.getByTestId('place-polity-button');
  await expect(button).toHaveAttribute('data-id', DUCHY, { timeout: 30_000 });
  await button.click();
  await expect(page.getByTestId('polity-name')).toContainText('Duchy of Milan');
  await expect(page.getByTestId('polity-name')).toBeFocused();
  await expect(page.getByTestId('event')).toHaveCount(0);
  await expect.poll(() => hashKey(page, 'sel'), { timeout: 5_000 }).toMatch(/^wd:Q153529,\d+$/);
  await mapIdle(page);
  expect(await ringFeatures(page)).toEqual([]);
  expect(errors).toEqual([]);
});

test('step 4: Enter on the canvas opens the place at the clear centre and focuses its name; Escape gives focus back', async ({ page }, info) => {
  panelOnly(info);
  const errors = pageErrors(page);
  await openMilan(page, 1500, 11);
  await politiesAt(page, 1500);
  await placesAt(page, 1500);
  await centreOnSmg(page, 11);
  const canvas = page.locator('.maplibregl-canvas');
  await expect(canvas).toHaveAttribute('aria-description', en['polity.keys']);
  expect(en['polity.keys']).toContain('the place, the event or the polity');
  await canvas.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('event-title')).toHaveText(NAMES.en);
  await expect(page.getByTestId('event-title')).toBeFocused();
  await expect(page.getByTestId('polity-name')).toHaveCount(0);
  await expect.poll(() => hashKey(page, 'sel'), { timeout: 5_000 }).toBe(SMG);
  await shot(page, info, 'place-enter');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('event')).toHaveCount(0);
  await expect(canvas).toBeFocused();
  await expect.poll(() => hashKey(page, 'sel'), { timeout: 5_000 }).toBeNull();
  await mapIdle(page);
  expect(await ringFeatures(page)).toEqual([]);
  expect(errors).toEqual([]);
});

test('step 5: an event\'s "Where" is a button that opens its place', async ({ page }, info) => {
  panelOnly(info);
  const errors = pageErrors(page);
  await page.goto(`/#t=1500&s=200&lang=it&sel=${SUPPER}`);
  await expect(page.getByTestId('event-title')).toHaveText(SUPPER_TITLE.it);
  const where = page.getByTestId('event-place-button');
  await expect(where).toHaveText(NAMES.it, { timeout: HISTORY_TIMEOUT });
  await expect(where).toHaveAttribute('data-id', SMG);
  await where.click();
  await expectPlaceView(page, 'it');
  await expect(page.getByTestId('event-title')).toBeFocused();
  await expect(page.getByTestId('event-back')).toHaveCount(0);
  await expect.poll(() => hashKey(page, 'sel'), { timeout: 5_000 }).toBe(SMG);
  await axe(page);
  await shot(page, info, 'place-from-where-it');
  expect(errors).toEqual([]);
});

/** Everything the page and its worker request, with the bytes each response carried. */
function watchData(context: BrowserContext): { path: string; bytes: number }[] {
  const seen: { path: string; bytes: number }[] = [];
  context.on('requestfinished', (r) => {
    const path = new URL(r.url()).pathname;
    if (!path.startsWith('/data/')) return;
    void r.sizes().then((s) => seen.push({ path, bytes: s.responseBodySize + s.responseHeadersSize }), () => {});
  });
  return seen;
}

/**
 * Step 7 is a log, not the proof of the bound: the church lists 2 events in 3 chunks and 5 people, far
 * under the caps. The 6-chunk page is proven by `pageOf` and the lookup window in `app/src/data/host.test.ts`,
 * the 12-person cap by `keepPeople` in `app/src/panels/place/PlaceDetails.test.tsx`.
 */
test('step 7 (log): the requests and bytes of one place selection', async ({ page, context }, info) => {
  panelOnly(info);
  await openMilan(page, 1500, 11);
  await politiesAt(page, 1500);
  await placesAt(page, 1500);
  await settle(page);
  const seen = watchData(context);
  await pickSquare(page, info);
  await expectPlaceView(page, 'en');
  await expect(page.getByTestId('place-people').locator('li')).not.toHaveCount(0);
  await mapIdle(page);
  await page.waitForTimeout(500);
  const details = seen.filter((s) => s.path.startsWith('/data/details/'));
  const chunks = seen.filter((s) => isChunkPath(s.path));
  const tiles = seen.filter((s) => s.path === '/data/places.pmtiles');
  const bytes = (list: { bytes: number }[]) => list.reduce((n, s) => n + s.bytes, 0);
  console.log(
    `[place ${info.project.name}] ${SMG}: ${details.length} detail shard requests, ${bytes(details)} B (${details.map((d) => d.path.slice(14)).join(' ')}); ` +
      `${chunks.length} chunk requests, ${bytes(chunks)} B (${chunks.map((d) => d.path.slice(13)).join(' ')}); ` +
      `${tiles.length} places.pmtiles requests, ${bytes(tiles)} B; total ${seen.length} requests, ${bytes(seen)} B`,
  );
  // The place's own shard, and its people's shards: 5 people, at most 12.
  expect(details.map((d) => d.path)).toContain(`/data/details/${shardKey(SMG)}.json`);
  expect(new Set(details.map((d) => d.path)).size).toBeLessThanOrEqual(1 + 12);
  expect(new Set(chunks.map((d) => d.path)).size).toBeLessThanOrEqual(6);
});

test('step 8a: a failed place shard shows the load notice with Retry and keeps sel; Retry opens the place', async ({ page, context }, info) => {
  panelOnly(info);
  const errors = pageErrors(page);
  let failing = true;
  const shard = `**/data/details/${shardKey(SMG)}.json`;
  await context.route(shard, (route) => (failing ? route.fulfill({ status: 500, body: 'boom' }) : route.fallback()));
  await page.goto(`/#t=1500&s=200&lang=en&sel=${SMG}`);
  await expect(page.getByTestId('event-failed')).toHaveText(en['event.failed']);
  await settle(page);
  expect(await hashKey(page, 'sel')).toBe(SMG);
  await shot(page, info, 'place-shard-failed');
  failing = false;
  await page.getByTestId('event-retry').click();
  await expectPlaceView(page, 'en');
  await expect(page.getByTestId('event-title')).toBeFocused();
  expect(errors).toEqual([]);
});

test('step 8b: a failed history lookup says "could not be loaded" with Retry; the name and sources stay', async ({ page, context }, info) => {
  panelOnly(info);
  const errors = pageErrors(page);
  let failing = true;
  // The chunks the church's history reads; at 1800 the map's own window does not need them.
  const keys = ['1050-1500', 'long-1000-1500', 'long-1500-1800'];
  await context.route('**/data/events/*.json', (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop()!.replace(/\.json$/, '');
    return failing && keys.includes(name) ? route.fulfill({ status: 500, body: 'boom' }) : route.fallback();
  });
  await page.goto(`/#t=1800&s=200&lang=it&sel=${SMG}`);
  await expect(page.getByTestId('place-history-failed')).toHaveText(it['place.history.failed'], { timeout: HISTORY_TIMEOUT });
  await expect(page.getByTestId('event-title')).toHaveText(NAMES.it);
  await expect(page.getByTestId('place-sources').getByRole('link').last()).toHaveAttribute('href', 'https://www.wikidata.org/wiki/Q244952');
  await axe(page);
  await shot(page, info, 'place-history-failed-it');
  failing = false;
  await page.getByTestId('place-history-retry').click();
  await expect(page.getByTestId('place-history-row')).toHaveCount(2, { timeout: HISTORY_TIMEOUT });
  await expect(page.getByTestId('place-history')).toBeFocused(); // Retry went; focus stayed in the block
  expect(errors).toEqual([]);
});

test('step 8c: a place with no dated items says so', async ({ page, context }, info) => {
  panelOnly(info);
  const key = shardKey(SMG);
  const doc = (await (await page.request.get(`/data/details/${key}.json`)).json()) as { records: { id: string; relatedEvents: unknown[] }[] };
  for (const r of doc.records) if (r.id === SMG) r.relatedEvents = [];
  await context.route(`**/data/details/${key}.json`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(doc) }));
  await page.goto(`/#t=1500&s=200&lang=en&sel=${SMG}`);
  await expect(page.getByTestId('place-history-empty')).toHaveText(en['place.history.empty']);
  await expect(page.getByTestId('place-history-row')).toHaveCount(0);
  await expect(page.getByTestId('place-people')).toHaveCount(0);
  await shot(page, info, 'place-history-empty');
});

// --- #58 M1: a square wins only over its own events' dots ------------------------------------------------

/** Viceroyalty of Peru (1542) stands on Lima's point in the fixture build, with no `placeId`: a foreign dot. */
const PERU = 'wd:Q211435';
const LIMA = 'wd:Q2868';

/** The point of a place record on the served build. */
async function placePoint(page: Page, id: string): Promise<[number, number]> {
  const doc = (await (await page.request.get(`/data/details/${shardKey(id)}.json`)).json()) as { records: { id: string; record: { point: { coordinates: [number, number] } } }[] };
  return doc.records.find((d) => d.id === id)!.record.point.coordinates;
}

/** Clicks, or taps on the phone, a canvas pixel. */
async function pick(page: Page, info: TestInfo, x: number, y: number): Promise<void> {
  const box = (await page.getByTestId('map-canvas').boundingBox())!;
  if (info.project.name === 'mobile') await page.touchscreen.tap(box.x + x, box.y + y);
  else await page.mouse.click(box.x + x, box.y + y);
}

type Drawn = { id: string; placeId: string | null; x: number; y: number };
/** The squares and dots drawn, at their canvas pixels. */
function drawnAt(page: Page): Promise<{ squares: Drawn[]; dots: Drawn[] }> {
  return page.evaluate(() => {
    const map = window.__map as unknown as MapHandle;
    const at = (layer: string) =>
      map.queryRenderedFeatures(undefined, { layers: [layer] }).map((f) => ({ id: String(f.properties.id), placeId: (f.properties.placeId as string | undefined) ?? null, ...map.project(f.geometry.coordinates) }));
    return { squares: at('place-square'), dots: at('event-dot') };
  });
}

test('M1: Viceroyalty of Peru on Lima\'s square opens as its own dot at the shared point; the square opens Lima from its edge', async ({ page }, info) => {
  panelOnly(info);
  const errors = pageErrors(page);
  const [lon, lat] = await placePoint(page, LIMA);
  await page.goto('about:blank');
  await page.goto(`/#t=1542&s=200&c=${lon.toFixed(5)},${lat.toFixed(5)}&z=11&lang=en`);
  await mapIdle(page);
  await placesAt(page, 1542);
  await expect.poll(async () => (await drawnAt(page)).squares.map((s) => s.id), { timeout: 30_000 }).toContain(LIMA);
  await expect.poll(async () => (await drawnAt(page)).dots.map((d) => d.id), { timeout: 30_000 }).toContain(PERU);
  const { squares, dots } = await drawnAt(page);
  const lima = squares.find((s) => s.id === LIMA)!;
  const peru = dots.find((d) => d.id === PERU)!;
  expect(peru.placeId).toBeNull(); // not Lima's own event
  expect(Math.hypot(peru.x - lima.x, peru.y - lima.y)).toBeLessThan(1); // the same point
  await shot(page, info, 'place-m1-lima-1542');

  // At the shared point the foreign dot wins: the event opens, not Lima.
  await pick(page, info, lima.x, lima.y);
  await expect(page.getByTestId('event-title')).toHaveText('Viceroyalty of Peru');
  await expect(page.getByTestId('event').locator('h2')).toHaveText(en['event.heading']);
  await expect.poll(() => hashKey(page, 'sel'), { timeout: 5_000 }).toBe(PERU);
  await page.getByTestId('event-clear').click();
  await expect(page.getByTestId('event')).toHaveCount(0);

  // From the square's edge, past the dot's reach (8.2 px, 16.2 by touch) and within the square's
  // (9.5 px, 17.5 by touch): Lima opens. No other marker is that near.
  await mapIdle(page);
  const now = await drawnAt(page);
  const sq = now.squares.find((s) => s.id === LIMA)!;
  // Browsers report whole pixels, so the candidates are rounded, and the one farthest from every dot is
  // taken: the gap between the two reaches is only 1.3 px.
  const touch = info.project.name === 'mobile';
  const [dotReach, squareReach] = touch ? [16.2, 17.5] : [8.2, 9.5];
  const off = touch ? 17 : 9;
  const candidates = [[off, 0], [-off, 0], [0, off], [0, -off]].map(([dx, dy]) => ({ x: Math.round(sq.x + dx), y: Math.round(sq.y + dy) }));
  const gap = (p: { x: number; y: number }) => Math.min(...now.dots.map((d) => Math.hypot(d.x - p.x, d.y - p.y)));
  const edge = candidates.filter((p) => Math.abs(p.x - sq.x) <= squareReach && Math.abs(p.y - sq.y) <= squareReach).sort((a, b) => gap(b) - gap(a))[0]!;
  expect(gap(edge)).toBeGreaterThan(dotReach);
  await pick(page, info, edge.x, edge.y);
  await expect(page.getByTestId('event-title')).toHaveText('Lima');
  await expect(page.getByTestId('event').locator('h2')).toHaveText(en['place.heading']);
  await expect.poll(() => hashKey(page, 'sel'), { timeout: 5_000 }).toBe(LIMA);
  await shot(page, info, 'place-m1-lima-edge');
  expect(errors).toEqual([]);
});

test('M1: at zoom 11 a dot outside every square\'s reach opens its event, as in #105', async ({ page }, info) => {
  panelOnly(info);
  const errors = pageErrors(page);
  await openMilan(page, 1500, 11);
  await politiesAt(page, 1500);
  await placesAt(page, 1500);
  await expect.poll(async () => (await drawnAt(page)).squares.length, { timeout: 30_000 }).toBeGreaterThan(0);
  await expect.poll(async () => (await drawnAt(page)).dots.length, { timeout: 30_000 }).toBeGreaterThan(1);
  const { squares, dots } = await drawnAt(page);
  const canvas = (await page.getByTestId('map-canvas').boundingBox())!;
  const reach = 5.5 + 12; // a square's reach by touch, the wider one
  const free = dots.find(
    (d) =>
      d.x > 20 && d.y > 20 && d.x < canvas.width - 20 && d.y < canvas.height / 2 &&
      squares.every((s) => Math.abs(s.x - d.x) > reach || Math.abs(s.y - d.y) > reach) &&
      dots.every((o) => o === d || Math.hypot(o.x - d.x, o.y - d.y) > 16.2),
  );
  expect(free, 'a Milan dot away from every square').toBeDefined();
  const markers = await page.evaluate(() => JSON.parse(JSON.stringify((window.__events as unknown as { markers: { id: string; title: string | null }[] }).markers)) as { id: string; title: string | null }[]);
  const title = markers.find((m) => m.id === free!.id)!.title!;
  await pick(page, info, free!.x, free!.y);
  await expect(page.getByTestId('event-title')).toHaveText(title);
  await expect(page.getByTestId('event').locator('h2')).toHaveText(en['event.heading']);
  await expect(page.getByTestId('polity-name')).toHaveCount(0);
  await expect.poll(() => hashKey(page, 'sel'), { timeout: 5_000 }).toBe(free!.id.replace('#', '%23'));
  console.log(`[place ${info.project.name}] M1 free dot at zoom 11: ${free!.id} "${title}"`);
  await shot(page, info, 'place-m1-free-dot');
  expect(errors).toEqual([]);
});

// --- #123: places whose squares share a point take turns ---------------------------------------------------

/**
 * Royal Chapel of Granada (`wd:Q429192`, from 1506) and Granada Cathedral (`wd:Q5419362`, from 1501) are
 * the fixture build's one shared point: both squares sit on the same zoom 11 tile position. Before #123 the
 * chapel, the lower ID, won every click from 1506 on and the cathedral could not be reached on the map.
 */
const CHAPEL = 'wd:Q429192';
const CATHEDRAL = 'wd:Q5419362';

async function placeNames(page: Page, id: string): Promise<{ en: string; it?: string }> {
  const doc = (await (await page.request.get(`/data/details/${shardKey(id)}.json`)).json()) as { records: { id: string; record: { names: { en: string; it?: string } } }[] };
  return doc.records.find((d) => d.id === id)!.record.names;
}

async function openGranada(page: Page, year: number, lang: 'en' | 'it' = 'en'): Promise<void> {
  const [lon, lat] = await placePoint(page, CHAPEL);
  await page.goto('about:blank');
  await page.goto(`/#t=${year}&s=200&c=${lon.toFixed(5)},${lat.toFixed(5)}&z=16&lang=${lang}`);
  await mapIdle(page);
  await placesAt(page, year);
}

/**
 * MapLibre reads two taps closer than `MAX_TAP_INTERVAL` (500 ms, `ui/handler/tap_recognizer.ts`) and 30 px
 * apart as a double tap: it zooms in and the second tap is no click. A reader taps again later than that,
 * so the phone steps leave that much time after the previous tap; it is the gesture rule, not a guess.
 */
const DOUBLE_TAP_MS = 500;
const lastTap = new WeakMap<Page, number>();

/** Clicks, or taps on the phone, the shared point where the map draws it now. */
async function pickGranada(page: Page, info: TestInfo, ids: string[]): Promise<void> {
  const since = Date.now() - (lastTap.get(page) ?? 0);
  if (info.project.name === 'mobile' && since <= DOUBLE_TAP_MS) await page.waitForTimeout(DOUBLE_TAP_MS + 50 - since);
  await mapIdle(page);
  await expect.poll(async () => (await drawnAt(page)).squares.map((s) => s.id).filter((id) => id === CHAPEL || id === CATHEDRAL).sort(), { timeout: 30_000 }).toEqual(ids);
  const { squares } = await drawnAt(page);
  const at = squares.filter((s) => ids.includes(s.id));
  // One point: the squares share their centre to the pixel.
  for (const s of at) expect(Math.hypot(s.x - at[0]!.x, s.y - at[0]!.y)).toBe(0);
  await pick(page, info, Math.round(at[0]!.x), Math.round(at[0]!.y));
  lastTap.set(page, Date.now());
}

/** The panel shows `id`, as its name and in the hash. */
async function expectPlace(page: Page, id: string, lang: 'en' | 'it' = 'en'): Promise<void> {
  const names = await placeNames(page, id);
  await expect(page.getByTestId('event-title')).toHaveText(lang === 'it' && names.it ? names.it : names.en, { timeout: 30_000 });
  await expect.poll(() => hashKey(page, 'sel')).toBe(id);
}

/**
 * Arms a flag for the next click or tap the map handles. MapLibre runs `on` listeners before `once`
 * listeners for the same event, whatever the order they were added in, so when the flag is set the
 * selection's `on('click')` handler has already acted on that click (a repeat that loads nothing).
 */
async function armClickSeen(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __clickSeen: boolean; __map: { once(type: string, f: () => void): void } };
    w.__clickSeen = false;
    w.__map.once('click', () => (w.__clickSeen = true));
  });
}

/** Puts `point` at the centre the panel leaves clear, at `zoom`. */
async function centreOn(page: Page, point: [number, number], zoom: number): Promise<void> {
  const covered = await page.evaluate(() => {
    const c = (window.__map as unknown as MapHandle).getCanvas().getBoundingClientRect();
    const p = document.querySelector('[data-testid="panel"]')!.getBoundingClientRect();
    const across = Math.min(c.right, p.right) - Math.max(c.left, p.left);
    return across < c.width / 2 || p.top >= c.bottom || p.bottom <= c.top ? 0 : c.bottom - Math.max(p.top, c.top);
  });
  await page.evaluate(([c, z, off]) => (window.__map as unknown as MapHandle).easeTo({ center: c, zoom: z, offset: [0, -off / 2], duration: 0 }), [point, zoom, covered] as const);
  await mapIdle(page);
}

test('#123: a repeated click or tap on a shared point opens the next place by ID and wraps; a lone place stays as before', async ({ page }, info) => {
  panelOnly(info);
  const errors = pageErrors(page);
  await openGranada(page, 1510);
  const count = page.getByTestId('place-stack-count');

  await pickGranada(page, info, [CHAPEL, CATHEDRAL]);
  await expectPlace(page, CHAPEL);
  await expect(count).toHaveText('1 of 2 places at this point');
  await expect(page.getByTestId('event-title')).not.toBeFocused(); // a pointer selection leaves focus where it was

  // The second click reaches the cathedral: before #123 the chapel stayed selected.
  await pickGranada(page, info, [CHAPEL, CATHEDRAL]);
  await expectPlace(page, CATHEDRAL);
  await expect(count).toHaveText('2 of 2 places at this point');
  await expect(page.getByTestId('place-stack-next')).toHaveAttribute('data-id', CHAPEL);
  await mapIdle(page);
  await shot(page, info, 'place-123-granada-second');
  await axe(page);

  // The third wraps back to the chapel.
  await pickGranada(page, info, [CHAPEL, CATHEDRAL]);
  await expectPlace(page, CHAPEL);
  await expect(count).toHaveText('1 of 2 places at this point');

  // Back to the cathedral, then to 1503, when the chapel is not drawn: the count line and the button go,
  // so the panel never offers a place the map hides. Back in 1510 they return.
  await pickGranada(page, info, [CHAPEL, CATHEDRAL]);
  await expectPlace(page, CATHEDRAL);
  await expect(count).toHaveText('2 of 2 places at this point');
  await setDate(page, '1503');
  await placesAt(page, 1503);
  await expect(page.getByTestId('place-stack')).toHaveCount(0);
  await expect(page.getByTestId('event-title')).toHaveText((await placeNames(page, CATHEDRAL)).en);
  await setDate(page, '1510');
  await placesAt(page, 1510);
  await expect(count).toHaveText('2 of 2 places at this point');

  // In 1503 the cathedral alone: from a clear map it opens with no count line, and a repeat keeps it, as before #123.
  await setDate(page, '1503');
  await placesAt(page, 1503);
  await page.getByTestId('event-clear').click();
  await expect(page.getByTestId('event')).toHaveCount(0);
  await pickGranada(page, info, [CATHEDRAL]);
  await expectPlace(page, CATHEDRAL);
  await expect(page.getByTestId('place-stack')).toHaveCount(0);
  await armClickSeen(page);
  await pickGranada(page, info, [CATHEDRAL]);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __clickSeen: boolean }).__clickSeen)).toBe(true);
  // The repeat reached the square and selected nothing new: no load started, the cathedral stays.
  await expect(page.getByTestId('event-loading')).toHaveCount(0);
  await expect(page.getByTestId('event-title')).toHaveText((await placeNames(page, CATHEDRAL)).en);
  await expect(page.getByTestId('place-stack')).toHaveCount(0);
  await expect.poll(() => hashKey(page, 'sel')).toBe(CATHEDRAL);
  expect(errors).toEqual([]);
});

for (const lang of ['en', 'it'] as const) {
  test(`#123: Enter on a shared point, then "Next place here" keeps focus on the button and wraps; Enter again moves on (${lang})`, async ({ page }, info) => {
    panelOnly(info);
    const errors = pageErrors(page);
    const c = catalogues[lang];
    const line = (i: number) => c['place.stack.count'].replace('{index}', String(i)).replace('{count}', '2');
    await openGranada(page, 1510, lang);
    const point = await placePoint(page, CHAPEL);
    await centreOn(page, point, 16);
    const canvas = page.locator('.maplibregl-canvas');
    await canvas.focus();
    await page.keyboard.press('Enter');
    await expectPlace(page, CHAPEL, lang);
    await expect(page.getByTestId('event-title')).toBeFocused();
    await expect(page.getByTestId('place-stack-count')).toHaveText(line(1));

    // The button by its accessible name, reached with Tab from the title.
    const next = page.getByRole('button', { name: c['place.stack.next'], exact: true });
    await expect(next).toHaveAttribute('data-id', CATHEDRAL);
    await page.keyboard.press('Tab');
    await expect(next).toBeFocused();
    // Through the load, focus stays on the button on every frame: the stack does not move before the
    // detail loads, and the line never leaves, so focus never goes to the title or the page.
    await page.evaluate(() => {
      const w = window as unknown as { __offNext: number; __frames: number; __sampling: boolean };
      w.__offNext = 0;
      w.__frames = 0;
      w.__sampling = true;
      const tick = () => {
        w.__frames++;
        if (document.activeElement?.getAttribute('data-testid') !== 'place-stack-next') w.__offNext++;
        if (w.__sampling) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await page.keyboard.press('Enter');
    await expectPlace(page, CATHEDRAL, lang);
    await expect(page.getByTestId('place-stack-count')).toHaveText(line(2));
    await expect(next).toBeFocused(); // focus stays on the button, so Enter again moves on
    // A busy machine may not have drawn a frame yet.
    await page.waitForFunction(() => (window as unknown as { __frames: number }).__frames > 0);
    const sampled = await page.evaluate(() => {
      const w = window as unknown as { __offNext: number; __frames: number; __sampling: boolean };
      w.__sampling = false;
      return { off: w.__offNext, frames: w.__frames };
    });
    expect(sampled.frames).toBeGreaterThan(0);
    expect(sampled.off).toBe(0);
    await expect(next).toHaveAttribute('data-id', CHAPEL);
    await mapIdle(page);
    await shot(page, info, `place-123-next-${lang}`);
    await axe(page);
    await page.keyboard.press('Enter');
    await expectPlace(page, CHAPEL, lang);
    await expect(next).toBeFocused();
    await expect(page.getByTestId('place-stack-count')).toHaveText(line(1));

    // Enter on the canvas at the same point, with the panel open, moves on as a click does.
    await centreOn(page, point, 16);
    await canvas.focus();
    await page.keyboard.press('Enter');
    await expectPlace(page, CATHEDRAL, lang);
    await expect(page.getByTestId('event-title')).toBeFocused();
    await expect(page.getByTestId('place-stack-count')).toHaveText(line(2));
    expect(errors).toEqual([]);
  });
}
