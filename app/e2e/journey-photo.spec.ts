import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mapIdle, pageErrors } from './map-helpers';

/**
 * Issue #325: a step's photo stayed on screen under the later steps of a guided journey. The event panel keyed its photo
 * and its related list on the same record ID, so React could not drop the old gallery when the next event came. Mexico
 * City (`wd:Q1489`) is the fixture event with a gallery of three images; the steps of `fixture-voyage` are founding
 * records, which never show a photo. Desktop and mobile.
 */
const ID = 'fixture-voyage';
const MEXICO_CITY = 'wd:Q1489';
const FILE = readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'journeys', `${ID}.json`), 'utf8');

test.beforeEach(({ page: _page }, info) => {
  test.skip(info.project.name === 'desktop-gpu', 'the panel is proven on desktop and mobile; desktop-gpu runs the budgets');
});

/**
 * `DIORAMA_SHOTS_DIR` names a folder outside `test-results`, which every Playwright run wipes. On a phone the sheet stays at
 * its peek during a journey, so the shot opens it to show the event, then shuts it again.
 */
async function save(page: Page, info: TestInfo, name: string): Promise<void> {
  const dir = process.env.DIORAMA_SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const phone = info.project.name === 'mobile';
  const toggle = page.getByTestId('panel-toggle');
  if (phone) {
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await page.getByTestId('event-domain').scrollIntoViewIfNeeded();
  }
  await page.screenshot({ path: join(dir, `${name}-${info.project.name}.png`) });
  if (phone) {
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  }
}

/** The way to the list: its own top bar button on a desktop, an item in the layers menu on a phone. */
async function openFromMenu(page: Page, info: TestInfo): Promise<void> {
  if (info.project.name === 'mobile') {
    await page.getByTestId('layers-open').click();
    await page.getByTestId('journeys-layers-open').click();
  } else {
    await page.getByTestId('journeys-open').click();
  }
  await page.getByTestId(`journey-open-${ID}`).click();
  await expect(page.getByTestId('journey')).toBeVisible();
}

const heroSrc = (page: Page) => page.getByTestId('event-photo').locator('img').getAttribute('src');

test('a step with a photo, then Next: the next step shows no photo', async ({ page }, info) => {
  const errors = pageErrors(page);
  // The first step opens Mexico City, which has a gallery; the second is Santo Domingo's founding, which has none.
  const journey = JSON.parse(FILE) as { steps: { select: string; cites: string[] }[] };
  journey.steps[0]!.select = MEXICO_CITY;
  journey.steps[0]!.cites = [MEXICO_CITY];
  await page.route(`**/data/journeys/${ID}.json`, (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(journey) }));
  await page.goto(`/#j=${ID}.1&lang=en`);
  await expect(page.getByTestId('journey-step')).toHaveText('Step 1 of 4');
  await expect(page.getByTestId('event-title')).toHaveText('Mexico City');
  await expect(page.getByTestId('photo-gallery')).toHaveCount(1);
  expect(await heroSrc(page)).toBe('/data/media/Q1489.webp');

  await page.getByTestId('journey-next').click();
  await expect(page.getByTestId('journey-step')).toHaveText('Step 2 of 4');
  await expect(page.getByTestId('event-title')).toHaveText('Santo Domingo');
  await mapIdle(page);
  await save(page, info, 'journey-step-after-photo');
  await expect(page.getByTestId('photo-gallery')).toHaveCount(0);
  await expect(page.locator('img[src^="/data/media/"]')).toHaveCount(0);

  // And it stays gone on the step after.
  await page.getByTestId('journey-next').click();
  await expect(page.getByTestId('journey-step')).toHaveText('Step 3 of 4');
  await expect(page.getByTestId('photo-gallery')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('an event with a photo open before the journey: the first step shows no photo', async ({ page }, info) => {
  const errors = pageErrors(page);
  await page.goto(`/#t=1521&s=200&lang=en&sel=${MEXICO_CITY}`);
  await expect(page.getByTestId('event-title')).toHaveText('Mexico City');
  await expect(page.getByTestId('photo-gallery')).toHaveCount(1);

  await openFromMenu(page, info);
  await expect(page.getByTestId('journey-step')).toHaveText('Step 1 of 4');
  await expect(page.getByTestId('event-title')).toHaveText('Ponte Sisto');
  await mapIdle(page);
  await save(page, info, 'journey-after-selected-photo');
  await expect(page.getByTestId('photo-gallery')).toHaveCount(0);
  await expect(page.locator('img[src^="/data/media/"]')).toHaveCount(0);

  await page.getByTestId('journey-next').click();
  await expect(page.getByTestId('event-title')).toHaveText('Santo Domingo');
  await expect(page.getByTestId('photo-gallery')).toHaveCount(0);
  expect(errors).toEqual([]);
});
