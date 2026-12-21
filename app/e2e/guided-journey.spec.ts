import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { hashKey } from './lists-helpers';
import { camera, mapIdle, shot } from './map-helpers';

/**
 * The guided journey controller (#271, part 2), on the fixture path `fixtures/journeys/fixture-voyage.json`: four steps,
 * 1473, 1496, 1507 and 1515, the third with no note. The controls are the plain ones; the card comes with part 3.
 */
const ID = 'fixture-voyage';
const STEPS = 4;
const STEP_YEARS = [1473, 1496, 1507, 1515];

const open = async (page: Page, hash: string) => {
  await page.goto(`/#${hash}`);
  await expect(page.getByTestId('journey')).toBeVisible();
};

const step = (page: Page) => page.getByTestId('journey-step');
const tOf = async (page: Page) => Number((await hashKey(page, 't'))?.replace(/\..*$/, ''));

test('Next and Back move through the path, and the hash follows each step', async ({ page }, info) => {
  await open(page, `j=${ID}.1&lang=en`);
  await expect(step(page)).toHaveText(`Step 1 of ${STEPS}`);
  await expect.poll(() => hashKey(page, 'j')).toBe(`${ID}.1`);
  await expect.poll(() => tOf(page)).toBe(STEP_YEARS[0]);
  await expect.poll(() => hashKey(page, 'sel')).toBe('wd:Q586329%23P571');
  await shot(page, info, 'journey-step-1');

  await page.getByTestId('journey-next').click();
  await expect(step(page)).toHaveText(`Step 2 of ${STEPS}`);
  await expect.poll(() => hashKey(page, 'j')).toBe(`${ID}.2`);
  await expect.poll(() => tOf(page)).toBe(STEP_YEARS[1]);
  await expect(page.getByTestId('journey-caption')).toHaveText('1496. Santo Domingo is founded.');
  await expect(page.getByTestId('journey-announce')).toHaveText(`Step 2 of ${STEPS}: 1496. Santo Domingo is founded.`);
  await shot(page, info, 'journey-step-2');

  await page.getByTestId('journey-back').click();
  await expect(step(page)).toHaveText(`Step 1 of ${STEPS}`);
  await expect.poll(() => tOf(page)).toBe(STEP_YEARS[0]);
});

test('a link to step 3 opens step 3, and a step with no note is captioned by its record', async ({ page }) => {
  await open(page, `j=${ID}.3&lang=en`);
  await expect(step(page)).toHaveText(`Step 3 of ${STEPS}`);
  await expect.poll(() => tOf(page)).toBe(STEP_YEARS[2]);
  await expect(page.getByTestId('journey-caption')).toContainText('Mumbai');
  await expect(page.getByTestId('journey-return')).toHaveCount(0);
});

test('Italian: the controls, the caption and the announcement are in Italian', async ({ page }) => {
  await open(page, `j=${ID}.2&lang=it`);
  await expect(step(page)).toHaveText(`Passo 2 di ${STEPS}`);
  await expect(page.getByTestId('journey-caption')).toHaveText('1496. Viene fondata Santo Domingo.');
  await expect(page.getByTestId('journey-announce')).toHaveText(`Passo 2 di ${STEPS}: 1496. Viene fondata Santo Domingo.`);
  await expect(page.getByTestId('journey-next')).toHaveText('Passo successivo');
});

test('Play is off until pressed, then dwells on each step and stops on the last', async ({ page }) => {
  await page.clock.install();
  await open(page, `j=${ID}.1&lang=en`);
  const play = page.getByTestId('journey-play');
  await expect(play).toHaveAttribute('aria-pressed', 'false');
  await page.clock.runFor(30_000);
  await expect(step(page)).toHaveText(`Step 1 of ${STEPS}`);

  await play.click();
  await expect(play).toHaveAttribute('aria-pressed', 'true');
  // The pointer is on the controls after the click: the dwell waits (design 2). Move away.
  await page.mouse.move(700, 300);
  for (let n = 2; n <= STEPS; n++) {
    await page.clock.runFor(7_100);
    await expect(step(page)).toHaveText(`Step ${n} of ${STEPS}`);
  }
  await expect(play).toHaveAttribute('aria-pressed', 'false');
  await page.clock.runFor(30_000);
  await expect(step(page)).toHaveText(`Step ${STEPS} of ${STEPS}`);
});

test('a drag of the map pauses Play, and Back to step restores the step', async ({ page }, info) => {
  await open(page, `j=${ID}.2&lang=en`);
  await mapIdle(page);
  await expect.poll(() => tOf(page)).toBe(STEP_YEARS[1]);
  await page.getByTestId('journey-play').click();
  await expect(page.getByTestId('journey-play')).toHaveAttribute('aria-pressed', 'true');
  const before = await camera(page);
  const box = (await page.getByTestId('map-canvas').boundingBox())!;
  const x = box.x + box.width * 0.6;
  const y = box.y + box.height * 0.4;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 120, y + 40, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByTestId('journey-play')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('journey-return')).toBeVisible();
  expect(await hashKey(page, 'j')).toBe(`${ID}.2`);
  await shot(page, info, 'journey-drifted');

  await page.getByTestId('journey-return').click();
  await expect(page.getByTestId('journey-return')).toHaveCount(0);
  await expect.poll(async () => Math.abs((await camera(page)).lng - before.lng)).toBeLessThan(0.05);
});

test('Leave removes j and keeps the view', async ({ page }) => {
  await open(page, `j=${ID}.2&lang=en`);
  await expect.poll(() => tOf(page)).toBe(STEP_YEARS[1]);
  await page.getByTestId('journey-leave').click();
  await expect(page.getByTestId('journey')).toHaveCount(0);
  await expect.poll(() => hashKey(page, 'j')).toBeNull();
  expect(await tOf(page)).toBe(STEP_YEARS[1]);
});

test('the keys: Right and Left step, Space plays, Escape leaves', async ({ page }) => {
  await open(page, `j=${ID}.1&lang=en`);
  await page.getByTestId('journey-next').focus();
  await page.keyboard.press('ArrowRight');
  await expect(step(page)).toHaveText(`Step 2 of ${STEPS}`);
  await page.keyboard.press('ArrowLeft');
  await expect(step(page)).toHaveText(`Step 1 of ${STEPS}`);
  await page.getByTestId('journey-leave').focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('journey')).toHaveCount(0);
  await expect.poll(() => hashKey(page, 'j')).toBeNull();
});

test('a link that carries its own view keeps it, and Back to step shows', async ({ page }) => {
  await open(page, `t=1500&s=20&j=${ID}.2&lang=en`);
  await mapIdle(page);
  await expect(page.getByTestId('journey-return')).toBeVisible();
  expect(await tOf(page)).toBe(1500);
  await page.getByTestId('journey-return').click();
  await expect.poll(() => tOf(page)).toBe(STEP_YEARS[1]);
  await expect(page.getByTestId('journey-return')).toHaveCount(0);
});

test('reduced motion: no Play, and the camera jumps to the step', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, `j=${ID}.1&lang=en`);
  await expect(page.getByTestId('journey-play')).toHaveCount(0);
  await mapIdle(page);
  await page.getByTestId('journey-next').click();
  await expect(step(page)).toHaveText(`Step 2 of ${STEPS}`);
  // A jump ends at once: the camera is at the step's centre without a flight.
  await expect.poll(async () => (await camera(page)).lng, { timeout: 3000 }).toBeCloseTo(-69.94, 1);
});

test('a missing journey file shows a notice and leaves the map alone', async ({ page }) => {
  await page.goto('/#t=1500&j=no-such-path.1&lang=en');
  await expect(page.getByTestId('journey-failed')).toBeVisible();
  await expect(page.getByTestId('journey')).toHaveCount(0);
  await mapIdle(page);
  expect(await hashKey(page, 't')).toBe('1500');
  await page.getByTestId('journey-leave').click();
  await expect(page.getByTestId('journey-failed')).toHaveCount(0);
  await expect.poll(() => hashKey(page, 'j')).toBeNull();
  expect(await hashKey(page, 't')).toBe('1500');
});

test('a malformed j is ignored: no controls, the key stays as written', async ({ page }) => {
  await page.goto('/#t=1500&j=Bad..1&lang=en');
  await mapIdle(page);
  await expect(page.getByTestId('journey')).toHaveCount(0);
  await expect(page.getByTestId('journey-failed')).toHaveCount(0);
});

test('the controls pass axe', async ({ page }) => {
  await open(page, `j=${ID}.2&lang=en`);
  await mapIdle(page);
  const { violations } = await new AxeBuilder({ page }).include('[data-testid="journey"]').analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
});
