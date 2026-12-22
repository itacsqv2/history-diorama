import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { mapIdle } from './map-helpers';

/**
 * The context panel's expanded overlay (owner's request, `shell/panelState.ts`): on a desktop the panel opens at
 * `clamp(440px, 34vw, 560px)` beside a narrowed map and widens to `min(1000px, 66vw)` over it without resizing the map; on
 * a phone the sheet rises from 42vh to the top bar. Escape first narrows it, then keeps its old meaning.
 */
const catalogues = { en, it } as const;
const SUPPER = 'wd:Q128910'; // The Last Supper (AC-6)
const MEIO = 'wd:Q4549898'; // the Meiō earthquake of 1498
const JOURNEY = 'fixture-voyage';
const phone = (info: TestInfo) => info.project.name === 'mobile';

async function expectNoSeriousA11yViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  const serious = violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
  expect(serious).toEqual([]);
}

/** `DIORAMA_SHOTS_DIR` names a folder outside `test-results`, which every Playwright run wipes. */
async function save(page: Page, info: TestInfo, name: string): Promise<void> {
  const dir = process.env.DIORAMA_SHOTS_DIR;
  await page.screenshot({ path: dir ? (mkdirSync(dir, { recursive: true }), join(dir, `${name}-${info.project.name}.png`)) : `test-results/shots/panel-${name}-${info.project.name}.png` });
}

/** The expand button names what it will do: expand, or collapse once expanded (2.5.3: its visible word is in its name). */
const EXPAND_NAME = new RegExp(`^(${en['panel.expandName']}|${it['panel.expandName']})$`);
const COLLAPSE_NAME = new RegExp(`^(${en['panel.collapseName']}|${it['panel.collapseName']})$`);

const box = (page: Page, testId: string) =>
  page.getByTestId(testId).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  });

/** The MapLibre canvas's drawing-buffer size and its box: a resize changes both. */
const canvasSize = (page: Page) =>
  page.evaluate(() => {
    const c = (window.__map as unknown as { getCanvas(): HTMLCanvasElement }).getCanvas();
    const r = c.getBoundingClientRect();
    return { w: c.width, h: c.height, cssW: Math.round(r.width), cssH: Math.round(r.height) };
  });

/** Waits out the width transition (at most 200 ms) and one more frame. */
const settle = (page: Page) => page.waitForTimeout(400);

for (const lang of ['en', 'it'] as const) {
  const c = catalogues[lang];

  test(`desktop: the panel opens at its default width, expands over the map without resizing it, and collapses (${lang})`, async ({ page }, info) => {
    test.skip(phone(info), 'desktop layout');
    await page.goto(`/#t=1500&s=200&lang=${lang}&sel=${SUPPER}`);
    await expect(page.getByTestId('event-title')).toBeVisible();
    await mapIdle(page);
    const vw = page.viewportSize()!.width;
    const expand = page.getByTestId('panel-expand');
    await expect(expand).toHaveAccessibleName(c['panel.expandName']);
    await expect(expand).toHaveAccessibleName(EXPAND_NAME);
    const target = await box(page, 'panel-expand');
    expect(target.height).toBeGreaterThanOrEqual(44);
    expect(target.width).toBeGreaterThanOrEqual(44);

    await settle(page);
    const defaultWidth = (await box(page, 'panel')).width;
    expect(defaultWidth).toBeCloseTo(Math.min(560, Math.max(440, vw * 0.34)), 0);
    const map = await box(page, 'map-area');
    const panelBefore = await box(page, 'panel');
    expect(map.right, 'the default panel sits beside the map').toBeLessThanOrEqual(panelBefore.left);
    const before = await canvasSize(page);
    await expectNoSeriousA11yViolations(page);
    await save(page, info, `${lang}-default`);

    await expand.click();
    // Expanded, the button says what it will do next: its visible word and its name both turn to "Collapse" (2.5.3).
    await expect(expand).toHaveAccessibleName(c['panel.collapseName']);
    await expect(expand).toHaveText(c['panel.collapse']);
    await expect(expand).not.toHaveAttribute('aria-expanded');
    await settle(page);
    const wide = await box(page, 'panel');
    expect(wide.width).toBeCloseTo(Math.min(1000, vw * 0.66), 0);
    expect(wide.left, 'the expanded panel lays over the map').toBeLessThan(map.right);
    expect(wide.top).toBeCloseTo(panelBefore.top, 0);
    expect(wide.bottom).toBeCloseTo(panelBefore.bottom, 0);
    // The map keeps its size: the same drawing buffer and the same box as beside the default panel.
    expect(await canvasSize(page)).toEqual(before);
    expect(await box(page, 'map-area')).toEqual(map);
    expect(await page.getByTestId('panel').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(246, 241, 231)');
    // The map controls move left of the overlay, so a focused control is never under it (2.4.11).
    const controls = await page.locator('.map-controls').evaluate((el) => el.getBoundingClientRect().right);
    expect(controls).toBeLessThanOrEqual(wide.left);
    await expectNoSeriousA11yViolations(page);
    await save(page, info, `${lang}-expanded`);

    await expand.click();
    await expect(expand).toHaveAccessibleName(EXPAND_NAME);
    await settle(page);
    expect((await box(page, 'panel')).width).toBeCloseTo(defaultWidth, 0);
    expect(await canvasSize(page)).toEqual(before);
  });
}

test('Escape first narrows the expanded panel, then clears the selection as before', async ({ page }, info) => {
  await page.goto(`/#t=1500&s=200&lang=en&sel=${SUPPER}`);
  await expect(page.getByTestId('event-title')).toBeVisible();
  if (phone(info)) await expect(page.getByTestId('panel-toggle')).toHaveAttribute('aria-expanded', 'true');
  await page.getByTestId('panel-expand').click();
  await expect(page.getByTestId('panel-expand')).toHaveAccessibleName(COLLAPSE_NAME);
  await page.getByTestId('event-title').focus();

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('panel-expand')).toHaveAccessibleName(EXPAND_NAME);
  await expect(page.getByTestId('panel-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('event-title'), 'the first Escape keeps the selection').toBeVisible();

  await page.getByTestId('event-title').focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('event-title'), 'the second Escape clears it').toHaveCount(0);
  await expect(page.getByTestId('panel-toggle')).toHaveAttribute('aria-expanded', 'true');
});

test('Escape on the expand button narrows the panel and leaves it open', async ({ page }) => {
  await page.goto('/#t=1500&s=200&lang=en');
  await page.getByTestId('panel-toggle').click();
  await page.getByTestId('panel-expand').click();
  await expect(page.getByTestId('panel-expand')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('panel-expand')).toHaveAccessibleName(EXPAND_NAME);
  await expect(page.getByTestId('panel-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('panel-expand')).toBeFocused();
});

test('closing the panel resets the expansion; a new selection keeps it; it is not in the hash', async ({ page }) => {
  await page.goto(`/#t=1500&s=200&lang=en&sel=${SUPPER}`);
  await expect(page.getByTestId('event-title')).toBeVisible();
  await page.getByTestId('panel-expand').click();
  await expect(page.getByTestId('panel-expand')).toHaveAccessibleName(COLLAPSE_NAME);
  const hash = await page.evaluate(() => window.location.hash);
  expect(hash).not.toMatch(/expand|wide|panel/);

  await page.evaluate((id) => (window.location.hash = `#t=1498&s=200&lang=en&sel=${id}`), MEIO);
  await expect(page.getByTestId('event-title')).toHaveText(/Mei/);
  await expect(page.getByTestId('panel-expand')).toHaveAccessibleName(COLLAPSE_NAME);

  await page.getByTestId('panel-toggle').click();
  await expect(page.getByTestId('panel-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('panel-expand')).toHaveCount(0);
  await page.getByTestId('panel-toggle').click();
  await expect(page.getByTestId('panel-expand')).toHaveAccessibleName(EXPAND_NAME);
});

for (const lang of ['en', 'it'] as const) {
  const c = catalogues[lang];

  test(`phone: the sheet rises from 42vh to the top bar, over the map, and comes back (${lang})`, async ({ page }, info) => {
    test.skip(!phone(info), 'the phone layout');
    await page.goto(`/#t=1500&s=200&lang=${lang}&sel=${SUPPER}`);
    await expect(page.getByTestId('event-title')).toBeVisible();
    await mapIdle(page);
    const vh = page.viewportSize()!.height;
    const expand = page.getByTestId('panel-expand');
    await expect(expand).toHaveAccessibleName(c['panel.expandName']);
    const target = await box(page, 'panel-expand');
    expect(Math.min(target.width, target.height)).toBeGreaterThanOrEqual(44);
    await settle(page);
    const sheet = await box(page, 'panel');
    expect(sheet.height).toBeCloseTo(vh * 0.42, 0);
    const before = await canvasSize(page);
    await expectNoSeriousA11yViolations(page);
    await save(page, info, `${lang}-default`);

    await expand.click();
    await expect(expand).toHaveAccessibleName(COLLAPSE_NAME);
    await settle(page);
    const tall = await box(page, 'panel');
    const topbar = await page.locator('.topbar').evaluate((el) => el.getBoundingClientRect().bottom);
    const timeline = await box(page, 'timeline-area');
    expect(tall.top).toBeCloseTo(topbar + 8, 0);
    expect(tall.bottom).toBeLessThanOrEqual(timeline.top);
    expect(tall.bottom).toBeCloseTo(sheet.bottom, 0);
    expect(tall.width).toBeCloseTo(sheet.width, 0);
    await expect(page.getByTestId('panel-toggle'), 'the handle stays').toBeVisible();
    expect(await canvasSize(page)).toEqual(before);
    await expectNoSeriousA11yViolations(page);
    await save(page, info, `${lang}-expanded`);

    await expand.click();
    await expect(expand).toHaveAccessibleName(EXPAND_NAME);
    await settle(page);
    expect((await box(page, 'panel')).height).toBeCloseTo(vh * 0.42, 0);
  });
}

test('phone: a journey keeps the sheet at its peek, with no expand button', async ({ page }, info) => {
  test.skip(!phone(info), 'the phone layout');
  await page.goto(`/#j=${JOURNEY}.2&lang=en`);
  await expect(page.getByTestId('journey')).toBeVisible();
  await expect(page.getByTestId('event')).toBeAttached();
  await expect(page.getByTestId('panel-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('panel-expand')).toHaveCount(0);
  await page.getByTestId('journey-dot-3').click();
  await expect(page.getByTestId('journey-step')).toHaveText('Step 3 of 4');
  await expect(page.getByTestId('panel-toggle')).toHaveAttribute('aria-expanded', 'false');
});

test('with reduced motion the width changes at once', async ({ page }, info) => {
  test.skip(phone(info), 'desktop layout');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/#t=1500&s=200&lang=en');
  await page.getByTestId('panel-toggle').click();
  expect(await page.getByTestId('panel').evaluate((el) => getComputedStyle(el).transitionDuration)).toMatch(/^0s/);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const duration = await page.getByTestId('panel').evaluate((el) => getComputedStyle(el).transitionDuration);
  expect(Math.max(...duration.split(',').map((d) => parseFloat(d)))).toBeLessThanOrEqual(0.2);
});

test('desktop: the expand button shows from 1200 px wide, not at 1199 px', async ({ page }, info) => {
  test.skip(phone(info), 'desktop layout');
  await page.setViewportSize({ width: 1199, height: 800 });
  await page.goto(`/#t=1500&s=200&lang=en&sel=${SUPPER}`);
  await expect(page.getByTestId('event-title')).toBeVisible();
  await expect(page.getByTestId('panel-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('panel-expand')).toHaveCount(0);
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(page.getByTestId('panel-expand')).toBeVisible();
  await page.getByTestId('panel-expand').click();
  await expect(page.getByTestId('panel-expand')).toHaveAccessibleName(COLLAPSE_NAME);
  // Narrowed past the threshold, the panel goes back to its default width.
  await page.setViewportSize({ width: 1199, height: 800 });
  await expect(page.getByTestId('panel')).not.toHaveClass(/expanded/);
  await expect(page.getByTestId('panel-expand')).toHaveCount(0);
});

test('desktop at 1200 px, expanded: the attribution line and its Credits button stay clear, even with a long credit', async ({ page }, info) => {
  test.skip(phone(info), 'desktop layout');
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(`/#t=1500&s=200&lang=en&sel=${SUPPER}`);
  await expect(page.getByTestId('event-title')).toBeVisible();
  await mapIdle(page);
  await page.getByTestId('panel-expand').click();
  await settle(page);
  // A credit line longer than any the app writes.
  await page.getByTestId('map-attribution').evaluate((el) => el.prepend(Object.assign(document.createElement('span'), { textContent: 'A very long credit line '.repeat(12) })));
  const panel = await box(page, 'panel');
  const line = await box(page, 'map-attribution');
  expect(line.right).toBeLessThanOrEqual(panel.left);
  const credits = page.getByTestId('map-attribution').getByRole('button', { name: en['credits.open'] });
  const hit = await credits.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === el;
  });
  expect(hit).toBe(true);
  const legend = await page.locator('.map-legend').evaluate((el) => el.getBoundingClientRect().right);
  expect(legend).toBeLessThanOrEqual(panel.left);
  // Both wrap before the map controls, which stay at the bottom left of the overlay.
  const controls = await box(page, 'map-controls');
  expect(line.right).toBeLessThanOrEqual(controls.left);
  expect(legend).toBeLessThanOrEqual(controls.left);
});

test('phone: in a journey, the sheet opened from its handle has no expand button', async ({ page }, info) => {
  test.skip(!phone(info), 'the phone layout');
  await page.goto(`/#j=${JOURNEY}.2&lang=en`);
  await expect(page.getByTestId('journey')).toBeVisible();
  // The step's selection loads first and keeps the sheet at its peek; the reader then opens it.
  await expect(page.getByTestId('event-title')).toBeAttached();
  await mapIdle(page);
  await expect(page.getByTestId('panel-toggle')).toHaveAttribute('aria-expanded', 'false');
  await page.getByTestId('panel-toggle').click();
  await expect(page.getByTestId('panel-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('event-title')).toBeVisible();
  await expect(page.getByTestId('panel-expand')).toHaveCount(0);
});

test('Escape on the page with the layers menu open closes the menu only; the next one narrows the panel', async ({ page }, info) => {
  test.skip(phone(info), 'desktop layout');
  await page.goto('/#t=1500&s=200&lang=en');
  await page.getByTestId('panel-toggle').click();
  await page.getByTestId('panel-expand').click();
  await page.getByTestId('layers-open').click();
  await expect(page.getByTestId('layers-menu')).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('layers-menu')).toBeHidden();
  await expect(page.getByTestId('panel-expand')).toHaveAccessibleName(COLLAPSE_NAME);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('panel-expand')).toHaveAccessibleName(EXPAND_NAME);
});

/** The design widths (styles.css `--panel-w`, `--panel-xw`). */
const defaultWidth = (vw: number) => Math.min(560, Math.max(440, vw * 0.34));
const expandedWidth = (vw: number) => Math.min(1000, vw * 0.66);

for (const [w, h] of [[1440, 900], [1280, 800]] as const) {
  for (const lang of ['en', 'it'] as const) {
    test(`desktop ${w}x${h}: the default and expanded widths, and the panel's text one pixel larger (${lang})`, async ({ page }, info) => {
      test.skip(phone(info), 'desktop layout');
      // `LARGER_LABEL` names a run (before, after) for its screenshots in DIORAMA_SHOTS_DIR.
      const label = process.env.LARGER_LABEL ?? 'after';
      const dir = process.env.DIORAMA_SHOTS_DIR;
      const shoot = (state: string) =>
        page.screenshot({ path: dir ? (mkdirSync(dir, { recursive: true }), join(dir, `larger-${label}-${lang}-${w}x${h}-${state}.png`)) : `test-results/shots/larger-${label}-${lang}-${w}x${h}-${state}.png` });
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`/#t=1500&s=200&lang=${lang}&sel=${SUPPER}`);
      await expect(page.getByTestId('event-title')).toBeVisible();
      await mapIdle(page);
      await settle(page);
      await shoot('default');
      const narrow = (await box(page, 'panel')).width;
      const fontSize = await page.getByTestId('event-description-text').evaluate((el) => getComputedStyle(el).fontSize);
      await page.getByTestId('panel-expand').click();
      await settle(page);
      await shoot('expanded');
      expect(narrow).toBeCloseTo(defaultWidth(w), 0);
      expect((await box(page, 'panel')).width).toBeCloseTo(expandedWidth(w), 0);
      expect(fontSize).toBe('15px');
      // Expanded, the map controls sit left of the overlay and clear of the legend and the attribution line.
      const controls = await box(page, 'map-controls');
      expect(controls.right).toBeLessThanOrEqual((await box(page, 'panel')).left);
      for (const id of ['map-legend', 'map-attribution']) {
        const other = await box(page, id);
        const apart = controls.bottom <= other.top || controls.top >= other.bottom || controls.right <= other.left || controls.left >= other.right;
        expect(apart, `map controls overlap ${id}`).toBe(true);
      }
    });
  }
}

type Box = Awaited<ReturnType<typeof box>>;
const apart = (a: Box, b: Box) => a.bottom <= b.top || a.top >= b.bottom || a.right <= b.left || a.left >= b.right;
/** True when the centre of the element is the element itself: nothing lies over it. */
const onTop = (page: Page, testId: string) =>
  page.getByTestId(testId).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === el;
  });

test('desktop 1280 x 720 in a journey, expanded: the map controls clear the journey card, the top bar, the legend and the attribution line, and Globe takes a click', async ({ page }, info) => {
  test.skip(phone(info), 'desktop layout');
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`/#j=${JOURNEY}.2&lang=en`);
  await expect(page.getByTestId('journey')).toBeVisible();
  await expect(page.getByTestId('event-title')).toBeAttached();
  await mapIdle(page);
  if ((await page.getByTestId('panel-toggle').getAttribute('aria-expanded')) !== 'true') await page.getByTestId('panel-toggle').click();
  await page.getByTestId('panel-expand').click();
  await expect(page.getByTestId('panel-expand')).toHaveAccessibleName(COLLAPSE_NAME);
  await settle(page);
  const controls = await box(page, 'map-controls');
  expect(controls.right).toBeLessThanOrEqual((await box(page, 'panel')).left);
  const topbar = await page.locator('.topbar').evaluate((el) => el.getBoundingClientRect().bottom);
  expect(controls.top).toBeGreaterThanOrEqual(topbar);
  for (const id of ['journey', 'map-legend', 'map-attribution']) expect(apart(controls, await box(page, id)), `map controls overlap ${id}`).toBe(true);
  expect(await onTop(page, 'projection-globe')).toBe(true);
  await page.getByTestId('projection-globe').click();
  await expect(page.getByTestId('projection-globe')).toHaveAttribute('aria-pressed', 'true');
});

test('desktop, expanded: a layer that adds legend lines keeps the legend clear of the map controls', async ({ page }, info) => {
  test.skip(phone(info), 'desktop layout');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/#t=100&s=20&c=12.5,42.2&z=6&lang=en');
  await mapIdle(page);
  await page.getByTestId('panel-toggle').click();
  await page.getByTestId('panel-expand').click();
  await settle(page);
  const before = await box(page, 'map-legend');
  await page.getByTestId('layers-open').click();
  await page.getByTestId('layer-roads').click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('legend-roads')).toBeVisible();
  await expect(page.getByTestId('panel-expand')).toHaveAccessibleName(COLLAPSE_NAME);
  await settle(page);
  const after = await box(page, 'map-legend');
  expect(after.height).toBeGreaterThan(before.height);
  const controls = await box(page, 'map-controls');
  for (const id of ['map-legend', 'map-attribution']) expect(apart(controls, await box(page, id)), `map controls overlap ${id}`).toBe(true);
  expect(await onTop(page, 'projection-globe')).toBe(true);
});

test('desktop at 761 px: the narrower default clears the journey card and the text is 15 px; at 760 px (phone) it is 14 px', async ({ page }, info) => {
  test.skip(phone(info), 'desktop layout');
  await page.setViewportSize({ width: 761, height: 800 });
  await page.goto(`/#t=1500&s=200&lang=en&sel=${SUPPER}`);
  await expect(page.getByTestId('event-title')).toBeVisible();
  await mapIdle(page);
  await settle(page);
  expect((await box(page, 'panel')).width).toBeCloseTo(380, 0);
  const text = () => page.getByTestId('event-description-text').evaluate((el) => getComputedStyle(el).fontSize);
  expect(await text()).toBe('15px');
  await page.goto(`/#j=${JOURNEY}.2&lang=en`);
  await expect(page.getByTestId('journey')).toBeVisible();
  await expect(page.getByTestId('event-title')).toBeAttached();
  if ((await page.getByTestId('panel-toggle').getAttribute('aria-expanded')) !== 'true') await page.getByTestId('panel-toggle').click();
  await settle(page);
  expect((await box(page, 'journey')).right).toBeLessThanOrEqual((await box(page, 'panel')).left);
  await page.setViewportSize({ width: 760, height: 800 });
  await page.goto(`/#t=1500&s=200&lang=en&sel=${SUPPER}`);
  await expect(page.getByTestId('event-title')).toBeAttached();
  expect(await text()).toBe('14px');
});
