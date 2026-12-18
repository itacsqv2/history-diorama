import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { camera, mapIdle, pageErrors, shot } from './map-helpers';

/**
 * Issue #198 (PRD-DTM-01, AC-13): before 4.54 Ga there is no map. A dark scene says how old the universe is at the date,
 * that Earth has not formed, lists the epochs of the Planck 2018 table and shows the Hubble Ultra Deep Field with its
 * CC BY credit from the date of its epoch on. No map canvas exists there. The text comes from the catalogue.
 */

const EPOCHS = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'public', 'data', 'cosmos', 'epochs.json'), 'utf8')) as {
  rows: { id: string; year: number }[];
};
const yearOf = (id: string) => EPOCHS.rows.find((r) => r.id === id)!.year;
const BIG_BANG = yearOf('cosmos:big-bang');
const REIONISATION = yearOf('cosmos:reionisation');
/** Dates: before recombination, between recombination and reionisation, after reionisation (the picture shows), just before Earth. */
const DATES = [
  { name: 'before-recombination', t: BIG_BANG + 1e5, image: false },
  { name: '13.5Ga', t: 2000 - 13.5e9, image: false },
  { name: '9Ga', t: 2000 - 9e9, image: true },
  { name: '4.6Ga', t: 2000 - 4.6e9, image: true },
] as const;
const EARTH = 2000 - 4.54e9;
const SPAN = 1e9;

const cats = { en, it } as const;

async function open(page: Page, hash: string): Promise<void> {
  await page.goto('about:blank');
  await page.goto(`/#${hash}`);
}

async function noSeriousA11yViolations(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).options({ rules: { 'target-size': { enabled: true } } }).include('[data-testid="cosmos"]').analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

for (const lang of ['en', 'it'] as const) {
  const c = cats[lang];
  for (const d of DATES) {
    test(`${d.name}: no map, the scene, the credit and no map data in ${lang}`, async ({ page }, info) => {
      const errors = pageErrors(page);
      const requests: string[] = [];
      page.on('request', (r) => requests.push(r.url()));
      await open(page, `t=${d.t}&s=${SPAN}&lang=${lang}`);
      const scene = page.getByTestId('cosmos');
      await expect(scene).toBeVisible();
      // AC-13: no map canvas exists, and no canvas of any kind.
      await expect(page.getByTestId('map-canvas')).toHaveCount(0);
      await expect(page.locator('canvas')).toHaveCount(0);
      await expect(page.getByTestId('cosmos-live')).toContainText(c['cosmos.statement']);
      await expect(page.getByTestId('cosmos-live')).toContainText(lang === 'en' ? /Between|After/ : /Tra|Dopo/);
      await expect(page.getByTestId('cosmos-age')).toBeVisible();
      await expect(page.getByTestId('cosmos-epochs').locator('li')).toHaveCount(3);
      await expect(page.getByTestId('cosmos-date')).not.toBeEmpty();
      // No map legend, no map credit line, no globe control.
      await expect(page.getByTestId('map-legend')).toHaveCount(0);
      await expect(page.getByTestId('attribution-data')).toHaveCount(0);
      await expect(page.getByTestId('map-attribution').getByRole('button')).toBeVisible();
      // The picture and its credit appear from the date of its epoch on, and not before.
      if (d.image) {
        const figure = page.getByTestId('cosmos-figure');
        await expect(figure).toBeVisible();
        await expect(figure.getByRole('img')).toHaveJSProperty('complete', true);
        await expect(page.getByTestId('cosmos-credit')).toContainText('NASA, ESA, and S. Beckwith (STScI)');
        await expect(page.getByTestId('cosmos-credit').getByRole('link', { name: c['cosmos.licence'] })).toHaveAttribute('href', 'https://creativecommons.org/licenses/by/4.0/');
        await expect(page.getByTestId('cosmos-credit').getByRole('link', { name: c['cosmos.source'] })).toHaveAttribute('href', 'https://esahubble.org/images/heic0406a/');
        expect(d.t).toBeGreaterThanOrEqual(REIONISATION);
      } else {
        await expect(page.getByTestId('cosmos-figure')).toHaveCount(0);
        expect(requests.filter((u) => u.includes('/data/cosmos/img/'))).toEqual([]);
      }
      expect(requests.filter((u) => u.includes('/data/paleo/'))).toEqual([]);
      await shot(page, info, `cosmos-${d.name}-${lang}`);
      await noSeriousA11yViolations(page);
      expect(errors).toEqual([]);
    });
  }

  test(`the Sources button opens the credits, which list Planck and the picture in ${lang}`, async ({ page }) => {
    await open(page, `t=${2000 - 9e9}&s=${SPAN}&lang=${lang}`);
    await page.getByTestId('cosmos-sources').click();
    const credits = page.getByTestId('credits');
    await expect(credits).toBeVisible();
    await expect(credits).toContainText('Planck 2018');
    await expect(credits).toContainText('Hubble');
  });
}

test('a scrub between two epochs changes the date and the age and leaves the live text alone', async ({ page }) => {
  await open(page, `t=${2000 - 13.5e9}&s=${SPAN}&lang=en`);
  const live = page.getByTestId('cosmos-live');
  await expect(live).toBeVisible();
  const liveBefore = await live.textContent();
  const dateBefore = await page.getByTestId('cosmos-date').textContent();
  const ageBefore = await page.getByTestId('cosmos-age').textContent();
  await page.getByTestId('timeline-axis').focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
  await expect.poll(() => page.getByTestId('cosmos-date').textContent()).not.toBe(dateBefore);
  expect(await page.getByTestId('cosmos-age').textContent()).not.toBe(ageBefore);
  expect(await live.textContent()).toBe(liveBefore);
});

test('the epoch list follows the date: passed epochs are marked', async ({ page }) => {
  await open(page, `t=${2000 - 13.5e9}&s=${SPAN}&lang=en`);
  const items = page.getByTestId('cosmos-epochs').locator('li');
  await expect(items.nth(0)).toHaveAttribute('data-passed', 'true');
  await expect(items.nth(1)).toHaveAttribute('data-passed', 'true');
  await expect(items.nth(2)).toHaveAttribute('data-passed', 'false');
});

test('crossing 4.54 Ga: one step back removes the map, one step forward brings it back on the same camera', async ({ page }) => {
  await open(page, `t=${EARTH}&s=${SPAN}&c=14,48&z=2&lang=en`);
  await mapIdle(page);
  await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-renderer', 'schematic');
  await expect(page.getByTestId('cosmos')).toHaveCount(0);
  const before = await camera(page);
  await page.getByTestId('timeline-axis').focus();
  await page.keyboard.press('ArrowLeft'); // 1e7 years a step on a 1 Ga window
  await expect(page.getByTestId('cosmos')).toBeVisible();
  await expect(page.getByTestId('map-canvas')).toHaveCount(0);
  await expect(page.locator('canvas')).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('cosmos')).toHaveCount(0);
  await mapIdle(page);
  const after = await camera(page);
  expect(after.lng).toBeCloseTo(before.lng, 3);
  expect(after.lat).toBeCloseTo(before.lat, 3);
  expect(after.zoom).toBeCloseTo(before.zoom, 3);
});

test('a failed epoch table shows a notice with Retry, keeps the Earth statement, and Retry loads the table', async ({ page }) => {
  let calls = 0;
  await page.route('**/data/cosmos/epochs.json', (route) => (++calls === 1 ? route.abort() : route.continue()));
  await open(page, `t=${2000 - 9e9}&s=${SPAN}&lang=en`);
  await expect(page.getByTestId('cosmos-notice')).toBeVisible();
  await expect(page.getByTestId('cosmos-live')).toContainText(en['cosmos.statement']);
  await expect(page.getByTestId('cosmos-epochs')).toHaveCount(0);
  await page.getByTestId('cosmos-notice').getByRole('button', { name: en['map.retry'] }).click();
  await expect(page.getByTestId('cosmos-epochs').locator('li')).toHaveCount(3);
  await expect(page.getByTestId('cosmos-notice')).toHaveCount(0);
});

test('the 1500 world view asks for nothing under cosmos/ and the scene does not overlap the timeline', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await open(page, 't=1500&s=200&lang=en');
  await mapIdle(page);
  expect(requests.filter((u) => u.includes('/data/cosmos/'))).toEqual([]);
  await open(page, `t=${2000 - 9e9}&s=${SPAN}&lang=en`);
  const scene = (await page.getByTestId('cosmos').boundingBox())!;
  const timeline = (await page.getByTestId('timeline-area').boundingBox())!;
  expect(scene.y + scene.height).toBeLessThanOrEqual(timeline.y + 1);
});
