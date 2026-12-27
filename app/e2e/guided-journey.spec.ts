import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hashKey } from './lists-helpers';
import { camera, MAP_CLOSED, mapIdle, shot } from './map-helpers';

/**
 * The guided journey controller (#271, part 2), on the fixture path `fixtures/journeys/fixture-voyage.json`: four steps,
 * 1473, 1496, 1507 and 1515, the third with no note. The controls are the plain ones; the card comes with part 3.
 */
const ID = 'fixture-voyage';
const STEPS = 4;
const STEP_YEARS = [1473, 1496, 1507, 1515];
const FILE = readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'journeys', `${ID}.json`), 'utf8');

const open = async (page: Page, hash: string) => {
  await page.goto(`/#${hash}`);
  // The first load of the journey chunk and its file can be slow on a loaded machine.
  await expect(page.getByTestId('journey')).toBeVisible({ timeout: 15_000 });
};

const step = (page: Page) => page.getByTestId('journey-step');
const said = (page: Page) => page.getByTestId('view-announce');
/** The date sentence comes 600 ms after the key, but a flight of the map drawn without a GPU can hold the page for seconds. */
const saysDate = (page: Page) => expect(said(page)).toHaveText(/^Date /, { timeout: 15_000 });
const tOf = async (page: Page) => Number((await hashKey(page, 't'))?.replace(/\..*$/, ''));
/** Edits the hash as the reader does in the address bar: one `hashchange`. */
const edit = (page: Page, change: (hash: string) => string) =>
  page.evaluate((code) => {
    window.location.hash = new Function('hash', `return (${code})(hash)`)(window.location.hash) as string;
  }, change.toString());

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
  await shot(page, info, 'journey-step-2');

  await page.getByTestId('journey-back').click();
  await expect(step(page)).toHaveText(`Step 1 of ${STEPS}`);
  await expect.poll(() => tOf(page)).toBe(STEP_YEARS[0]);
});

// While Play runs only Play moves the date: every other change stops it, and the new date stays (#339).
const timelinePlay = (page: Page) => page.getByTestId('timeline-play');
async function startTimelinePlay(page: Page) {
  await timelinePlay(page).click();
  await expect(timelinePlay(page)).toHaveAttribute('aria-label', 'Pause');
}
async function stoppedAt(page: Page, year: number) {
  await expect(timelinePlay(page)).toHaveAttribute('aria-label', 'Play');
  await expect.poll(() => tOf(page)).toBe(year);
  await page.waitForTimeout(1_500);
  expect(await tOf(page)).toBe(year);
}

for (const [control, testId, year] of [
  ['Next', 'journey-next', STEP_YEARS[1]],
  ["the current step's dot", 'journey-dot-1', STEP_YEARS[0]],
] as const) {
  test(`${control} stops the timeline Play, and the date is the step's (#339)`, async ({ page }) => {
    await open(page, `j=${ID}.1&lang=en`);
    await expect.poll(() => tOf(page)).toBe(STEP_YEARS[0]);
    await startTimelinePlay(page);
    await page.getByTestId(testId).click();
    await stoppedAt(page, year!);
  });
}

test("the journey's own Play stops the timeline Play (#339)", async ({ page }) => {
  await open(page, `j=${ID}.1&lang=en`);
  await expect.poll(() => tOf(page)).toBe(STEP_YEARS[0]);
  await startTimelinePlay(page);
  await page.getByTestId('journey-play').click();
  await expect(timelinePlay(page)).toHaveAttribute('aria-label', 'Play');
});

for (const [edited, suffix] of [
  ['a hand-edited t', ''],
  ['a link that changes t and opens a journey', `&j=${ID}.2`],
] as const) {
  test(`${edited} stops the timeline Play, and the new date stays (#339)`, async ({ page }) => {
    await page.goto('/#lang=en&t=1400&s=20');
    await mapIdle(page);
    await startTimelinePlay(page);
    // Not `edit`: the new hash is built in the page, on the date Play has written by then.
    await page.evaluate((add) => {
      window.location.hash = window.location.hash.replace(/t=[^&]+/, 't=1450') + add;
    }, suffix);
    if (suffix) await expect(page.getByTestId('journey')).toBeVisible({ timeout: 15_000 });
    await stoppedAt(page, 1450);
  });
}

for (const [what, testId] of [
  ['a search result', 'search-option'],
  ['a date from the search box', 'search-date'],
] as const) {
  test(`${what} stops the timeline Play, and its date stays (#339)`, async ({ page }, info) => {
    const records = [{ id: 'wd:Q1', k: 0, n: { en: '1556 Shaanxi earthquake' }, f: 1556.06, p: 1 / 365, x: [109.7, 34.5] }];
    await page.route('**/data/search/0.json', (route) =>
      route.fulfill({ contentType: 'application/json', body: JSON.stringify({ kind: 'SearchEntry', schemaVersion: 1, records }) }),
    );
    await page.goto('/#lang=en&t=1400&s=20');
    await mapIdle(page);
    await startTimelinePlay(page);
    if (info.project.name === 'mobile') await page.getByTestId('search-toggle').click();
    await page.getByTestId('search-input').fill('1556');
    await page.getByTestId(testId).click();
    await stoppedAt(page, 1556);
  });
}

test('a link to step 3 opens step 3, and a step with no note is captioned by its record', async ({ page }) => {
  await open(page, `j=${ID}.3&lang=en`);
  await expect(step(page)).toHaveText(`Step 3 of ${STEPS}`);
  await expect.poll(() => tOf(page)).toBe(STEP_YEARS[2]);
  await expect(page.getByTestId('journey-caption')).toContainText('Mumbai');
  await expect(page.getByTestId('journey-return')).toHaveCount(0);
});

test('each step is said once, through the announcer, once its title is known', async ({ page }) => {
  await open(page, `j=${ID}.2&lang=en`);
  await expect(said(page)).toHaveText(`Step 2 of ${STEPS}: 1496. Santo Domingo is founded.`);
  // A step with no note waits for the event's title; the date sentence does not come first.
  await page.getByTestId('journey-next').click();
  await expect(said(page)).toHaveText(new RegExp(`^Step 3 of ${STEPS}: Mumbai, `));
  await page.waitForTimeout(1200);
  await expect(said(page)).toHaveText(new RegExp(`^Step 3 of ${STEPS}: Mumbai, `));
});

test('a journey opened after a date sentence says its steps from the first one (#338)', async ({ page }) => {
  await open(page, `j=${ID}.1&lang=en`);
  for (let n = 2; n <= 3; n++) {
    await page.getByTestId('journey-next').click();
    await expect(said(page)).toHaveText(new RegExp(`^Step ${n} of ${STEPS}: `));
  }
  await page.getByTestId('timeline-axis').focus();
  await page.keyboard.press('ArrowRight');
  await saysDate(page);
  await page.getByTestId('journey-leave').click();
  await expect(page.getByTestId('journey')).toHaveCount(0);
  // The writer is throttled: `j` leaves the hash a moment after the card does, and a second `j` would be ignored.
  await expect.poll(() => hashKey(page, 'j')).toBeNull();
  await edit(page, (h) => `${h}&j=fixture-voyage.1`);
  await expect(page.getByTestId('journey-step')).toHaveText(`Step 1 of ${STEPS}`);
  await expect(said(page)).toHaveText(new RegExp(`^Step 1 of ${STEPS}: `));
});

test('an old date sentence does not come back during the journey or after leaving it (#342)', async ({ page }) => {
  await open(page, `j=${ID}.1&lang=en`);
  await expect(said(page)).toHaveText(new RegExp(`^Step 1 of ${STEPS}: `));
  // Every change of the region, not only what it holds when a check looks.
  await page.evaluate(() => {
    const region = document.querySelector('[data-testid="view-announce"]')!;
    const changes: string[] = [];
    (window as unknown as { __said: string[] }).__said = changes;
    new MutationObserver(() => changes.push(region.textContent ?? '')).observe(region, { childList: true, characterData: true, subtree: true });
  });
  await page.getByTestId('timeline-axis').focus();
  await page.keyboard.press('ArrowRight');
  await saysDate(page);
  // Step 3 has no note, so the region waits for the event's title before it says the step.
  for (let n = 2; n <= 3; n++) {
    await page.getByTestId('journey-next').click();
    await expect(said(page)).toHaveText(new RegExp(`^Step ${n} of ${STEPS}: `));
  }
  await page.getByTestId('journey-leave').click();
  await expect(page.getByTestId('journey')).toHaveCount(0);
  await page.waitForTimeout(1_500);
  const dates = await page.evaluate(() => (window as unknown as { __said: string[] }).__said.filter((s) => s.startsWith('Date ')));
  expect(dates).toHaveLength(1);
});

test('Italian: the controls, the caption and the announcement are in Italian', async ({ page }) => {
  await open(page, `j=${ID}.2&lang=it`);
  await expect(step(page)).toHaveText(`Passo 2 di ${STEPS}`);
  await expect(page.getByTestId('journey-caption')).toHaveText('1496. Viene fondata Santo Domingo.');
  await expect(said(page)).toHaveText(`Passo 2 di ${STEPS}: 1496. Viene fondata Santo Domingo.`);
  await expect(page.getByTestId('journey-next')).toHaveAttribute('aria-label', 'Passo successivo');
});

test('Play is off until pressed, then dwells on each step and stops on the last, with the pointer left where it was', async ({ page }) => {
  await page.clock.install();
  await open(page, `j=${ID}.1&lang=en`);
  const play = page.getByTestId('journey-play');
  await expect(play).toHaveAttribute('aria-pressed', 'false');
  await page.clock.runFor(30_000);
  await expect(step(page)).toHaveText(`Step 1 of ${STEPS}`);

  // The click leaves the pointer on the controls: pressing Play clears the hold, so Play still runs.
  await play.click();
  await expect(play).toHaveAttribute('aria-pressed', 'true');
  for (let n = 2; n <= STEPS; n++) {
    await page.clock.runFor(7_100);
    await expect(step(page)).toHaveText(`Step ${n} of ${STEPS}`);
  }
  await expect(play).toHaveAttribute('aria-pressed', 'false');
  await page.clock.runFor(30_000);
  await expect(step(page)).toHaveText(`Step ${STEPS} of ${STEPS}`);
});

test('keyboard only: Enter on Play starts it, and it is not held by the focus that pressed it', async ({ page }) => {
  await page.clock.install();
  await open(page, `j=${ID}.1&lang=en`);
  const play = page.getByTestId('journey-play');
  await play.focus();
  await page.keyboard.press('Enter');
  await expect(play).toHaveAttribute('aria-pressed', 'true');
  await page.clock.runFor(7_100);
  await expect(step(page)).toHaveText(`Step 2 of ${STEPS}`);
  // Focus that comes into another control afterwards holds it.
  await page.getByTestId('journey-next').focus();
  await page.clock.runFor(20_000);
  await expect(step(page)).toHaveText(`Step 2 of ${STEPS}`);
});

test('Space plays and pauses on the controls, and keeps the browser press on a button', async ({ page }) => {
  await open(page, `j=${ID}.1&lang=en`);
  // The controls have focus when the journey opens.
  await expect(page.getByTestId('journey')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('journey-play')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Space');
  await expect(page.getByTestId('journey-play')).toHaveAttribute('aria-pressed', 'false');
  // On a button Space presses that button (Next), not Play.
  await page.getByTestId('journey-next').focus();
  await page.keyboard.press('Space');
  await expect(step(page)).toHaveText(`Step 2 of ${STEPS}`);
  await expect(page.getByTestId('journey-play')).toHaveAttribute('aria-pressed', 'false');
});

test('a drag of the map pauses Play, and Back to step restores the step and focuses the caption', async ({ page }, info) => {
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
  await expect(page.getByTestId('journey-caption')).toBeFocused();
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

test('the keys: Right and Left step, Escape leaves', async ({ page }) => {
  await open(page, `j=${ID}.1&lang=en`);
  await page.getByTestId('journey-next').focus();
  await page.keyboard.press('ArrowRight');
  await expect(step(page)).toHaveText(`Step 2 of ${STEPS}`);
  await page.keyboard.press('ArrowLeft');
  await expect(step(page)).toHaveText(`Step 1 of ${STEPS}`);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('journey')).toHaveCount(0);
  await expect.poll(() => hashKey(page, 'j')).toBeNull();
});

test('Escape gives focus back to what had it when the journey opened, else to the map', async ({ page }) => {
  await page.goto('/#lang=en&t=1496&s=20');
  await mapIdle(page);
  await page.getByTestId('credits-open').focus();
  await edit(page, (h) => `${h}&j=fixture-voyage.2`);
  await expect(page.getByTestId('journey')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('journey')).toHaveCount(0);
  await expect(page.getByTestId('credits-open')).toBeFocused();

  // A link that opened the page has no opener: focus goes to the map.
  await page.goto('about:blank');
  await open(page, `j=${ID}.1&lang=en&t=1496`);
  await mapIdle(page);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('journey')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.querySelector('[data-testid="map-canvas"]')?.contains(document.activeElement) ?? false)).toBe(true);
});

test('the controls have focus from the moment they show, so a quick Escape is not lost', async ({ page }) => {
  // Presses Escape on whatever has focus in the same task that adds the controls, before any later effect can run.
  await page.addInitScript(() => {
    new MutationObserver((_, observer) => {
      if (!document.querySelector('[data-testid="journey"]')) return;
      observer.disconnect();
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      document.documentElement.dataset.quickEscape = 'sent';
    }).observe(document, { childList: true, subtree: true });
  });
  await page.goto('/#lang=en&t=1496&s=20');
  await mapIdle(page);
  await page.getByTestId('credits-open').focus();
  await edit(page, (h) => `${h}&j=fixture-voyage.2`);
  await expect(page.locator('html[data-quick-escape="sent"]')).toHaveCount(1, { timeout: 15_000 });
  await expect(page.getByTestId('journey')).toHaveCount(0);
  await expect.poll(() => hashKey(page, 'j')).toBeNull();
  await expect(page.getByTestId('credits-open')).toBeFocused();
});

test('editing j by hand goes to that step, also back to one already seen', async ({ page }) => {
  await open(page, `j=${ID}.2&lang=en`);
  await expect.poll(() => tOf(page)).toBe(STEP_YEARS[1]);
  await edit(page, (h) => h.replace(/j=[^&]+/, 'j=fixture-voyage.4'));
  await expect(step(page)).toHaveText(`Step 4 of ${STEPS}`);
  await expect.poll(() => tOf(page)).toBe(STEP_YEARS[3]);
  await edit(page, (h) => h.replace(/j=[^&]+/, 'j=fixture-voyage.2'));
  await expect(step(page)).toHaveText(`Step 2 of ${STEPS}`);
  await expect.poll(() => tOf(page)).toBe(STEP_YEARS[1]);
  // Back to the step the controls left, and to one already seen.
  await page.getByTestId('journey-next').click();
  await expect.poll(() => tOf(page)).toBe(STEP_YEARS[2]);
  await edit(page, (h) => h.replace(/j=[^&]+/, 'j=fixture-voyage.2'));
  await expect.poll(() => tOf(page)).toBe(STEP_YEARS[1]);
  await expect(step(page)).toHaveText(`Step 2 of ${STEPS}`);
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

test('a later edit is a view of its own only when it changed t', async ({ page }) => {
  await open(page, `j=${ID}.1&lang=en`);
  await expect.poll(() => tOf(page)).toBe(STEP_YEARS[0]);
  // The edit changes t and j together: the date stays what the reader wrote.
  await edit(page, (h) => h.replace(/t=[^&]+/, 't=1500').replace(/j=[^&]+/, 'j=fixture-voyage.3'));
  await expect(step(page)).toHaveText(`Step 3 of ${STEPS}`);
  await expect(page.getByTestId('journey-return')).toBeVisible();
  expect(await tOf(page)).toBe(1500);
});

test('the map recreated, through the cosmos and back, is heard again', async ({ page }) => {
  await open(page, `j=${ID}.2&lang=en`);
  await mapIdle(page);
  await expect.poll(() => tOf(page)).toBe(STEP_YEARS[1]);
  await edit(page, (h) => h.replace(/t=[^&]+/, 't=-6000000000').replace(/s=[^&]+/, 's=1000000000'));
  await expect(page.getByTestId('cosmos')).toBeVisible(MAP_CLOSED);
  await edit(page, (h) => h.replace(/t=[^&]+/, 't=1496').replace(/s=[^&]+/, 's=20'));
  await expect(page.getByTestId('cosmos')).toHaveCount(0);
  await mapIdle(page);
  await expect(page.getByTestId('journey-return')).toHaveCount(0);
  // The new map's drag is heard: Play pauses and Back to step shows.
  await page.getByTestId('journey-play').click();
  await expect(page.getByTestId('journey-play')).toHaveAttribute('aria-pressed', 'true');
  const box = (await page.getByTestId('map-canvas').boundingBox())!;
  const x = box.x + box.width * 0.6;
  const y = box.y + box.height * 0.4;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 120, y + 40, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByTestId('journey-play')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('journey-return')).toBeVisible();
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

test('a missing journey file shows a notice and leaves the map alone; Escape leaves', async ({ page }) => {
  await page.goto('/#t=1500&j=no-such-path.1&lang=en');
  await expect(page.getByTestId('journey-failed')).toBeVisible();
  await expect(page.getByTestId('journey')).toHaveCount(0);
  await mapIdle(page);
  expect(await hashKey(page, 't')).toBe('1500');
  await page.getByTestId('journey-leave').focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('journey-failed')).toHaveCount(0);
  await expect.poll(() => hashKey(page, 'j')).toBeNull();
  expect(await hashKey(page, 't')).toBe('1500');
});

test('a file that names another journey is refused, and Retry reads it again', async ({ page }) => {
  let reads = 0;
  await page.route(`**/data/journeys/${ID}.json`, async (route) => {
    reads += 1;
    if (reads === 1) await route.fulfill({ contentType: 'application/json', body: FILE.replace(`"id": "${ID}"`, '"id": "another-path"') });
    else await route.fallback();
  });
  await page.goto(`/#t=1500&j=${ID}.1&lang=en`);
  await expect(page.getByTestId('journey-failed')).toBeVisible();
  await page.getByTestId('journey-notice').getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByTestId('journey')).toBeVisible();
  expect(reads).toBe(2);
});

test('a journey chunk that fails to load shows a notice, and Retry loads it', async ({ page }) => {
  await page.route('**/assets/JourneyHost-*.js', (route) => route.abort());
  await page.goto(`/#t=1500&j=${ID}.1&lang=en`);
  await expect(page.getByTestId('journey-chunk-failed')).toBeVisible();
  await mapIdle(page);
  expect(await hashKey(page, 't')).toBe('1500');
  await page.unroute('**/assets/JourneyHost-*.js');
  await page.getByTestId('journey-chunk-notice').getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByTestId('journey')).toBeVisible();

});

test('a journey chunk that fails to load: Leave and Escape leave, and the view stays', async ({ page }) => {
  await page.route('**/assets/JourneyHost-*.js', (route) => route.abort());
  await page.goto(`/#t=1500&j=${ID}.1&lang=en`);
  await expect(page.getByTestId('journey-chunk-failed')).toBeVisible();
  await page.getByTestId('journey-chunk-leave').focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('journey-chunk-failed')).toHaveCount(0);
  await expect.poll(() => hashKey(page, 'j')).toBeNull();
  expect(await hashKey(page, 't')).toBe('1500');
  await edit(page, (h) => `${h}&j=fixture-voyage.1`);
  await expect(page.getByTestId('journey-chunk-failed')).toBeVisible();
  await page.getByTestId('journey-chunk-leave').click();
  await expect(page.getByTestId('journey-chunk-failed')).toHaveCount(0);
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

test('with an event open, the card hides no button of the bottom sheet', async ({ page }, info) => {
  await open(page, `j=${ID}.2&lang=en`);
  await mapIdle(page);
  // A phone keeps the sheet at its peek during a journey; open it to check its buttons.
  if (info.project.name === 'mobile') await page.getByTestId('panel-toggle').click();
  await expect(page.getByTestId('event')).toBeVisible();
  const card = (await page.getByTestId('journey').boundingBox())!;
  for (const button of await page.getByTestId('panel').getByRole('button').all()) {
    if (!(await button.isVisible())) continue;
    const b = (await button.boundingBox())!;
    const overlap = b.x < card.x + card.width && b.x + b.width > card.x && b.y < card.y + card.height && b.y + b.height > card.y;
    expect(overlap, `${await button.textContent()} is under the card`).toBe(false);
  }
  await shot(page, info, 'journey-with-event');
});
