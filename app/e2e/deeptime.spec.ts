import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { openPanel } from './lists-helpers';
import { mapIdle, pageErrors, shot } from './map-helpers';

/**
 * Issue #272, PR 1 (the deep-time panel): before 3400 BCE the "Here & meanwhile" panel names no modern region and lists no
 * events. It says what Earth was like then, in the words of the map card: the era, the slice and model and, with the fossil
 * layer on, the stage and its counts. On the fixture build 270 Ma is the Merdith slice and no fossil stage holds that date (the
 * Telychian, 433 to 438 Ma, does, and its fossils sit on the Merdith 270 Ma slice). The centre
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

for (const [lang, cat] of [['en', en], ['it', it]] as const) {
  const c = cat as Record<string, string>;
  const regionNames = Object.entries(c).filter(([k]) => k.startsWith('region.')).map(([, v]) => v);

  test(`at 270 Ma the panel names no region and shows the era, the slice and the fossil text (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    await open(page, view(at(270), lang));
    await openPanel(page);
    const panel = page.getByTestId('deep-panel');
    await expect(panel).toBeVisible();
    await expect(page.getByTestId('panel-deep')).toHaveText(c['panel.deep']!);
    await expect(page.getByTestId('deep-era')).toHaveText(c['era.paleoMesozoic']!);
    await expect(page.getByTestId('deep-slice').first()).toContainText('Merdith');
    await expect(page.getByTestId('deep-fossil')).toHaveText(c['map.life.emptyDate']!);
    // No region anywhere in the panel or on its handle, and no list.
    await expect(page.getByTestId('panel-area')).toHaveCount(0);
    await expect(page.getByTestId('panel-here')).toHaveCount(0);
    await expect(page.getByTestId('panel-meanwhile')).toHaveCount(0);
    await expect(page.getByTestId('list-row')).toHaveCount(0);
    const text = (await page.getByTestId('panel').innerText()).toLowerCase();
    for (const name of regionNames) expect(text, name).not.toContain(name.toLowerCase());
    await axe(page);
    await shot(page, info, `deeptime-270ma-${lang}`);
    expect(errors).toEqual([]);
  });
}

test('in the Telychian the panel names the stage and its fossil counts, as the map card does', async ({ page }) => {
  await open(page, view(at(435), 'en'));
  await openPanel(page);
  await expect(page.getByTestId('deep-fossil').first().locator('span[lang="en"]')).toHaveText('Telychian');
  await expect(page.getByTestId('deep-fossil').first()).toContainText('Fossil occurrences');
  await expect(page.getByTestId('paleo-note')).toContainText('Telychian');
  await expect(page.getByTestId('panel-area')).toHaveCount(0);
});

test('with the fossil layer off the panel says how to see the counts, and names no stage', async ({ page }) => {
  await open(page, view(at(270), 'en', ''));
  await openPanel(page);
  await expect(page.getByTestId('deep-life-hint')).toHaveText(en['panel.deep.life']);
  await expect(page.getByTestId('deep-fossil')).toHaveCount(0);
  await expect(page.getByTestId('deep-slice').first()).toContainText('Merdith');
});

test('beyond 1 Ga and in prehistory the panel says what the map says, and names no region', async ({ page }) => {
  await open(page, view(at(2000), 'en', ''));
  await openPanel(page);
  await expect(page.getByTestId('deep-note-line').first()).toHaveText(en['map.deep.label']);
  await expect(page.getByTestId('deep-life-hint')).toHaveCount(0);
  await expect(page.getByTestId('panel-area')).toHaveCount(0);
  await open(page, view(-10000, 'en', ''));
  await openPanel(page);
  await expect(page.getByTestId('deep-note-line')).toHaveText(en['map.prehistory.note']);
  await expect(page.getByTestId('deep-era')).toHaveText(en['era.prehistory']);
  await expect(page.getByTestId('panel-area')).toHaveCount(0);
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
