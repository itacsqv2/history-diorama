import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { mapIdle, pageErrors, shot } from './map-helpers';

/**
 * Issue #201 part B (amended D2): from Earth's formation to 1 Ga no plate model claims continents, so the map draws no land, with a
 * note and no craton labels. It draws no data, so the credit line names none and the legend is
 * hidden; it never requests `paleo/`. Just inside 1 Ga the paleogeography renderer takes over.
 */

type MapHandle = {
  getStyle(): { layers: { id: string }[] };
  getLayoutProperty(id: string, name: string): unknown;
};

const MA_1500 = 2000 - 1.5e9;
const MA_3800 = 2000 - 3.8e9;
const MA_4200 = 2000 - 4.2e9;
/** 999 Ma ago: inside the oldest paleogeography slices. */
const MA_999 = 2000 - 999e6;

async function open(page: Page, hash: string): Promise<void> {
  await page.goto('about:blank');
  await page.goto(`/#${hash}`);
  await mapIdle(page);
}

const renderer = (page: Page) => page.getByTestId('map-canvas').getAttribute('data-renderer');

/** The layer IDs on the map that are not hidden. */
function visibleLayers(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const map = window.__map as unknown as MapHandle;
    return map
      .getStyle()
      .layers.map((l) => l.id)
      .filter((id) => (map.getLayoutProperty(id, 'visibility') ?? 'visible') !== 'none');
  });
}

for (const [lang, cat] of [['en', en], ['it', it]] as const) {
  for (const [name, t] of [['1500Ma', MA_1500], ['3800Ma', MA_3800], ['4200Ma', MA_4200]] as const) {
    test(`${name} draws no land, with the note and no data credit in ${lang}`, async ({ page }, info) => {
      const errors = pageErrors(page);
      const requests: string[] = [];
      page.on('request', (r) => requests.push(r.url()));
      await open(page, `t=${t}&s=200000000&c=14,48&z=1.5&lang=${lang}`);
      expect(await renderer(page)).toBe('schematic');
      const note = page.getByTestId('deep-note');
      await expect(note).toContainText(cat['map.deep.label']);
      await expect(note).toContainText(cat['map.deep.note']);
      // The plain note has no toggle and is never "open": the open class hides the legend and the credit line on phones.
      await expect(note).not.toHaveClass(/paleo-note-open/);
      await expect(page.getByTestId('deep-note-live')).toHaveAttribute('aria-live', 'polite');
      // The reader's own date sits in its own line, outside the live region.
      await expect(page.getByTestId('deep-note-date')).toContainText(cat['map.deep.date'].split('{date}')[0]!);
      await expect(page.getByTestId('deep-note-live').getByTestId('deep-note-date')).toHaveCount(0);
      // No land drawn: today's land, lakes, rivers, the stipple and every paleo or polity layer are hidden or absent.
      const layers = await visibleLayers(page);
      for (const id of ['land-edge', 'lakes', 'rivers', 'land-unrecorded']) expect(layers, `${id} is hidden`).not.toContain(id);
      expect(layers.filter((id) => /^(paleo|polity)-/.test(id))).toEqual([]);
      // No data is drawn, so no data is credited; the credits button stays. The legend names nothing.
      await expect(page.getByTestId('attribution-data')).toHaveCount(0);
      await expect(page.getByTestId('map-attribution')).not.toContainText('Cliopatria');
      await expect(page.getByTestId('map-attribution').getByRole('button')).toBeVisible();
      await expect(page.getByTestId('map-legend')).toBeHidden();
      // No craton labels, no reconstruction card, and nothing requested from paleo/.
      await expect(page.getByTestId('paleo-note')).toHaveCount(0);
      expect(requests.filter((u) => u.includes('/data/paleo/'))).toEqual([]);
      await shot(page, info, `schematic-${name}-${lang}`);
      expect(errors).toEqual([]);
    });
  }
}

test('just inside 1 Ga the paleogeography renderer takes over and asks for its slices', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await open(page, `t=${MA_999}&s=20000000&c=14,48&z=1.5&lang=en`);
  expect(await renderer(page)).toBe('paleogeography');
  await expect(page.getByTestId('deep-note')).toHaveCount(0);
  await expect(page.getByTestId('paleo-note')).toBeVisible();
  expect(requests.some((u) => u.endsWith('/data/paleo/index.json'))).toBe(true);
});

test('moving the date across 1 Ga swaps the sphere for the reconstruction and back', async ({ page }) => {
  await open(page, `t=${MA_999}&s=20000000&c=14,48&z=1.5&lang=en`);
  expect(await renderer(page)).toBe('paleogeography');
  await page.getByTestId('timeline-axis').focus();
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowLeft'); // 0.2 Ma a step on a 20 Ma window: 2 Ma older, past 1 Ga
  await expect.poll(() => renderer(page)).toBe('schematic');
  await expect(page.getByTestId('deep-note')).toBeVisible();
  expect(await visibleLayers(page)).not.toContain('land-edge');
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight');
  await expect.poll(() => renderer(page)).toBe('paleogeography');
  await expect(page.getByTestId('deep-note')).toHaveCount(0);
});

test('scrubbing inside deep time changes the date line and leaves the live text alone', async ({ page }) => {
  await open(page, `t=${MA_3800}&s=200000000&c=14,48&z=1.5&lang=en`);
  const live = page.getByTestId('deep-note-live');
  const date = page.getByTestId('deep-note-date');
  const liveBefore = await live.textContent();
  const dateBefore = await date.textContent();
  await page.getByTestId('timeline-axis').focus();
  for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowLeft'); // 2 Ma a step on a 200 Ma window: 40 Ma older
  await expect.poll(() => date.textContent()).not.toBe(dateBefore);
  expect(await renderer(page)).toBe('schematic');
  expect(await live.textContent()).toBe(liveBefore);
});

for (const projection of ['globe', 'flat'] as const) {
  test(`the sphere is the sea alone with its card in the ${projection} projection`, async ({ page }, info) => {
    await open(page, `t=${MA_3800}&s=200000000&c=14,48&z=1.5&p=${projection}&lang=en`);
    expect(await renderer(page)).toBe('schematic');
    await expect(page.getByTestId('deep-note')).toBeVisible();
    expect(await visibleLayers(page)).not.toContain('land-edge');
    await expect(page.getByTestId('map-legend')).toBeHidden();
    await shot(page, info, `schematic-3800Ma-${projection}`);
  });
}
