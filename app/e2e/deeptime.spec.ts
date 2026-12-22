import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { openPanel } from './lists-helpers';
import { mapIdle, pageErrors, shot } from './map-helpers';

/**
 * Issue #272, PR 1 (the deep-time panel): before 3400 BCE the "Here & meanwhile" panel names no modern region and lists no
 * events. It does not repeat the map card. It shows the date's place on the geologic scale as a ladder of chips, with the fossil
 * layer on the numbers of the stage and a bar per count class, with it off a "Show fossils" button, and one line on certainty.
 * On the fixture build no fossil stage holds 270 Ma; the Telychian (433 to 438 Ma) does. The centre
 * below sits on the modern grid's "West Asia and North Africa", the name the old panel gave to paleo-coordinates.
 */

const at = (ma: number) => 2000 - ma * 1e6;
const view = (t: number, lang: 'en' | 'it', layers = 'life') => `t=${t}&s=20000000&c=45,30&z=2&l=${layers}&lang=${lang}`;

async function open(page: Page, hash: string): Promise<void> {
  await page.goto('about:blank');
  await page.goto(`/#${hash}`);
  await mapIdle(page);
}

async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include('[data-testid="panel"]').options({ rules: { 'target-size': { enabled: true } } }).analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

const NAMES = {
  en: ['Phanerozoic', 'Paleozoic', 'Permian', 'Guadalupian', 'Roadian'],
  it: ['Fanerozoico', 'Paleozoico', 'Permiano', 'Guadalupian', 'Roadian'],
} as const;

for (const [lang, cat] of [['en', en], ['it', it]] as const) {
  const c = cat as Record<string, string>;
  const regionNames = Object.entries(c).filter(([k]) => k.startsWith('region.')).map(([, v]) => v);

  for (const ma of [270, 66]) {
    for (const layer of ['on', 'off'] as const) {
      test(`at ${ma} Ma, fossil layer ${layer}: the geologic ladder, no region, no repeat of the card (${lang})`, async ({ page }, info) => {
        const errors = pageErrors(page);
        await open(page, view(at(ma), lang, layer === 'on' ? 'life' : ''));
        await openPanel(page);
        await expect(page.getByTestId('panel-deep')).toHaveText(c['panel.deep']!);
        const steps = page.getByTestId('deep-step');
        await expect(steps.first()).toBeVisible();
        expect(await steps.count()).toBeGreaterThanOrEqual(3);
        if (ma === 270) await expect(steps).toHaveText(NAMES[lang].map((n) => new RegExp(n)));
        await expect(page.locator('[data-testid="deep-step"][data-zoomed="true"]')).toHaveCount(1);
        await expect(page.getByTestId('deep-certainty')).toHaveText(c['certainty.reconstruction']!);
        await expect(page.getByTestId('deep-certainty')).toHaveAttribute('data-certainty', 'reconstruction');
        // No region anywhere in the panel or on its handle, no list, and nothing the map card already says.
        await expect(page.getByTestId('panel-area')).toHaveCount(0);
        await expect(page.getByTestId('panel-here')).toHaveCount(0);
        await expect(page.getByTestId('list-row')).toHaveCount(0);
        const text = (await page.getByTestId('deep-panel').innerText()).toLowerCase();
        for (const name of regionNames) expect(text, name).not.toContain(name.toLowerCase());
        for (const key of ['map.paleo.kind', 'map.paleo.handover', 'map.life.emptyDate', 'map.life.rule']) expect(text).not.toContain(c[key]!.toLowerCase().slice(0, 30));
        // The fixtures hold slices at 0, 5, 10, 260 and 270 Ma only, so the card at 66 Ma shows the 10 Ma slice and says
        // the reader's date is another one: "Reconstruction for 10 million years ago" is the nearest slice, not a stale card.
        if (ma === 66) {
          await expect(page.getByTestId('paleo-note-live')).toContainText('10');
          await expect(page.getByTestId('paleo-note-date')).toContainText('66');
          await expect(page.getByTestId('paleo-note-date')).toContainText(c['map.paleo.nearest']!.split('{date}')[1]!.trim());
        }
        if (layer === 'off') {
          await expect(page.getByTestId('deep-show-fossils')).toHaveText(c['panel.deep.showFossils']!);
          await expect(page.getByTestId('deep-fossils')).toHaveCount(0);
        } else {
          await expect(page.getByTestId('deep-show-fossils')).toHaveCount(0);
        }
        await axe(page);
        await shot(page, info, `deeptime-${ma}ma-${lang}-${layer}`);
        expect(errors).toEqual([]);
      });
    }
  }
}

test('the stage, its numbers and a bar per count class show with the layer on (Telychian)', async ({ page }) => {
  await open(page, view(at(435), 'en'));
  await openPanel(page);
  await expect(page.getByTestId('deep-stage').locator('span[lang="en"]')).toHaveText('Telychian');
  await expect(page.getByTestId('deep-occurrences')).toHaveText(/^\d[\d,]*$/);
  await expect(page.getByTestId('deep-cells')).toHaveText(/^\d+$/);
  await expect(page.getByTestId('deep-bar')).toHaveCount(5);
  const counts = await page.getByTestId('deep-bar').locator('.deep-bar-count').allInnerTexts();
  expect(counts.map(Number).reduce((a, b) => a + b, 0)).toBe(Number(await page.getByTestId('deep-cells').innerText()));
  await expect(page.getByTestId('panel-area')).toHaveCount(0);
});

test('Show fossils turns the layer on and the numbers appear; it is absent before 538.8 Ma', async ({ page }) => {
  await open(page, view(at(9), 'en', ''));
  await openPanel(page);
  await page.getByTestId('deep-show-fossils').click();
  await expect.poll(() => page.evaluate(() => new URLSearchParams(window.location.hash.slice(1)).get('l'))).toBe('life');
  await expect(page.getByTestId('deep-occurrences')).toHaveText('511');
  await expect(page.getByTestId('deep-show-fossils')).toHaveCount(0);
  await open(page, view(at(600), 'en', ''));
  await openPanel(page);
  await expect(page.getByTestId('deep-show-fossils')).toHaveCount(0);
  await expect(page.getByTestId('deep-certainty')).toBeVisible();
});

test('beyond 1 Ga and in prehistory the panel holds the ladder or the era chip, no certainty line, no region', async ({ page }) => {
  await open(page, view(at(2000), 'en', ''));
  await openPanel(page);
  await expect(page.getByTestId('deep-step').first()).toBeVisible();
  await expect(page.getByTestId('deep-certainty')).toHaveCount(0);
  await expect(page.getByTestId('deep-show-fossils')).toHaveCount(0);
  await expect(page.getByTestId('panel-area')).toHaveCount(0);
  await open(page, view(-10000, 'en', ''));
  await openPanel(page);
  await expect(page.getByTestId('deep-step').first()).toBeVisible();
  await expect(page.getByTestId('deep-certainty')).toHaveCount(0);
  await expect(page.getByTestId('panel-area')).toHaveCount(0);
});

test('the sheet fits at 390 x 844 without scrolling, for the fullest panel and with the layer off', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // The first-fossil block (#247) is the panel's one part that may scroll inside the sheet; it is tested in first-fossils.spec.ts.
  await page.route('**/data/life/first-appearances.json', (route) => route.abort());
  for (const [ma, layer] of [[435, 'life'], [270, ''], [66, '']] as const) {
    await open(page, view(at(ma), 'en', layer));
    await openPanel(page);
    await expect(page.getByTestId('deep-step').first()).toBeVisible();
    if (layer === 'life') await expect(page.getByTestId('deep-bar')).toHaveCount(5);
    const fit = await page.getByTestId('panel').locator('.panel-body').evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
    expect(fit.scroll, `${ma} Ma ${layer}`).toBeLessThanOrEqual(fit.client + 1);
    await shot(page, info, `deeptime-fit-${ma}ma-${layer || 'off'}`);
  }
});

test('at 1500 the two lists stay, and a move between 270 Ma and 1500 swaps the panels both ways', async ({ page }, info) => {
  await open(page, `t=1500&s=200&c=14,48&z=2&lang=en`);
  await openPanel(page);
  await expect(page.getByTestId('list-here').getByTestId('list-row').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('panel-area')).toHaveText(en['region.europe']);
  await expect(page.getByTestId('deep-panel')).toHaveCount(0);
  await shot(page, info, 'deeptime-1500-lists');
  await page.evaluate((h) => { window.location.hash = h; }, view(at(270), 'en'));
  await expect(page.getByTestId('deep-panel')).toBeVisible();
  await expect(page.getByTestId('panel-area')).toHaveCount(0);
  await expect(page.getByTestId('panel-here')).toHaveCount(0);
  await page.evaluate(() => { window.location.hash = 't=1500&s=200&c=14,48&z=2&lang=en'; });
  await expect(page.getByTestId('deep-panel')).toHaveCount(0);
  await expect(page.getByTestId('list-here').getByTestId('list-row').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('panel-area')).toHaveText(en['region.europe']);
});
