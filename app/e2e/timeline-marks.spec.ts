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
  await expect(mark(page, 2, 1496)).toHaveAttribute('aria-current', 'true');
  await expect(mark(page, 3, 1507)).not.toHaveAttribute('aria-current', 'true');
  for (const box of await marks(page).evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()))) {
    expect(box.width).toBeGreaterThanOrEqual(24);
    expect(box.height).toBeGreaterThanOrEqual(24);
  }
  await mark(page, 3, 1507).click();
  await expect(page.getByTestId('journey-step')).toHaveText('Step 3 of 4');
  await expect.poll(() => hashKey(page, 'j')).toBe(`${ID}.3`);
  await expect(mark(page, 3, 1507)).toHaveAttribute('aria-current', 'true');
  // The step's own window takes over, so only one mark is current (the others may now be out of the window).
  await expect(page.locator('[data-testid="timeline-mark"][aria-current="true"]')).toHaveCount(1);
});

test('Italian: the names and the group are in Italian', async ({ page }) => {
  await open(page, `t=1500&s=100&j=${ID}.2&lang=it`);
  await expect(page.getByRole('group', { name: 'Passi del percorso sulla linea del tempo' })).toBeVisible();
  await expect(mark(page, 2, 1496, 'Passo', 'di')).toHaveAttribute('aria-current', 'true');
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
  await expect(mark(page, 3, 1507)).toHaveAttribute('aria-current', 'true');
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

test('scrubbing with the marks drawn costs about what it does without them', async ({ page }) => {
  const sample = async () =>
    page.evaluate(async () => {
      const axis = document.querySelector('[data-testid="timeline-axis"]') as HTMLElement;
      axis.focus();
      const frames: number[] = [];
      let last = performance.now();
      for (let i = 0; i < 60; i++) {
        axis.dispatchEvent(new KeyboardEvent('keydown', { key: i % 2 ? 'ArrowLeft' : 'ArrowRight', bubbles: true }));
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        frames.push(now - last);
        last = now;
      }
      frames.sort((a, b) => a - b);
      return { median: frames[30]!, p90: frames[54]! };
    });
  // The same page, marks first and then none, each after a warm-up pass: the first frames of a page are slow whatever is drawn.
  await open(page, `t=1500&s=100&j=${ID}.2&lang=en`);
  await expect(marks(page)).toHaveCount(4);
  await sample();
  const withMarks = await sample();
  await page.getByTestId('journey-leave').click();
  await expect(page.getByTestId('timeline-marks')).toHaveCount(0);
  await sample();
  const without = await sample();
  console.log(`[marks perf] without ${JSON.stringify(without)}; with ${JSON.stringify(withMarks)}`);
  // A step of the date costs about 200 ms with or without marks (the map and the lists follow the date); the marks' own work is
  // measured in `marks.test.ts`. The bound is a quarter on top, because runs on a shared machine differ by about a tenth.
  expect(withMarks.median).toBeLessThan(without.median * 1.25);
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
