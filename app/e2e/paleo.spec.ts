import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { mapIdle, pageErrors, shot } from './map-helpers';

/**
 * Issue #201 (PRD-DTM-02, AC-13): from 1 Ga to 300 ka the paleogeography renderer hides modern land and draws the
 * nearest plate-model slice, named with its age and model. On the fixture build the slices are Müller 0, 5 and
 * 10 Ma and Merdith 260 and 270 Ma (`fixtures/raw/paleo`), so 100 Ma shows 10 Ma, 200 Ma shows 260 Ma (AC-13) and
 * 600 Ma shows 270 Ma.
 */

type MapHandle = {
  getStyle(): { layers: { id: string }[] };
  getLayoutProperty(id: string, name: string): unknown;
  getPaintProperty(id: string, name: string): unknown;
};

/** 100 Ma and 600 Ma before the 2000.0 present, in the project's time unit. */
const MA_100 = 2000 - 100e6;
const MA_200 = 2000 - 200e6;
const MA_600 = 2000 - 600e6;
/** 2.45 Ma ago: the 0 Ma slice is nearest; 2.65 Ma ago the 5 Ma slice is. A 10 Ma window steps 0.2 Ma. */
const NEAR_0 = 2000 - 2.45e6;

async function open(page: Page, hash: string): Promise<void> {
  await page.goto('about:blank');
  await page.goto(`/#${hash}`);
  await mapIdle(page);
}

const renderer = (page: Page) => page.getByTestId('map-canvas').getAttribute('data-renderer');

/** The paleo fill layers on the map with their declared opacity. */
function slices(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(() => {
    const map = window.__map as unknown as MapHandle;
    return Object.fromEntries(
      map
        .getStyle()
        .layers.filter((l) => l.id.startsWith('paleo-fill@'))
        .map((l) => [l.id, map.getPaintProperty(l.id, 'fill-opacity')]),
    );
  });
}

/** The shown slice's layer id without the reload counter a retried slice carries (`paleo-fill@muller2019-10~1`). */
async function shownSlice(page: Page): Promise<string[]> {
  await expect.poll(async () => Object.values(await slices(page)).filter((o) => o === 1).length).toBe(1);
  return Object.entries(await slices(page)).filter(([, o]) => o === 1).map(([id]) => id.replace(/~\d+$/, ''));
}

function visible(page: Page, id: string): Promise<boolean> {
  return page.evaluate((layer) => {
    const map = window.__map as unknown as MapHandle;
    return (map.getLayoutProperty(layer, 'visibility') ?? 'visible') !== 'none';
  }, id);
}

for (const [lang, cat] of [['en', en], ['it', it]] as const) {
  for (const [name, t, slice, model, age] of [
    ['100 Ma', MA_100, 'muller2019-10', 'Müller et al. 2019', '10'],
    ['200 Ma', MA_200, 'merdith2021-260', 'Merdith et al. 2021', '260'],
    ['600 Ma', MA_600, 'merdith2021-270', 'Merdith et al. 2021', '270'],
  ] as const) {
    test(`${name} hides modern land and shows the nearest named slice in ${lang}`, async ({ page }, info) => {
      const errors = pageErrors(page);
      await open(page, `t=${t}&s=20000000&c=14,48&z=1.5&lang=${lang}`);
      expect(await renderer(page)).toBe('paleogeography');
      expect(await shownSlice(page)).toEqual([`paleo-fill@${slice}`]);
      for (const id of ['land-edge', 'lakes', 'rivers', 'land-unrecorded']) expect(await visible(page, id), `${id} is hidden`).toBe(false);
      const note = page.getByTestId('paleo-note');
      await expect(note).toContainText(model);
      await expect(note).toContainText(age);
      await expect(note).toContainText(cat['map.paleo.kind']);
      // CC BY needs credit for what is on screen: the plate model of the slice, and no Cliopatria, which draws nothing here.
      const credit = page.getByTestId('attribution-data');
      await expect(credit).toHaveText(cat['attribution.paleo'].replace('{model}', model));
      await expect(credit).not.toContainText('Cliopatria');
      // The legend names no polity entry where no polity is drawn.
      await expect(page.getByTestId('map-legend')).toBeHidden();
      await expect(page.getByText(cat['legend.unrecorded'])).toBeHidden();
      await expect(page.getByText(cat['legend.aggregate'])).toBeHidden();
      await shot(page, info, `paleo-${name.replace(' ', '')}-${lang}`);
      expect(errors).toEqual([]);
    });
  }
}

test('a history date has no paleo layer, no note and never requests paleo/', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await open(page, 't=1500&s=200&c=14,48&z=3&lang=en');
  expect(await renderer(page)).toBe('political');
  expect(await slices(page)).toEqual({});
  // The critical data of the 1500 world view stays under 1.5 MB (design 3.9), and none of it is paleo/.
  const transferred = await page.evaluate(() => (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).reduce((n, e) => n + e.transferSize, 0));
  expect(transferred).toBeLessThan(1_500_000);
  await expect(page.getByTestId('paleo-note')).toHaveCount(0);
  await expect(page.getByTestId('attribution-data')).toHaveText(en['attribution.compact']);
  await expect(page.getByTestId('map-legend')).toBeVisible();
  await expect(page.locator('.map-legend', { hasText: en['legend.aggregate'] })).toHaveCount(1);
  for (const id of ['land-edge', 'lakes', 'rivers']) expect(await visible(page, id), `${id} is visible`).toBe(true);
  expect(requests.filter((u) => u.includes('/data/paleo/'))).toEqual([]);
});

test('the paleo files load only in deep time', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await open(page, `t=${MA_100}&s=20000000&c=14,48&z=1.5&lang=en`);
  await shownSlice(page);
  expect(requests.some((u) => u.endsWith('/data/paleo/index.json'))).toBe(true);
  expect(requests.some((u) => u.endsWith('/data/paleo/muller2019/10.json'))).toBe(true);
});

test('the card names the model change near 250 Ma, and the reader\'s own date outside the live region', async ({ page }) => {
  await open(page, `t=${2000 - 255e6}&s=20000000&c=14,48&z=1.5&lang=en`);
  await shownSlice(page);
  const note = page.getByTestId('paleo-note');
  await expect(note).toContainText('Merdith et al. 2021');
  await expect(note).toContainText('changes model');
  // 255 Ma is a tie between Müller 250 and Merdith 260: the older slice wins. The date line is not in the live region.
  await expect(page.getByTestId('paleo-note-date')).toContainText('nearest reconstruction');
  await expect(page.getByTestId('paleo-note-live')).not.toContainText('nearest reconstruction');
  await expect(page.getByTestId('paleo-note-live')).toHaveAttribute('aria-live', 'polite');
});

test('the layer toggles still work in deep time', async ({ page }) => {
  await open(page, `t=${MA_100}&s=20000000&c=14,48&z=1.5&lang=en`);
  await shownSlice(page);
  await page.getByTestId('layers-open').click();
  await page.getByTestId('layer-events').click();
  await expect(page.getByTestId('layer-events')).not.toBeChecked();
  await page.getByTestId('layer-events').click();
  await expect(page.getByTestId('layer-events')).toBeChecked();
  expect(await shownSlice(page)).toEqual(['paleo-fill@muller2019-10']);
});

test('a link restores the date and the slice in deep time (AC-12)', async ({ page }) => {
  await open(page, `t=${MA_600}&s=20000000&c=14,48&z=1.5&lang=it`);
  await shownSlice(page);
  await page.reload();
  await mapIdle(page);
  expect(await shownSlice(page)).toEqual(['paleo-fill@merdith2021-270']);
  await expect(page.getByTestId('paleo-note')).toContainText('Merdith et al. 2021');
});

test('moving the date across a slice boundary never leaves a frame empty or draws two slices', async ({ page }) => {
  await open(page, `t=${NEAR_0}&s=10000000&c=14,48&z=1.5&lang=en`);
  expect(await shownSlice(page)).toEqual(['paleo-fill@muller2019-0']);
  // One sample per drawn frame: how many slices are fully opaque, and which one when it is exactly one.
  await page.evaluate(() => {
    type M = { getStyle(): { layers: { id: string }[] }; getPaintProperty(id: string, p: string): unknown };
    const map = window.__map as unknown as M;
    const w = window as unknown as { __drawn: number[]; __ids: string[]; __sampling: boolean };
    w.__drawn = [];
    w.__ids = [];
    w.__sampling = true;
    const tick = () => {
      if (!w.__sampling) return;
      const opaque = map.getStyle().layers.filter((l) => l.id.startsWith('paleo-fill@') && map.getPaintProperty(l.id, 'fill-opacity') === 1);
      w.__drawn.push(opaque.length);
      w.__ids.push(opaque.length === 1 ? opaque[0].id.replace(/~\d+$/, '') : '');
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  // Two frames of the first slice come before any key, so the frames before the swap do not depend on speed.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __ids: string[] }).__ids.length)).toBeGreaterThanOrEqual(2);
  await page.getByTestId('timeline-axis').focus();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press(i % 2 === 0 ? 'ArrowLeft' : 'ArrowRight');
    await page.waitForTimeout(250);
  }
  // The frame count measures the machine, so it is not asserted. What is needed is a swap seen with frames on both
  // sides of it: the shown slice changed at least once, and at least 2 frames were drawn before it and 2 after.
  const frames = () =>
    page.evaluate(() => {
      const w = window as unknown as { __ids: string[] };
      const ids = w.__ids.filter((id) => id !== '');
      const swap = ids.findIndex((id, k) => k > 0 && id !== ids[k - 1]);
      return { swap, before: swap, after: swap < 0 ? 0 : ids.length - swap - 1 };
    });
  await expect.poll(async () => (await frames()).swap, { timeout: 20_000 }).toBeGreaterThan(-1);
  await expect.poll(async () => (await frames()).after, { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
  const seen = await frames();
  expect(seen.before, 'frames drawn before the swap').toBeGreaterThanOrEqual(2);
  const drawn = await page.evaluate(() => {
    const w = window as unknown as { __drawn: number[]; __sampling: boolean };
    w.__sampling = false;
    return w.__drawn;
  });
  expect(drawn.filter((n) => n !== 1), 'frames with no slice or two slices').toEqual([]);
});

test('a slice that fails to load keeps the old one, says so, and Retry loads it', async ({ page }) => {
  await open(page, `t=${NEAR_0}&s=10000000&c=14,48&z=1.5&lang=en`);
  expect(await shownSlice(page)).toEqual(['paleo-fill@muller2019-0']);
  // The 5 Ma slice may already be prefetched; remove it from the page's reach by failing a fresh load.
  await page.route('**/data/paleo/muller2019/10.json', (route) => route.abort());
  await page.getByTestId('timeline-axis').focus();
  for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowLeft'); // 8 Ma further back: the 10 Ma slice is nearest
  const notice = page.getByTestId('paleo-notice');
  await expect(notice).toContainText('The reconstruction shown is for');
  expect(await shownSlice(page)).toHaveLength(1);
  await page.unroute('**/data/paleo/muller2019/10.json');
  await page.getByTestId('paleo-notice-retry').click();
  await expect(notice).toHaveCount(0);
  // The old slice stays until the retried one is loaded; then the swap shows it.
  await expect.poll(() => shownSlice(page)).toEqual(['paleo-fill@muller2019-10']);
});

/**
 * #232: on a phone the card shows its first line and a button opens the rest; the other lines stay in the page and in
 * the live region, the date line outside it. On a desktop every line shows and there is no button. A new slice closes
 * the card again.
 */
for (const lang of ['en', 'it'] as const) {
  test(`the paleo card is short on a phone and keeps its other lines for assistive technology (${lang})`, async ({ page }, info) => {
    const cat = lang === 'en' ? en : it;
    await open(page, `t=${MA_600}&s=20000000&c=14,48&z=1.5&lang=${lang}`);
    const note = page.getByTestId('paleo-note');
    const live = page.getByTestId('paleo-note-live');
    await expect(note).toBeVisible();
    // The first-fossil lines (#247) share the live region; this test is about the card's own lines.
    const lines = live.locator('p:not([data-testid^="life-"])');
    // 600 Ma shows the 270 Ma slice, inside the model handover band [245, 270]: the label, the kind and the model change.
    // The Merdith caveat starts above 400 Ma, so it is not here.
    expect(await lines.count()).toBe(3);
    await expect(lines.first()).toBeVisible();
    const width = (i: number) => lines.nth(i).evaluate((el) => el.getBoundingClientRect().width);
    const toggle = page.getByTestId('paleo-note-toggle');
    const handover = cat['map.paleo.handover'].split('{')[0].trim();
    const phone = (page.viewportSize()?.width ?? 0) <= 760;
    if (!phone) {
      await shot(page, info, `paleo-card-desktop-${lang}`);
      await expect(toggle).toBeHidden();
      expect(await width(1)).toBeGreaterThan(100);
      return;
    }
    await expect(toggle).toHaveText(cat['map.paleo.more']);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(await width(1)).toBeLessThanOrEqual(1);
    expect(await width(0)).toBeGreaterThan(100);
    // Clipped, not removed: the other lines are still in the live region and in the page.
    await expect(live).toContainText(cat['map.paleo.kind']);
    await expect(live).toContainText(handover);
    // The toggle names what it controls, and those elements exist.
    const controls = (await toggle.getAttribute('aria-controls'))!.split(' ');
    for (const id of controls) await expect(page.locator(`[id="${id}"]`)).toHaveCount(1);
    // The date line never enters the live region (#230), collapsed or not; when shown it is clipped like the rest.
    await expect(live.getByTestId('paleo-note-date')).toHaveCount(0);
    await expect(live).not.toContainText(cat['map.paleo.nearest'].split('{')[0].trim());
    const date = page.getByTestId('paleo-note-date');
    if ((await date.count()) > 0) expect(await date.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(1);
    const collapsed = (await note.boundingBox())!.height;
    await shot(page, info, `paleo-card-collapsed-${lang}`);
    await toggle.click();
    await expect(toggle).toHaveText(cat['map.paleo.less']);
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(await width(1)).toBeGreaterThan(100);
    expect((await note.boundingBox())!.height).toBeGreaterThan(collapsed);
    await shot(page, info, `paleo-card-expanded-${lang}`);
    await toggle.click();
    await expect(toggle).toHaveText(cat['map.paleo.more']);
  });
}

test('on a phone the paleo card closes again when the shown slice changes, and focus stays on the button', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) > 760, 'the card is always open on a desktop');
  await open(page, `t=${MA_600}&s=20000000&c=14,48&z=1.5&lang=en`);
  expect(await shownSlice(page)).toEqual(['paleo-fill@merdith2021-270']);
  const toggle = page.getByTestId('paleo-note-toggle');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await toggle.focus();
  // The reader edits the hash to another date: the slice changes (200 Ma shows the 260 Ma slice).
  await page.evaluate((t) => {
    window.location.hash = `#t=${t}&s=20000000&c=14,48&z=1.5&lang=en`;
  }, MA_200);
  await expect.poll(() => shownSlice(page)).toEqual(['paleo-fill@merdith2021-260']);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeFocused();
});
