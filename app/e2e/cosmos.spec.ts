import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { camera, MAP_CLOSED, mapIdle, pageErrors, shot } from './map-helpers';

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
  // Any violation of WCAG 2.0 and 2.1 level A and AA fails, whatever its impact; target-size (WCAG 2.2) is on as well.
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .options({ rules: { 'target-size': { enabled: true } } })
    .include('[data-testid="cosmos"]')
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`)).toEqual([]);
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
      await expect(page.getByTestId('cosmos-live')).toContainText(lang === 'en' ? /Between|Latest milestone passed/ : /Tra|Ultima tappa superata/);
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
        await expect(page.getByTestId('cosmos-credit').getByRole('link', { name: 'CC BY 4.0' })).toHaveAttribute('href', 'https://creativecommons.org/licenses/by/4.0/');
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
    await page.getByTestId('cosmos-sources').scrollIntoViewIfNeeded();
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
  // The phase line comes with the table: wait for it, or the first read is the statement alone.
  await expect(page.getByTestId('cosmos-epochs')).toBeVisible();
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
  await expect(page.getByTestId('cosmos')).toBeVisible(MAP_CLOSED);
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
  // Retry had focus and its notice closed: focus goes to the scene heading, not to the page body.
  await expect(page.getByTestId('cosmos-date')).toBeFocused();
});

test('a failed scene chunk shows an error with Retry inside the scene, and Retry loads it', async ({ page }) => {
  const CHUNK = /\/assets\/CosmosView-[\w-]+\.js$/;
  await page.route(CHUNK, (route) => route.abort('failed'));
  await open(page, `t=${2000 - 9e9}&s=${SPAN}&lang=en`);
  const error = page.getByTestId('map-error');
  await expect(error).toBeVisible();
  // Never blank: the frame and the timeline are still there.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('DIORAMA');
  await expect(page.getByTestId('timeline-area')).toBeVisible();
  await page.unroute(CHUNK);
  await error.getByRole('button', { name: en['map.retry'] }).click();
  await expect(page.getByTestId('cosmos-date')).toBeVisible();
  await expect(error).toHaveCount(0);
});

test('focus left on the map when the date crosses 4.54 Ga goes to the scene heading, and back to the map', async ({ page }) => {
  await open(page, `t=${EARTH + 2e7}&s=${SPAN}&c=14,48&z=2&lang=en`);
  await mapIdle(page);
  await page.locator('.maplibregl-canvas').focus();
  const press = (key: string) => page.getByTestId('timeline-axis').evaluate((el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })), key);
  for (let i = 0; i < 3; i++) await press('ArrowLeft'); // focus stays on the map canvas, which then unmounts
  await expect(page.getByTestId('cosmos-date')).toBeFocused(MAP_CLOSED);
  for (let i = 0; i < 3; i++) await press('ArrowRight');
  await expect(page.locator('.maplibregl-canvas')).toBeFocused();
});

test('focus on the timeline stays there when the date crosses 4.54 Ga', async ({ page }) => {
  await open(page, `t=${EARTH + 2e7}&s=${SPAN}&c=14,48&z=2&lang=en`);
  await mapIdle(page);
  await page.getByTestId('timeline-axis').focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId('cosmos-date')).toBeVisible(MAP_CLOSED);
  await expect(page.getByTestId('timeline-axis')).toBeFocused();
});

test('a round trip 1500 -> 13 Ga -> 1500 gives the same view', async ({ page }) => {
  await open(page, 't=1500&s=200&c=14,48&z=3&lang=en');
  await mapIdle(page);
  const before = { camera: await camera(page), hash: await page.evaluate(() => location.hash) };
  await page.evaluate((t) => (location.hash = `#t=${t}&s=${1e9}&c=14,48&z=3&lang=en`), 2000 - 13e9);
  await expect(page.getByTestId('cosmos-date')).toBeVisible(MAP_CLOSED);
  await expect(page.getByTestId('map-canvas')).toHaveCount(0);
  await page.evaluate(() => (location.hash = '#t=1500&s=200&c=14,48&z=3&lang=en'));
  await expect(page.getByTestId('cosmos')).toHaveCount(0);
  await mapIdle(page);
  const after = await camera(page);
  expect(after.lng).toBeCloseTo(before.camera.lng, 3);
  expect(after.lat).toBeCloseTo(before.camera.lat, 3);
  expect(after.zoom).toBeCloseTo(before.camera.zoom, 3);
  await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-renderer', 'political');
  const hash = await page.evaluate(() => location.hash);
  for (const key of ['t=1500', 'c=14,48', 'z=3']) expect(hash).toContain(key);
  expect(before.hash).toContain('t=1500');
});

test('without WebGL2 the scene still shows, and the map page says why', async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
      return kind === 'webgl2' ? null : (original as (...a: unknown[]) => unknown).call(this, kind, ...rest);
    } as typeof original;
  });
  await open(page, `t=${2000 - 9e9}&s=${SPAN}&lang=en`);
  await expect(page.getByTestId('cosmos-date')).toBeVisible();
  await expect(page.getByTestId('map-nowebgl')).toHaveCount(0);
  await open(page, 't=1500&s=200&lang=en');
  await expect(page.getByTestId('map-nowebgl')).toBeVisible();
});

test('at 360 px the scene starts below the wrapped top bar and scrolls in one container, with the picture capped', async ({ page }, info) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await open(page, `t=${2000 - 9e9}&s=${SPAN}&lang=en`);
  const scene = page.getByTestId('cosmos');
  await expect(scene).toBeVisible();
  await expect(page.getByTestId('cosmos-figure')).toBeVisible();
  const bar = (await page.locator('.topbar').boundingBox())!;
  const heading = (await page.getByTestId('cosmos-date').boundingBox())!;
  const timeline = (await page.getByTestId('timeline-area').boundingBox())!;
  expect(heading.y).toBeGreaterThanOrEqual(bar.y + bar.height);
  const box = (await scene.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(timeline.y + 1);
  // One scroll container: the scene itself scrolls; no other element between the bar and the timeline does.
  const scrollers = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('main *')].filter((e) => e.scrollHeight > e.clientHeight + 1 && ['auto', 'scroll'].includes(getComputedStyle(e).overflowY)).map((e) => e.className));
  expect(scrollers.filter((c) => c !== 'cosmos')).toEqual([]);
  const image = (await page.getByTestId('cosmos-figure').getByRole('img').boundingBox())!;
  expect(image.height).toBeLessThanOrEqual(740 * 0.32 + 1);
  // The Sources button sits beside the heading: reachable at once, far above the panel handle.
  const sources = (await page.getByTestId('cosmos-sources').boundingBox())!;
  expect(sources.y + sources.height).toBeLessThanOrEqual(timeline.y - 100);
  await page.getByTestId('cosmos-sources').click({ trial: true });
  // The last line of the scene scrolls clear of the credit button and the panel handle.
  await scene.evaluate((el) => (el.scrollTop = el.scrollHeight));
  const last = (await page.getByTestId('cosmos-figure').locator('figcaption p').last().boundingBox())!;
  const handle = (await page.getByTestId('panel-toggle').boundingBox())!;
  expect(last.y + last.height).toBeLessThanOrEqual(handle.y + 1);
  // Scrolled to the bottom, nothing of the scene lies under the top bar: the scroll container starts below it.
  const bar2 = (await page.locator('.topbar').boundingBox())!;
  const sceneBox = (await scene.boundingBox())!;
  expect(sceneBox.y).toBeGreaterThanOrEqual(bar2.y + bar2.height - 1);
  const underBar = await page.evaluate((b) => {
    const hits: string[] = [];
    for (let x = b.x + 2; x < b.x + b.width; x += 12) for (let y = b.y + 2; y < b.y + b.height; y += 12) {
      const el = document.elementFromPoint(x, y);
      if (el?.closest('[data-testid="cosmos"]')) hits.push(`${Math.round(x)},${Math.round(y)} ${el.tagName}`);
    }
    return hits;
  }, bar2);
  expect(underBar).toEqual([]);
  await shot(page, info, 'cosmos-9Ga-360px');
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
