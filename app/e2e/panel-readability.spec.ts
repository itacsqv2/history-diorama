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
