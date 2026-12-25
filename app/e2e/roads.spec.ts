import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { MAP_CLOSED, mapIdle, pageErrors, shot } from './map-helpers';

/**
 * Issue #270 PR 3 (the Roman roads layer): the road network of `roads/roads.json` (Itiner-e, CC BY 4.0) drawn as thin blue-green
 * lines under the voyages, dashed by the certainty of the course, filtered by the date. The layer is off by default and the file is
 * requested only with it on. A click on a line opens the road in the panel; the keyboard list "Longest roads in view" reaches the
 * same detail without a pointer. On the fixture build the file is the committed snapshot of the real dataset: 14,438 sections, 486
 * dated by the source and the rest carrying the whole span, c. 300 BCE to 300 CE. Italy at the year 100 shows hundreds of them.
 */

type Geo = { features: { geometry: { type: string; coordinates: unknown }; properties?: Record<string, unknown> }[] };
type MapHandle = {
  getLayer(id: string): unknown;
  getFilter(id: string): unknown;
  getPaintProperty(id: string, name: string): unknown;
  getLayoutProperty(id: string, name: string): unknown;
  getStyle(): { layers: { id: string }[] };
  getSource(id: string): { getData(): Promise<Geo> } | undefined;
  project(ll: [number, number]): { x: number; y: number };
  queryRenderedFeatures(geometry?: unknown, o?: { layers: string[] }): { properties: Record<string, unknown> }[];
  getCanvas(): HTMLCanvasElement;
};

const LINES = ['roman-road-line-certain', 'roman-road-line-estimate', 'roman-road-line-reconstruction'];
const ITALY = 't=100&s=20&c=12.5,42.2&z=6';
const view = (lang: 'en' | 'it', layers = 'roads') => `${ITALY}&l=${layers}&lang=${lang}`;

async function open(page: Page, hash: string): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('about:blank');
  await page.goto(`/#${hash}`);
  await mapIdle(page);
}

function requestsTo(page: Page, part: string): string[] {
  const urls: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes(part)) urls.push(r.url());
  });
  return urls;
}

const roadLayerIds = (page: Page) => page.evaluate(() => (window.__map as unknown as MapHandle).getStyle().layers.map((l) => l.id).filter((id) => id.startsWith('roman-road-')));

/** The roads the map draws in the viewport now, by id. */
const rendered = (page: Page) =>
  page.evaluate((layers) => {
    const map = window.__map as unknown as MapHandle;
    const ids = (map.queryRenderedFeatures(undefined, { layers: layers.filter((l) => map.getLayer(l)) }) ?? []).map((f) => String(f.properties.id));
    return [...new Set(ids)];
  }, LINES);

/** Waits for the file: the source holds every road. */
const loaded = (page: Page) =>
  expect.poll(() => page.evaluate(async () => ((await (window.__map as unknown as MapHandle).getSource('roman-road-lines')?.getData())?.features.length ?? 0))).toBeGreaterThan(14000);

/** A road in view to click: the canvas pixel of a vertex of a drawn line, where the road queried at the pixel is the one chosen. */
async function aim(page: Page): Promise<{ x: number; y: number; ids: string[] }> {
  await expect.poll(() => rendered(page).then((r) => r.length)).toBeGreaterThan(20);
  return page.evaluate(
    ([layers]) => {
      const map = window.__map as unknown as MapHandle;
      const canvas = map.getCanvas();
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      // The clear middle of the map: a point with exactly one road within a finger's reach, found on a grid.
      for (let y = h * 0.3; y < h * 0.55; y += 7) {
        for (let x = w * 0.3; x < w * 0.7; x += 7) {
          const box: [[number, number], [number, number]] = [[x - 14, y - 14], [x + 14, y + 14]];
          const hit = map.queryRenderedFeatures(box, { layers: layers! });
          const exact = map.queryRenderedFeatures([[x - 2, y - 2], [x + 2, y + 2]], { layers: layers! });
          const ids = [...new Set(hit.map((f) => String(f.properties.id)))];
          if (exact.length && ids.length === 1) return { x, y, ids };
        }
      }
      throw new Error('no isolated road line in the middle of the map');
    },
    [LINES],
  );
}

async function axe(page: Page, include: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include(include).options({ rules: { 'target-size': { enabled: true } } }).analyze();
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
  expect(serious).toEqual([]);
}

async function clickCanvas(page: Page, x: number, y: number): Promise<void> {
  const box = (await page.locator('[data-testid="map-canvas"] canvas').boundingBox())!;
  await page.mouse.click(box.x + x, box.y + y);
}

async function openSheet(page: Page): Promise<void> {
  const handle = page.getByTestId('panel-toggle');
  if ((await handle.getAttribute('aria-expanded')) === 'false') {
    await handle.focus();
    await page.keyboard.press('Enter');
  }
}

for (const [lang, cat] of [['en', en], ['it', it]] as const) {
  const c = cat as Record<string, string>;

  test(`the roads are thin dashed lines, the legend says most have no date, and a click opens the road in the panel (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    await open(page, view(lang));
    await loaded(page);
    expect(await roadLayerIds(page)).toEqual(['roman-road-selected', ...LINES]);
    expect(await page.evaluate(() => (window.__map as unknown as MapHandle).getPaintProperty('roman-road-line-estimate', 'line-dasharray'))).toEqual([4, 2]);
    expect(await page.evaluate(() => (window.__map as unknown as MapHandle).getLayoutProperty('roman-road-line-estimate', 'visibility') ?? 'visible')).toBe('visible');
    // The legend names the roads and says most have no date. On a phone the legend starts closed.
    const details = page.getByTestId('map-legend');
    if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) await page.getByTestId('map-legend-toggle').click();
    const legend = page.getByTestId('legend-roads');
    await expect(legend).toBeVisible();
    await expect(legend).toHaveText(c['legend.roads']);
    await axe(page, '[data-testid="map-legend"]');
    // The data line names Itiner-e while the roads are on.
    await expect(page.getByTestId('attribution-roads')).toHaveText(c['attribution.roads']);
    await expect(page.getByTestId('map-attribution')).toContainText('Cliopatria');
    const target = await aim(page);
    await shot(page, info, `roads-line-${lang}`);
    // A click on the line opens the road. No polity is selected under it.
    await clickCanvas(page, target.x, target.y);
    const panel = page.getByTestId('road-panel');
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute('data-road', target.ids[0]!);
    await expect(page.getByTestId('road-title')).not.toBeEmpty();
    await expect(page.getByTestId('road-class')).toHaveText(new RegExp(`${c['road.class.main']}|${c['road.class.secondary']}`));
    await expect(page.getByTestId('road-length')).toContainText(c['road.km']!.replace('{km}', '').trim().split(' ')[0]!);
    await expect(page.getByTestId('road-certainty')).toHaveAttribute('data-certainty', /certain|estimate|reconstruction/);
    await expect(page.getByTestId('road-dating-note')).toHaveText(new RegExp(['span', 'both', 'start', 'end', 'construction'].map((k) => c[`road.dating.${k}`]!.slice(0, 20)).join('|')));
    await expect(page.getByTestId('road-source').locator('a')).toHaveAttribute('href', 'https://doi.org/10.5281/zenodo.17122148');
    await expect(page.getByTestId('road-source')).toContainText('CC BY 4.0');
    await expect(page.getByTestId('polity-details')).toHaveCount(0);
    // The selected road has its highlight on the map.
    expect(await page.evaluate(() => (window.__map as unknown as MapHandle).getLayer('roman-road-selected') !== undefined)).toBe(true);
    await axe(page, '[data-testid="road-panel"]');
    await shot(page, info, `roads-${lang}`);
    await page.getByTestId('road-clear').click();
    await expect(panel).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('the menu offers Roman roads under Movements, off by default, and the toggle writes l=roads and loads the file once', async ({ page }) => {
  await open(page, `${ITALY}&lang=en`);
  const requests = requestsTo(page, '/data/roads/roads.json');
  await page.getByTestId('layers-open').click();
  const box = page.getByTestId('layer-roads');
  await expect(box).not.toBeChecked();
  await expect(box).toHaveAccessibleName(en['layers.roads']);
  const order = await page.locator('[data-testid="layers-menu"] input[type="checkbox"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
  expect(order.indexOf('layer-roads')).toBe(order.indexOf('layer-flows') + 1);
  await axe(page, '[data-testid="layers-menu"]');
  expect(await roadLayerIds(page)).toEqual([]);
  await expect(page.getByTestId('legend-roads')).toHaveCount(0);
  await expect(page.getByTestId('road-list')).toHaveCount(0);
  await expect(page.getByTestId('attribution-roads')).toHaveCount(0);
  expect(requests).toEqual([]); // off: no request
  await box.click();
  await expect.poll(() => page.evaluate(() => new URLSearchParams(window.location.hash.slice(1)).get('l'))).toBe('roads');
  await expect.poll(() => roadLayerIds(page)).toContain('roman-road-line-estimate');
  await expect(page.getByTestId('attribution-roads')).toHaveText(en['attribution.roads']);
  expect(requests).toHaveLength(1);
  await box.click();
  await expect(page.getByTestId('attribution-roads')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => new URLSearchParams(window.location.hash.slice(1)).get('l'))).toBeNull();
  await expect.poll(() => roadLayerIds(page)).toEqual([]);
  await box.click();
  await expect.poll(() => roadLayerIds(page)).toContain('roman-road-line-estimate');
  expect(requests).toHaveLength(1); // turned on again: the file is not requested again
});

test('the date brings the roads in and out: drawn in the year 100, gone in 1500', async ({ page }) => {
  await open(page, view('en'));
  await loaded(page);
  await expect.poll(() => rendered(page).then((r) => r.length)).toBeGreaterThan(20);
  await page.evaluate(() => {
    window.location.hash = window.location.hash.replace('t=100', 't=1500');
  });
  await expect.poll(() => rendered(page).then((r) => r.length)).toBe(0);
  await expect(page.getByTestId('road-list')).toHaveCount(0);
  await expect(page.getByTestId('attribution-roads')).toHaveCount(0); // no road drawn in view: Itiner-e is not credited
  await page.evaluate(() => {
    window.location.hash = window.location.hash.replace('t=1500', 't=100');
  });
  await expect.poll(() => rendered(page).then((r) => r.length)).toBeGreaterThan(20);  await expect(page.getByTestId('attribution-roads')).toHaveText(en['attribution.roads']);
});

test('a road is reached by keyboard alone: the list names the longest roads in view, Enter opens one, and the focus stays on its button', async ({ page }) => {
  await open(page, view('en'));
  await loaded(page);
  await openSheet(page);
  await expect(page.getByTestId('road-list')).toBeVisible();
  const items = page.getByTestId('road-list-item');
  await expect(items).toHaveCount(8);
  await expect(page.getByTestId('road-list').getByRole('heading')).toHaveText(en['road.list']);
  await axe(page, '[data-testid="road-list"]');
  const item = items.first();
  const first = (await item.textContent())!;
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.evaluate(() => window.scrollTo(0, 0));
  let reached = false;
  for (let i = 0; i < 120 && !reached; i += 1) {
    await page.keyboard.press('Tab');
    reached = await item.evaluate((el) => el === document.activeElement);
  }
  expect(reached, 'Tab reaches the road button').toBe(true);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('road-panel')).toBeVisible();
  await expect(first).toContain((await page.getByTestId('road-title').textContent())!);
  await expect(page.getByTestId('road-list-item').first()).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('road-clear').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('road-panel')).toHaveCount(0);
});

test('selecting a road from the list frames it: its whole box is inside the map the top bar and the sheet leave clear', async ({ page }, info) => {
  // A world-scale view that shows almost none of the road, so the camera must move.
  await open(page, `t=100&s=20&c=60,40&z=3&l=roads&lang=it`);
  await loaded(page);
  await openSheet(page);
  const item = page.getByTestId('road-list-item').first();
  await expect(item).toBeVisible();
  await item.click();
  await expect(page.getByTestId('road-panel')).toBeVisible();
  const id = (await page.getByTestId('road-panel').getAttribute('data-road'))!;
  const clear = () =>
    page.evaluate(
      ([rid]) => {
        const map = window.__map as unknown as MapHandle;
        const canvas = map.getCanvas().getBoundingClientRect();
        const topbar = document.querySelector('.topbar')!.getBoundingClientRect();
        const panel = document.querySelector('[data-testid="panel"]')!.getBoundingClientRect();
        const sheet = panel.top > canvas.top + canvas.height / 3 && panel.left <= canvas.left + 1 ? panel.top : canvas.bottom;
        return map.getSource('roman-road-lines')!.getData().then((d) => {
          const f = d.features.find((x) => x.properties?.id === rid)!;
          const lines = f.geometry.coordinates as number[][][];
          const all = lines.flat();
          const xs = all.map((p) => p[0]!);
          const ys = all.map((p) => p[1]!);
          const corners: [number, number][] = [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]];
          return corners.map(([lng, lat]) => {
            const p = map.project([lng, lat]);
            const x = p.x + canvas.left;
            const y = p.y + canvas.top;
            return x >= canvas.left && x <= canvas.right && y >= topbar.bottom && y <= sheet;
          });
        });
      },
      [id],
    );
  await expect.poll(clear).toEqual([true, true]);
  await shot(page, info, 'roads-selected-it');
});

test('Escape on the map clears the selected road', async ({ page }) => {
  await open(page, view('en'));
  await loaded(page);
  const target = await aim(page);
  await clickCanvas(page, target.x, target.y);
  await expect(page.getByTestId('road-panel')).toBeVisible();
  await page.locator('[data-testid="map-canvas"] canvas').focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('road-panel')).toHaveCount(0);
});

test('the date is a filter on the layers, not new data: the window follows the date and the dated roads are in the file', async ({ page }) => {
  await open(page, view('en'));
  await loaded(page);
  const read = () =>
    page.evaluate(async () => {
      const map = window.__map as unknown as MapHandle;
      const data = await map.getSource('roman-road-lines')!.getData();
      const t0s = data.features.map((f) => Number(f.properties?.t0));
      return { filter: JSON.stringify(map.getFilter('roman-road-line-estimate')), dated: t0s.filter((t) => t > -299).length, all: t0s.length };
    });
  // Year -250 with a span of 20 has a window of [-250.5, -249.5]: a road must start before its end and end after its start.
  await page.evaluate(() => {
    window.location.hash = window.location.hash.replace('t=100', 't=-250');
  });
  await expect.poll(async () => (await read()).filter).toContain('-249.5');
  const early = await read();
  expect(early.filter).toContain('-249.5');
  expect(early.filter).toContain('-250.5');
  // The file holds the roads the source dates (486), which start after the first year of the span.
  expect(early.dated).toBeGreaterThan(100);
  expect(early.all).toBeGreaterThan(14000);
  await page.evaluate(() => {
    window.location.hash = window.location.hash.replace('t=-250', 't=100');
  });
  await expect.poll(async () => (await read()).filter).toContain('100.5');
});

test('a selected road is cleared when its layer is turned off, and when the date leaves the road behind', async ({ page }) => {
  await open(page, view('en'));
  await loaded(page);
  const target = await aim(page);
  await clickCanvas(page, target.x, target.y);
  await expect(page.getByTestId('road-panel')).toBeVisible();
  await page.evaluate(() => {
    window.location.hash = window.location.hash.replace('t=100', 't=1500');
  });
  await expect(page.getByTestId('road-panel')).toHaveCount(0);
  // Back to the date and the view the test started in (selecting a road framed it, so the camera moved).
  await page.evaluate((h) => {
    window.location.hash = h;
  }, view('en'));
  await expect.poll(() => rendered(page).then((r) => r.length)).toBeGreaterThan(20);
  const again = await aim(page);
  await clickCanvas(page, again.x, again.y);
  await expect(page.getByTestId('road-panel')).toBeVisible();
  await page.getByTestId('layers-open').click();
  await page.getByTestId('layer-roads').click();
  await expect(page.getByTestId('road-panel')).toHaveCount(0);
  await expect(page.getByTestId('road-list')).toHaveCount(0);
});

test('a road list chunk that fails to load shows a note with Retry, the app stays, and Retry loads it', async ({ page }) => {
  let blocked = true;
  await page.route('**/assets/RoadList-*.js', (route) => (blocked ? route.abort() : route.fallback()));
  await open(page, view('en'));
  await loaded(page);
  await openSheet(page);
  await expect(page.getByTestId('lazy-failed')).toBeVisible();
  await expect(page.getByTestId('lazy-failed')).toContainText(en['panel.lazyFailed']);
  await expect(page.getByTestId('panel-toggle')).toBeVisible(); // the shell is still there
  await expect(page.getByTestId('timeline-area')).toBeVisible();
  blocked = false;
  await page.getByTestId('lazy-retry').click();
  await expect(page.getByTestId('road-list')).toBeVisible();
  await expect(page.getByTestId('lazy-failed')).toHaveCount(0);
});

test('a selected road is cleared when the date reaches the cosmos, where the map is replaced', async ({ page }) => {
  await open(page, view('en'));
  await loaded(page);
  const target = await aim(page);
  await clickCanvas(page, target.x, target.y);
  await expect(page.getByTestId('road-panel')).toBeVisible();
  await page.evaluate(() => {
    window.location.hash = `t=${2000 - 13.5e9}&s=1000000000&lang=en&l=roads`;
  });
  await expect(page.getByTestId('road-panel')).toHaveCount(0, MAP_CLOSED);
  await page.evaluate((h) => {
    window.location.hash = h;
  }, view('en'));
  await expect(page.getByTestId('road-panel')).toHaveCount(0); // back on the map, nothing is selected
});
