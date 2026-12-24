import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import changeYears from '../src/timeline/fixtures/polities.changes.json' with { type: 'json' };
import { densityBars, densityPaths, parseDensity } from '../src/timeline/density';
import { MAP_CLOSED } from './map-helpers';

type Lang = 'en' | 'it';
const catalogues: Record<Lang, Record<string, string>> = { en, it };

/** Real change years (a subset of the spike's Cliopatria build; see app/src/timeline/fixtures/README.md). */
const CHANGE_YEARS: number[] = changeYears;
const CHANGES_URL = '**/data/polities.changes.json';

async function serveChanges(page: Page) {
  await page.route(CHANGES_URL, (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(CHANGE_YEARS) }));
}

function slider(page: Page): Locator {
  return page.getByTestId('timeline-axis');
}

async function valueNow(page: Page): Promise<number> {
  return Number(await slider(page).getAttribute('aria-valuenow'));
}

/** The view as written to the URL hash. */
function hashView(page: Page): URLSearchParams {
  return new URLSearchParams(new URL(page.url()).hash.slice(1));
}

async function expectNoSeriousA11yViolations(page: Page) {
  // axe-core ships `target-size` (WCAG 2.2 SC 2.5.8) disabled; the era bands must pass it.
  const { violations } = await new AxeBuilder({ page })
    .include('[data-testid="timeline-area"]')
    .options({ rules: { 'target-size': { enabled: true } } })
    .analyze();
  const serious = violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
  expect(serious).toEqual([]);
}

function shot(page: Page, info: TestInfo, name: string) {
  return page.screenshot({ path: `test-results/shots/timeline-${name}-${info.project.name}.png` });
}

/** Collects uncaught page errors, to prove that a failure path does not crash the app. */
function pageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

for (const lang of ['en', 'it'] as const) {
  test(`at 1500 has a 200-year window, change ticks and an accessible slider (${lang})`, async ({ page }, info) => {
    const c = catalogues[lang];
    await serveChanges(page);
    await page.goto(`/#t=1500&lang=${lang}`);

    await expect(page.getByTestId('timeline-date')).toHaveText('1500');
    await expect(page.getByTestId('timeline-resolution')).toHaveText(c['timeline.res.decades']);
    const axis = page.getByRole('slider', { name: c['timeline.slider'] });
    await expect(axis).toHaveAttribute('aria-valuetext', '1500');
    await expect(axis).toHaveAttribute('aria-valuenow', '1500');
    await expect(page.getByRole('group', { name: c['timeline.eras'] }).getByRole('button')).toHaveCount(6);
    await expect(page.getByRole('button', { name: c['era.history'], exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: c['timeline.play'] })).toBeVisible();

    // Red ticks: one per real change year in the window 1400-1600.
    const expected = CHANGE_YEARS.filter((y) => y >= 1400 && y <= 1600).length;
    expect(expected).toBe(37);
    await expect(page.getByTestId('timeline-changes').locator('line')).toHaveCount(expected);
    await expect(page.getByTestId('timeline-density')).toBeAttached();
    await expect(page.getByRole('region', { name: c['timeline.label'] })).toBeInViewport();

    // Opening does not touch the URL: only the reader's changes are written back.
    await expect(page).toHaveURL(new RegExp(`#t=1500&lang=${lang}$`));
    await expectNoSeriousA11yViolations(page);
    await shot(page, info, lang);
  });
}

for (const lang of ['en', 'it'] as const) {
  test(`a link without t opens on the last date of the borders, with their archive (${lang})`, async ({ page }, info) => {
    const archive = page.waitForResponse((r) => r.url().includes('/data/polities/era_1800_2025.pmtiles') && r.ok());
    await page.goto(`/#lang=${lang}`);

    await expect(page.getByTestId('timeline-date')).toHaveText('2024');
    await expect(page.getByTestId('timeline-resolution')).toHaveText(catalogues[lang]['timeline.res.decades']);
    // 31 December 2024 of a leap year, as a decimal year.
    expect(await valueNow(page)).toBeCloseTo(2024 + 365 / 366, 6);
    await archive;
    await expect(page.getByTestId('map-canvas')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`#lang=${lang}$`));
    await shot(page, info, `opening-${lang}`);
  });
}

test('keyboard: arrows step, + and - zoom, space plays (AC-16), and only t and s change (INV-1)', async ({ page }) => {
  await serveChanges(page);
  await page.goto('/#lang=en&c=9.19,45.46&z=3.5&p=globe&t=1500');
  const axis = slider(page);
  await axis.focus();

  await page.keyboard.press('ArrowRight');
  await expect(axis).toHaveAttribute('aria-valuetext', '1504');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(axis).toHaveAttribute('aria-valuetext', '1496');
  await page.keyboard.press('PageUp');
  await expect(axis).toHaveAttribute('aria-valuetext', '1536');
  await page.keyboard.press('PageDown');
  await expect(axis).toHaveAttribute('aria-valuetext', '1496');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowDown');
  await expect(axis).toHaveAttribute('aria-valuetext', '1500');
  await page.keyboard.press('PageUp');
  await expect(axis).toHaveAttribute('aria-valuetext', '1540');
  await page.keyboard.press('ArrowLeft');
  await expect(axis).toHaveAttribute('aria-valuetext', '1536');

  // Zoom out to centuries and back in to years; the date stays.
  for (let i = 0; i < 2; i++) await page.keyboard.press('-');
  await expect(page.getByTestId('timeline-resolution')).toHaveText(en['timeline.res.decades']);
  await page.keyboard.press('-');
  await expect(page.getByTestId('timeline-resolution')).toHaveText(en['timeline.res.centuries']);
  for (let i = 0; i < 9; i++) await page.keyboard.press('+');
  await expect(page.getByTestId('timeline-resolution')).toHaveText(en['timeline.res.years']);
  expect(await valueNow(page)).toBeCloseTo(1536, 6);

  // The hash carries t and s; every other key keeps its text and place.
  // The URL writer is throttled to 150 ms (#15), so t can already read 1536 while s is still queued.
  await expect.poll(() => hashView(page).get('t')).toBe('1536');
  await expect.poll(() => Number(hashView(page).get('s'))).toBeCloseTo(200 * 1.5 ** 3 / 1.5 ** 9, 3);
  expect(new URL(page.url()).hash).toMatch(/^#lang=en&c=9\.19,45\.46&z=3\.5&p=globe&t=1536&s=[\d.]+$/);

  // Space plays: the needle moves forward; space again pauses.
  await page.keyboard.press(' ');
  await expect(page.getByRole('button', { name: en['timeline.pause'] })).toBeVisible();
  await expect.poll(() => valueNow(page)).toBeGreaterThan(1536.2);
  await page.keyboard.press(' ');
  await expect(page.getByRole('button', { name: en['timeline.play'] })).toBeVisible();
  const paused = await valueNow(page);
  await page.waitForTimeout(300);
  expect(await valueNow(page)).toBe(paused);

  // Home and End go to the ends of the axis. At the Big Bang the window widens to its narrowest
  // allowed there (1 billion years), so the readout and ticks stay meaningful (review I1).
  await page.keyboard.press('Home');
  await expect(axis).toHaveAttribute('aria-valuenow', (await axis.getAttribute('aria-valuemin'))!, MAP_CLOSED);
  await expect(axis).toHaveAttribute('aria-valuetext', /billion years ago$/);
  await expect(page.getByTestId('timeline-resolution')).toHaveText(en['timeline.res.eons']);
  await page.keyboard.press('End');
  await expect(axis).toHaveAttribute('aria-valuenow', (await axis.getAttribute('aria-valuemax'))!);
  expect(new URL(page.url()).hash).toMatch(/^#lang=en&c=9\.19,45\.46&z=3\.5&p=globe&/);
});

test('in deep time a narrow window widens, and dragging changes the readout (review I1)', async ({ page }) => {
  await page.goto('/#lang=en&t=-65998000&s=200');
  const axis = slider(page);
  await expect(page.getByTestId('timeline-date')).toHaveText('66 million years ago');
  await expect(page.getByTestId('timeline-resolution')).toHaveText(en['timeline.res.millennia']);
  const labels = await page.locator('.tl-tick-label').allTextContents();
  expect(labels.length).toBeGreaterThan(1);
  expect(new Set(labels).size).toBe(labels.length);
  await axis.focus();
  await page.keyboard.press('+');
  await page.keyboard.press('PageUp');
  await expect(axis).not.toHaveAttribute('aria-valuetext', '66 million years ago');
});

test('play moves 1/12 of the window per second', async ({ page }) => {
  await page.clock.install();
  await page.goto('/#lang=en&t=1500&s=120');
  // The map's first load (software WebGL in this project) would compete for the main thread.
  await page.waitForFunction(() => (window as unknown as { __map?: { loaded(): boolean } }).__map?.loaded() === true, null, { timeout: 60_000 });
  // The page's clock moves only in `runFor`: on a loaded machine a frame, or the render after it, can take over a second,
  // and a rate read from the real clock then measures the machine (#346).
  // A minute ahead: `pauseAt` throws when the page has already passed that time.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 60_000);
  await page.getByRole('button', { name: en['timeline.play'] }).click();
  await page.clock.runFor(3_000);
  // 10 years per second for a 120-year window. The last frame can come up to 16 ms before the 3 s are over.
  await expect.poll(() => valueNow(page), { timeout: 15_000 }).toBeGreaterThan(1529.5);
  expect(await valueNow(page)).toBeLessThan(1530.5);
  await page.getByRole('button', { name: en['timeline.pause'] }).click();
});

test('on a link without t, Play starts one window before the opening and stops where the borders end (#330)', async ({ page }) => {
  await page.goto('/#lang=en');
  await page.waitForFunction(() => (window as unknown as { __map?: { loaded(): boolean } }).__map?.loaded() === true, null, { timeout: 60_000 });
  await expect(page.getByTestId('timeline-date')).toHaveText('2024');
  // Every date the axis takes from here on, so none past the end can slip between two polls.
  await slider(page).evaluate((el) => {
    const seen: number[] = [];
    (window as unknown as { __dates: number[] }).__dates = seen;
    new MutationObserver(() => seen.push(Number(el.getAttribute('aria-valuenow')))).observe(el, { attributeFilter: ['aria-valuenow'] });
  });
  await page.getByRole('button', { name: en['timeline.play'] }).click();
  await expect.poll(() => valueNow(page)).toBeLessThan(2000);
  // A run over a whole window takes 12 s, and then the button offers Play again.
  await expect(page.getByRole('button', { name: en['timeline.play'] })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByTestId('timeline-date')).toHaveText('2024');
  const end = 2024 + 365 / 366;
  const dates = await page.evaluate(() => (window as unknown as { __dates: number[] }).__dates);
  // It starts one window before the end. The first frame may land before that date is painted.
  expect(Math.min(...dates)).toBeGreaterThanOrEqual(end - 200 - 1e-6);
  expect(Math.min(...dates)).toBeLessThan(end - 190);
  expect(Math.max(...dates)).toBeCloseTo(end, 6);
});

test('dragging the axis moves the date; the wheel changes only the window', async ({ page }, info) => {
  test.skip(info.project.name === 'mobile', 'touch is covered by the mobile test');
  await serveChanges(page);
  await page.goto('/#t=1500&lang=en&z=4');
  const box = (await slider(page).boundingBox())!;
  const y = box.y + box.height / 2;

  // Drag 1/4 of the width to the left: the date moves 1/4 of the window forward.
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 4, y, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => valueNow(page)).toBeCloseTo(1550, 0);
  await expect(page.getByTestId('timeline-resolution')).toHaveText(en['timeline.res.decades']);

  // Wheel up zooms in around the fixed needle: the date stays.
  const before = await valueNow(page);
  await page.mouse.move(box.x + box.width * 0.8, y);
  for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -200);
  await expect(page.getByTestId('timeline-resolution')).toHaveText(en['timeline.res.years']);
  expect(await valueNow(page)).toBe(before);
  await expect.poll(() => Number(hashView(page).get('s'))).toBeLessThan(50);
  expect(hashView(page).get('z')).toBe('4');
});

// Events sent in one task reach the timeline before any render, as on a slow device (#350).
test('movements that arrive before a render all count, and the limits hold', async ({ page }, info) => {
  test.skip(info.project.name === 'mobile', 'the same handler serves touch');
  await page.goto('/#t=1500&s=200&lang=en&z=4');
  await expect(page.getByTestId('timeline-area')).toBeInViewport();
  /** Turns the wheel `zoomIn` times up, then `zoomOut` times down, in one task. */
  const wheel = (zoomIn: number, zoomOut = 0) =>
    slider(page).evaluate((el, [up, down]) => {
      const { left, top, width, height } = el.getBoundingClientRect();
      const at = { clientX: left + width / 2, clientY: top + height / 2, bubbles: true, cancelable: true, view: window };
      for (let i = 0; i < up + down; i++) el.dispatchEvent(new WheelEvent('wheel', { ...at, deltaY: i < up ? -200 : 200 }));
    }, [zoomIn, zoomOut]);
  /** Drags left by `share` of the axis in 8 moves, in one task. */
  const drag = (share: number) =>
    slider(page).evaluate((el, part) => {
      const { left, top, width, height } = el.getBoundingClientRect();
      const send = (target: EventTarget, type: string, x: number) =>
        target.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: top + height / 2, bubbles: true, cancelable: true, view: window }));
      const from = left + width / 2;
      send(el, 'mousedown', from);
      for (let i = 1; i <= 8; i++) send(window, 'mousemove', from - (width * part * i) / 8);
      send(window, 'mouseup', from - width * part);
    }, share);
  const span = () => Number(hashView(page).get('s'));

  await drag(0.25);
  await expect.poll(() => valueNow(page)).toBeCloseTo(1550, 3);
  // One turn of 200 px zooms by 2^0.4, d3-zoom's rule.
  await wheel(8);
  await expect.poll(span).toBeCloseTo(200 / 2 ** 3.2, 2);
  expect(await valueNow(page)).toBeCloseTo(1550, 3);

  // Far past the narrowest window, two days, and back in the same task: the turns back widen it from the limit.
  await page.waitForTimeout(300); // d3-zoom ends a wheel gesture 150 ms after its last turn
  await wheel(60, 5);
  await expect.poll(span).toBeCloseTo((2 / 365.2425) * 4, 4);
});

test('on a phone, touch drag moves the date and pinch changes the window', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'touch input');
  await serveChanges(page);
  await page.goto('/#t=1500&lang=it');
  await expect(page.getByTestId('timeline-area')).toBeInViewport();
  const box = (await slider(page).boundingBox())!;
  const y = box.y + box.height / 2;
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: { x: number; y: number }[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, id) => ({ ...p, id })) });

  // Drag a quarter of the width to the right: the date moves a quarter of the window back.
  const cx = box.x + box.width / 2;
  await touch('touchStart', [{ x: cx, y }]);
  for (let i = 1; i <= 8; i++) await touch('touchMove', [{ x: cx + (box.width / 4) * (i / 8), y }]);
  await touch('touchEnd', []);
  await expect.poll(() => valueNow(page)).toBeCloseTo(1450, 0);

  // Pinch in: fingers move apart, the window narrows, the date stays.
  const before = await valueNow(page);
  await touch('touchStart', [{ x: cx - 30, y }, { x: cx + 30, y }]);
  for (let i = 1; i <= 8; i++) await touch('touchMove', [{ x: cx - 30 - i * 15, y }, { x: cx + 30 + i * 15, y }]);
  await touch('touchEnd', []);
  await expect(page.getByTestId('timeline-resolution')).toHaveText(it['timeline.res.years']);
  expect(await valueNow(page)).toBe(before);
  await shot(page, info, 'it-pinched');
});

test.describe('typed dates in both languages', () => {
  const cases: [Lang, string, string][] = [
    ['en', '1500', '1500'],
    ['en', '44 BCE', '44 BCE'],
    ['en', '44 a.C.', '44 BCE'],
    ['en', '66 Ma', '66 million years ago'],
    ['en', '4.5 Ga', '4.5 billion years ago'],
    ['it', '1500', '1500'],
    ['it', '44 a.C.', '44 a.C.'],
    ['it', '44 BCE', '44 a.C.'],
    ['it', '66 Ma', '66 milioni di anni fa'],
    ['it', '4,5 Ga', '4,5 miliardi di anni fa'],
  ];
  for (const [lang, typed, shown] of cases) {
    test(`${lang}: "${typed}" goes to ${shown}`, async ({ page }) => {
      await page.goto(`/#lang=${lang}&t=1200&s=200`);
      await page.getByTestId('timeline-date').click();
      const input = page.getByRole('textbox', { name: catalogues[lang]['timeline.dateInput'] });
      await input.fill(typed);
      await input.press('Enter');
      await expect(page.getByTestId('timeline-date')).toHaveText(shown);
      await expect(slider(page)).toHaveAttribute('aria-valuetext', shown);
      await expect(page.getByTestId('timeline-date')).toBeFocused();
    });
  }

  test('text that is not a date keeps the field open and says so; Escape cancels', async ({ page }, info) => {
    await page.goto('/#t=1500&lang=it');
    await page.getByTestId('timeline-date').click();
    const input = page.getByTestId('timeline-date-input');
    await expect(input).toHaveValue('1500');
    await input.fill('domani');
    await input.press('Enter');
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('timeline-date-error')).toHaveText(it['timeline.dateInvalid']);
    await expectNoSeriousA11yViolations(page);
    await shot(page, info, 'it-invalid-date');
    await input.press('Escape');
    await expect(page.getByTestId('timeline-date')).toHaveText('1500');
  });
});

test('the date button is named by the date and described by the typing hint (review M6)', async ({ page }) => {
  await page.goto('/#t=1500&lang=it');
  const date = page.getByRole('button', { name: '1500', exact: true });
  await expect(date).toHaveAccessibleDescription(it['timeline.dateHint']);
});

test('Enter on unchanged text keeps the exact date (review M1)', async ({ page }) => {
  await page.goto('/#lang=en&t=1500.3&s=200');
  await expect(slider(page)).toHaveAttribute('aria-valuenow', '1500.3');
  await page.getByTestId('timeline-date').click();
  await page.getByTestId('timeline-date-input').press('Enter');
  await expect(page.getByTestId('timeline-date')).toBeFocused();
  await expect(slider(page)).toHaveAttribute('aria-valuenow', '1500.3');
});

test('typing a date in another era opens that era\'s default window; in the same era the width stays (#249)', async ({ page }) => {
  // From 270 Ma, with the deep-time window, typing 1500 reads "1500", not "2nd millennium".
  await page.goto('/#lang=en&t=-269998000&s=100000000');
  await page.getByTestId('timeline-date').click();
  const input = page.getByTestId('timeline-date-input');
  await input.fill('1500');
  await input.press('Enter');
  await expect(page.getByTestId('timeline-date')).toHaveText('1500');
  await expect(slider(page)).toHaveAttribute('aria-valuetext', '1500');
  await expect.poll(() => Number(hashView(page).get('s'))).toBeLessThan(1000);
  // Inside History the width the reader chose stays.
  await page.getByTestId('timeline-date').click();
  await page.getByTestId('timeline-date-input').fill('1400');
  await page.getByTestId('timeline-date-input').press('Enter');
  await expect(page.getByTestId('timeline-date')).toHaveText('1400');
  const kept = Number(hashView(page).get('s'));
  await page.getByTestId('timeline-date').click();
  await page.getByTestId('timeline-date-input').fill('1450');
  await page.getByTestId('timeline-date-input').press('Enter');
  await expect(page.getByTestId('timeline-date')).toHaveText('1450');
  await expect.poll(() => Number(hashView(page).get('s'))).toBe(kept);
});

test('the overview jumps to an era by click and by keyboard', async ({ page }) => {
  await page.goto('/#t=1500&lang=en');
  const cenozoic = page.getByRole('button', { name: en['era.cenozoic'] });
  await cenozoic.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('timeline-date')).toHaveText(/million years ago$/);
  // A window of about 1.8 million years: each pixel is about a millennium.
  await expect(page.getByTestId('timeline-resolution')).toHaveText(en['timeline.res.millennia']);

  await page.getByTestId('era-history').click({ position: { x: 5, y: 9 } });
  const t = await valueNow(page);
  expect(t).toBeGreaterThan(-3400);
  expect(t).toBeLessThan(1000);
});

test('a shared link restores the date and window', async ({ page }) => {
  await page.goto('/#t=-43&s=10&lang=en');
  // A 10-year window writes the date to the month.
  await expect(page.getByTestId('timeline-date')).toHaveText('January 44 BCE');
  await expect(page.getByTestId('timeline-resolution')).toHaveText(en['timeline.res.years']);
  // Restoring a hand-edited hash without a reload is the view-state task (#15).
  await page.goto('/#t=abc&s=1e9&lang=it');
  await page.reload();
  await expect(page.getByTestId('timeline-date')).toHaveText('2024');
  await expect(page.getByTestId('timeline-resolution')).toHaveText(it['timeline.res.decades']);
});

test.describe('missing or broken changes.json', () => {
  const failures: [string, Parameters<Page['route']>[1]][] = [
    ['network error', (route) => route.abort()],
    ['404', (route) => route.fulfill({ status: 404, body: 'not found' })],
    ['HTML fallback', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>x</title>' })],
    ['wrong shape', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"years":[1500]}' })],
  ];
  for (const [name, handler] of failures) {
    test(`${name}: no ticks, no crash, the timeline still works`, async ({ page }) => {
      const errors = pageErrors(page);
      await page.route(CHANGES_URL, handler);
      const warned = page.waitForEvent('console', (m) => m.type() === 'warning' && m.text().includes('border-change years unavailable'));
      await page.goto('/#t=1500&lang=en');
      await warned;
      await expect(page.getByTestId('timeline-changes').locator('line')).toHaveCount(0);
      await slider(page).focus();
      await page.keyboard.press('ArrowRight');
      await expect(slider(page)).toHaveAttribute('aria-valuetext', '1504');
      expect(errors).toEqual([]);
    });
  }
});

test('the real fixture build serves changes.json and the axis draws its red ticks for 1400-1600', async ({ page }, info) => {
  // No route: the file comes from `npm run data:fixtures` through the production build.
  const response = page.waitForResponse((r) => r.url().endsWith('/data/polities.changes.json'));
  await page.goto('/#t=1500&s=200&lang=en');
  expect((await response).status()).toBe(200);
  const years = (await (await response).json()) as number[];
  const inWindow = years.filter((y) => y >= 1400 && y <= 1600);
  expect(inWindow.length).toBeGreaterThan(10);
  const ticks = page.getByTestId('timeline-changes').locator('line');
  // One tick per pixel at most, so the count is at most the years in the window.
  await expect.poll(() => ticks.count()).toBeGreaterThan(10);
  expect(await ticks.count()).toBeLessThanOrEqual(inWindow.length);
  await expect(ticks.first()).toHaveCSS('stroke', 'rgb(180, 71, 47)');
  await page.getByTestId('timeline-area').screenshot({ path: `test-results/shots/timeline-changes-1400-1600-real-build-${info.project.name}.png` });
});

for (const lang of ['en', 'it'] as const) {
  test(`every era band has an accessible name, including the narrow Paleozoic and Mesozoic band (${lang})`, async ({ page }) => {
    const c = catalogues[lang];
    await page.goto(`/#t=1500&lang=${lang}`);
    const overview = page.getByRole('group', { name: c['timeline.eras'] });
    for (const era of ['cosmos', 'precambrian', 'paleoMesozoic', 'cenozoic', 'prehistory', 'history']) {
      await expect(overview.getByRole('button', { name: c[`era.${era}`], exact: true })).toBeVisible();
    }
    // The visible name stays when the band is wide enough for it, and is never a different text.
    const band = page.getByTestId('era-paleoMesozoic');
    const text = (await band.innerText()).trim();
    expect(['', c['era.paleoMesozoic'].toUpperCase()]).toContain(text.toUpperCase());
    const width = (await band.boundingBox())!.width;
    if (width >= c['era.paleoMesozoic'].length * 6 + 10) expect(text).not.toBe('');
  });
}

test('no era name sits under the window bracket or the needle (lead decision on #37)', async ({ page }, info) => {
  for (const hash of ['#lang=it', '#t=1500&s=200&lang=it', '#t=-3000&s=4000&lang=it']) {
    await page.goto(`/${hash}`);
    await expect(page.getByTestId('timeline-overview')).toBeVisible();
    const crossings = await page.getByTestId('timeline-overview').evaluate((overview) => {
      const lines: number[] = [];
      for (const sel of ['.tl-bracket', '.tl-overview-needle']) {
        const r = overview.querySelector(sel)!.getBoundingClientRect();
        lines.push(r.left, r.right);
      }
      const hits: string[] = [];
      for (const band of overview.querySelectorAll<HTMLElement>('.tl-era')) {
        const text = band.firstChild;
        if (!text || text.nodeType !== Node.TEXT_NODE) continue;
        const range = document.createRange();
        range.selectNodeContents(text);
        const r = range.getBoundingClientRect();
        // The bracket's border and the needle are about 2 px wide: a line inside the text box crosses it.
        if (lines.some((x) => x > r.left + 1 && x < r.right - 1)) hits.push(band.textContent ?? '');
      }
      return hits;
    });
    expect(crossings, hash).toEqual([]);
  }
  await page.goto('/#t=1500&lang=it');
  await page.getByTestId('timeline-overview').screenshot({ path: `test-results/shots/timeline-overview-it-${info.project.name}.png` });
});

/** The strip's geometry in `Timeline.tsx`: bars stand on y = 34 and are at most 20 px tall. */
const DENSITY_BASE = 34;
const DENSITY_H = 20;
const DENSITY_URL = '**/data/events/density.json';

/** The `d` of each band's path in the strip, low to high relevance; '' for a band not drawn. */
async function stripPaths(page: Page): Promise<string[]> {
  return page.getByTestId('timeline-density').evaluate((g) =>
    [0, 1, 2].map((band) => g.querySelector(`path[data-band="${band}"]`)?.getAttribute('d') ?? ''),
  );
}

/** The paths the strip should draw for the window around `t`, computed from the served histogram. */
async function expectedPaths(page: Page, body: unknown, t: number, span: number): Promise<string[]> {
  const buckets = parseDensity(body);
  expect(buckets).not.toBeNull();
  const width = Number(await page.locator('[data-testid="timeline-axis"] svg').getAttribute('width'));
  expect(width).toBeGreaterThan(0);
  return densityPaths(densityBars(buckets!, t - span / 2, t + span / 2, width, DENSITY_H), DENSITY_BASE);
}

test.describe('density strip (#60)', () => {
  test('draws the histogram with no event chunk loaded, and zooming rescales it with no new request', async ({ page, context }, info) => {
    // The map gets no chunk index, so it can load no chunk: whatever the strip draws comes from density.json.
    await context.route('**/data/events/index.json', (route) => route.fulfill({ status: 404, body: 'not found' }));
    const requests: string[] = [];
    context.on('request', (r) => {
      const m = /\/data\/(events\/[^?#]+)/.exec(r.url());
      if (m) requests.push(m[1]);
    });
    const errors = pageErrors(page);
    const response = page.waitForResponse((r) => r.url().endsWith('/data/events/density.json'));
    await page.goto('/#t=1500&s=200&lang=en');
    const body: unknown = await (await response).json();

    // Bars in the 1400-1600 window, exactly as the bucket-to-pixel mapping draws them.
    const at200 = await expectedPaths(page, body, 1500, 200);
    expect(at200.join('')).not.toBe('');
    await expect.poll(() => stripPaths(page)).toEqual(at200);
    // Darker for more relevant bands.
    const fills = await page.getByTestId('timeline-density').evaluate((g) =>
      [0, 1, 2].map((band) => {
        const probe = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        probe.setAttribute('class', `tl-density-${band}`);
        g.appendChild(probe);
        const alpha = Number(/rgba\([^)]*,\s*([\d.]+)\)/.exec(getComputedStyle(probe).fill)?.[1]);
        probe.remove();
        return alpha;
      }),
    );
    expect(fills[0]).toBeLessThan(fills[1]);
    expect(fills[1]).toBeLessThan(fills[2]);

    // Decoration for sighted readers: hidden from assistive technology, with one short description.
    await expect(page.locator('[data-testid="timeline-axis"] svg')).toHaveAttribute('aria-hidden', 'true');
    await expect(slider(page)).toHaveAccessibleDescription(`${en['timeline.keys']} ${en['timeline.density']}`);
    await expectNoSeriousA11yViolations(page);
    await page.getByTestId('timeline-area').screenshot({ path: `test-results/shots/timeline-density-1500-${info.project.name}.png` });

    // Zoom in and out by keyboard: the strip follows the window, from the same file.
    await slider(page).focus();
    await page.keyboard.press('+');
    await expect.poll(() => stripPaths(page)).toEqual(await expectedPaths(page, body, 1500, 200 / 1.5));
    await page.keyboard.press('-');
    await page.keyboard.press('-');
    await page.keyboard.press('-');
    await expect.poll(() => stripPaths(page)).toEqual(await expectedPaths(page, body, 1500, 200 * 1.5 ** 2));
    await page.getByTestId('timeline-area').screenshot({ path: `test-results/shots/timeline-density-zoomed-out-${info.project.name}.png` });
    // At the Big Bang the window holds no bucket: no bars, so no description.
    await page.keyboard.press('Home');
    await expect(page.getByTestId('timeline-density').locator('path')).toHaveCount(0, MAP_CLOSED);
    await expect(slider(page)).toHaveAccessibleDescription(en['timeline.keys']);
    // Let any late request show up before reading the log.
    await page.waitForTimeout(500);

    console.log(`[density ${info.project.name}] events/ requests: ${requests.join(', ')}`);
    expect(requests.filter((p) => p === 'events/density.json')).toHaveLength(1);
    expect(requests.filter((p) => p !== 'events/density.json' && p !== 'events/index.json')).toEqual([]);
    expect(errors).toEqual([]);
  });

  const failures: [string, Parameters<Page['route']>[1]][] = [
    ['network error', (route) => route.abort()],
    ['404', (route) => route.fulfill({ status: 404, body: 'not found' })],
    ['HTML fallback', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>x</title>' })],
    ['wrong shape', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"schemaVersion":1,"kind":"DensityHistogram","records":[{"start":1500,"years":5,"counts":[1,2]}]}' })],
  ];
  for (const [name, handler] of failures) {
    test(`${name}: an empty strip, a warning, no crash, and the timeline still works`, async ({ page }) => {
      const errors = pageErrors(page);
      await page.route(DENSITY_URL, handler);
      const warned = page.waitForEvent('console', (m) => m.type() === 'warning' && m.text().includes('event density histogram unavailable'));
      await page.goto('/#t=1500&lang=en');
      await warned;
      await expect(page.getByTestId('timeline-density').locator('path')).toHaveCount(0);
      // No description for a strip that shows nothing.
      await expect(slider(page)).toHaveAccessibleDescription(en['timeline.keys']);
      await slider(page).focus();
      await page.keyboard.press('ArrowRight');
      await expect(slider(page)).toHaveAttribute('aria-valuetext', '1504');
      await expect(page.getByTestId('timeline-density').locator('path')).toHaveCount(0);
      expect(errors).toEqual([]);
    });
  }
});

/**
 * #232: the detail-axis labels never overlap, in deep time and in history, in both languages. On a phone the deep-time
 * labels use short units ("610 Ma", "610 Ma fa"; "2 Ga"), which is what makes them fit. The history view keeps its
 * own labels. Screenshots go to test-results/shots.
 */
for (const lang of ['en', 'it'] as const) {
  for (const [name, t, span, deep] of [
    ['100Ma', 2000 - 100e6, 20e6, true],
    ['600Ma', 2000 - 600e6, 20e6, true],
    ['2Ga', 2000 - 2e9, 200e6, true],
    ['12ka', 2000 - 12e3, 2e3, true],
    ['Ma-to-Ga', 2000 - 1e9, 400e6, true],
    ['1500', 1500, 200, false],
  ] as const) {
    test(`the axis labels at ${name} do not overlap (${lang})`, async ({ page }, info) => {
      await page.goto('about:blank');
      await page.goto(`/#t=${t}&s=${span}&lang=${lang}`);
      const labels = page.locator('.tl-tick-label');
      await expect(labels.first()).toBeVisible();
      const texts = await labels.allTextContents();
      const boxes = await labels.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ l: r.left, r: r.right, t: r.top, b: r.bottom })));
      expect(texts.length).toBeGreaterThan(1);
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i];
          const b = boxes[j];
          const apart = a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t;
          expect(apart, `"${texts[i]}" and "${texts[j]}" overlap`).toBe(true);
        }
      }
      const phone = (page.viewportSize()?.width ?? 0) <= 760;
      if (deep && phone) for (const text of texts) expect(text).toMatch(lang === 'en' ? /^[\d.,]+ (Ma|Ga|ka)$/ : /^[\d.,]+ (Ma|Ga|ka) fa$/);
      if (deep && !phone) for (const text of texts) expect(text).toContain(lang === 'en' ? 'years ago' : 'anni fa');
      await shot(page, info, `axis-${name}-${lang}`);
    });
  }
}

/**
 * #232: the short units follow the same media query as the stylesheet (max-width 760 px), not the axis width, so a
 * viewport of 761 to 792 px does not get short labels while the layout is the desktop one.
 */
test('the axis labels switch units when the viewport crosses 760 px', async ({ page }) => {
  await page.goto('about:blank');
  await page.setViewportSize({ width: 700, height: 900 });
  await page.goto('/#t=-598000000&s=20000000&lang=en');
  const labels = page.locator('.tl-tick-label');
  await expect(labels.first()).toBeVisible();
  const shortForm = /^[\d.,]+ (Ma|Ga|ka)$/;
  const all = async () => (await labels.allTextContents()).every((text) => shortForm.test(text));
  await expect.poll(all).toBe(true);
  for (const width of [761, 792]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(async () => (await labels.allTextContents()).every((text) => text.includes('years ago'))).toBe(true);
  }
  await page.setViewportSize({ width: 760, height: 900 });
  await expect.poll(all).toBe(true);
});
