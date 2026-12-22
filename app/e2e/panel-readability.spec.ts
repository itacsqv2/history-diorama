import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { darkestBackdrop, panelContrast } from './contrast-helpers';
import { listsFilled } from './lists-helpers';
import { mapIdle } from './map-helpers';

/**
 * The panel's readability (owner's request): every text pair in the panel meets WCAG AA over the busiest map, in both
 * widths, both languages, on a desktop and a phone. The view is Europe in 1500 on the flat map at zoom 4.5, with dense
 * borders and labels under the panel, and The Last Supper selected.
 *
 * `DIORAMA_SHOTS_DIR` keeps the screenshots and the measured pairs (JSON); `READABILITY_LABEL` names the run (`before`,
 * `after`) in their file names.
 */
const SUPPER = 'wd:Q128910';
const BUSY = `t=1500&s=200&p=flat&c=12,47&z=4.5&sel=${SUPPER}`;
const label = process.env.READABILITY_LABEL ?? 'after';

function keep(info: TestInfo, name: string, data?: unknown): string | null {
  const dir = process.env.DIORAMA_SHOTS_DIR;
  if (!dir) return null;
  mkdirSync(dir, { recursive: true });
  if (data !== undefined) writeFileSync(join(dir, `readability-${label}-${name}-${info.project.name}.json`), JSON.stringify(data, null, 2));
  return join(dir, `readability-${label}-${name}-${info.project.name}.png`);
}

async function openBusy(page: Page, lang: 'en' | 'it') {
  await page.goto(`/#${BUSY}&lang=${lang}`);
  await expect(page.getByTestId('event-title')).toBeVisible();
  await mapIdle(page);
  await listsFilled(page);
}

/** Waits until the panel's width and height stop changing (its transition is at most 200 ms). */
async function settled(page: Page) {
  await page.getByTestId('panel').evaluate(
    (el) =>
      new Promise<void>((done) => {
        let last = '';
        let still = 0;
        const tick = () => {
          const r = el.getBoundingClientRect();
          const now = `${r.width}x${r.height}`;
          still = now === last ? still + 1 : 0;
          last = now;
          if (still >= 3) done();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
}

async function measure(page: Page) {
  await settled(page);
  return panelContrast(page, await darkestBackdrop(page));
}

for (const lang of ['en', 'it'] as const) {
  test(`every text pair in the panel meets AA over a busy map, default and expanded (${lang})`, async ({ page }, info) => {
    await openBusy(page, lang);
    const failing: string[] = [];
    for (const width of ['default', 'expanded'] as const) {
      if (width === 'expanded') {
        await page.getByTestId('panel-expand').click();
        await expect(page.getByTestId('panel-expand')).toHaveAccessibleName(lang === 'en' ? en['panel.collapseName'] : it['panel.collapseName']);
      }
      // Measured at rest: no hover state counts.
      await page.mouse.move(0, 0);
      // Scroll through the panel so every section is measured where the reader sees it.
      const scrollers = page.locator('[data-testid="panel"] .panel-body, [data-testid="panel"] .panel-main, [data-testid="panel"] .panel-context');
      const pairs = [];
      const shot = keep(info, `${lang}-${width}`);
      await settled(page);
      await page.screenshot({ path: shot ?? `test-results/shots/readability-${label}-${lang}-${width}-${info.project.name}.png` });
      // Until no scroller moves (a cap of 40 steps guards against a scroller that never ends).
      for (let step = 0; step < 40; step++) {
        pairs.push(...(await measure(page)));
        const more = await scrollers.evaluateAll((els) =>
          els.map((el) => {
            const before = el.scrollTop;
            el.scrollTop += el.clientHeight * 0.8;
            return el.scrollTop !== before;
          }).some(Boolean),
        );
        if (!more) break;
      }
      keep(info, `${lang}-${width}`, pairs);
      for (const p of pairs) if (p.ratio < p.target) failing.push(`${width} ${p.key} "${p.sample}" ${p.fg} on ${p.bg}: ${p.ratio} < ${p.target}`);
      const axe = await new AxeBuilder({ page }).include('[data-testid="panel"]').withRules(['color-contrast']).analyze();
      for (const v of axe.violations) for (const n of v.nodes) failing.push(`${width} axe ${n.target.join(' ')}: ${n.failureSummary ?? ''}`);
      await scrollers.evaluateAll((els) => els.forEach((el) => (el.scrollTop = 0)));
    }
    expect(failing).toEqual([]);
  });
}

const phone = (info: TestInfo) => info.project.name === 'mobile';
const rect = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  });

test('the panel is solid paper and its section headers are bands of a darker paper', async ({ page }) => {
  await openBusy(page, 'en');
  const style = await page.getByTestId('panel').evaluate((el) => ({ bg: getComputedStyle(el).backgroundColor, blur: getComputedStyle(el).backdropFilter }));
  expect(style.bg).toBe('rgb(246, 241, 231)');
  expect(style.blur).toBe('none');
  expect(await page.locator('#list-here-heading').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(235, 229, 217)');
  // "Meanwhile" is grouped by region, each group named, with its count.
  const groups = page.getByTestId('list-group');
  await expect(groups.first()).toBeVisible();
  const counts = await groups.evaluateAll((els) => els.map((el) => ({ region: el.getAttribute('data-region'), rows: el.querySelectorAll('[data-testid="list-row"]').length, regions: [...el.querySelectorAll('[data-testid="list-row"]')].map((r) => r.getAttribute('data-region')) })));
  expect(new Set(counts.map((g) => g.region)).size).toBe(counts.length);
  for (const g of counts) expect(new Set(g.regions)).toEqual(new Set([g.region]));
});

/** The panel's elements whose own text is `text` and that take up room on screen (a visually hidden span is 1 px). */
const shownTitles = (page: Page, text: string) =>
  page.locator('[data-testid="panel"]').evaluate((panel, wanted) =>
    [...panel.querySelectorAll('*')].filter((el) => {
      if (el.children.length > 0 || el.textContent?.trim() !== wanted) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1 && getComputedStyle(el).visibility !== 'hidden';
    }).map((el) => el.id || el.className), text);

for (const lang of ['en', 'it'] as const) {
  test(`the "Meanwhile" header stays in sight with its count, never over the list, and a click jumps to the list (${lang})`, async ({ page }, info) => {
    await openBusy(page, lang);
    const jump = page.getByTestId('meanwhile-jump');
    const body = page.locator('[data-testid="panel"] .panel-body');
    const rows = await page.getByTestId('list-meanwhile').getByTestId('list-row').count();
    await expect(page.getByTestId('meanwhile-jump-count')).toHaveText(lang === 'en' ? (rows === 1 ? '1 event' : `${rows} events`) : rows === 1 ? '1 evento' : `${rows} eventi`);
    await expect(page.getByTestId('meanwhile-jump-when')).toHaveText('1500');
    const count = lang === 'en' ? (rows === 1 ? '1 event' : `${rows} events`) : rows === 1 ? '1 evento' : `${rows} eventi`;
    const label = lang === 'en' ? 'Meanwhile, around the world' : 'Nel frattempo, nel mondo';
    await expect(jump).toHaveAccessibleName(`${lang === 'en' ? 'Go to' : 'Vai a'} ${label} ${count} 1500`);
    // At the default width and on a phone the foot keeps its label, so it says what it is (2.4.6); only the expanded
    // grid, where the header heads the list, shows the title once.
    expect(await shownTitles(page, label)).toEqual(['list-meanwhile-heading', 'panel-jump-label']);
    // At the top of the panel, with the selection above, and scrolled to the end: the header is in sight, below the
    // scroller, so it never covers a row or a focused control (2.4.11).
    for (const to of ['top', 'end'] as const) {
      await body.evaluate((el, end) => (el.scrollTop = end ? el.scrollHeight : 0), to === 'end');
      await expect(jump).toBeInViewport();
      const scroller = await rect(page, '[data-testid="panel"] .panel-body');
      const at = await rect(page, '[data-testid="meanwhile-jump"]');
      expect(at.top).toBeGreaterThanOrEqual(scroller.bottom - 1);
      expect(at.height).toBeGreaterThanOrEqual(44);
    }
    await body.evaluate((el) => (el.scrollTop = 0));
    await page.screenshot({ path: keep(info, `${lang}-meanwhile-header`) ?? `test-results/shots/readability-${lang}-meanwhile-header-${info.project.name}.png` });

    await jump.click();
    const heading = page.locator('#list-meanwhile-heading');
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport();
    const h = await rect(page, '#list-meanwhile-heading');
    const scroller = await rect(page, '[data-testid="panel"] .panel-body');
    expect(h.top).toBeGreaterThanOrEqual(scroller.top - 1);
    expect(h.bottom).toBeLessThanOrEqual(scroller.bottom + 1);
    const { violations } = await new AxeBuilder({ page }).include('[data-testid="panel"]').analyze();
    expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
  });

  test(`expanded on a desktop: the selection on the left, "Here and meanwhile" on the right with its own scroll (${lang})`, async ({ page }, info) => {
    test.skip(phone(info), 'the desktop layout');
    await openBusy(page, lang);
    await page.getByTestId('panel-expand').click();
    await settled(page);
    const main = await rect(page, '[data-testid="panel"] .panel-main');
    const context = await rect(page, '[data-testid="panel-context"]');
    const jump = await rect(page, '[data-testid="meanwhile-jump"]');
    expect(main.right).toBeLessThanOrEqual(context.left + 1);
    expect(Math.abs(main.width - context.width)).toBeLessThan(2);
    expect(Math.abs(jump.left - context.left)).toBeLessThan(2);
    expect(jump.bottom).toBeLessThanOrEqual(context.top + 1);
    expect(jump.top).toBeLessThan(context.top);
    // One visible "Meanwhile" title in the right column: the list's heading. The header row keeps the count and the date,
    // and its name still holds the label it no longer shows (2.5.3).
    const title = lang === 'en' ? en['panel.meanwhile'] : it['panel.meanwhile'];
    expect(await shownTitles(page, title)).toEqual(['list-meanwhile-heading']);
    await expect(page.getByTestId('meanwhile-jump')).toHaveAccessibleName(new RegExp(`^${lang === 'en' ? 'Go to' : 'Vai a'} ${title} \\d+ event`));
    await expect(page.getByTestId('event-title')).toBeInViewport();
    expect(await page.getByTestId('event-title').evaluate((el) => !!el.closest('.panel-main'))).toBe(true);
    expect(await page.locator('#list-meanwhile-heading').evaluate((el) => !!el.closest('.panel-context'))).toBe(true);
    // Each column scrolls on its own: scrolling the right one leaves the left one where it is.
    const scrolls = await page.evaluate(() => {
      const m = document.querySelector('[data-testid="panel"] .panel-main')!;
      const c = document.querySelector('[data-testid="panel-context"]')!;
      c.scrollTop = 200;
      return { main: m.scrollTop, context: c.scrollTop, overflow: getComputedStyle(c).overflowY };
    });
    expect(scrolls.overflow).toBe('auto');
    expect(scrolls.main).toBe(0);
    expect(scrolls.context).toBeGreaterThan(0);
    await page.getByTestId('meanwhile-jump').click();
    await expect(page.locator('#list-meanwhile-heading')).toBeFocused();
    await expect(page.locator('#list-meanwhile-heading')).toBeInViewport();
    await page.evaluate(() => (document.querySelector('[data-testid="panel-context"]')!.scrollTop = 0));
    await page.screenshot({ path: keep(info, `${lang}-columns`) ?? `test-results/shots/readability-${lang}-columns-${info.project.name}.png` });
    const { violations } = await new AxeBuilder({ page }).include('[data-testid="panel"]').analyze();
    expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
  });
}

test('expanded with nothing selected and no clothing, the lists take the whole width in one column', async ({ page }, info) => {
  test.skip(phone(info), 'the desktop layout');
  // No "How people dressed": its chunk fails, so the slot stays empty (DressSlot.tsx).
  await page.route(/\/assets\/Dress-[\w-]+\.js$/, (route) => route.abort());
  await page.goto('/#t=1500&s=200&p=flat&c=12,47&z=4.5&lang=en');
  await page.getByTestId('panel-toggle').click();
  await page.getByTestId('panel-expand').click();
  await listsFilled(page);
  await settled(page);
  const layout = await page.getByTestId('panel').evaluate((el) => ({
    columns: getComputedStyle(el).gridTemplateColumns.split(' ').length,
    empty: el.querySelector('.panel-main')!.childElementCount,
  }));
  expect(layout.empty).toBe(0);
  expect(layout.columns).toBe(1);
  const panel = await rect(page, '[data-testid="panel"]');
  const context = await rect(page, '[data-testid="panel-context"]');
  expect(context.width).toBeGreaterThan(panel.width - 4);
});

test('on a landscape phone the sheet has no foot, and its scroller shows at least two rows', async ({ page }, info) => {
  test.skip(!phone(info), 'the phone layout');
  await page.setViewportSize({ width: 740, height: 360 });
  await page.goto('/#t=1500&s=200&lang=en');
  await page.getByTestId('panel-toggle').click();
  await listsFilled(page);
  await expect(page.getByTestId('meanwhile-jump')).toBeHidden();
  const height = await page.locator('[data-testid="panel"] .panel-body').evaluate((el) => el.clientHeight);
  expect(height).toBeGreaterThanOrEqual(88);
});

test('"Meanwhile" leads "Here and meanwhile": its list, then the region bands, then "Here"', async ({ page }) => {
  await openBusy(page, 'en');
  const order = await page.getByTestId('panel-context').evaluate((el) =>
    [...el.querySelectorAll('#list-meanwhile-heading, [data-testid="bands"], #list-here-heading')].map((n) => n.id || n.getAttribute('data-testid')),
  );
  expect(order).toEqual(['list-meanwhile-heading', 'bands', 'list-here-heading']);
});
