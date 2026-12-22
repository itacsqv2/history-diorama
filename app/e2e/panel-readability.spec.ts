import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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

async function measure(page: Page) {
  await page.waitForTimeout(400); // the width transition
  return panelContrast(page, await darkestBackdrop(page));
}

for (const lang of ['en', 'it'] as const) {
  test(`every text pair in the panel meets AA over a busy map, default and expanded (${lang})`, async ({ page }, info) => {
    await openBusy(page, lang);
    const failing: string[] = [];
    for (const width of ['default', 'expanded'] as const) {
      if (width === 'expanded') {
        await page.getByTestId('panel-expand').click();
        await expect(page.getByTestId('panel-expand')).toHaveAttribute('aria-expanded', 'true');
      }
      // Scroll through the panel so every section is measured where the reader sees it.
      const scrollers = page.locator('[data-testid="panel"] .panel-body, [data-testid="panel"] .panel-main, [data-testid="panel"] .panel-context');
      const pairs = [];
      const shot = keep(info, `${lang}-${width}`);
      await page.waitForTimeout(400);
      await page.screenshot({ path: shot ?? `test-results/shots/readability-${label}-${lang}-${width}-${info.project.name}.png` });
      for (let step = 0; step < 6; step++) {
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

for (const lang of ['en', 'it'] as const) {
  test(`the "Meanwhile" header stays in sight with its count, and a click jumps to the list (${lang})`, async ({ page }, info) => {
    await openBusy(page, lang);
    const jump = page.getByTestId('meanwhile-jump');
    const body = page.locator('[data-testid="panel"] .panel-body');
    const rows = await page.getByTestId('list-meanwhile').getByTestId('list-row').count();
    await expect(page.getByTestId('meanwhile-jump-count')).toHaveText(lang === 'en' ? (rows === 1 ? '1 event' : `${rows} events`) : rows === 1 ? '1 evento' : `${rows} eventi`);
    await expect(page.getByTestId('meanwhile-jump-when')).toHaveText('1500');
    // At the top of the panel, with the selection above, the header is pinned to the bottom of the scroller and in sight.
    await body.evaluate((el) => (el.scrollTop = 0));
    const scroller = await rect(page, '[data-testid="panel"] .panel-body');
    let at = await rect(page, '[data-testid="meanwhile-jump"]');
    expect(at.bottom).toBeLessThanOrEqual(scroller.bottom + 1);
    expect(at.top).toBeGreaterThanOrEqual(scroller.top - 1);
    expect(at.height).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: keep(info, `${lang}-sticky`) ?? `test-results/shots/readability-${lang}-sticky-${info.project.name}.png` });
    // Scrolled to the end, it is pinned to the top.
    await body.evaluate((el) => (el.scrollTop = el.scrollHeight));
    at = await rect(page, '[data-testid="meanwhile-jump"]');
    expect(at.top).toBeGreaterThanOrEqual(scroller.top - 1);
    expect(at.bottom).toBeLessThanOrEqual(scroller.bottom + 1);

    await body.evaluate((el) => (el.scrollTop = 0));
    await jump.click();
    const heading = page.locator('#list-meanwhile-heading');
    await expect(heading).toBeFocused();
    // The heading is in view below the sticky header, not under it (2.4.11).
    const h = await rect(page, '#list-meanwhile-heading');
    at = await rect(page, '[data-testid="meanwhile-jump"]');
    expect(h.top).toBeGreaterThanOrEqual(at.bottom - 1);
    expect(h.bottom).toBeLessThanOrEqual(scroller.bottom);
    const { violations } = await new AxeBuilder({ page }).include('[data-testid="panel"]').analyze();
    expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
  });

  test(`expanded on a desktop: the selection on the left, "Here and meanwhile" on the right with its own scroll (${lang})`, async ({ page }, info) => {
    test.skip(phone(info), 'the desktop layout');
    await openBusy(page, lang);
    await page.getByTestId('panel-expand').click();
    await page.waitForTimeout(400);
    const main = await rect(page, '[data-testid="panel"] .panel-main');
    const context = await rect(page, '[data-testid="panel-context"]');
    const jump = await rect(page, '[data-testid="meanwhile-jump"]');
    expect(main.right).toBeLessThanOrEqual(context.left + 1);
    expect(Math.abs(main.width - context.width)).toBeLessThan(2);
    expect(jump.left).toBeCloseTo(context.left, 0);
    expect(jump.bottom).toBeLessThanOrEqual(context.top + 1);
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

test('expanded with nothing selected, the lists take the whole width', async ({ page }, info) => {
  test.skip(phone(info), 'the desktop layout');
  await page.goto('/#t=1500&s=200&p=flat&c=12,47&z=4.5&lang=en');
  await page.getByTestId('panel-toggle').click();
  await page.getByTestId('panel-expand').click();
  await listsFilled(page);
  await page.waitForTimeout(400);
  // Without a selection the left column holds at most "How people dressed"; empty, it gives way to one column.
  const layout = await page.locator('[data-testid="panel"] .panel-body').evaluate((el) => ({
    columns: getComputedStyle(el).gridTemplateColumns.split(' ').length,
    empty: el.querySelector('.panel-main')!.childElementCount === 0,
  }));
  expect(layout.columns).toBe(layout.empty ? 1 : 2);
});
