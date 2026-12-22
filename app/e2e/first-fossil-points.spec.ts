import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { openPanel } from './lists-helpers';
import { mapIdle, pageErrors } from './map-helpers';

/**
 * Issue #247, part a, PR 3: a point on the slice for the oldest occurrence of each group whose first known fossil falls in the stage
 * under the date. On the fixture build the Maastrichtian (72.2 to 66 Ma) holds two placed groups, Hamamelidopsida and
 * Hamamelidophyceae, both at collection 48213 (101.6 W, 46.7 N on the 10 Ma slice); the Campanian holds one, Heterotardigrada.
 * The points show with the Fossils layer (`l=life`) and nothing else.
 */

const SHOTS = process.env.SHOTS_DIR ?? 'test-results/shots';
function shot(page: Page, info: TestInfo, name: string) {
  return page.screenshot({ path: `${SHOTS}/first-fossil-points-${name}-${info.project.name}.png` });
}
const at = (ma: number) => 2000 - ma * 1e6;
const view = (ma: number, lang: 'en' | 'it', layers = 'life') => `t=${at(ma)}&s=20000000&c=-101.6,52&z=4&l=${layers}&lang=${lang}`;
const phone = (page: Page): boolean => (page.viewportSize()?.width ?? 0) <= 760;

async function open(page: Page, hash: string): Promise<void> {
  await page.goto('about:blank');
  await page.goto(`/#${hash}`);
  await mapIdle(page);
}

type MapHandle = {
  getLayer(id: string): unknown;
  querySourceFeatures(id: string): { properties: { name: string; collection: string } }[];
  getLayoutProperty(id: string, name: string): unknown;
  project(lngLat: [number, number]): { x: number; y: number };
};

/** The names of the points the source holds. */
function pointNames(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const map = window.__map as unknown as MapHandle;
    return map.getLayer('fossil-first-dot') ? [...new Set(map.querySourceFeatures('fossil-first-src').map((f) => f.properties.name))].sort() : [];
  });
}

async function axe(page: Page, include: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include(include).options({ rules: { 'target-size': { enabled: true } } }).analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

for (const [lang, cat] of [['en', en], ['it', it]] as const) {
  const c = cat as Record<string, string>;

  test(`with the Fossils layer on, the groups of the stage get a point on the slice, a card line and the PBDB credit (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    await open(page, view(69, lang));
    await expect.poll(() => pointNames(page)).toEqual(['Hamamelidophyceae', 'Hamamelidopsida']);
    const card = page.getByTestId('paleo-note');
    await expect(card).toBeVisible();
    await expect(card).toContainText(lang === 'en' ? '2 groups of living things first seen in this stage have their oldest known fossils marked on the map' : '2 gruppi di esseri viventi comparsi in questo piano hanno il fossile noto più antico segnato sulla mappa');
    await expect(page.getByTestId('map-attribution')).toContainText('Paleobiology Database');
    // The legend of the Fossils layer and the credit speak of PBDB, and the card never says "origin".
    expect(await card.innerText()).not.toMatch(/origin|origine/i);
    await shot(page, info, `${lang}-69ma-map`);
    expect(errors).toEqual([]);
    expect(c['map.life.points']).toBeTruthy();
  });

  test(`a click on the point lists the groups with the collection's age range and a PBDB link; the panel gives the same by keyboard (${lang})`, async ({ page }, info) => {
    await open(page, view(69, lang));
    await expect.poll(() => pointNames(page)).toHaveLength(2);
    const px = await page.evaluate(() => {
      const map = window.__map as unknown as MapHandle;
      const p = map.project([-101.6, 46.7]);
      const rect = document.querySelector('[data-testid="map-canvas"]')!.getBoundingClientRect();
      return { x: rect.left + p.x, y: rect.top + p.y };
    });
    await page.mouse.click(px.x, px.y);
    const popup = page.locator('.life-popup');
    await expect(popup).toBeVisible();
    await expect(popup.locator('p')).toHaveCount(2);
    await expect(popup.locator('[lang="la"]')).toHaveText(['Hamamelidophyceae', 'Hamamelidopsida']);
    await expect(popup).toContainText(lang === 'en' ? 'Oldest known fossil in the Paleobiology Database' : 'Fossile noto più antico nel Paleobiology Database');
    await expect(popup.getByRole('link').first()).toHaveAttribute('href', 'https://paleobiodb.org/classic/basicCollectionSearch?collection_no=48213');
    // Nothing draws over the popup: the element at each corner of its text box and at its close button is the popup's own.
    const covered = await page.evaluate(() => {
      const el = document.querySelector('.maplibregl-popup')!;
      // The text box, not the popup element: that one also holds the anchor tip, which is not part of the text.
      const r = el.querySelector('.maplibregl-popup-content')!.getBoundingClientRect();
      const close = el.querySelector('.maplibregl-popup-close-button')!.getBoundingClientRect();
      const pts: [number, number][] = [[r.left + 2, r.top + 2], [r.right - 2, r.top + 2], [r.left + 2, r.bottom - 2], [r.right - 2, r.bottom - 2], [close.left + close.width / 2, close.top + close.height / 2]];
      return pts.filter(([x, y]) => !el.contains(document.elementFromPoint(x, y))).length;
    });
    expect(covered).toBe(0);
    await shot(page, info, `${lang}-69ma-popup`);
    const closeBox = (await page.locator('.life-popup-host .maplibregl-popup-close-button').boundingBox())!;
    expect(closeBox.width).toBeGreaterThanOrEqual(24);
    expect(closeBox.height).toBeGreaterThanOrEqual(24);
    await page.locator('.life-popup-host .maplibregl-popup-close-button').click();
    await expect(popup).toHaveCount(0);

    // The panel: each placed group has a line with its collection and the same link, reachable with the keyboard.
    await openPanel(page);
    await expect(page.getByTestId('life-block')).toBeVisible();
    const finds = page.getByTestId('life-find');
    await expect(finds).toHaveCount(2);
    await expect(finds.first()).toContainText(lang === 'en' ? 'Oldest find' : 'Fossile più antico');
    const link = finds.first().getByRole('link');
    await expect(link).toHaveAttribute('href', 'https://paleobiodb.org/classic/basicCollectionSearch?collection_no=48213');
    await link.focus();
    await expect(link).toBeFocused();
    await expect(finds.first()).toContainText(lang === 'en' ? 'Marked on the map.' : 'Segnato sulla mappa.');
    await axe(page, '[data-testid="deep-panel"]');
    await shot(page, info, `${lang}-69ma-panel`);
  });
}

test('with the Fossils layer off there is no point and no card line, and turning it on adds them', async ({ page }) => {
  await open(page, view(69, 'en', ''));
  await expect(page.getByTestId('paleo-note')).toBeVisible();
  expect(await pointNames(page)).toEqual([]);
  await expect(page.getByTestId('paleo-note')).not.toContainText('marked on the map');
  await page.evaluate((h) => {
    window.location.hash = h;
  }, view(69, 'en', 'life'));
  await expect.poll(() => pointNames(page)).toHaveLength(2);
});

test('a stage with no placed group, or a date before the slices, draws no point and no line', async ({ page }) => {
  const errors = pageErrors(page);
  // The Rupelian (33.9 to 28.1 Ma) has no placed group; the Fortunian's 30 groups have no position on the fixture slices.
  for (const ma of [30, 535]) {
    await open(page, view(ma, 'en'));
    await expect(page.getByTestId('paleo-note')).toBeVisible();
    expect(await pointNames(page)).toEqual([]);
    await expect(page.getByTestId('paleo-note')).not.toContainText('marked on the map');
  }
  expect(errors).toEqual([]);
});

/** The number of fossil cell layers, and whether every one is under the first-fossil dot in the map's own draw order. */
function cellOrder(page: Page): Promise<{ cells: number; under: boolean }> {
  return page.evaluate(() => {
    const map = window.__map as unknown as { getStyle(): { layers: { id: string }[] } };
    const ids = map.getStyle().layers.map((l) => l.id);
    const dot = ids.indexOf('fossil-first-dot');
    const cells = ids.filter((id) => id.startsWith('fossil-') && !id.startsWith('fossil-first-'));
    return { cells: cells.length, under: dot >= 0 && cells.every((id) => ids.indexOf(id) < dot) };
  });
}

// The fixture's Müller slices are 0, 5 and 10 Ma, so every date older than 10 Ma draws the 10 Ma slice: this test follows the stage; the choice of slice is a unit test (`mapPoints.test.ts`).
test('the points follow the stage, and the cell sets of a later stage are drawn under them', async ({ page }, info) => {
  await open(page, view(78, 'en'));
  await expect.poll(() => pointNames(page)).toEqual(['Heterotardigrada']);
  await expect.poll(async () => (await cellOrder(page)).under).toBe(true);
  await page.evaluate((h) => {
    window.location.hash = h;
  }, view(69, 'en'));
  await expect.poll(() => pointNames(page)).toEqual(['Hamamelidophyceae', 'Hamamelidopsida']);
  // The step added the cell sets of the new stage and its neighbours after the points were drawn: all of them are under the dot.
  await expect.poll(async () => (await cellOrder(page)).cells).toBeGreaterThan(0);
  expect((await cellOrder(page)).under).toBe(true);
  await shot(page, info, 'en-after-stage-step');
  await page.evaluate((h) => {
    window.location.hash = h;
  }, view(30, 'en'));
  await expect.poll(() => pointNames(page)).toEqual([]);
});

test('a points chunk that fails to load shows a notice with Retry, keeps the app up, and Retry draws the points', async ({ page }) => {
  await page.route('**/assets/LifePoints-*.js', (route) => route.abort());
  const errors = pageErrors(page);
  await open(page, view(69, 'en'));
  const notice = page.getByTestId('life-points-notice');
  await expect(notice).toContainText(en['map.life.points.failed']);
  await expect(page.getByTestId('map-canvas')).toBeVisible();
  await expect(page.getByTestId('paleo-note')).toBeVisible();
  await expect(page.getByTestId('timeline')).toBeVisible();
  expect(await pointNames(page)).toEqual([]);
  await page.unroute('**/assets/LifePoints-*.js');
  await notice.getByRole('button', { name: en['map.retry'] }).click();
  await expect.poll(() => pointNames(page)).toHaveLength(2);
  await expect(page.getByTestId('life-points-notice')).toHaveCount(0);
  // The abort is an expected load error; the app itself threw nothing else.
  expect(errors.filter((e) => !/LifePoints|Failed to fetch|dynamically imported|ERR_FAILED/i.test(e))).toEqual([]);
});

test('a panel chunk that fails to load shows a notice with Retry in the panel and leaves the ladder and the map', async ({ page }) => {
  await page.route('**/assets/LifePanel-*.js', (route) => route.abort());
  await open(page, view(69, 'en'));
  await openPanel(page);
  await expect(page.getByTestId('life-chunk-failed')).toContainText(en['map.life.first.failed']);
  await expect(page.getByTestId('deep-ladder')).toBeVisible();
  await expect(page.getByTestId('map-canvas')).toBeVisible();
  await page.unroute('**/assets/LifePanel-*.js');
  await page.getByTestId('life-chunk-retry').click();
  await expect(page.getByTestId('life-block')).toBeVisible();
  await expect(page.getByTestId('life-chunk-failed')).toHaveCount(0);
});

test('a ticks chunk that fails to load leaves the timeline and the page working', async ({ page }) => {
  await page.route('**/assets/LifeTicks-*.js', (route) => route.abort());
  await open(page, `t=${at(300)}&s=600000000&c=-100,35&z=3&lang=en`);
  await expect(page.getByTestId('timeline-axis')).toBeVisible();
  await expect(page.getByTestId('map-canvas')).toBeVisible();
  await expect(page.getByTestId('life-tick')).toHaveCount(0);
});

test('on a phone the card with the points line leaves the map visible', async ({ page }, info) => {
  test.skip(!phone(page), 'a phone layout');
  await open(page, view(69, 'en'));
  await expect.poll(() => pointNames(page)).toHaveLength(2);
  const note = page.getByTestId('paleo-note');
  await expect(note).toBeVisible();
  expect((await note.boundingBox())!.height).toBeLessThan(page.viewportSize()!.height * 0.3);
  await shot(page, info, 'en-69ma-phone-card');
});
