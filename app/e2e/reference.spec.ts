import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { jump, mapIdle, pageErrors, politiesAt, REFERENCE_ROUTE, serveReference } from './map-helpers';

/**
 * The modern reference for the Milan area (#61 map PR B; design 3.6 "City scale"; decision B5).
 *
 * The archive served here is SYNTHETIC (`fixtures/raw/osm/milan.pmtiles`, `python -m pipeline.fetch.synthetic_osm`):
 * invented streets near Milan in the Protomaps schema, not OpenStreetMap data. It is routed in at
 * `/data/osm/milan.pmtiles` because no build publishes it; a build without the extract is the state of main
 * until PR A, and the last tests prove the app handles it silently. The tests read the map through
 * `window.__map` and `window.__reference` (TESTING.md).
 */

const MILAN: [number, number] = [9.19, 45.4642];
const ROME: [number, number] = [12.4924, 41.8902];
const OSM = '© OpenStreetMap contributors';

type ReferenceState = { state: string; shown: boolean };
type MapHandle = {
  getStyle(): { layers: { id: string }[]; sources: Record<string, unknown> };
  queryRenderedFeatures(g: unknown, o: { layers: string[] }): { properties: Record<string, unknown> }[];
  getCanvas(): HTMLCanvasElement;
};

function reference(page: Page): Promise<ReferenceState | null> {
  return page.evaluate(() => {
    const r = (window as unknown as { __reference?: ReferenceState }).__reference;
    return r ? { state: r.state, shown: r.shown } : null;
  });
}

async function open(page: Page, hash: string): Promise<void> {
  await page.goto('about:blank');
  await page.goto(`/#${hash}`);
  await mapIdle(page);
}

/** The reference layers on the map, and the names of the features they draw. */
async function drawn(page: Page): Promise<{ layers: string[]; names: string[] }> {
  return page.evaluate(() => {
    const map = window.__map as unknown as MapHandle;
    const layers = map.getStyle().layers.map((l) => l.id).filter((id) => id.startsWith('ref-'));
    const features = layers.length ? map.queryRenderedFeatures(undefined, { layers }) : [];
    return { layers, names: [...new Set(features.map((f) => String(f.properties.name ?? '')))].filter(Boolean).sort() };
  });
}

async function shot(page: Page, info: TestInfo, name: string): Promise<void> {
  await page.screenshot({ path: `test-results/shots/${name}-${info.project.name}.png` });
}

for (const lang of ['en', 'it'] as const) {
  const c = lang === 'it' ? it : en;

  test(`at Milan zoom 13 the reference draws under the borders and the attribution credits OpenStreetMap, ODbL (${lang})`, async ({ page, context }, info) => {
    const errors = pageErrors(page);
    const served = await serveReference(context);
    await open(page, `t=1500&s=200&c=${MILAN.join(',')}&z=13&lang=${lang}`);
    await expect.poll(() => reference(page), { timeout: 30_000 }).toEqual({ state: 'ready', shown: true });
    await mapIdle(page);
    await politiesAt(page, 1500);

    const { layers, names } = await drawn(page);
    expect(layers.length).toBeGreaterThan(0);
    // Invented names of the synthetic fixture: streets, water and the place labels all draw.
    expect(names).toEqual(expect.arrayContaining(['Fixture Canal', 'Fixture Street', 'Synthetic Avenue']));
    // Under the polity borders and the lakes, over the polity fills.
    const order = await page.evaluate(() => (window.__map as unknown as MapHandle).getStyle().layers.map((l) => l.id));
    const fill = order.findIndex((id) => id.startsWith('polity-fill@'));
    const line = order.findIndex((id) => id.startsWith('polity-line@'));
    for (const id of layers) expect(fill < order.indexOf(id) && order.indexOf(id) < order.indexOf('lakes') && order.indexOf('lakes') < line, id).toBe(true);

    const credit = page.getByTestId('attribution-reference');
    await expect(credit).toBeVisible();
    await expect(credit).toHaveText(`${c['attribution.reference']} ${OSM} (ODbL)`);
    await expect(credit.getByRole('link', { name: OSM })).toHaveAttribute('href', 'https://www.openstreetmap.org/copyright');
    await expect(credit.getByRole('link', { name: 'ODbL' })).toHaveAttribute('href', 'https://opendatacommons.org/licenses/odbl/1-0/');
    await expect(page.getByTestId('legend-reference')).toHaveText(c['legend.reference']);
    const { violations } = await new AxeBuilder({ page }).include('[data-testid="map-attribution"]').analyze();
    expect(violations.map((v) => v.id)).toEqual([]);
    expect(served.tiles().length).toBeGreaterThan(0);
    await shot(page, info, `reference-milan-z13-${lang}`);

    // Out of the zoom range the layer, its credit and its legend entry stop, with no new request.
    const before = served.ranges.length;
    await jump(page, MILAN, 9.5);
    await expect(credit).toHaveCount(0);
    await expect(page.getByTestId('legend-reference')).toHaveCount(0);
    expect((await drawn(page)).names).toEqual([]);
    // Outside the area at city zoom: no credit, and the legend says where the layer is available (B5).
    await jump(page, ROME, 13);
    await expect(credit).toHaveCount(0);
    await expect(page.getByTestId('legend-reference')).toHaveText(c['legend.reference']);
    expect(served.ranges.length).toBe(before);
    expect(errors).toEqual([]);
  });
}

test('below zoom 10 nothing is requested; outside the Milan area only the header is read and nothing is credited', async ({ page, context }) => {
  const errors = pageErrors(page);
  const served = await serveReference(context);
  await open(page, `t=1500&s=200&c=${MILAN.join(',')}&z=9.9&lang=en`);
  await politiesAt(page, 1500);
  await jump(page, ROME, 9.9);
  expect(await reference(page)).toEqual({ state: 'idle', shown: false });
  expect(served.ranges).toEqual([]);
  await expect(page.getByTestId('legend-reference')).toHaveCount(0);
  // Zoom 10 anywhere reads the header once, so the legend can say where the layer is available (B5).
  await jump(page, ROME, 13);
  await expect.poll(() => reference(page), { timeout: 30_000 }).toEqual({ state: 'ready', shown: false });
  await jump(page, ROME, 15);
  await mapIdle(page);
  expect(served.ranges.length).toBeGreaterThan(0);
  expect(served.tiles(), 'no tile outside the area').toEqual([]);
  expect((await drawn(page)).names).toEqual([]);
  await expect(page.getByTestId('attribution-reference')).toHaveCount(0);
  await expect(page.getByTestId('legend-reference')).toHaveText(en['legend.reference']);
  // Milan at zoom 10 draws it and credits it.
  await jump(page, MILAN, 10);
  await expect.poll(() => reference(page), { timeout: 30_000 }).toEqual({ state: 'ready', shown: true });
  await expect(page.getByTestId('attribution-reference')).toBeVisible();
  expect(errors).toEqual([]);
});

test('selecting a polity and scrubbing at Milan zoom 13 request no reference tile (time-independent layer)', async ({ page, context }, info) => {
  const errors = pageErrors(page);
  const served = await serveReference(context);
  await open(page, `t=1500&s=50&c=${MILAN.join(',')}&z=13&lang=en`);
  await expect.poll(() => reference(page), { timeout: 30_000 }).toEqual({ state: 'ready', shown: true });
  await politiesAt(page, 1500);
  await mapIdle(page);
  const before = served.ranges.length;

  // A click or tap in the upper left of the map, away from the event dots and place squares at the centre.
  const box = (await page.getByTestId('map-canvas').boundingBox())!;
  const [x, y] = [box.x + box.width * 0.25, box.y + box.height * 0.3];
  if (info.project.name === 'mobile') await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await expect(page.getByTestId('polity-years')).toBeVisible();

  await page.getByTestId('timeline-axis').focus();
  for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowRight');
  await politiesAt(page, 1520);
  await mapIdle(page);
  expect(served.ranges.length, `reference requests: ${served.ranges.slice(before).join(', ')}`).toBe(before);
  expect(await reference(page)).toEqual({ state: 'ready', shown: true });
  expect(errors).toEqual([]);
});

for (const missing of ['absent from the build', 'answered with 404'] as const) {
  test(`a missing archive (${missing}) leaves no layer, no credit and no error`, async ({ page, context }) => {
    const errors = pageErrors(page);
    const logged: string[] = [];
    page.on('console', (m) => {
      // The app must log nothing about the archive. The browser's own network line for a 404 is not the app's.
      const text = m.text();
      if ((m.type() === 'error' || m.type() === 'warning') && !text.startsWith('Failed to load resource') && /osm|milan\.pmtiles|pmtiles|magic/i.test(text)) logged.push(text);
    });
    const requests: string[] = [];
    if (missing === 'answered with 404') {
      await context.route(REFERENCE_ROUTE, (route) => {
        requests.push(route.request().url());
        return route.fulfill({ status: 404, body: 'not found' });
      });
    }
    await open(page, `t=1500&s=200&c=${MILAN.join(',')}&z=13&lang=en`);
    await expect.poll(() => reference(page), { timeout: 30_000 }).toEqual({ state: 'missing', shown: false });
    await politiesAt(page, 1500);
    await jump(page, MILAN, 14);
    await jump(page, MILAN, 9);
    await jump(page, MILAN, 13);
    expect(await reference(page)).toEqual({ state: 'missing', shown: false });
    expect((await drawn(page)).layers).toEqual([]);
    await expect(page.getByTestId('attribution-reference')).toHaveCount(0);
    await expect(page.getByTestId('legend-reference')).toHaveCount(0);
    await expect(page.getByTestId('border-notice')).toBeHidden();
    await expect(page.getByTestId('map-error')).toHaveCount(0);
    if (missing === 'answered with 404') expect(requests.length, 'the header is asked once').toBe(1);
    expect(errors).toEqual([]);
    expect(logged).toEqual([]);
  });
}
