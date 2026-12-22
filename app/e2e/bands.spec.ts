import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRegionDensity } from '../src/data/regionDensity';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { eventsBetween } from '../src/panels/lists/bandGeometry';
import { REGION_KEYS } from '../src/panels/lists/Lists';
import { listsFilled, openPanel } from './lists-helpers';
import { mapIdle, pageErrors, REGION_DENSITY_PATH, shot } from './map-helpers';

/**
 * Issue #272, PR 2 (the region bands): at the top of the sheet, one strip per region on the timeline's window, with a needle
 * at the date, the events near the date as a number, and the two lists kept below. The strips read `events/density-regions.json`,
 * which the page fetches the first time the sheet opens. The expected numbers below are computed from the built file itself.
 */

const REGIONS = Object.keys(REGION_KEYS);
const FILE = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'public', 'data', REGION_DENSITY_PATH), 'utf8'));
const DENSITY = parseRegionDensity(FILE, REGIONS)!;
const hash = (lang: 'en' | 'it', t = 1500, span = 200) => `/#lang=${lang}&t=${t}&s=${span}&c=10,48&z=2`;

/** The events the number counts: the cells inside `t` ± span / 40, as the engine's focus window. */
function expectedNear(region: string, t: number, span: number): number {
  const near = eventsBetween(DENSITY.get(region) ?? [], t - span / 40, t + span / 40);
  return Math.round(near.certain + near.estimate);
}

async function open(page: Page, url: string): Promise<void> {
  await page.goto('about:blank');
  await page.goto(url);
  await mapIdle(page);
}

async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include('[data-testid="panel"]').options({ rules: { 'target-size': { enabled: true } } }).analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

for (const [lang, cat] of [['en', en], ['it', it]] as const) {
  const c = cat as Record<string, string>;

  test(`at 1500 the sheet starts with ten region strips and the numbers of the built file, and the two lists stay below (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    await open(page, hash(lang));
    await openPanel(page);
    await expect(page.getByTestId('bands')).toBeVisible();
    await expect(page.locator('#bands-heading')).toHaveText(c['panel.bands']!);
    const rows = page.getByTestId('band-row');
    await expect(rows).toHaveCount(10);
    for (const region of REGIONS) {
      const row = page.locator(`[data-testid="band-row"][data-region="${region}"]`);
      await expect(row.locator('.band-name')).toHaveText(c[REGION_KEYS[region as keyof typeof REGION_KEYS]]!);
      await expect(row).toHaveAttribute('data-count', String(expectedNear(region, 1500, 200)));
    }
    // The strips are drawn: some region has bars at 1500, and every row has its needle on the date.
    await expect(page.locator('[data-testid="band-row"] .band-certain, [data-testid="band-row"] .band-estimate').first()).toBeAttached();
    await expect(page.locator('[data-testid="band-row"] .band-needle')).toHaveCount(10);
    await expect(page.getByTestId('band-legend')).toContainText(c['bands.certain']!);
    await expect(page.getByTestId('band-legend')).toContainText(c['bands.estimate']!);
    // The numbers are text for a screen reader too, in words.
    const europe = page.locator('[data-testid="band-row"][data-region="europe"] .visually-hidden');
    await expect(europe).toHaveText(new RegExp(String(expectedNear('europe', 1500, 200))));
    // The lists stay below the bands, never removed.
    await listsFilled(page);
    const order = await page.evaluate(() => {
      const bands = document.querySelector('[data-testid="bands"]');
      const here = document.querySelector('[data-testid="panel-here"]');
      return !!bands && !!here && !!(bands.compareDocumentPosition(here) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(order).toBe(true);
    // The region of "Here" is marked, and it is the one the panel names.
    const marked = page.locator('[data-testid="band-row"].band-row-here');
    await expect(marked).toHaveCount(1);
    await expect(marked.locator('.band-name')).toHaveText((await page.getByTestId('list-here-area').innerText()).trim());
    await axe(page);
    expect(errors).toEqual([]);
    await shot(page, info, `bands-${lang}`);
  });

  test(`the strips follow the timeline: another date and window move the numbers and the bars (${lang})`, async ({ page }) => {
    await open(page, hash(lang));
    await openPanel(page);
    await expect(page.getByTestId('band-row')).toHaveCount(10);
    const before = await page.locator('[data-testid="band-row"][data-region="europe"] svg').innerHTML();
    await page.evaluate(() => { window.location.hash = '#lang=en&t=1800&s=400&c=10,48&z=2'; });
    await expect(page.locator('[data-testid="band-row"][data-region="europe"]')).toHaveAttribute('data-count', String(expectedNear('europe', 1800, 400)));
    expect(await page.locator('[data-testid="band-row"][data-region="europe"] svg').innerHTML()).not.toBe(before);
  });
}

test('the density file is fetched when the sheet first opens, once, and never by a visit that does not open it (#272)', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith(`/data/${REGION_DENSITY_PATH}`)) requests.push(r.url());
  });
  await open(page, hash('en'));
  await page.waitForTimeout(500);
  expect(requests).toHaveLength(0);
  await openPanel(page);
  await expect(page.getByTestId('band-row')).toHaveCount(10);
  await page.getByTestId('panel-toggle').click();
  await openPanel(page);
  expect(requests).toHaveLength(1);
});

test('without the density file the sheet shows no bands, warns once, and the lists work as before (#272)', async ({ page }) => {
  const warnings: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'warning' && m.text().includes('region density unavailable')) warnings.push(m.text());
  });
  await page.route(`**/data/${REGION_DENSITY_PATH}`, (route) => route.fulfill({ status: 500, body: 'test failure' }));
  await open(page, hash('en'));
  await openPanel(page);
  await listsFilled(page);
  await expect(page.getByTestId('bands')).toHaveCount(0);
  expect(warnings).toHaveLength(1);
});

test('with events off, and before 3400 BCE, the sheet has no bands (#272)', async ({ page }) => {
  await open(page, '/#lang=en&t=1500&s=200&l=-events&c=10,48&z=2');
  await openPanel(page);
  await expect(page.getByTestId('list-here-off')).toBeVisible();
  await expect(page.getByTestId('bands')).toHaveCount(0);
  await open(page, `/#lang=en&t=${2000 - 270e6}&s=20000000&c=45,30&z=2&l=life`);
  await openPanel(page);
  await expect(page.getByTestId('panel-deep')).toBeVisible();
  await expect(page.getByTestId('bands')).toHaveCount(0);
});

test('on a phone the ten strips are 28 px tall, fill the sheet width and never scroll it sideways (#272)', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'the phone layout');
  await open(page, hash('en'));
  await openPanel(page);
  const rows = page.getByTestId('band-row');
  await expect(rows).toHaveCount(10);
  for (const box of await rows.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))) expect(box).toBeGreaterThanOrEqual(28);
  const body = await page.locator('.panel-body').evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
  expect(body.scroll).toBeLessThanOrEqual(body.client);
  const strip = await page.locator('.band-strip').first().boundingBox();
  expect(strip!.width).toBeGreaterThan(100);
});
