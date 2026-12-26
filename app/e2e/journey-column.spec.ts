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

for (const lang of ['en', 'it'] as const) {
  for (const maps of ['one map', 'two maps'] as const) {
    test(`${maps}, ${lang}: the failure notice is wholly visible under the journey card, and Retry works (#371)`, async ({ page }, info) => {
      let failing = true;
      await page.route('**/data/polities/era_*.pmtiles', (route) => (failing ? route.abort('failed') : route.fallback()));
      await page.goto(`/#lang=${lang}${maps === 'two maps' ? '&cmp=9.2,45.4,5' : ''}&j=fixture-voyage.1`);
      await expect(page.getByTestId('journey')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator(LEFT_NOTICE)).toBeVisible({ timeout: 60_000 });
      if (maps === 'two maps') await expect(page.getByTestId('map-canvas-b')).toBeVisible({ timeout: 60_000 });
      for (const [width, height] of [[1440, 900], [1024, 768]] as const) {
        await page.setViewportSize({ width, height });
        for (const open of [false, true]) {
          await test.step(`${width} px, panel ${open ? 'open' : 'closed'}`, async () => {
            await setPanel(page, open);
            const column = { card: '[data-testid="journey"]', notice: LEFT_NOTICE, legend: '[data-testid="map-legend"]', credits: '[data-testid="map-attribution"]', panel: '[data-testid="panel"]' };
            // The legend stays where there is room for it.
            const need = ['card', 'notice', 'credits', 'panel', ...(width === 1440 ? ['legend'] : [])];
            await expect.poll(() => overlaps(page, column, need), { timeout: 15_000 }).toEqual([]);
            await expect.poll(() => covered(page), { timeout: 15_000 }).toEqual([]);
            if (width === 1440) {
              // Neither the card nor the notice covers the step's place.
              const hidden = async () => {
                const at = await page.evaluate((p) => {
                  const map = window.__map as unknown as { project(ll: readonly number[]): { x: number; y: number }; getCanvas(): HTMLCanvasElement };
                  const { left, top } = map.getCanvas().getBoundingClientRect();
                  const { x, y } = map.project(p);
                  return { x: left + x, y: top + y, width: 1, height: 1 };
                }, PLACE);
                const drawn = await boxes(page, { card: column.card, notice: LEFT_NOTICE });
                return Object.keys(drawn).filter((name) => overlap(drawn[name], at));
              };
              await expect.poll(hidden, { timeout: 30_000 }).toEqual([]);
            }
            await shot(page, info, `journey-notice-${maps.replace(' ', '-')}-${lang}-${width}-panel-${open ? 'open' : 'closed'}`);
          });
        }
      }
      failing = false;
      await page.locator(LEFT_NOTICE).getByTestId('border-notice-retry').click();
      await expect(page.locator(LEFT_NOTICE)).toHaveCount(0, { timeout: 30_000 });
    });
  }

  test(`${lang}: the journey card and a long legend are clear of each other from 761 to 1024 px, and every line can be reached (#375)`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto(`/#lang=${lang}&l=flows,roads&j=fixture-voyage.2`);
    await expect(page.getByTestId('journey')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('legend-roads')).toBeAttached({ timeout: 60_000 });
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
