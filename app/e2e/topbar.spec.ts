import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };

/**
 * The top bar and the bottom of the map on phones (#183, PRD-NAV-01). Every top-bar control is fully on
 * screen, at least 44 px each way and clear of the others, at 360, 390 and 430 px in English and Italian,
 * with its accessible name and tab order kept. The compact attribution line never covers the legend or
 * the map controls, also with the longer credit that names NOAA NCEI (#178). The same holds from 761 to 1440 px,
 * with the panel closed and open (#369).
 */

type Lang = 'en' | 'it';
const catalogues: Record<Lang, Record<string, string>> = { en, it };
const WIDTHS = [360, 390, 430] as const;
const HEIGHT = 800;
/** Rows the phone top bar takes: the right-hand group wraps whole at 360 px, in both languages. */
const ROWS: Record<(typeof WIDTHS)[number], number> = { 360: 2, 390: 1, 430: 1 };
/** The credit #178 adds to the compact attribution line. */
const NOAA = 'NOAA NCEI';

type Box = { x: number; y: number; width: number; height: number };

/**
 * The top-bar controls in tab order, each with the accessible name it must keep. A phone shows the Search
 * button (#155, D8), a desktop the search field.
 */
function controls(c: Record<string, string>, phone: boolean): { id: string; selector: string; name: string | null }[] {
  return [
    { id: 'wordmark', selector: '.wordmark h1', name: null },
    phone
      ? { id: 'search', selector: '[data-testid="search-toggle"]', name: c['search.open'] }
      : { id: 'search', selector: '[data-testid="search-input"]', name: c['search.label'] },
    { id: 'english', selector: '[data-testid="lang-en"]', name: c['lang.en'] },
    { id: 'italiano', selector: '[data-testid="lang-it"]', name: c['lang.it'] },
    // A phone has no Journeys button: the list opens from the layers menu, so the top bar stays one row (#271).
    ...(phone ? [] : [{ id: 'journeys', selector: '[data-testid="journeys-open"]', name: c['journeys.open'] }]),
    // Nor a Guide button: the guide opens from the layers menu there, and from the first-visit hint.
    ...(phone ? [] : [{ id: 'guide', selector: '[data-testid="guide-open"]', name: c['guide.open'] }]),
    { id: 'credits', selector: '[data-testid="credits-open"]', name: c['credits.open'] },
    { id: 'layers', selector: '[data-testid="layers-open"]', name: c['layers.open'] },
  ];
}

/** The box `selector` draws in; the wordmark's is its whole card. */
async function box(page: Page, selector: string): Promise<Box> {
  const target = selector === '.wordmark h1' ? '.wordmark' : selector;
  const b = await page.locator(target).boundingBox();
  expect(b, `${target} is drawn`).not.toBeNull();
  return b!;
}

/** Rounded to 1/100 px, so a sub-pixel layout rounding is not read as a miss. */
const px = (n: number) => Math.round(n * 100) / 100;

function overlap(a: Box, b: Box): boolean {
  return px(a.x) < px(b.x + b.width) && px(b.x) < px(a.x + a.width) && px(a.y) < px(b.y + b.height) && px(b.y) < px(a.y + a.height);
}

async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).options({ rules: { 'target-size': { enabled: true } } }).analyze();
  const serious = violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
  expect(serious).toEqual([]);
}

async function shot(page: Page, info: TestInfo, name: string): Promise<void> {
  await page.screenshot({ path: `test-results/shots/${name}-${info.project.name}.png` });
}

/** Opens the page in `lang` and waits for the fonts and the map controls, which ship with the map. */
async function open(page: Page, lang: Lang, hash = 't=1500'): Promise<void> {
  await page.goto('about:blank');
  await page.goto(`/#${hash}&lang=${lang}`);
  await expect(page.getByTestId('map-controls')).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

/**
 * Every control inside the viewport, at least 44 px each way, clear of the others, with its name.
 * Returns how many rows the controls take.
 */
async function expectTopBar(page: Page, lang: Lang, phone: boolean): Promise<number> {
  const { width, height } = page.viewportSize()!;
  const list = controls(catalogues[lang], phone);
  const boxes: Record<string, Box> = {};
  for (const control of list) {
    const b = await box(page, control.selector);
    boxes[control.id] = b;
    expect(px(b.x), `${control.id} left edge`).toBeGreaterThanOrEqual(0);
    expect(px(b.y), `${control.id} top edge`).toBeGreaterThanOrEqual(0);
    expect(px(b.x + b.width), `${control.id} right edge`).toBeLessThanOrEqual(width);
    expect(px(b.y + b.height), `${control.id} bottom edge`).toBeLessThanOrEqual(height);
    expect(px(b.width), `${control.id} width`).toBeGreaterThanOrEqual(44);
    expect(px(b.height), `${control.id} height`).toBeGreaterThanOrEqual(44);
    if (control.name !== null) await expect(page.locator(control.selector)).toHaveAccessibleName(control.name);
  }
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(catalogues[lang]['app.name']);
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      expect(overlap(boxes[list[i].id], boxes[list[j].id]), `${list[i].id} and ${list[j].id} overlap`).toBe(false);
    }
  }
  console.log(`[topbar ${lang} ${width}x${height}] ${list.map((c) => `${c.id} ${JSON.stringify(boxes[c.id])}`).join('; ')}`);
  return new Set(Object.values(boxes).map((b) => Math.round(b.y))).size;
}

/** Tab goes Search, English, Italiano, Journeys and Guide (desktop), Credits, Layers, as in the DOM. */
async function expectTabOrder(page: Page, phone: boolean): Promise<void> {
  const order = [phone ? 'search-toggle' : 'search-input', 'lang-en', 'lang-it', ...(phone ? [] : ['journeys-open', 'guide-open']), 'credits-open', 'layers-open'];
  await page.getByTestId(order[0]).focus();
  for (const id of order.slice(1)) {
    await page.keyboard.press('Tab');
    await expect(page.getByTestId(id)).toBeFocused();
  }
}

/**
 * Makes sure the attribution line carries the #178 credit, NOAA NCEI. The catalogue has it since #178;
 * the guard keeps the check meaningful if the text ever drops it. The line's ResizeObserver reads its
 * height again after a change.
 */
async function longAttribution(page: Page): Promise<void> {
  await page.getByTestId('map-attribution').locator('span').first().evaluate((span, noaa) => {
    if (!span.textContent!.endsWith(noaa)) span.textContent = `${span.textContent}, ${noaa}`;
  }, NOAA);
}

/** The attribution line, the legend and the map controls are clear of each other. Compare shows from 1024 px only (#158). */
async function expectAttributionClear(page: Page): Promise<void> {
  const buttons = ['fullscreen', 'projection-globe', 'projection-flat'];
  for (const id of ['map-attribution', 'map-legend', ...buttons]) await expect(page.getByTestId(id), `${id} is drawn`).toBeVisible();
  // Only Compare may be absent, and only below 1024 px.
  if (page.viewportSize()!.width >= 1024) await expect(page.getByTestId('compare-toggle')).toBeVisible();
  // One `boundingBox` read has taken 4.6 s on a loaded machine, so the default 5 s can end before the first answer (#346).
  await expect
    .poll(async () => {
      const drawn = async (id: string) => ((await page.getByTestId(id).count()) > 0 ? page.getByTestId(id).boundingBox() : null);
      const [line, legend] = [await drawn('map-attribution'), await drawn('map-legend')];
      const hits: string[] = [];
      if (line && legend && overlap(line, legend)) hits.push('attribution and legend');
      for (const id of [...buttons, 'compare-toggle']) {
        const b = await drawn(id);
        if (line && b && overlap(line, b)) hits.push(`attribution and ${id}`);
        if (legend && b && overlap(legend, b)) hits.push(`legend and ${id}`);
      }
      return hits;
    }, { message: 'the attribution line, the legend or a map control overlap', timeout: 15_000 })
    .toEqual([]);
}

/** A long legend ends below the top bar and the guide hint, so its own button stays free. It scrolls inside when it is longer. */
async function expectLegendBelowTopBar(page: Page): Promise<void> {
  const hint = page.getByTestId('guide-hint');
  await expect(hint).toBeVisible();
  await expect
    .poll(async () => (await box(page, '[data-testid="map-legend"]')).y - ((await hint.boundingBox())!.y + (await hint.boundingBox())!.height), {
      message: 'the gap between the guide hint and the legend',
      timeout: 15_000,
    })
    .toBeGreaterThanOrEqual(7);
}

for (const lang of ['en', 'it'] as const) {
  for (const width of WIDTHS) {
    test(`phone top bar at ${width} px in ${lang}: every control on screen, 44 px, apart, named and in order`, async ({ page }, info) => {
      test.skip(info.project.name !== 'mobile', 'phone layout');
      await page.setViewportSize({ width, height: HEIGHT });
      await open(page, lang);
      expect(await expectTopBar(page, lang, true), 'top bar rows').toBe(ROWS[width]);
      await expectTabOrder(page, true);
      await longAttribution(page);
      await expectAttributionClear(page);
      await expect(page.getByTestId('map-attribution')).toContainText(NOAA);
      await axe(page);
      await shot(page, info, `topbar-${lang}-${width}`);
    });
  }

  test(`desktop top bar in ${lang}: every control on screen, 44 px, apart, and the attribution clear`, async ({ page }, info) => {
    test.skip(info.project.name !== 'desktop', 'desktop layout');
    await open(page, lang);
    await expectTopBar(page, lang, false);
    await expectTabOrder(page, false);
    await longAttribution(page);
    await expectAttributionClear(page);
    await axe(page);
    await shot(page, info, `topbar-${lang}`);
  });
}

/** Both sides of each width where the desktop top bar changes (1000, 1200 and 1440 px), its narrowest, and common sizes between them. */
const DESKTOP_WIDTHS = [761, 768, 900, 999, 1000, 1024, 1199, 1200, 1280, 1366, 1439, 1440] as const;

for (const lang of ['en', 'it'] as const) {
  test(`top bar from 761 to 1440 px in ${lang}: one row, every control on screen and apart, and the attribution and a long legend clear with the panel closed and open (#369)`, async ({ page }, info) => {
    test.skip(info.project.name !== 'desktop', 'desktop layout');
    await page.setViewportSize({ width: 1024, height: 768 });
    // The voyages add a long line to the legend.
    await open(page, lang, 't=1500&s=100&l=flows');
    await expect(page.getByTestId('legend-flows')).toBeVisible();
    await longAttribution(page);
    for (const panel of ['closed', 'open'] as const) {
      if (panel === 'open') await page.getByTestId('panel-toggle').click();
      for (const width of DESKTOP_WIDTHS) {
        await test.step(`${width} px, panel ${panel}`, async () => {
          await page.setViewportSize({ width, height: 768 });
          expect(await expectTopBar(page, lang, false), 'top bar rows').toBe(1);
          await expectAttributionClear(page);
          await expectLegendBelowTopBar(page);
          if (width === 768 || width === 1024) await shot(page, info, `topbar-${lang}-${width}-panel-${panel}`);
        });
      }
    }
    for (const width of [768, 1024]) {
      await page.setViewportSize({ width, height: 768 });
      await expectTabOrder(page, false);
      // The panel changes its width in 180 ms and covers part of the guide hint until it ends.
      await page.getByTestId('panel').evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)));
      await axe(page);
    }
  });
}

for (const lang of ['en', 'it'] as const) {
  test(`the wordmark leaves the journey card clear at 1280, 1366 and 1440 px in ${lang} (#369)`, async ({ page }, info) => {
    test.skip(info.project.name !== 'desktop', 'desktop layout');
    await page.setViewportSize({ width: 1280, height: 768 });
    await open(page, lang, 'j=fixture-voyage.1');
    await expect(page.getByTestId('journey')).toBeVisible({ timeout: 15_000 });
    for (const width of [1280, 1366, 1440]) {
      await page.setViewportSize({ width, height: 768 });
      expect(overlap(await box(page, '.wordmark'), await box(page, '[data-testid="journey"]')), `the wordmark and the journey card overlap at ${width} px`).toBe(false);
      await shot(page, info, `topbar-journey-${lang}-${width}`);
    }
  });
}

for (const lang of ['en', 'it'] as const) {
  test(`top bar over two maps at 1024 px in ${lang}: on screen and apart, clear of Close comparison, and the attribution clear of Compare (#158, #369)`, async ({ page }, info) => {
    test.skip(info.project.name !== 'desktop', 'desktop layout');
    await page.setViewportSize({ width: 1024, height: 768 });
    await open(page, lang, 't=1500&s=100&l=flows&c=105,35&z=4&cmp=9.2,45.4,5');
    await expect(page.getByTestId('legend-flows')).toBeVisible();
    await expect(page.getByTestId('map-canvas-b')).toBeVisible({ timeout: 60_000 });
    await longAttribution(page);
    for (const panel of ['closed', 'open'] as const) {
      if (panel === 'open') await page.getByTestId('panel-toggle').click();
      expect(await expectTopBar(page, lang, false), 'top bar rows').toBe(1);
      await expectAttributionClear(page);
      const close = await box(page, '[data-testid="compare-close"]');
      await expect(page.getByTestId('compare-toggle')).toBeVisible();
      for (const c of controls(catalogues[lang], false)) expect(overlap(await box(page, c.selector), close), `${c.id} and Close comparison overlap`).toBe(false);
      // The band between the maps runs unbroken from the top of the map to the timeline, 8 px wide.
      const [left, right] = [await box(page, '[data-testid="map-canvas"]'), await box(page, '[data-testid="map-canvas-b"]')];
      expect(Math.round(right.x - left.x - left.width), 'the band between the maps').toBe(8);
      await shot(page, info, `topbar-two-maps-${lang}-1024-panel-${panel}`);
    }
  });
}

for (const width of [360, 390] as const) {
  test(`phone border notice at ${width} px sits 8 px below the top bar, on one row or two`, async ({ page }, info) => {
    test.skip(info.project.name !== 'mobile', 'phone layout');
    await page.setViewportSize({ width, height: HEIGHT });
    // The era archive of 1450 fails, so the border notice shows (as in layers.spec.ts L3).
    await page.route(/era_1000_1500\.pmtiles/, (route) => route.abort('failed'));
    await open(page, 'en', 't=1450&s=200');
    const notice = page.getByTestId('border-notice');
    await expect(notice).toContainText(en['map.partial.hatch'], { timeout: 30_000 });
    const bar = await page.getByRole('banner').boundingBox();
    const card = await notice.boundingBox();
    expect(bar && card, 'the top bar and the notice are drawn').toBeTruthy();
    const gap = card!.y - (bar!.y + bar!.height);
    console.log(`[topbar notice ${width}] bar bottom ${bar!.y + bar!.height}, notice top ${card!.y}, gap ${gap}`);
    expect(Math.abs(gap - 8), `gap ${gap} px`).toBeLessThanOrEqual(2);
    await shot(page, info, `topbar-notice-en-${width}`);
  });
}

/**
 * A phone in landscape (#185). The map controls stand clear of every top-bar control and of the timeline, are at
 * least 44 px each way and inside the viewport, at 844x390 and 740x360 in English and Italian. 844 px is above the
 * 760 px phone breakpoint (the desktop layout on a short screen), 740 px below it (the phone layout).
 */
const LANDSCAPE = [{ width: 844, height: 390 }, { width: 740, height: 360 }] as const;

for (const lang of ['en', 'it'] as const) {
  for (const { width, height } of LANDSCAPE) {
    test(`landscape phone ${width}x${height} in ${lang}: the map controls clear the top bar and the timeline`, async ({ page }, info) => {
      test.skip(info.project.name !== 'mobile', 'phone layout');
      await page.setViewportSize({ width, height });
      await open(page, lang);
      const phone = width <= 760;
      const bar: Record<string, Box> = {};
      for (const c of controls(catalogues[lang], phone)) bar[c.id] = await box(page, c.selector);
      const mapControls: Record<string, Box> = {};
      for (const [id, selector] of [['globe', '[data-testid="projection-globe"]'], ['flat', '[data-testid="projection-flat"]'], ['fullscreen', '[data-testid="fullscreen"]']] as const) {
        mapControls[id] = await box(page, selector);
      }
      const timeline = await box(page, '[data-testid="timeline"]');
      await shot(page, info, `landscape-${lang}-${width}x${height}`); // before the checks, so a failure keeps its picture
      console.log(`[landscape ${lang} ${width}x${height}] ${Object.entries({ ...mapControls, timeline, ...bar }).map(([k, v]) => `${k} ${JSON.stringify(v)}`).join('; ')}`);
      for (const [id, b] of Object.entries(mapControls)) {
        expect(px(b.x), `${id} left edge`).toBeGreaterThanOrEqual(0);
        expect(px(b.y), `${id} top edge`).toBeGreaterThanOrEqual(0);
        expect(px(b.x + b.width), `${id} right edge`).toBeLessThanOrEqual(width);
        expect(px(b.y + b.height), `${id} bottom edge`).toBeLessThanOrEqual(height);
        expect(px(b.height), `${id} height`).toBeGreaterThanOrEqual(44);
        expect(px(b.width), `${id} width`).toBeGreaterThanOrEqual(44);
        for (const [other, o] of Object.entries(bar)) expect(overlap(b, o), `${id} overlaps the top-bar ${other}`).toBe(false);
        expect(overlap(b, timeline), `${id} overlaps the timeline`).toBe(false);
      }
      const ids = Object.keys(mapControls);
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) expect(overlap(mapControls[ids[i]], mapControls[ids[j]]), `${ids[i]} and ${ids[j]} overlap`).toBe(false);
      }
      // Under 761 px the legend shows once the hint is closed (#382).
      if (phone) await page.getByTestId('guide-hint-dismiss').click();
      await expectAttributionClear(page);
    });
  }
}

/** Movements and roads give the legend its longest text. It starts closed on a phone. */
async function openLongLegend(page: Page): Promise<void> {
  // The lines of the foundations and of the Dutch voyages come last, when the movements have loaded.
  for (const id of ['legend-flows', 'legend-foundations', 'legend-trade', 'legend-roads']) await expect(page.getByTestId(id)).toBeAttached({ timeout: 60_000 });
  const legend = page.getByTestId('map-legend');
  if (!(await legend.evaluate((el) => (el as HTMLDetailsElement).open))) await page.getByTestId('map-legend-toggle').click();
  await expect(legend).toHaveAttribute('open', '');
}

test('phone in landscape: the legend gives way to the guide hint, then shows its button and a line (#382)', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'phone layout');
  await page.setViewportSize({ width: 667, height: 375 });
  await open(page, 'en');
  await expect(page.getByTestId('guide-hint')).toBeVisible();
  await expect(page.getByTestId('map-legend')).toBeHidden();
  await shot(page, info, 'legend-landscape-hint');
  await page.getByTestId('guide-hint-dismiss').click();
  await page.getByTestId('map-legend-toggle').click();
  // The first line is wholly inside the legend, under the button.
  await expect
    .poll(() =>
      page.getByTestId('map-legend').evaluate((el) => {
        const [box, button, line] = [el, el.querySelector('summary')!, el.querySelector('p')!].map((e) => e.getBoundingClientRect());
        return line.top >= button.bottom - 1 && line.bottom <= box.bottom + 1;
      }),
    )
    .toBe(true);
  await shot(page, info, 'legend-landscape-open');
});

test('the legend leaves room for the guide hint only while the hint shows (#382)', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'the search field hides the hint on a phone');
  await page.setViewportSize({ width: 390, height: 490 });
  await open(page, 'en', 't=1500&s=100&l=flows,roads');
  await openLongLegend(page);
  await expectLegendBelowTopBar(page);
  await page.getByTestId('search-toggle').click();
  await expect(page.getByTestId('guide-hint')).toBeHidden();
  // The legend is longer than its room, so it takes the hint's place, up to 8 px below the top bar.
  await expect
    .poll(async () => Math.round((await box(page, '[data-testid="map-legend"]')).y - (await box(page, 'header.topbar')).y - (await box(page, 'header.topbar')).height), { timeout: 15_000 })
    .toBe(8);
});

test('the button of a long legend stays in view while the legend scrolls, and closes it (#382)', async ({ page }, info) => {
  await page.setViewportSize(info.project.name === 'mobile' ? { width: 390, height: 490 } : { width: 1024, height: 420 });
  await open(page, 'en', 't=1500&s=100&l=flows,roads');
  await openLongLegend(page);
  const legend = page.getByTestId('map-legend');
  expect(await legend.evaluate((el) => (el.scrollTop = el.scrollHeight) && el.scrollTop), 'the legend scrolls').toBeGreaterThan(20);
  // The point is the button's own: no line of the legend is drawn over it.
  const free = await legend.evaluate((el) => {
    const button = el.querySelector('summary')!;
    const [box, r] = [el.getBoundingClientRect(), button.getBoundingClientRect()];
    return r.top >= box.top && r.bottom <= box.bottom && button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  });
  expect(free).toBe(true);
  await shot(page, info, 'legend-scrolled');
  await page.getByTestId('map-legend-toggle').click();
  await expect(legend).not.toHaveAttribute('open', '');
});
