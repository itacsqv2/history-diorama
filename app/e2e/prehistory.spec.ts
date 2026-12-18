import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { mapIdle, pageErrors, shot } from './map-helpers';

/**
 * Issue #204 (PRD-DTM-03): from 300 ka to 3400 BCE the prehistory renderer shows modern coastlines, no
 * polity layer and a note that the sources hold no political borders, in both languages. A history date
 * keeps its borders and has no note; the layer toggles keep working.
 */

type MapHandle = {
  getStyle(): { layers: { id: string }[] };
  getLayoutProperty(id: string, name: string): unknown;
};

async function open(page: Page, hash: string): Promise<void> {
  await page.goto('about:blank');
  await page.goto(`/#${hash}`);
  await mapIdle(page);
}

const renderer = (page: Page) => page.getByTestId('map-canvas').getAttribute('data-renderer');

/** The IDs of polity layers on the map that are not hidden. */
function polityLayers(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const map = window.__map as unknown as MapHandle;
    return map
      .getStyle()
      .layers.map((l) => l.id)
      .filter((id) => /^polity-/.test(id) && (map.getLayoutProperty(id, 'visibility') ?? 'visible') !== 'none');
  });
}

function layerVisible(page: Page, id: string): Promise<boolean> {
  return page.evaluate((layer) => {
    const map = window.__map as unknown as MapHandle;
    return (map.getLayoutProperty(layer, 'visibility') ?? 'visible') !== 'none';
  }, id);
}

for (const [lang, text] of [['en', en['map.prehistory.note']], ['it', it['map.prehistory.note']]] as const) {
  test(`prehistory shows the coastlines, no polity layer and the note in ${lang}`, async ({ page }, info) => {
    const errors = pageErrors(page);
    await open(page, `t=-5000&s=2000&c=14,48&z=3&lang=${lang}`);
    expect(await renderer(page)).toBe('prehistory');
    await expect(page.getByTestId('era-note')).toHaveText(text);
    // No Cliopatria credit and no grouping-of-polities entry where no polity is drawn; the stipple entry stays with its stipple.
    const cat = lang === 'en' ? en : it;
    await expect(page.getByTestId('attribution-data')).toHaveText(cat['attribution.noBorders']);
    await expect(page.getByTestId('attribution-data')).not.toContainText('Cliopatria');
    await expect(page.getByText(cat['legend.aggregate'])).toBeHidden();
    await expect(page.locator('.map-legend', { hasText: cat['legend.unrecorded'] })).toHaveCount(1);
    expect(await polityLayers(page)).toEqual([]);
    expect(await layerVisible(page, 'land-edge')).toBe(true);
    await shot(page, info, `prehistory-${lang}`);
    expect(errors).toEqual([]);
  });
}

test('a history date keeps its borders and has no note', async ({ page }) => {
  await open(page, 't=1500&s=200&c=14,48&z=3');
  expect(await renderer(page)).toBe('political');
  await expect(page.getByTestId('era-note')).toHaveCount(0);
  expect((await polityLayers(page)).length).toBeGreaterThan(0);
});

test('the note follows the date across 3400 BCE', async ({ page }) => {
  await open(page, 't=-3500&s=2000&c=14,48&z=3');
  await expect(page.getByTestId('era-note')).toBeVisible();
  await page.getByTestId('timeline-date').click();
  const input = page.getByTestId('timeline-date-input');
  await input.fill('1500');
  await input.press('Enter');
  await expect(page.getByTestId('era-note')).toHaveCount(0);
  expect(await renderer(page)).toBe('political');
});

test('layer toggles still work in prehistory', async ({ page }) => {
  await open(page, 't=-5000&s=2000&c=14,48&z=3');
  await page.getByTestId('layers-open').click();
  await page.getByTestId('layer-borders').click();
  await expect.poll(() => layerVisible(page, 'land-unrecorded')).toBe(false);
  await expect(page.getByTestId('era-note')).toBeVisible();
  await page.getByTestId('layer-borders').click();
  await expect.poll(() => layerVisible(page, 'land-unrecorded')).toBe(true);
});
