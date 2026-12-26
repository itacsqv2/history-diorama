import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { mapIdle, pageErrors, shot } from './map-helpers';

/**
 * Issue #270 PR 2 (the voyage layer): the voyages of `flows/flows.json` drawn as dashed lines between a recorded start (ring) and
 * destination (dot), a tick that runs along each line unless the reader asks for reduced motion, a click that opens the voyage in the
 * panel, and a legend and a panel line that say the line is not the route. The layer is off by default and the file is requested only
 * with it on. On the fixture build the file is the committed snapshot, which holds the Kon-Tiki expedition (Callao to Raroia, April
 * to August 1947) and no other voyage in 1947. The monastic foundations of the same file stay on the map for 100 years, so the
 * tests of a voyage count voyage features only. Himmelpfort Abbey, daughter house of Lehnin Abbey, is the only foundation of 1299.
 */

type Geo = { features: { geometry: { type: string; coordinates: unknown }; properties?: Record<string, unknown> }[] };
type MapHandle = {
  getLayer(id: string): unknown;
  getLayoutProperty(id: string, name: string): unknown;
  getPaintProperty(id: string, name: string): unknown;
  getStyle(): { layers: { id: string }[] };
  getSource(id: string): { getData(): Promise<Geo> } | undefined;
  project(ll: [number, number]): { x: number; y: number };
  queryRenderedFeatures(geometry?: unknown, o?: { layers: string[] }): { properties: Record<string, unknown> }[];
};

const KON_TIKI = 'flow:wd:Q66666935';
const view = (lang: 'en' | 'it', layers = 'flows') => `t=1947.4&s=20&c=-110,-14&z=3&l=${layers}&lang=${lang}`;

/** Opens the page with reduced motion, so the map comes to rest. The tests that watch the tick use `openMoving`. */
async function open(page: Page, hash: string): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('about:blank');
  await page.goto(`/#${hash}`);
  await mapIdle(page);
}

async function openMoving(page: Page, hash: string): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('about:blank');
  await page.goto(`/#${hash}`);
  await page.waitForFunction(() => !!window.__map, null, { timeout: 60_000 });
  await expect.poll(() => flowLayerIds(page), { timeout: 60_000 }).toContain('flow-tick');
}

/** How many line features of one kind the map holds, world copies included; -1 before the source is there. */
const linesOf = (page: Page, kind: 'voyage' | 'foundation' | 'trade') =>
  page.evaluate(async (k) => (await (window.__map as unknown as MapHandle).getSource('flow-lines')?.getData())?.features.filter((f) => f.properties?.kind === k).length ?? -1, kind);

function requestsTo(page: Page, part: string): string[] {
  const urls: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes(part)) urls.push(r.url());
  });
  return urls;
}

const flowLayerIds = (page: Page) => page.evaluate(() => (window.__map as unknown as MapHandle).getStyle().layers.map((l) => l.id).filter((id) => id.startsWith('flow-')));

/** The drawn line of Kon-Tiki, or of the flow given, world copy 0: its middle vertex in canvas pixels, and how many world copies the source holds. */
async function line(page: Page, flowId = KON_TIKI, layer = 'flow-line-reconstruction'): Promise<{ x: number; y: number; copies: number; dash: unknown }> {
  await expect.poll(() => page.evaluate(async () => ((await (window.__map as unknown as MapHandle).getSource('flow-lines')?.getData())?.features.length ?? 0))).toBeGreaterThan(0);
  return page.evaluate(async ([id, layerId]) => {
    const map = window.__map as unknown as MapHandle;
    const data = await map.getSource('flow-lines')!.getData();
    const mine = data.features.filter((f) => f.properties?.id === id);
    const here = mine.find((f) => f.properties?.copy === 0)!;
    const coords = here.geometry.coordinates as number[][];
    // A short line has two vertices: its middle is between them.
    const [a, b] = [coords[Math.ceil(coords.length / 2) - 1]!, coords[Math.floor(coords.length / 2)]!];
    const mid = [(a[0]! + b[0]!) / 2, (a[1]! + b[1]!) / 2];
    const { x, y } = map.project([mid[0]!, mid[1]!]);
    return { x, y, copies: mine.length, dash: map.getPaintProperty(layerId!, 'line-dasharray') };
  }, [flowId, layer]);
}

/** True when a line of `layer` is drawn at the canvas point. */
const lineAt = (page: Page, x: number, y: number, layer = 'flow-line-reconstruction') =>
  page.evaluate(([px, py, id]) => (window.__map as unknown as MapHandle).queryRenderedFeatures([px, py], { layers: [id] }).length > 0, [x, y, layer] as const);

async function axe(page: Page, include: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include(include).options({ rules: { 'target-size': { enabled: true } } }).analyze();
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
  expect(serious).toEqual([]);
}

/** Clicks the map canvas at a canvas pixel. */
async function clickCanvas(page: Page, x: number, y: number): Promise<void> {
  const box = (await page.locator('[data-testid="map-canvas"] canvas').boundingBox())!;
  await page.mouse.click(box.x + x, box.y + y);
}

for (const [lang, cat] of [['en', en], ['it', it]] as const) {
  const c = cat as Record<string, string>;

  test(`the voyage is a dashed line with a ring and a dot, a click opens it in the panel, and legend and panel say it is not the route (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    await open(page, view(lang));
    // Drawn: the layers are on the map, visible, and the line is under the pixel of its middle vertex, in three world copies.
    expect(await flowLayerIds(page)).toEqual(expect.arrayContaining(['flow-casing', 'flow-line-reconstruction', 'flow-ends', 'flow-tick']));
    const drawn = await line(page);
    expect(drawn.copies).toBe(3);
    expect(drawn.dash).toEqual([1.5, 2]); // a reconstruction is dashed
    expect(await page.evaluate(() => (window.__map as unknown as MapHandle).getLayoutProperty('flow-line-reconstruction', 'visibility') ?? 'visible')).toBe('visible');
    await expect.poll(() => lineAt(page, drawn.x, drawn.y)).toBe(true);
    // The legend names the voyage line and says it is not the route.
    // On a phone the legend starts closed: open it.
    const details = page.getByTestId('map-legend');
    if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) await page.getByTestId('map-legend-toggle').click();
    const legend = page.getByTestId('legend-flows');
    await expect(legend).toBeVisible();
    await expect(legend).toHaveText(c['legend.flows']);
    await axe(page, '[data-testid="map-legend"]');
    await shot(page, info, `flows-line-${lang}`);
    // A click on the line opens the voyage.
    await clickCanvas(page, drawn.x, drawn.y);
    const panel = page.getByTestId('flow-panel');
    await expect(panel).toBeVisible();
    await expect(page.getByTestId('flow-title')).toContainText(lang === 'it' ? 'Kon-Tiki' : 'Kon-Tiki expedition');
    await expect(page.getByTestId('flow-route')).toHaveText(c['flow.route'].replace('{from}', 'Callao').replace('{to}', 'Raroia'));
    await expect(page.getByTestId('flow-when')).toHaveText('1947');
    await expect(page.getByTestId('flow-certainty')).toHaveText(c['flow.certainty.reconstruction']);
    await expect(page.getByTestId('flow-not-route')).toHaveText(c['flow.notRoute']);
    await expect(page.getByTestId('flow-source').locator('a')).toHaveAttribute('href', 'https://www.wikidata.org/wiki/Q66666935');
    await expect(page.getByTestId('flow-source')).toContainText('CC0');
    // The selected voyage has its highlight.
    expect(await page.evaluate(() => (window.__map as unknown as MapHandle).getLayer('flow-selected') !== undefined)).toBe(true);
    await axe(page, '[data-testid="flow-panel"]');
    await shot(page, info, `flows-${lang}`);
    // Clear selection closes the voyage.
    await page.getByTestId('flow-clear').click();
    await expect(panel).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('the menu offers Movements, off by default, and the toggle writes l=flows and loads the file once', async ({ page }) => {
  await open(page, 't=1947.4&s=20&c=-110,-14&z=3&lang=en');
  const requests = requestsTo(page, '/data/flows/flows.json');
  await page.getByTestId('layers-open').click();
  const box = page.getByTestId('layer-flows');
  await expect(box).not.toBeChecked();
  await expect(box).toHaveAccessibleName(en['layers.flows']);
  await axe(page, '[data-testid="layers-menu"]');
  expect(await flowLayerIds(page)).toEqual([]);
  await expect(page.getByTestId('legend-flows')).toHaveCount(0);
  expect(requests).toEqual([]); // off: no request
  await box.click();
  await expect.poll(() => page.evaluate(() => new URLSearchParams(window.location.hash.slice(1)).get('l'))).toBe('flows');
  await expect.poll(() => flowLayerIds(page)).toContain('flow-line-reconstruction');
  expect(requests).toHaveLength(1);
  await box.click();
  await expect.poll(() => page.evaluate(() => new URLSearchParams(window.location.hash.slice(1)).get('l'))).toBeNull();
  await expect.poll(() => flowLayerIds(page)).toEqual([]);
  await box.click();
  await expect.poll(() => flowLayerIds(page)).toContain('flow-line-reconstruction');
  expect(requests).toHaveLength(1); // turned on again: the file is not requested again
});

test('a date with no voyage draws no line, and the date brings the voyage in and out', async ({ page }) => {
  await open(page, view('en').replace('t=1947.4', 't=1700'));
  await expect.poll(() => linesOf(page, 'voyage')).toBe(0);
  await page.evaluate(() => {
    window.location.hash = window.location.hash.replace('t=1700', 't=1947.4');
  });
  await expect.poll(() => linesOf(page, 'voyage')).toBe(3);
});

test('the tick runs along the line, and reduced motion stops it while the ring and the dot stay', async ({ page }) => {
  const ticks = (p: Page) => p.evaluate(async () => ((await (window.__map as unknown as MapHandle).getSource('flow-ticks')?.getData())?.features.length ?? -1));
  await openMoving(page, view('en'));
  await expect.poll(() => ticks(page)).toBe(3);
  const at = () => page.evaluate(async () => JSON.stringify((await (window.__map as unknown as MapHandle).getSource('flow-ticks')!.getData()).features[0]!.geometry.coordinates));
  const first = await at();
  await expect.poll(at).not.toBe(first); // it moves

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => ticks(page)).toBe(0);
  const ends = await page.evaluate(async () => ((await (window.__map as unknown as MapHandle).getSource('flow-ends')?.getData())?.features.map((f) => f.properties?.end)) ?? []);
  expect(ends).toEqual(expect.arrayContaining(['start', 'end']));

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(() => ticks(page)).toBe(3);
});

const tickPosition = (page: Page) =>
  page.evaluate(async () => JSON.stringify((await (window.__map as unknown as MapHandle).getSource('flow-ticks')?.getData())?.features[0]?.geometry.coordinates ?? null));

test('the map is idle again and again while the tick moves (#368)', async ({ page }) => {
  await openMoving(page, view('en'));
  const start = await tickPosition(page);
  await expect.poll(() => tickPosition(page), { timeout: 30_000, message: 'the tick moves' }).not.toBe(start);
  const seen = await page.evaluate(async () => {
    const map = window.__map as unknown as MapHandle & { on(type: 'idle', fn: () => void): void; off(type: 'idle', fn: () => void): void };
    let idles = 0;
    const count = () => void (idles += 1);
    const places = new Set<string>();
    map.on('idle', count);
    const end = performance.now() + 5000;
    while (performance.now() < end) {
      places.add(JSON.stringify((await map.getSource('flow-ticks')!.getData()).features[0]?.geometry.coordinates ?? null));
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    map.off('idle', count);
    return { idles, places: places.size };
  });
  // Both in the same five seconds: a tick that has stopped leaves the map idle but stays in one place.
  expect(seen.places, 'places the tick was seen at').toBeGreaterThanOrEqual(5);
  expect(seen.idles, 'times the map was idle').toBeGreaterThanOrEqual(5);
});

// A guard for the first load, not the proof of #368: whether one `idle` slips through before the tick keeps the map busy depends on
// timing, and in this test one does, so it passed before the fix too. The test above is the one that fails without it.
test('a voyage link with slow borders loads the region grid and the full basemap, and the tick moves (#368)', async ({ page }) => {
  const context = page.context();
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  const grid = requestsTo(page, '/data/regions.json');
  // The map cannot rest before the voyage is drawn: the land waits for the era index, so the borders are asked for as soon as
  // the map is up, and the borders wait for `release`.
  const index = page.waitForResponse('**/data/polities/index.json').then((r) => r.finished());
  await context.route('**/data/basemap/land.lo.geojson', async (route) => {
    await index;
    await new Promise((resolve) => setTimeout(resolve, 500));
    await route.continue();
  });
  await context.route('**/data/polities/era_1800_2025.pmtiles', async (route) => {
    await released;
    await route.continue();
  });
  await openMoving(page, 't=1947.4&s=20&l=flows&z=2&lang=en');
  await expect.poll(() => tickPosition(page)).not.toBe('null');
  await page.waitForTimeout(1000); // the tick has had time to run
  expect(grid, 'the map was not idle before the borders came').toEqual([]);
  release();
  await expect.poll(() => grid.length, { timeout: 20_000, message: 'the region grid is asked for' }).toBe(1);
  await expect
    .poll(() => page.evaluate(async () => (await (window.__map as unknown as MapHandle).getSource('lakes')!.getData()).features.length), { timeout: 20_000, message: 'the full basemap replaces the preview' })
    .toBeGreaterThan(0);
  const before = await tickPosition(page);
  await expect.poll(() => tickPosition(page), { message: 'the tick moves' }).not.toBe(before);
});

test('a polity selected off screen gets its details when it comes into view while a tick moves (#368)', async ({ page }) => {
  // The Itza of 1654 are chosen by link from a view of Asia; the Guadalajara expedition (New Mexico to Texas) is the voyage of that year.
  await openMoving(page, 't=1654.4&s=10&c=100,40&z=4&l=flows&lang=en&sel=wd:Q606377,1654');
  await expect(page.getByTestId('polity-pending')).toBeAttached({ timeout: 30_000 });
  const before = await tickPosition(page);
  await expect.poll(() => tickPosition(page), { message: 'the tick moves' }).not.toBe(before);
  await page.evaluate(() => (window.__map as unknown as { jumpTo(o: unknown): void }).jumpTo({ center: [-95, 22], zoom: 4 }));
  await expect(page.getByTestId('polity-years')).toBeAttached({ timeout: 20_000 });
  await expect(page.getByTestId('polity-pending')).toHaveCount(0);
});

test('the voyage is reached by keyboard alone: the list names it, Enter opens it, and the focus stays on its button', async ({ page }) => {
  await open(page, view('en'));
  const item = page.getByTestId('flow-list-item');
  // On a phone the sheet starts closed: its handle is a button, opened with Enter.
  const handle = page.getByTestId('panel-toggle');
  if ((await handle.getAttribute('aria-expanded')) === 'false') {
    await handle.focus();
    await page.keyboard.press('Enter');
  }
  await expect(page.getByTestId('flow-list')).toBeVisible();
  await expect(item).toHaveCount(1);
  await expect(item).toHaveText('Kon-Tiki expedition');
  await expect(item).toHaveAttribute('aria-pressed', 'false');
  await axe(page, '[data-testid="flow-list"]');
  // Tab to the button from the top of the page: no pointer is used.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.evaluate(() => window.scrollTo(0, 0));
  let reached = false;
  for (let i = 0; i < 80 && !reached; i += 1) {
    await page.keyboard.press('Tab');
    reached = await item.evaluate((el) => el === document.activeElement);
  }
  expect(reached, 'Tab reaches the voyage button').toBe(true);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('flow-panel')).toBeVisible();
  await expect(page.getByTestId('flow-title')).toContainText('Kon-Tiki');
  await expect(item).toHaveAttribute('aria-pressed', 'true');
  await expect(item).toBeFocused();
  // The same voyage is selected on the map: the highlight layer filters on it.
  await page.getByTestId('flow-clear').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('flow-panel')).toHaveCount(0);
  await expect(item).toHaveAttribute('aria-pressed', 'false');
});

test('selecting a voyage frames it: both ends are inside the map the top bar and the sheet leave clear', async ({ page }, info) => {
  // Start from a view that shows neither end, at a world zoom, so the camera must move.
  await open(page, `t=1947.4&s=20&c=60,40&z=2&l=flows&lang=it`);
  const handle = page.getByTestId('panel-toggle');
  if ((await handle.getAttribute('aria-expanded')) === 'false') await handle.click();
  await page.getByTestId('flow-list-item').click();
  await expect(page.getByTestId('flow-panel')).toBeVisible();
  const clear = () =>
    page.evaluate(
      ([id]) => {
        const map = window.__map as unknown as MapHandle & { getCanvas(): HTMLCanvasElement };
        const canvas = map.getCanvas().getBoundingClientRect();
        const topbar = document.querySelector('.topbar')!.getBoundingClientRect();
        const panel = document.querySelector('[data-testid="panel"]')!.getBoundingClientRect();
        // The sheet covers the bottom of the map on a phone; beside the map on a wide screen it covers nothing of it.
        const sheet = panel.top > canvas.top + canvas.height / 3 && panel.left <= canvas.left + 1 ? panel.top : canvas.bottom;
        return map.getSource('flow-lines')!.getData().then((d) => {
          const f = d.features.find((x) => x.properties?.id === id && x.properties?.copy === 0)!;
          const line = f.geometry.coordinates as number[][];
          return [line[0]!, line[line.length - 1]!].map(([lng, lat]) => {
            const p = map.project([lng!, lat!]);
            const x = p.x + canvas.left;
            const y = p.y + canvas.top;
            return x >= canvas.left && x <= canvas.right && y >= topbar.bottom && y <= sheet;
          });
        });
      },
      [KON_TIKI],
    );
  await expect.poll(clear).toEqual([true, true]);
  await shot(page, info, 'flows-selected-it');
});

test('no list while the layer is off or the date has no voyage', async ({ page }) => {
  await open(page, 't=1947.4&s=20&c=-110,-14&z=3&lang=en');
  await expect(page.getByTestId('flow-list')).toHaveCount(0);
  await open(page, view('en').replace('t=1947.4', 't=1700'));
  await expect(page.getByTestId('flow-list')).toHaveCount(0);
});

test('Escape on the map clears the selected voyage', async ({ page }) => {
  await open(page, view('en'));
  const drawn = await line(page);
  await clickCanvas(page, drawn.x, drawn.y);
  await expect(page.getByTestId('flow-panel')).toBeVisible();
  await page.locator('[data-testid="map-canvas"] canvas').focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('flow-panel')).toHaveCount(0);
});

const HIMMELPFORT = 'flow:wd:Q935936';
const houses = (lang: 'en' | 'it', t = 1299.5) => `t=${t}&s=20&c=12.99,52.75&z=7&l=flows&lang=${lang}`;

for (const [lang, cat] of [['en', en], ['it', it]] as const) {
  const c = cat as Record<string, string>;

  test(`a monastic foundation is a line of round dots, a click opens it, and legend and panel say it shows no route (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    await open(page, houses(lang));
    const drawn = await line(page, HIMMELPFORT, 'flow-line-foundation');
    expect(drawn.copies).toBe(3);
    expect(drawn.dash).toEqual([0, 2]);
    await expect.poll(() => lineAt(page, drawn.x, drawn.y, 'flow-line-foundation')).toBe(true);
    expect(await lineAt(page, drawn.x, drawn.y)).toBe(false); // no voyage dashes over the dots
    const details = page.getByTestId('map-legend');
    if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) await page.getByTestId('map-legend-toggle').click();
    await expect(page.getByTestId('legend-foundations')).toHaveText(c['legend.foundations']!);
    await expect(page.getByTestId('legend-flows')).toHaveText(c['legend.flows']!);
    await axe(page, '[data-testid="map-legend"]');
    await shot(page, info, `foundations-line-${lang}`);
    await clickCanvas(page, drawn.x, drawn.y);
    await expect(page.getByTestId('flow-title')).toContainText('Himmelpfort Abbey');
    await expect(page.getByTestId('flow-route')).toHaveText(c['flow.foundation.route']!.replace('{from}', 'Lehnin Abbey').replace('{year}', '1299'));
    await expect(page.getByTestId('flow-when')).toContainText('1299');
    await expect(page.getByTestId('flow-certainty')).toHaveText(c['flow.certainty.reconstruction']!);
    await expect(page.getByTestId('flow-not-route')).toHaveText(c['flow.foundation.notRoute']!);
    await expect(page.getByTestId('flow-source').locator('a')).toHaveAttribute('href', 'https://www.wikidata.org/wiki/Q935936');
    await axe(page, '[data-testid="flow-panel"]');
    await shot(page, info, `foundations-${lang}`);
    expect(errors).toEqual([]);
  });
}

test('foundations are drawn for 100 years from their founding year, and run no tick', async ({ page }, info) => {
  await open(page, houses('en', 1117).replace('s=20', 's=1'));
  await expect.poll(() => linesOf(page, 'foundation')).toBe(0);
  await expect(page.getByTestId('foundation-list')).toHaveCount(0);
  // Himmelpfort is of 1299: there in 1398, gone in 1400.
  const himmelpfort = () => page.evaluate(async (id) => (await (window.__map as unknown as MapHandle).getSource('flow-lines')?.getData())?.features.filter((f) => f.properties?.id === id).length ?? -1, HIMMELPFORT);
  await open(page, houses('en', 1398));
  await expect.poll(himmelpfort).toBe(3);
  await open(page, houses('en', 1400));
  await expect.poll(himmelpfort).toBe(0);
  await open(page, houses('en', 1200).replace('c=12.99,52.75&z=7', 'c=4.5,47.3&z=6'));
  await expect.poll(() => linesOf(page, 'foundation')).toBe(297); // 99 houses, in three world copies
  await shot(page, info, 'foundations-burgundy-1200');
  // Nothing travelled along a foundation: with motion allowed there is still no tick.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await mapIdle(page);
  expect(await page.evaluate(async () => (await (window.__map as unknown as MapHandle).getSource('flow-ticks')!.getData()).features.length)).toBe(0);
});

test('a file with voyages only gives the legend no line about daughter houses', async ({ page }) => {
  await page.route('**/flows/flows.json', async (route) => {
    const doc = await (await route.fetch()).json();
    await route.fulfill({ json: { ...doc, flows: doc.flows.filter((f: { kind: string }) => f.kind === 'voyage') } });
  });
  await open(page, view('en'));
  await expect.poll(() => linesOf(page, 'voyage')).toBeGreaterThan(0);
  await expect(page.getByTestId('legend-flows')).toHaveCount(1);
  await expect(page.getByTestId('legend-foundations')).toHaveCount(0);
});

test('the foundations are reached by keyboard: the newest are listed, the older ones unfold, and Enter opens one', async ({ page }) => {
  await open(page, houses('en'));
  const handle = page.getByTestId('panel-toggle');
  if ((await handle.getAttribute('aria-expanded')) === 'false') {
    await handle.focus();
    await page.keyboard.press('Enter');
  }
  const items = page.getByTestId('foundation-list-item');
  await expect(items.first()).toContainText('Himmelpfort Abbey');
  await expect(items.first()).toContainText('Daughter house of Lehnin Abbey, founded in 1299');
  await axe(page, '[data-testid="foundation-list"]');
  await expect(items.nth(8)).toBeHidden();
  await page.getByTestId('foundation-list-more').focus();
  await page.keyboard.press('Enter');
  await expect(items.nth(8)).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(items.nth(8)).toBeFocused();
  await items.first().focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('flow-title')).toContainText('Himmelpfort Abbey');
  await expect(items.first()).toHaveAttribute('aria-pressed', 'true');
});

/** Texel to Batavia with a dated call at the Cape: the busiest flow of the Dutch East India Company, in the 1720s. */
const TEXEL_BATAVIA = 'flow:das:out:pl065-pl007:cape';
const ships = (lang: 'en' | 'it', t = 1725.5) => `t=${t}&s=20&c=30,0&z=2&l=flows&lang=${lang}`;

for (const lang of ['en', 'it'] as const) {
  test(`Dutch East India voyages are a band with dashes and dots, a click opens one, and the panel gives the voyages by decade (${lang})`, async ({ page }, info) => {
    const c = (lang === 'en' ? en : it) as Record<string, string>;
    await open(page, ships(lang));
    const drawn = await line(page, TEXEL_BATAVIA, 'flow-line-trade');
    expect(drawn.copies).toBe(3);
    expect(drawn.dash).toHaveLength(4);
    await expect(page.getByTestId('legend-trade')).toHaveText(c['legend.trade']!);
    await shot(page, info, `trade-line-${lang}`);
    const handle = page.getByTestId('panel-toggle');
    if ((await handle.getAttribute('aria-expanded')) === 'false') await handle.click();
    await page.getByTestId('trade-list-item').filter({ hasText: lang === 'en' ? 'Texel to Batavia, calling at the Cape' : 'Da Texel a Batavia, con scalo al Capo' }).click();
    await expect(page.getByTestId('flow-route')).toHaveText(c['flow.trade.route.call']!.replace('{from}', 'Texel').replace('{to}', lang === 'en' ? 'Batavia (Jakarta)' : 'Batavia (Giacarta)').replace('{count}', '2091'));
    await expect(page.getByTestId('flow-scope')).toHaveText(`${c['flow.trade.scope']} ${c['flow.trade.left.out']}`);
    await expect(page.getByTestId('flow-not-route')).toHaveText(c['flow.trade.notRoute.call']!);
    expect(await page.getByTestId('flow-periods').locator('tr').count()).toBeGreaterThan(10);
    await axe(page, '[data-testid="flow-periods"]');
    await shot(page, info, `trade-${lang}`);
  });
}

test('a click on the band of a Dutch East India flow opens it', async ({ page }) => {
  await open(page, ships('en'));
  // The band lies beside the line, so the point is asked of the map, not computed from the line.
  const at = await page.evaluate(() => {
    const map = window.__map as unknown as MapHandle;
    const { width, height } = document.querySelector('canvas.maplibregl-canvas')!.getBoundingClientRect();
    for (let y = height * 0.3; y < height * 0.7; y += 3) for (let x = width * 0.3; x < width * 0.7; x += 3) {
      const layers = (map.queryRenderedFeatures([x, y], undefined) as unknown as { layer: { id: string } }[]).map((f) => f.layer.id);
      if (layers.includes('flow-trade-band') && !layers.some((l) => /^(event|place)/.test(l))) return { x, y };
    }
    return null;
  });
  expect(at).not.toBeNull();
  await page.locator('canvas.maplibregl-canvas').click({ position: at! });
  await expect(page.getByTestId('flow-periods')).toBeVisible();
});

test('a Dutch East India flow leaves the map in a decade without voyages, and comes back', async ({ page }) => {
  // Vlie to Batavia by the Cape: ships were at sea from 1654 to 1665, and one more from 1688 to 1689. Its segment covers the years between.
  const VLIE = 'flow:das:out:pl071-pl007:cape';
  const drawn = () => page.evaluate(async (id) => (await (window.__map as unknown as MapHandle).getSource('flow-lines')?.getData())?.features.filter((f) => f.properties?.id === id).length ?? -1, VLIE);
  await open(page, ships('en', 1663.5));
  await expect.poll(drawn).toBe(3);
  await page.evaluate(() => {
    window.location.hash = window.location.hash.replace('t=1663.5', 't=1677.5');
  });
  await expect.poll(drawn).toBe(0);
  expect(await linesOf(page, 'trade')).toBeGreaterThan(0); // the other flows of the 1670s are drawn
  await page.evaluate(() => {
    window.location.hash = window.location.hash.replace('t=1677.5', 't=1689.5');
  });
  await expect.poll(drawn).toBe(3);
});
