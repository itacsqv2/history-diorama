import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { mapIdle } from './map-helpers';

/**
 * Issue #209: the WCAG 2.2 AA audit, one test per view and project (desktop, mobile).
 *
 * Each view is opened as a user reaches it, then checked with:
 * - axe, tags wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa and best-practice, with `target-size`, `region`,
 *   `landmark-unique`, `landmark-contentinfo-is-top-level` and `landmark-no-duplicate-contentinfo` on. Every axe
 *   violation fails the test, whatever its impact.
 * - what axe cannot see, by script: the tab order (no trap; one run of focus per region; in a region, the order
 *   follows the visual order, 1.3.2 and 2.4.3), a visible focus indicator (2.4.7), the pointer target of at least
 *   24 px or a 24 px gap (2.5.8), a focused control not entirely hidden by other content (2.4.11), and reflow at a
 *   320 px wide viewport (1.4.10).
 *
 * The findings of every view are written to `test-results/wcag/<project>-<view>.json` for the audit table.
 * Run on the real fixture build (`npm run data:fixtures`), English only: the catalogues are covered by the specs of
 * each view, and a language changes text, not structure.
 */

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const RULES = ['target-size', 'region', 'landmark-unique', 'landmark-contentinfo-is-top-level', 'landmark-no-duplicate-contentinfo'];
const MIN_TARGET = 24;
const MA = (n: number) => 2000 - n * 1e6;

interface Finding {
  criterion: string;
  severity: 'serious' | 'moderate' | 'minor';
  what: string;
}

interface View {
  name: string;
  hash: string;
  /** A viewport to set before the view is opened: the phone sizes with the sheet open (2.4.11 at every height). */
  viewport?: { width: number; height: number };
  /** Before 4.54 Ga there is no map: the scene is waited for instead of the map (#198). */
  cosmos?: boolean;
  /** Runs on the phone project only. */
  phoneOnly?: boolean;
  /** Moves from the loaded map to the state under test. */
  prepare?: (page: Page, info: TestInfo) => Promise<void>;
}

const isMobile = (info: TestInfo) => info.project.name === 'mobile';

async function openPanel(page: Page): Promise<void> {
  const toggle = page.getByTestId('panel-toggle');
  if (await toggle.isVisible()) {
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  }
}

const VIEWS: View[] = [
  { name: 'history-1500', hash: 't=1500&s=200&lang=en' },
  { name: 'prehistory', hash: 't=-5000&s=2000&c=14,48&z=3&lang=en' },
  { name: 'paleo-270Ma', hash: `t=${MA(270)}&s=50000000&lang=en` },
  { name: 'schematic-3.8Ga', hash: `t=${MA(3800)}&s=500000000&lang=en` },
  // The cosmos scene (#198, #238): dark, no map; one date without the Hubble picture and one with it.
  { name: 'cosmos-13.5Ga', hash: `t=${2000 - 13.5e9}&s=1000000000&lang=en`, cosmos: true },
  { name: 'cosmos-9Ga', hash: `t=${2000 - 9e9}&s=1000000000&lang=en`, cosmos: true },
  // The phone's short paleo card, closed and open (#232, #236), with the Ma/Ga axis labels of the phone timeline.
  {
    name: 'paleo-card-phone',
    hash: `t=${MA(600)}&s=20000000&c=14,48&z=1.5&lang=en`,
    phoneOnly: true,
    prepare: async (page) => {
      const toggle = page.getByTestId('paleo-note-toggle');
      await expect(toggle).toBeVisible();
      await toggle.click();
    },
  },
  { name: 'panel-here-meanwhile', hash: 't=1500&s=200&lang=en', prepare: (page) => openPanel(page) },
  { name: 'panel-event', hash: 't=1500&s=200&lang=en&sel=wd:Q244952%23P571', prepare: (page) => openPanel(page) },
  { name: 'panel-place', hash: 't=1500&s=200&lang=en&sel=wd:Q244952', prepare: (page) => openPanel(page) },
  // The phone sheet open at other heights: a landscape phone and a short portrait one.
  { name: 'panel-event-640x360', hash: 't=1500&s=200&lang=en&sel=wd:Q244952%23P571', viewport: { width: 640, height: 360 }, phoneOnly: true, prepare: (page) => openPanel(page) },
  { name: 'panel-event-390x600', hash: 't=1500&s=200&lang=en&sel=wd:Q244952%23P571', viewport: { width: 390, height: 600 }, phoneOnly: true, prepare: (page) => openPanel(page) },
  // Two maps with the panel open (#158); on the phone, one map and the note.
  {
    name: 'compare',
    hash: 't=1500&s=200&lang=en&c=10,45&z=4&cmp=105,35,4',
    prepare: async (page, info) => {
      if (isMobile(info)) return expect(page.getByTestId('compare-note')).toBeVisible();
      await page.waitForFunction(() => !!(window.__mapB as unknown as { loaded(): boolean } | undefined)?.loaded(), null, { timeout: 60_000 });
      await openPanel(page);
    },
  },
  {
    name: 'layers-menu',
    hash: 't=1500&s=200&lang=en',
    prepare: async (page) => {
      await page.getByTestId('layers-open').click();
      await expect(page.getByTestId('layers-menu')).toBeVisible();
    },
  },
  {
    name: 'credits',
    hash: 't=1500&s=200&lang=en',
    prepare: async (page) => {
      await page.getByTestId('credits-open').click();
      await expect(page.getByTestId('credits')).toBeVisible();
    },
  },
  {
    name: 'search',
    hash: 't=1500&s=200&lang=en',
    prepare: async (page, info) => {
      if (isMobile(info)) await page.getByTestId('search-toggle').click();
      const input = page.getByTestId('search-input');
      await expect(input).toBeVisible();
      await input.fill('mil');
      await expect(page.getByTestId('search-list')).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 });
    },
  },
];

/** The axe pass: every violation of the tags, plus the named rules. */
async function axeFindings(page: Page): Promise<Finding[]> {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).options({ rules: Object.fromEntries(RULES.map((id) => [id, { enabled: true }])) }).analyze();
  return violations.map((v) => ({
    criterion: `axe ${v.id} (${v.tags.filter((t) => /^wcag\d{3,}$/.test(t)).join(', ') || 'best practice'})`,
    severity: v.impact === 'critical' || v.impact === 'serious' ? 'serious' : v.impact === 'moderate' ? 'moderate' : 'minor',
    what: `${v.help}: ${v.nodes.slice(0, 4).map((n) => n.target.join(' ')).join(' | ')}${v.nodes.length > 4 ? ` (+${v.nodes.length - 4})` : ''}`,
  }));
}

interface Stop {
  name: string;
  /** The outermost landmark that holds the control: header, panel, timeline, map, dialog or the page itself. */
  region: string;
  top: number;
  left: number;
  indicator: boolean;
  obscured: 'no' | 'partly' | 'entirely';
  /** What sits on top of the control when it is obscured. */
  coveredBy: string;
  inViewport: boolean;
}

/** Tabs through the page from its start and describes each stop. Stops when focus returns to the first stop. */
async function tabStops(page: Page): Promise<{ stops: Stop[]; trapped: boolean }> {
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
  });
  const stops: Stop[] = [];
  let first = '';
  let trapped = true;
  for (let i = 0; i < 120; i++) {
    await page.keyboard.press('Tab');
    const stop = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const label =
        el.getAttribute('data-testid') || el.getAttribute('aria-label') || (el.textContent || '').trim().slice(0, 30) || el.tagName.toLowerCase();
      const r = el.getBoundingClientRect();
      // The outermost landmark: nested regions (a list in a panel) must not split one run of focus into two.
      let regionEl: Element | null = null;
      for (let up: Element | null = el.parentElement; up; up = up.parentElement) {
        if (up.matches('header, aside, dialog, [role="dialog"], [data-testid="map-area"], [data-testid="timeline-area"]')) regionEl = up;
      }
      const region = regionEl ? regionEl.getAttribute('data-testid') || regionEl.tagName.toLowerCase() : 'page';
      const cs = getComputedStyle(el);
      const outline = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 1 && cs.outlineColor !== 'rgba(0, 0, 0, 0)';
      const indicator = outline || (cs.boxShadow !== 'none' && cs.boxShadow !== '');
      const inViewport = r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth && r.width > 0 && r.height > 0;
      let hidden = 0;
      const pts: [number, number][] = [
        [r.left + r.width / 2, r.top + r.height / 2],
        [r.left + 2, r.top + 2],
        [r.right - 2, r.top + 2],
        [r.left + 2, r.bottom - 2],
        [r.right - 2, r.bottom - 2],
      ];
      let tested = 0;
      let coveredBy = '';
      for (const [x, y] of pts) {
        if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
        tested++;
        const top = document.elementFromPoint(x, y);
        if (!top || !(el.contains(top) || top.contains(el))) {
          hidden++;
          const named = top?.closest('[data-testid]');
          coveredBy ||= named ? named.getAttribute('data-testid')! : top ? top.tagName.toLowerCase() : 'nothing';
        }
      }
      // A control outside the viewport (focus did not scroll it in) is as hidden as one under other content.
      const obscured = !inViewport || tested === 0 ? 'entirely' : hidden === tested ? 'entirely' : hidden > 0 ? 'partly' : 'no';
      if (!inViewport || tested === 0) coveredBy = 'the edge of the screen';
      return { name: `${label} <${el.tagName.toLowerCase()}>`, region, top: Math.round(r.top), left: Math.round(r.left), indicator, obscured, coveredBy, inViewport };
    });
    if (!stop) continue;
    if (i === 0) first = stop.name + stop.top + stop.left;
    else if (stop.name + stop.top + stop.left === first) {
      trapped = false;
      break;
    }
    stops.push(stop as Stop);
  }
  // Focus leaving the document (to the browser chrome) also ends the loop without a repeat of the first stop.
  if (stops.length < 120) trapped = false;
  return { stops, trapped };
}

function orderFindings(stops: Stop[]): Finding[] {
  // One run of focus per landmark: a landmark that appears in two separate runs is interleaved with another.
  const runs: string[] = [];
  for (const s of stops) if (runs[runs.length - 1] !== s.region) runs.push(s.region);
  // The walk starts wherever focus was and ends where it began after the browser's own chrome: that wrap is not a split.
  if (runs.length > 1 && runs[0] === runs[runs.length - 1]) runs.pop();
  const seen = new Set<string>();
  const out: Finding[] = [];
  for (const r of runs) {
    if (seen.has(r)) out.push({ criterion: '2.4.3 Focus order', severity: 'moderate', what: `focus leaves "${r}" and comes back to it: ${runs.join(' > ')}` });
    seen.add(r);
  }
  return out;
}

/**
 * 1.3.2 and 2.4.3: CSS that shows content in another order than the DOM, so focus and reading order differ from
 * what is seen. Looks for `order` other than 0 and reversed flex directions among the visible elements.
 */
async function cssOrderFindings(page: Page): Promise<Finding[]> {
  const found = await page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('body *')) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || el.getBoundingClientRect().width === 0) continue;
      const name = (e: Element) => e.getAttribute('data-testid') || e.getAttribute('class')?.split(' ')[0] || e.tagName.toLowerCase();
      if (cs.order !== '0') out.push(`${name(el)} order ${cs.order} in ${el.parentElement ? name(el.parentElement) : 'root'}`);
      if (cs.flexDirection.endsWith('reverse') && cs.display.includes('flex')) out.push(`${name(el)} flex-direction ${cs.flexDirection}`);
    }
    return out.slice(0, 12);
  });
  return found.length
    ? [{ criterion: '1.3.2 Meaningful sequence / 2.4.3 Focus order', severity: 'serious', what: `CSS reorders the display against the DOM: ${found.join('; ')}` }]
    : [];
}

/** Pointer targets under 24 px (2.5.8), unless a 24 px circle on their centre meets no other target. Inline links in text are exempt. */
async function targetSizeFindings(page: Page): Promise<Finding[]> {
  const bad = await page.evaluate((MIN) => {
    const sel = 'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="option"], [role="tab"], [role="slider"], [tabindex]:not([tabindex="-1"])';
    const els = [...document.querySelectorAll<HTMLElement>(sel)].filter((el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
    });
    // A checkbox or radio with a label is one target with it: the label's box counts, as the label is clickable.
    const boxOf = (el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      const label = el instanceof HTMLInputElement ? el.labels?.[0] : undefined;
      if (!label) return r;
      const l = label.getBoundingClientRect();
      return new DOMRect(Math.min(r.left, l.left), Math.min(r.top, l.top), Math.max(r.right, l.right) - Math.min(r.left, l.left), Math.max(r.bottom, l.bottom) - Math.min(r.top, l.top));
    };
    const rects = els.map((el) => ({ el, r: boxOf(el) }));
    const inlineInText = (el: HTMLElement) => {
      if (el.tagName !== 'A') return false;
      const p = el.closest('p, li, td, dd');
      return !!p && getComputedStyle(el).display === 'inline' && (p.textContent || '').trim().length > (el.textContent || '').trim().length + 3;
    };
    const out: string[] = [];
    for (const { el, r } of rects) {
      if (r.width >= MIN && r.height >= MIN) continue;
      if (inlineInText(el)) continue;
      // The 24 px circle exemption: no other target within MIN/2 + its own reach of the centre.
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const near = rects.find(({ el: o, r: or }) => {
        if (o === el || o.contains(el) || el.contains(o)) return false;
        // Two undersized targets: their 24 px circles must not overlap, so the centres are 24 px apart. A full-size
        // neighbour: its box stays outside the circle, 12 px from the centre.
        if (or.width < MIN || or.height < MIN) return Math.hypot(or.left + or.width / 2 - cx, or.top + or.height / 2 - cy) < MIN;
        const dx = Math.max(or.left - cx, 0, cx - or.right);
        const dy = Math.max(or.top - cy, 0, cy - or.bottom);
        return Math.hypot(dx, dy) < MIN / 2;
      });
      if (!near) continue;
      const label = el.getAttribute('data-testid') || el.getAttribute('aria-label') || (el.textContent || '').trim().slice(0, 30) || el.tagName.toLowerCase();
      out.push(`${label} <${el.tagName.toLowerCase()}> ${Math.round(r.width)}x${Math.round(r.height)} at (${Math.round(r.left)}, ${Math.round(r.top)}), another target too close: ${near.el.getAttribute('data-testid') || near.el.tagName.toLowerCase()}`);
    }
    return out;
  }, MIN_TARGET);
  return bad.map((what) => ({ criterion: '2.5.8 Target size (minimum)', severity: 'serious', what }));
}

/** 1.4.10: at 320 CSS px wide the page scrolls only vertically and no visible control sticks out to the right. */
async function reflowFindings(page: Page): Promise<Finding[]> {
  const size = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForTimeout(400);
  const read = () => page.evaluate(() => {
    const doc = document.scrollingElement as HTMLElement;
    const wide: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [role="slider"], h1, h2, h3, p, [role="listbox"]')) {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden' || cs.display === 'none') continue;
      if (r.right > innerWidth + 1 || r.left < -1) {
        wide.push(`${el.getAttribute('data-testid') || el.getAttribute('aria-label') || (el.textContent || '').trim().slice(0, 24) || el.tagName.toLowerCase()} x ${Math.round(r.left)}..${Math.round(r.right)}`);
      }
    }
    return { scrollW: doc.scrollWidth, clientW: doc.clientWidth, wide: wide.slice(0, 8) };
  });
  // The timeline draws again for the new width a moment later, and a loaded machine can take seconds: a finding counts when it stays.
  let res = await read();
  for (const end = Date.now() + 10_000; (res.wide.length || res.scrollW > res.clientW + 1) && Date.now() < end; res = await read()) await page.waitForTimeout(250);
  if (size) await page.setViewportSize(size);
  const out: Finding[] = [];
  if (res.scrollW > res.clientW + 1) out.push({ criterion: '1.4.10 Reflow', severity: 'serious', what: `at 320 px the page scrolls sideways: scrollWidth ${res.scrollW} > ${res.clientW}` });
  if (res.wide.length) out.push({ criterion: '1.4.10 Reflow', severity: 'serious', what: `at 320 px these sit outside the viewport: ${res.wide.join('; ')}` });
  return out;
}

test.beforeEach(({ page: _page }, info) => {
  test.skip(info.project.name === 'desktop-gpu', 'the audit runs on desktop and mobile; desktop-gpu runs the budgets');
});

for (const view of VIEWS) {
  test(`${view.name} meets WCAG 2.2 AA`, async ({ page }, info) => {
    test.skip(view.phoneOnly === true && !isMobile(info), 'a phone size');
    if (view.viewport) await page.setViewportSize(view.viewport);
    await page.goto('about:blank');
    await page.goto(`/#${view.hash}`);
    if (view.cosmos) await expect(page.getByTestId('cosmos')).toBeVisible();
    else await mapIdle(page);
    await view.prepare?.(page, info);
    await page.waitForTimeout(300);

    const findings: Finding[] = [...(await axeFindings(page))];
    const { stops, trapped } = await tabStops(page);
    if (trapped) findings.push({ criterion: '2.1.2 No keyboard trap', severity: 'serious', what: 'focus did not leave the page in 120 Tab presses' });
    findings.push(...orderFindings(stops));
    for (const s of stops) {
      if (!s.indicator) findings.push({ criterion: '2.4.7 Focus visible', severity: 'serious', what: `"${s.name}" in "${s.region}" has no outline or shadow when focused` });
      if (s.obscured === 'entirely') findings.push({ criterion: '2.4.11 Focus not obscured (minimum)', severity: 'serious', what: `"${s.name}" in "${s.region}" is entirely covered by "${s.coveredBy}" when focused` });
      else if (s.obscured === 'partly') findings.push({ criterion: '2.4.11 Focus not obscured (minimum)', severity: 'minor', what: `"${s.name}" in "${s.region}" is partly covered by "${s.coveredBy}" when focused` });
    }
    if (view.name.startsWith('panel-event') || view.name === 'credits' || view.cosmos) {
      mkdirSync('test-results/shots', { recursive: true });
      await page.screenshot({ path: `test-results/shots/wcag-${info.project.name}-${view.name}.png` });
    }
    findings.push(...(await cssOrderFindings(page)));
    findings.push(...(await targetSizeFindings(page)));
    findings.push(...(await reflowFindings(page)));

    mkdirSync('test-results/wcag', { recursive: true });
    writeFileSync(`test-results/wcag/${info.project.name}-${view.name}.json`, JSON.stringify({ view: view.name, project: info.project.name, stops: stops.length, findings }, null, 2));
    expect(stops.length, 'the tab run found no control').toBeGreaterThan(0);
    // Every axe violation and every serious script finding fails; a partly covered focus (minor) is reported only.
    expect(findings.filter((f) => f.severity === 'serious' || f.criterion.startsWith('axe ')).map((f) => `${f.criterion}: ${f.what}`)).toEqual([]);
  });
}

test('phone: an open sheet hides the map controls, and focus on one moves to the sheet handle (2.4.11)', async ({ page }, info) => {
  test.skip(!isMobile(info), 'the sheet is a phone layout');
  await page.goto('about:blank');
  await page.goto('/#t=1500&s=200&lang=en');
  await mapIdle(page);
  const controls = page.getByTestId('map-controls');
  const toggle = page.getByTestId('panel-toggle');
  await expect(controls).toBeVisible();
  await page.getByTestId('projection-flat').focus();
  // Opened without a click, as a search pick or a map tap opens it: the page did not move focus itself.
  await toggle.evaluate((el: HTMLElement) => el.click());
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(controls).toBeHidden();
  await expect(page.getByTestId('map-attribution')).toBeHidden();
  await expect(toggle).toBeFocused();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(controls).toBeVisible();
  await expect(page.getByTestId('map-attribution')).toBeVisible();
});
