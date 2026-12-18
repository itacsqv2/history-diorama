import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { mapIdle, pageErrors, shot } from './map-helpers';

/**
 * Issue #203 (the fossil layer): PBDB occurrence counts as hexagons over the paleogeography slice. On the fixture build
 * (`fixtures/raw/pbdb`) the stages are Calabrian (slice 0 Ma), Zanclean (5 Ma), Tortonian (5 and 10 Ma), Maastrichtian
 * and Lutetian (10 Ma), Capitanian and Wuchiapingian (260 Ma) and Telychian (270 Ma); the slices are Müller 0, 5 and
 * 10 Ma and Merdith 260 and 270 Ma. The layer is off by default and the file is requested once, only with the layer on
 * and a date 538.8 Ma ago or younger.
 */

type MapHandle = {
  getStyle(): { layers: { id: string }[] };
  getLayoutProperty(id: string, name: string): unknown;
  getPaintProperty(id: string, name: string): unknown;
};

const at = (ma: number) => 2000 - ma * 1e6;
const view = (ma: number, lang: 'en' | 'it', layers = 'life') => `t=${at(ma)}&s=20000000&c=-100,35&z=3&l=${layers}&lang=${lang}`;
const PBDB = '/data/pbdb/occurrences.json';

async function open(page: Page, hash: string): Promise<void> {
  await page.goto('about:blank');
  await page.goto(`/#${hash}`);
  await mapIdle(page);
}

/** Moves the date in the same page, as a hash edit does. */
async function go(page: Page, hash: string): Promise<void> {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

function requestsTo(page: Page, part: string): string[] {
  const urls: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes(part)) urls.push(r.url());
  });
  return urls;
}

/** The fossil fill layers on the map with their opacity. */
function fossilFills(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(() => {
    const map = window.__map as unknown as MapHandle;
    return Object.fromEntries(
      map
        .getStyle()
        .layers.filter((l) => l.id.startsWith('fossil-fill@'))
        .map((l) => [l.id, map.getPaintProperty(l.id, 'fill-opacity')]),
    );
  });
}

/**
 * The key of the set on screen, such as `gts:age:tortonian@10`: waits until exactly one set is drawn. For a moment during a
 * slice change none is (the old set goes at once when the new one is not loaded yet), so a read must not assume one.
 */
async function shownSetNow(page: Page): Promise<string> {
  const ids = Object.entries(await fossilFills(page)).filter(([, o]) => o === 0.8).map(([id]) => id);
  return ids.length === 1 ? ids[0]!.replace('fossil-fill@', '') : '';
}

async function shownSet(page: Page): Promise<string> {
  await expect.poll(() => shownSetNow(page)).not.toBe('');
  return shownSetNow(page);
}

async function axe(page: Page, include: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include(include).options({ rules: { 'target-size': { enabled: true } } }).analyze();
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
  expect(serious).toEqual([]);
}

for (const [lang, cat] of [['en', en], ['it', it]] as const) {
  const c = cat as Record<string, string>;

  test(`the fossils draw the stage's cells over the slice, with card, legend and credit (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    const requests = requestsTo(page, PBDB);
    await open(page, view(9, lang));
    // 9 Ma is the Tortonian, and the nearest slice is Müller 10 Ma.
    expect(await shownSet(page)).toBe('gts:age:tortonian@10');
    const note = page.getByTestId('paleo-note');
    await expect(note).toContainText('Tortonian');
    await expect(note).toContainText(c['map.life.rule']);
    await expect(page.getByTestId('paleo-note-live').getByTestId('paleo-note-fossil').first().locator('span[lang="en"]')).toHaveText('Tortonian');
    // The stage's count: 511 occurrences in 10 hexagons on the 10 Ma slice.
    await expect(note).toContainText(c['map.life.stage'].replace('{stage}', 'Tortonian').replace('{from}', lang === 'en' ? '11.63' : '11,63').replace('{to}', lang === 'en' ? '7.246' : '7,246').replace('{n}', '511').replace('{cells}', '10'));
    // The legend names the five classes, and the credit adds the Paleobiology Database.
    const legend = page.getByTestId('map-legend');
    await expect(legend).toBeVisible();
    await expect(page.getByTestId('legend-fossil-class')).toHaveCount(5);
    await expect(page.getByTestId('legend-fossils')).toContainText(c['legend.life']);
    await expect(page.getByTestId('attribution-data')).toHaveText(c['attribution.paleoFossils'].replace('{model}', 'Müller et al. 2019'));
    await axe(page, '[data-testid="paleo-note"]');
    await axe(page, '[data-testid="map-legend"]');
    await shot(page, info, `life-tortonian-${lang}`);
    // One request for the file, however long the session.
    expect(requests).toHaveLength(1);
    expect(errors).toEqual([]);
  });
}

test('the menu offers Fossils, off by default and described by its hint, and the toggle writes l=life', async ({ page }, info) => {
  await open(page, `t=${at(9)}&s=20000000&c=-100,35&z=3&lang=en`);
  const requests = requestsTo(page, PBDB);
  await page.getByTestId('layers-open').click();
  const box = page.getByTestId('layer-life');
  await expect(box).not.toBeChecked();
  await expect(box).toBeEnabled();
  await expect(box).toHaveAccessibleName(en['layers.life']);
  await expect(box).toHaveAccessibleDescription(en['layers.lifeHint']);
  await axe(page, '[data-testid="layers-menu"]');
  await shot(page, info, 'life-menu');
  expect(await fossilFills(page)).toEqual({});
  expect(requests).toEqual([]); // off: no request
  await box.click();
  await expect.poll(() => page.evaluate(() => new URLSearchParams(window.location.hash.slice(1)).get('l'))).toBe('life');
  expect(await shownSet(page)).toBe('gts:age:tortonian@10');
  expect(requests).toHaveLength(1);
  await box.click();
  await expect.poll(() => page.evaluate(() => new URLSearchParams(window.location.hash.slice(1)).get('l'))).toBeNull();
  await expect.poll(async () => Object.values(await fossilFills(page)).filter((o) => o === 0.8).length).toBe(0);
  await expect(page.getByTestId('attribution-data')).toHaveText(en['attribution.paleo'].replace('{model}', 'Müller et al. 2019'));
});

test('the file is not requested with the layer off, in the political view, or before 538.8 Ma', async ({ page }) => {
  const requests = requestsTo(page, PBDB);
  await open(page, `t=${at(9)}&s=20000000&c=-100,35&z=3&lang=en`); // layer off at a paleo date
  expect(requests).toEqual([]);
  await open(page, 't=1500&s=200&c=14,48&z=3&l=life&lang=en'); // layer on in the political view
  expect(await fossilFills(page)).toEqual({});
  await expect(page.getByTestId('paleo-note')).toHaveCount(0);
  await expect(page.getByTestId('legend-fossils')).toHaveCount(0);
  expect(requests).toEqual([]);
  await open(page, view(600, 'en')); // before the first stage
  await expect(page.getByTestId('paleo-note')).toContainText(en['map.life.before']);
  await expect(page.getByTestId('legend-fossils')).toHaveCount(0);
  expect(await fossilFills(page)).toEqual({});
  await expect(page.getByTestId('attribution-data')).toHaveText(en['attribution.paleo'].replace('{model}', 'Merdith et al. 2021'));
  expect(requests).toEqual([]);
});

test('a scrub changes the stage and the slice together, and asks for the file only once', async ({ page }) => {
  const requests = requestsTo(page, PBDB);
  await open(page, view(9, 'en'));
  expect(await shownSet(page)).toBe('gts:age:tortonian@10');
  // 7.3 Ma: still the Tortonian, and the nearest slice is now 5 Ma.
  await go(page, view(7.3, 'en'));
  await expect.poll(() => shownSetNow(page)).toBe('gts:age:tortonian@5');
  await expect(page.getByTestId('paleo-note')).toContainText('Tortonian');
  // 4.5 Ma: the Zanclean on the 5 Ma slice.
  await go(page, view(4.5, 'en'));
  await expect.poll(() => shownSetNow(page)).toBe('gts:age:zanclean@5');
  await expect(page.getByTestId('paleo-note')).toContainText('Zanclean');
  // Only one set holds the screen at any time.
  expect(Object.values(await fossilFills(page)).filter((o) => o === 0.8)).toHaveLength(1);
  // A date no fossil stage of the fixtures holds: nothing is drawn and the card says so.
  await go(page, view(6.5, 'en'));
  await expect.poll(async () => Object.values(await fossilFills(page)).filter((o) => o === 0.8).length).toBe(0);
  await expect(page.getByTestId('paleo-note')).toContainText(en['map.life.emptyDate']);
  await expect(page.getByTestId('legend-fossils')).toHaveCount(0);
  await expect(page.getByTestId('attribution-data')).toHaveText(en['attribution.paleo'].replace('{model}', 'Müller et al. 2019'));
  // Back to the political view: no cell, no credit, no legend.
  await go(page, 't=1500&s=200&c=14,48&z=3&l=life&lang=en');
  await expect(page.getByTestId('paleo-note')).toHaveCount(0);
  await expect(page.getByTestId('attribution-data')).toHaveText(en['attribution.compact']);
  expect(requests).toHaveLength(1);
});

test('the live region of the card changes with the stage or the slice only, not on every step', async ({ page }) => {
  await open(page, view(9, 'en'));
  await shownSet(page);
  const live = page.getByTestId('paleo-note-live');
  const before = await live.innerText();
  expect(before).toContain('Tortonian');
  await expect(live).toHaveAttribute('aria-live', 'polite');
  // Two steps on the same stage and the same slice: the text stays the same after the layer has settled.
  for (const ma of [8.9, 8.6]) {
    await go(page, view(ma, 'en'));
    await expect(page.getByTestId('paleo-note-date')).toBeVisible();
    await shownSet(page);
    await expect.poll(async () => live.innerText()).toBe(before);
  }
  await go(page, view(7.3, 'en')); // the slice changes
  await expect.poll(async () => live.innerText()).not.toBe(before);
});

/**
 * On a phone the expanded card, with the fossil line, scrolls inside the room between the top bar and the sheet's handle:
 * it overlaps neither the top bar, the handle, the timeline, the legend nor the credit line (the last two are not shown
 * while it is open), and its last paragraph can be reached.
 */
for (const size of [{ width: 390, height: 844 }, { width: 320, height: 640 }]) {
  test(`the expanded card with the fossil line overlaps no control and scrolls at ${size.width}x${size.height}`, async ({ page }, info) => {
    test.skip((page.viewportSize()?.width ?? 0) > 760, 'the card is always open on a desktop and has its own place');
    await page.setViewportSize(size);
    await open(page, view(9, 'en'));
    expect(await page.evaluate(() => window.innerWidth), 'the viewport took effect').toBe(size.width);
    await shownSet(page);
    const toggle = page.getByTestId('paleo-note-toggle');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const note = page.getByTestId('paleo-note');
    const fossil = page.getByTestId('paleo-note-fossil').first();
    await expect(fossil).toBeVisible();
    const rect = async (id: string) => (await page.getByTestId(id).boundingBox())!;
    const box = (await note.boundingBox())!;
    const below = (r: { y: number }) => box.y + box.height <= r.y + 0.5;
    expect(below(await rect('timeline-area')), 'above the timeline').toBe(true);
    expect(below(await rect('panel-toggle')), 'above the sheet handle').toBe(true);
    const top = (await page.locator('header.topbar').boundingBox())!;
    expect(box.y, 'under the top bar').toBeGreaterThanOrEqual(top.y + top.height - 0.5);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(size.width);
    // The legend and the credit line stand in the same room, so they are not shown while the card is open.
    await expect(page.getByTestId('map-legend')).toBeHidden();
    await expect(page.getByTestId('attribution-data')).toBeHidden();
    // The text either fits or scrolls inside the card, and the last paragraph can be reached.
    const last = note.locator('p').last();
    await last.evaluate((el) => el.scrollIntoView({ block: 'end' }));
    const inside = await note.evaluate((el, lastEl) => {
      const r = el.getBoundingClientRect();
      const l = (lastEl as HTMLElement).getBoundingClientRect();
      return { fits: el.scrollHeight <= el.clientHeight, scrolls: getComputedStyle(el).overflowY === 'auto', lastTop: l.top - r.top, lastBottom: l.bottom - r.bottom };
    }, await last.elementHandle());
    expect(inside.fits || inside.scrolls).toBe(true);
    expect(inside.lastBottom, 'the last paragraph ends inside the card').toBeLessThanOrEqual(1);
    await shot(page, info, `life-card-expanded-${size.width}`);
    // Closed again, the legend and the credit return.
    await toggle.click();
    await expect(page.getByTestId('attribution-data')).toBeVisible();
  });
}

test('a failed file shows a notice with Retry, and Retry draws the cells', async ({ page }) => {
  await page.route(`**${PBDB}`, (route) => route.abort());
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await open(page, view(9, 'en'));
  const notice = page.getByTestId('fossil-notice');
  await expect(notice).toContainText(en['map.life.none']);
  expect(await fossilFills(page)).toEqual({});
  await expect(page.getByTestId('legend-fossils')).toHaveCount(0);
  await expect(page.getByTestId('attribution-data')).toHaveText(en['attribution.paleo'].replace('{model}', 'Müller et al. 2019'));
  // The slice itself is fine: the paleogeography card stays.
  await expect(page.getByTestId('paleo-note')).toContainText('Müller et al. 2019');
  await page.unroute(`**${PBDB}`);
  await notice.getByRole('button', { name: en['map.retry'] }).click();
  expect(await shownSet(page)).toBe('gts:age:tortonian@10');
  await expect(notice).toBeHidden();
});

test('a link with l=life opens with the cells drawn, and a reload keeps them', async ({ page }) => {
  await open(page, view(1, 'en'));
  expect(await shownSet(page)).toBe('gts:age:calabrian@0');
  await page.reload();
  await mapIdle(page);
  expect(await shownSet(page)).toBe('gts:age:calabrian@0');
  await expect(page.getByTestId('layer-life')).toBeChecked();
});

test('the cells sit above the slice and below the lakes and the events', async ({ page }) => {
  await open(page, view(9, 'en'));
  await shownSet(page);
  const order = await page.evaluate(() => (window.__map as unknown as MapHandle).getStyle().layers.map((l) => l.id));
  const fill = order.findIndex((id) => id.startsWith('fossil-fill@'));
  const slice = order.findIndex((id) => id.startsWith('paleo-fill@'));
  expect(slice).toBeGreaterThanOrEqual(0);
  expect(fill).toBeGreaterThan(slice);
  expect(fill).toBeLessThan(order.indexOf('lakes'));
  expect(order.indexOf('event-dot')).toBeGreaterThan(order.findIndex((id) => id.startsWith('fossil-line@')));
});
