import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { hashKey } from './lists-helpers';
import { mapIdle } from './map-helpers';

/**
 * The marks a guided journey pins on the timeline axis (#298), on the fixture path `fixture-voyage`: four steps, 1473, 1496,
 * 1507 and 1515. A link with its own `t` and `s` keeps that window, so the tests choose how many steps it shows.
 */
const ID = 'fixture-voyage';

async function save(page: Page, project: string, name: string): Promise<void> {
  const dir = process.env.DIORAMA_SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}-${project}.png`) });
}

const open = async (page: Page, hash: string) => {
  await page.goto(`/#${hash}`);
  await expect(page.getByTestId('journey')).toBeVisible({ timeout: 15_000 });
  await mapIdle(page);
};

const marks = (page: Page) => page.getByTestId('timeline-mark');
/** A mark by its step and year. The name ends with the step's date as the caption writes it, "January 1496" at month precision. */
const mark = (page: Page, n: number, year: number, word = 'Step', of = 'of') =>
  page.getByTestId('timeline-marks').getByRole('button', { name: new RegExp(`^${word} ${n} ${of} 4, (?:\\p{L}+ )?${year}$`, 'u') });
const centres = (page: Page) => marks(page).evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left + e.getBoundingClientRect().width / 2)));

test('each step is a named button on the axis, the current one filled, and pressing one goes to its step', async ({ page }) => {
  await open(page, `t=1500&s=100&j=${ID}.2&lang=en`);
  await expect(marks(page)).toHaveCount(4);
  await expect(mark(page, 1, 1473)).toBeVisible();
  await expect(mark(page, 2, 1496)).toHaveAttribute('aria-current', 'step');
  await expect(mark(page, 3, 1507)).not.toHaveAttribute('aria-current', 'step');
  for (const box of await marks(page).evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()))) {
    expect(box.width).toBeGreaterThanOrEqual(24);
    expect(box.height).toBeGreaterThanOrEqual(24);
  }
  await mark(page, 3, 1507).click();
  await expect(page.getByTestId('journey-step')).toHaveText('Step 3 of 4');
  await expect.poll(() => hashKey(page, 'j')).toBe(`${ID}.3`);
  await expect(mark(page, 3, 1507)).toHaveAttribute('aria-current', 'step');
  // The step's own window takes over, so only one mark is current (the others may now be out of the window).
  await expect(page.locator('[data-testid="timeline-mark"][aria-current="step"]')).toHaveCount(1);
});

test('Italian: the names and the group are in Italian', async ({ page }) => {
  await open(page, `t=1500&s=100&j=${ID}.2&lang=it`);
  await expect(page.getByRole('group', { name: 'Passi del percorso sulla linea del tempo' })).toBeVisible();
  await expect(mark(page, 2, 1496, 'Passo', 'di')).toHaveAttribute('aria-current', 'step');
});

test('the marks come right after the axis in the tab order, then the geologic bar', async ({ page }) => {
  await open(page, `t=1500&s=100&j=${ID}.2&lang=en`);
  await page.getByTestId('timeline-axis').focus();
  for (let i = 1; i <= 4; i++) {
    await page.keyboard.press('Tab');
    await expect(marks(page).nth(i - 1)).toBeFocused();
  }
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).not.toBe('timeline-mark');
  expect(await page.evaluate(() => document.activeElement?.closest('[data-testid="timeline-marks"]'))).toBeNull();
});

test('Enter on a focused mark goes to its step', async ({ page }) => {
  await open(page, `t=1500&s=100&j=${ID}.2&lang=en`);
  await mark(page, 4, 1515).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('journey-step')).toHaveText('Step 4 of 4');
});

test('a step outside the window is not drawn', async ({ page }) => {
  // The window 1490 to 1510 holds steps 2 and 3 only.
  await open(page, `t=1500&s=20&j=${ID}.2&lang=en`);
  await expect(marks(page)).toHaveCount(2);
  await expect(mark(page, 1, 1473)).toHaveCount(0);
  await expect(mark(page, 4, 1515)).toHaveCount(0);
});

test('marks that crowd are thinned to 24 px apart, and the current one stays', async ({ page }) => {
  await open(page, `t=1500&s=1000&j=${ID}.3&lang=en`);
  const found = await centres(page);
  expect(found.length).toBeGreaterThanOrEqual(1);
  expect(found.length).toBeLessThan(4);
  for (let i = 1; i < found.length; i++) expect(found[i]! - found[i - 1]!).toBeGreaterThanOrEqual(24);
  await expect(mark(page, 3, 1507)).toHaveAttribute('aria-current', 'step');
});

test('a drag on the axis away from a mark still scrubs, and there are no marks without a journey', async ({ page }) => {
  await page.goto('/#t=1500&s=100&lang=en');
  await mapIdle(page);
  await expect(page.getByTestId('timeline-marks')).toHaveCount(0);
  await open(page, `t=1500&s=100&j=${ID}.2&lang=en`);
  const before = Number(await hashKey(page, 't'));
  const box = (await page.getByTestId('timeline-axis').boundingBox())!;
  // Low on the axis, under the 24 px strip of marks.
  const y = box.y + 44;
  await page.mouse.move(box.x + box.width * 0.5, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5 - 120, y, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => Number(await hashKey(page, 't'))).not.toBe(before);
});

test('leaving the journey takes the marks away', async ({ page }) => {
  await open(page, `t=1500&s=100&j=${ID}.2&lang=en`);
  await expect(marks(page)).toHaveCount(4);
  await page.getByTestId('journey-leave').click();
  await expect(page.getByTestId('timeline-marks')).toHaveCount(0);
});

test('a wheel turn over a mark zooms the axis', async ({ page }) => {
  await open(page, `t=1500&s=100&j=${ID}.2&lang=en`);
  const span = async () => Number(await hashKey(page, 's'));
  const before = await span();
  const box = (await marks(page).nth(1).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -400);
  await expect.poll(span).not.toBe(before);
});

test('the timeline with marks passes axe', async ({ page }) => {
  await open(page, `t=1500&s=100&j=${ID}.2&lang=en`);
  const { violations } = await new AxeBuilder({ page }).include('[data-testid="timeline"]').analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
});

for (const lang of ['en', 'it'] as const) {
  test(`screenshot: the marks on the axis (${lang})`, async ({ page }, info) => {
    await open(page, `t=1500&s=100&j=${ID}.2&lang=${lang}`);
    await expect(marks(page)).toHaveCount(4);
    await save(page, info.project.name, `timeline-marks-${lang}`);
  });
}
