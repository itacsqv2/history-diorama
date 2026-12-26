import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { shot } from './map-helpers';

/**
 * The left column of a guided journey on a desktop (#371, #375): the card, the map's notice under it and the legend at the
 * bottom are clear of each other, with one map and with the left map of two. The phone keeps its own layout.
 */

type Box = { x: number; y: number; width: number; height: number };
const px = (n: number) => Math.round(n * 100) / 100;
const overlap = (a: Box, b: Box) => px(a.x) < px(b.x + b.width) && px(b.x) < px(a.x + a.width) && px(a.y) < px(b.y + b.height) && px(b.y) < px(a.y + a.height);

const LEFT_NOTICE = '.map-pane-a > [data-testid="border-notice"]';
/** The place of step 1 in `fixtures/journeys/fixture-voyage.json`. */
const PLACE = [12.47, 41.89] as const;

async function setPanel(page: Page, open: boolean): Promise<void> {
  const toggle = page.getByTestId('panel-toggle');
  if ((await toggle.getAttribute('aria-expanded')) !== String(open)) await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', String(open));
}

/** The boxes that are drawn, by name, read in one frame. A legend that makes way for the notice is absent. */
const boxes = (page: Page, selectors: Record<string, string>) =>
  page.evaluate((list) => {
    const drawn: Record<string, { x: number; y: number; width: number; height: number }> = {};
    for (const [name, selector] of Object.entries(list)) {
      const r = document.querySelector(selector)?.getBoundingClientRect();
      if (r && r.width > 0) drawn[name] = { x: r.x, y: r.y, width: r.width, height: r.height };
    }
    return drawn;
  }, selectors);

/** The pairs of drawn boxes that overlap; `need` must be drawn. The layout follows the card a frame later, so callers poll. */
async function overlaps(page: Page, selectors: Record<string, string>, need: string[]): Promise<string[]> {
  const drawn = await boxes(page, selectors);
  const names = Object.keys(drawn);
  const hits = need.filter((n) => !names.includes(n)).map((n) => `${n} is not drawn`);
  names.forEach((a, i) => names.slice(i + 1).forEach((b) => overlap(drawn[a], drawn[b]) && hits.push(`${a} and ${b}`)));
  return hits;
}

/** The parts of the left map's notice that something else covers, or that leave its map: each line of text and Retry, at their corners. */
const covered = (page: Page) =>
  page.evaluate((selector) => {
    const notice = document.querySelector(selector)!;
    const pane = document.querySelector('[data-testid="map-canvas"]')!.getBoundingClientRect();
    const bad: string[] = [];
    for (const part of notice.querySelectorAll('p, button')) {
      const r = part.getBoundingClientRect();
      if (r.left < pane.left || r.right > pane.right || r.top < pane.top || r.bottom > pane.bottom) bad.push(`${part.textContent} leaves the map`);
      for (const [x, y] of [[r.left + 2, r.top + 2], [r.right - 2, r.top + 2], [r.left + 2, r.bottom - 2], [r.right - 2, r.bottom - 2]]) {
        const top = document.elementFromPoint(x, y);
        if (!top || !notice.contains(top)) bad.push(`${part.textContent} at ${Math.round(x)},${Math.round(y)}`);
      }
    }
    return bad;
  }, LEFT_NOTICE);

test.beforeEach(({ page: _page }, info) => {
  test.skip(info.project.name !== 'desktop', 'the desktop layout; the phone has its own');
});

/** As long as the longest captions of `journeys/iberia-americas-asia-1494-1521.json`: steps 1 (English) and 4 (Italian). */
const LONG_NOTE = {
  en: '1494. Spain and Portugal conclude the Treaty of Tordesillas, a treaty dividing territory between them.',
  it: "1505. Inizia l'India portoghese, l'insieme dei possedimenti coloniali portoghesi nel subcontinente indiano.",
};

const COLUMN = { card: '[data-testid="journey"]', notice: LEFT_NOTICE, legend: '[data-testid="map-legend"]', credits: '[data-testid="map-attribution"]', panel: '[data-testid="panel"]' };

/** Opens step 1 with a long caption, off its date so that "Back to step" shows, while every border archive fails until `heal`. */
async function openFailing(page: Page, lang: 'en' | 'it', extra = ''): Promise<{ heal(): void }> {
  let failing = true;
  await page.route('**/data/polities/era_*.pmtiles', (route) => (failing ? route.abort('failed') : route.fallback()));
  await page.route('**/data/journeys/fixture-voyage.json', async (route) => {
    const response = await route.fetch();
    const journey = (await response.json()) as { steps: { note?: unknown }[] };
    journey.steps[0].note = LONG_NOTE;
    await route.fulfill({ response, json: journey });
  });
  await page.goto(`/#lang=${lang}&t=1500&s=20${extra}&j=fixture-voyage.1`);
  await expect(page.getByTestId('journey-caption')).toHaveText(LONG_NOTE[lang], { timeout: 15_000 });
  await expect(page.getByTestId('journey-return')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(LEFT_NOTICE)).toBeVisible({ timeout: 60_000 });
  return { heal: () => (failing = false) };
}

/** Which of the card and the notice cover the step's place on the left map. */
async function coversPlace(page: Page): Promise<string[]> {
  const at = await page.evaluate((p) => {
    const map = window.__map as unknown as { project(ll: readonly number[]): { x: number; y: number }; getCanvas(): HTMLCanvasElement };
    const { left, top } = map.getCanvas().getBoundingClientRect();
    const { x, y } = map.project(p);
    return { x: left + x, y: top + y, width: 1, height: 1 };
  }, PLACE);
  const drawn = await boxes(page, { card: COLUMN.card, notice: LEFT_NOTICE });
  return Object.keys(drawn).filter((name) => overlap(drawn[name], at));
}

/** The card's title and its fold button show together, or make way together, so the button never names a state that is not on screen. */
async function expectWholeCard(page: Page, whole: boolean): Promise<void> {
  await expect(page.getByTestId('journey').locator('.journey-title')).toBeVisible({ visible: whole });
  await expect(page.getByTestId('journey-details')).toBeVisible({ visible: whole });
}

for (const lang of ['en', 'it'] as const) {
  for (const maps of ['one map', 'two maps'] as const) {
    test(`${maps}, ${lang}: the failure notice is wholly visible beside or under the tallest journey card, and Retry works (#371)`, async ({ page }, info) => {
      const { heal } = await openFailing(page, lang, maps === 'two maps' ? '&cmp=9.2,45.4,5' : '');
      if (maps === 'two maps') await expect(page.getByTestId('map-canvas-b')).toBeVisible({ timeout: 60_000 });
      const sizes = [[1440, 900], [1024, 768], ...(maps === 'one map' ? [[1366, 768], [1366, 650], [1280, 600]] : [])];
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        for (const open of [false, true]) {
          await test.step(`${width} x ${height}, panel ${open ? 'open' : 'closed'}`, async () => {
            await setPanel(page, open);
            // The legend stays where there is room for it, and makes way elsewhere.
            const legend = width === 1440;
            await expect.poll(() => overlaps(page, COLUMN, ['card', 'notice', 'credits', 'panel', ...(legend ? ['legend'] : [])]), { timeout: 15_000 }).toEqual([]);
            if (!legend) await expect(page.getByTestId('map-legend')).toBeHidden();
            await expect.poll(() => covered(page), { timeout: 15_000 }).toEqual([]);
            await expectWholeCard(page, width >= 1200);
            await shot(page, info, `journey-notice-${maps.replace(' ', '-')}-${lang}-${width}x${height}-panel-${open ? 'open' : 'closed'}`);
          });
        }
      }
      // On the step, neither the card nor the notice covers its place.
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByTestId('journey-return').click();
      await expect(page.getByTestId('journey-return')).toHaveCount(0, { timeout: 30_000 });
      for (const open of [true, false]) {
        await setPanel(page, open);
        await expect.poll(() => coversPlace(page), { timeout: 30_000 }).toEqual([]);
      }
      // The badges show on the step. A notice beside the card leaves them; two maps in a short window have no room for both.
      for (const [width, height] of [[1366, 768], [1366, 650], [1280, 600]]) {
        await page.setViewportSize({ width, height });
        await expect(page.locator(LEFT_NOTICE)).toBeVisible();
        await expectWholeCard(page, maps === 'one map');
        await expect(page.getByTestId('journey-badges')).toBeVisible({ visible: maps === 'one map' });
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      heal();
      await page.locator(LEFT_NOTICE).getByTestId('border-notice-retry').click();
      await expect(page.locator(LEFT_NOTICE)).toHaveCount(0, { timeout: 30_000 });
      await expect(page.getByTestId('map-legend')).toBeVisible();
    });
  }

  test(`${lang}: with the panel expanded the failure notice leaves the map buttons clear (#371)`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openFailing(page, lang);
    await setPanel(page, true);
    await page.getByTestId('panel-expand').click();
    await expect(page.locator('.app.panel-expanded')).toBeVisible();
    // Without "Back to step", as a journey opens: with it, a window this short has no room beside the buttons.
    await page.getByTestId('journey-return').click();
    await expect(page.getByTestId('journey-return')).toHaveCount(0, { timeout: 30_000 });
    for (const [width, height] of [[1200, 800], [1280, 720], [1440, 900]] as const) {
      await test.step(`${width} x ${height}`, async () => {
        await page.setViewportSize({ width, height });
        await expect.poll(() => overlaps(page, { ...COLUMN, controls: '[data-testid="map-controls"]' }, ['card', 'notice', 'controls', 'panel']), { timeout: 15_000 }).toEqual([]);
        await expect.poll(() => covered(page), { timeout: 15_000 }).toEqual([]);
        await expectWholeCard(page, height >= 900);
        await shot(page, info, `journey-notice-expanded-${lang}-${width}x${height}`);
      });
    }
  });

  test(`${lang}: the journey card and a long legend are clear of each other from 761 to 1024 px, and every line can be reached (#375)`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto(`/#lang=${lang}&l=flows,roads&j=fixture-voyage.2`);
    await expect(page.getByTestId('journey')).toBeVisible({ timeout: 15_000 });
    for (const id of ['legend-flows', 'legend-roads']) await expect(page.getByTestId(id)).toBeAttached({ timeout: 60_000 });
    await expect(page.getByTestId('journey')).toHaveAttribute('data-details', 'true');
    await expect(page.getByTestId('journey-badges').locator('li')).toHaveCount(3);
    await setPanel(page, true);
    const column = { card: '[data-testid="journey"]', legend: '[data-testid="map-legend"]', credits: '[data-testid="map-attribution"]', controls: '[data-testid="map-controls"]', panel: '[data-testid="panel"]' };
    for (const width of [761, 800, 850, 900, 1024]) {
      await test.step(`${width} px`, async () => {
        await page.setViewportSize({ width, height: 768 });
        await expect.poll(() => overlaps(page, column, Object.keys(column)), { timeout: 15_000 }).toEqual([]);
        // A legend with no room for its lines scrolls; the last line comes wholly into it.
        const reached = await page.getByTestId('map-legend').evaluate((legend) => {
          legend.scrollTop = legend.scrollHeight;
          const [box, line] = [legend.getBoundingClientRect(), legend.querySelector('[data-testid="legend-roads"]')!.getBoundingClientRect()];
          const seen = line.bottom <= box.bottom + 1 && line.bottom > box.top; // 1 px: scrollTop is rounded
          legend.scrollTop = 0;
          return seen;
        });
        expect(reached, 'the last line of the legend can be scrolled to').toBe(true);
        await shot(page, info, `journey-legend-${lang}-${width}`);
      });
    }
    await page.setViewportSize({ width: 761, height: 768 });
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
  });
}

test('a note about the date keeps its place and the fossil legend stays during a journey (#371)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  // The Tortonian, 9 million years ago, with the fossils on: a long note and a long legend (as in `life.spec.ts`).
  await page.goto('/#t=-8998050&s=20000000&c=-100,35&z=3&l=life&lang=en&j=fixture-voyage.1');
  await expect(page.getByTestId('journey')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('legend-fossils')).toBeVisible({ timeout: 60_000 });
  const place = async () => {
    await setPanel(page, false);
    return page.getByTestId('paleo-note').boundingBox();
  };
  const during = (await place())!;
  expect(during.y).toBe(92);
  await page.getByTestId('journey-leave').click();
  await expect(page.getByTestId('journey')).toHaveCount(0);
  expect(await place()).toEqual(during);
});
