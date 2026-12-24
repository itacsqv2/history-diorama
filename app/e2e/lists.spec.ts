import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { axePanel, listsFilled, onScreen, openPanel, replyLists, shownRows } from './lists-helpers';
import { jump, mapIdle, pageErrors, shot } from './map-helpers';

/**
 * Issue #154: the "here" and "meanwhile" panels on the real fixture build (`npm run data:fixtures`), on
 * desktop and mobile. Journey step 7 (`journey.spec.ts`) covers the balance and the fly with AC-2; this
 * file covers the region rule end to end (AC-19), the zoom 3 crossing, the failure states with Retry,
 * the keyboard, events off and axe. Screenshots go to test-results/shots/.
 */

type Lang = 'en' | 'it';
const catalogues: Record<Lang, Record<string, string>> = { en, it };

test.beforeEach(({ page: _page }, info) => {
  test.skip(info.project.name === 'desktop-gpu', 'the panels are proven on desktop and mobile; desktop-gpu runs the budgets');
});

const GRID_ROUTE = '**/data/regions.json';

/** Waits until the page has applied a reply whose query is at the zoom side `below3` of 3. */
async function replyAtZoom(page: Page, below3: boolean): Promise<void> {
  await expect
    .poll(async () => {
      const z = await page.evaluate(() => (window as unknown as { __engine?: { reply: { query: { zoom: number } } | null } }).__engine?.reply?.query.zoom ?? -1);
      return z >= 0 && (below3 ? z < 3 : z >= 3);
    }, { timeout: 30_000 })
    .toBe(true);
}

for (const projection of ['globe', 'flat'] as const) {
  test(`AC-19: a mid-Atlantic centre below zoom 3 lists Northern America as "here" and only other regions as "meanwhile" (${projection})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    await page.goto(`/#t=1500&lang=en&p=${projection}&c=-40,30&z=2`);
    await mapIdle(page);
    // The centre is at sea: the grid gives the nearest region, as the pipeline does (#148).
    await expect(page.getByTestId('panel-area')).toHaveText(en['region.northern-america'], { timeout: 30_000 });
    await shot(page, info, `lists-mid-atlantic-collapsed-${projection}`);
    await openPanel(page);
    await expect(page.getByTestId('list-here-area')).toHaveText(en['region.northern-america']);
    await expect(page.getByTestId('list-meanwhile-area')).toHaveText(en['lists.area.otherRegions']);
    await listsFilled(page);
    const { area, region } = await replyLists(page);
    expect(region).toBe('northern-america');
    expect(area).toEqual({ kind: 'region', region: 'northern-america' });
    for (const r of await shownRows(page, 'here')) expect(r.region, r.id).toBe('northern-america');
    for (const r of await shownRows(page, 'meanwhile')) expect(r.region, r.id).not.toBe('northern-america');
    await shot(page, info, `lists-mid-atlantic-${projection}`);
    expect(errors).toEqual([]);
  });
}

test('a wrapped line of a row\'s meta never starts with the "·" separator (#209)', async ({ page }, info) => {
  await page.goto('/#lang=en&t=1500&s=200');
  await mapIdle(page);
  await openPanel(page);
  await listsFilled(page);
  const rows = page.getByTestId('list-row').first();
  await expect(rows).toBeVisible();
  await shot(page, info, 'lists-meta-wrap');
  // Narrow every meta line so each one wraps, then read what starts each line.
  const starts = await page.evaluate(() => {
    const out: string[] = [];
    for (const meta of document.querySelectorAll<HTMLElement>('.list-row-meta')) {
      meta.style.width = '110px';
      let top = -1;
      for (const item of meta.querySelectorAll<HTMLElement>(':scope > span')) {
        const t = Math.round(item.getBoundingClientRect().top);
        if (t > top && top !== -1) {
          out.push(`${getComputedStyle(item, '::before').content}|${(item.textContent || '').trim().slice(0, 12)}`);
        }
        top = t;
      }
    }
    return out;
  });
  expect(starts.length, 'the narrowed rows wrap, so the check looks at line starts').toBeGreaterThan(0);
  expect(starts.filter((s) => !s.startsWith('none|') && !s.startsWith('normal|'))).toEqual([]);
});

test('the collapsed handle names a long area and keeps its height, clear of the map attribution (#154, D4)', async ({ page }, info) => {
  // Libya at zoom 2: "Asia occidentale e Nord Africa", the longest Italian region name.
  await page.goto('/#t=1500&lang=it&p=flat&c=15,25&z=2');
  await mapIdle(page);
  const area = page.getByTestId('panel-area');
  await expect(area).toHaveText(it['region.west-asia-north-africa'], { timeout: 30_000 });
  const handle = await page.getByTestId('panel-toggle').boundingBox();
  const credits = await page.locator('.map-attribution > button').boundingBox();
  expect(handle && credits, 'the handle and the Credits button are on screen').toBeTruthy();
  // The handle keeps its 44 px (#62's layout) and never covers the Credits button: on a phone the
  // attribution sits just above the handle, on a desktop the panel is top right and the attribution
  // bottom left.
  expect(handle!.height).toBeLessThanOrEqual(45);
  const apart =
    credits!.y + credits!.height <= handle!.y ||
    handle!.y + handle!.height <= credits!.y ||
    credits!.x + credits!.width <= handle!.x ||
    handle!.x + handle!.width <= credits!.x;
  expect(apart, 'the handle and the Credits button do not overlap').toBe(true);
  // The full name stays the button's accessible name, even where a phone clips it with an ellipsis.
  await expect(page.getByTestId('panel-toggle')).toHaveAccessibleName(new RegExp(it['region.west-asia-north-africa']));
  if (info.project.name === 'mobile') {
    const clipped = await area.evaluate((el) => el.scrollWidth > el.clientWidth);
    console.log(`[lists ${info.project.name}] long area clipped: ${clipped}`);
  }
  await shot(page, info, 'lists-handle-long-area-it');
});

test('crossing zoom 3 switches "here" from the centre\'s region to the view, and back', async ({ page }) => {
  await page.goto('/#t=1500&lang=en&p=flat&c=10,48&z=2.9');
  await mapIdle(page);
  await openPanel(page);
  await expect(page.getByTestId('list-here-area')).toHaveText(en['region.europe'], { timeout: 30_000 });
  await jump(page, [10, 48], 3.1);
  await replyAtZoom(page, false);
  await expect(page.getByTestId('list-here-area')).toHaveText(en['lists.area.view']);
  await expect(page.getByTestId('list-meanwhile-area')).toHaveText(en['lists.area.offView']);
  await expect(page.getByTestId('panel-area')).toHaveText(en['lists.area.view']);
  await listsFilled(page);
  const { area, here, meanwhile } = await replyLists(page);
  expect(area).toEqual({ kind: 'view' });
  for (const r of here) expect(await onScreen(page, r.lon, r.lat), r.id).toBe(true);
  for (const r of meanwhile) expect(await onScreen(page, r.lon, r.lat), r.id).toBe(false);
  await jump(page, [10, 48], 2.9);
  await replyAtZoom(page, true);
  await expect(page.getByTestId('list-here-area')).toHaveText(en['region.europe']);
});

test('when the focused row leaves its list, focus goes to the list heading, never the page, also when the list empties', async ({ page }) => {
  const errors = pageErrors(page);
  const focusedId = () => page.evaluate(() => document.activeElement?.getAttribute('data-id') ?? null);
  await page.goto('/#lang=en&p=flat&t=1550&s=200&c=10,48&z=4');
  await mapIdle(page);
  await openPanel(page);
  await listsFilled(page);

  // A "meanwhile" row leaves its list while the list keeps rows: the camera moves onto the row's own
  // point, so the row becomes a "here" row.
  const first = page.getByTestId('list-meanwhile').getByTestId('list-row').first();
  const id = await first.getAttribute('data-id');
  const wire = (await replyLists(page)).meanwhile.find((r) => r.id === id);
  expect(wire, 'the focused row is in the reply').toBeTruthy();
  await first.focus();
  expect(await focusedId()).toBe(id);
  await jump(page, [wire!.lon, wire!.lat], 5);
  await expect.poll(async () => (await shownRows(page, 'meanwhile')).some((r) => r.id === id), { timeout: 30_000 }).toBe(false);
  await expect(page.getByTestId('list-meanwhile').getByTestId('list-row').first()).toBeVisible();
  await expect(page.getByTestId('panel-meanwhile')).toBeFocused();

  // A "here" row leaves and its list empties: mid-Pacific, where the fixture build has no event.
  await jump(page, [10, 48], 4);
  const here = page.getByTestId('list-here').getByTestId('list-row').first();
  await expect(here).toBeVisible({ timeout: 30_000 });
  await here.focus();
  await jump(page, [-140, -20], 5);
  await expect(page.getByTestId('list-here-empty')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('list-here')).toHaveCount(0);
  await expect(page.getByTestId('panel-here')).toBeFocused();
  expect(errors).toEqual([]);
});

for (const lang of ['en', 'it'] as const) {
  const c = catalogues[lang];

  test(`a failed region grid shows the notice with Retry below zoom 3 and never guesses a region; the view still works from zoom 3; Retry recovers (${lang})`, async ({ page }, info) => {
    let fail = true;
    let requests = 0;
    await page.route(GRID_ROUTE, (route) => {
      requests++;
      return fail ? route.fulfill({ status: 500, body: 'test failure' }) : route.fallback();
    });
    await page.goto(`/#t=1500&lang=${lang}&p=flat&c=10,48&z=2`);
    await mapIdle(page);
    // The handle carries the failure mark while the panel is closed (INV-3), and names no area.
    await expect(page.getByTestId('events-mark')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('panel-area')).toHaveCount(0);
    await openPanel(page);
    await expect(page.getByTestId('events-notice')).toContainText(c['events.failed']);
    await expect(page.getByTestId('list-row')).toHaveCount(0);
    await expect(page.getByTestId('list-meanwhile-partial')).toHaveText(c['lists.partial']);
    await expect(page.getByTestId('events-empty')).toHaveCount(0);
    expect((await replyLists(page)).region).toBeNull();
    await axePanel(page);
    await shot(page, info, `lists-grid-failed-${lang}`);

    // From zoom 3 the lists use the view and need no grid.
    await jump(page, [10, 48], 4);
    await replyAtZoom(page, false);
    await expect(page.getByTestId('events-notice')).toHaveCount(0);
    await listsFilled(page);

    // Back below zoom 3 the notice returns; Retry loads the grid again and the lists fill.
    await jump(page, [10, 48], 2);
    await replyAtZoom(page, true);
    await expect(page.getByTestId('events-notice')).toBeVisible();
    fail = false;
    const before = requests;
    await page.getByTestId('events-notice-retry').click();
    await listsFilled(page);
    expect(requests).toBeGreaterThan(before);
    await expect(page.getByTestId('list-here-area')).toHaveText(c['region.europe']);
    await expect(page.getByTestId('events-mark')).toHaveCount(0);
    // Focus goes to the "Here" heading when the notice closes, never to the page (#59).
    await expect(page.getByTestId('panel-here')).toBeFocused();
  });

  test(`a failed event chunk marks "Meanwhile" partial and shows one notice (${lang})`, async ({ page }, info) => {
    await page.route('**/data/events/1500-*.json', (route) => route.fulfill({ status: 500, body: 'test failure' }));
    await page.goto(`/#t=1500&lang=${lang}&p=flat&c=10,48&z=2`);
    await mapIdle(page);
    await openPanel(page);
    await expect(page.getByTestId('events-notice')).toHaveCount(1, { timeout: 30_000 });
    await expect(page.getByTestId('events-notice')).toBeVisible();
    await expect(page.getByTestId('list-meanwhile-partial')).toHaveText(c['lists.partial']);
    await axePanel(page);
    await shot(page, info, `lists-chunk-failed-${lang}`);
  });

  test(`the lists pass axe with rows, and a row is reached and picked with the keyboard (${lang})`, async ({ page }, info) => {
    await page.goto(`/#t=1500&lang=${lang}&p=globe&c=10,48&z=2.5`);
    await mapIdle(page);
    await openPanel(page);
    await listsFilled(page);
    await axePanel(page);
    await shot(page, info, `lists-open-${lang}`);
    // Tab from the "Here" heading reaches the first row; Enter picks it and focus moves to its title.
    await page.getByTestId('panel-here').focus();
    const first = page.getByTestId('list-here').getByTestId('list-row').first();
    for (let i = 0; i < 5 && !(await first.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
    await expect(first).toBeFocused();
    const id = await first.getAttribute('data-id');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('event-title')).toBeFocused({ timeout: 30_000 });
    // `sel` is queued when the detail has loaded (the commit that focuses the title) and written by the URL writer's timer, at most 150 ms later.
    await expect.poll(() => page.evaluate(() => decodeURIComponent(window.location.hash)), { timeout: 5_000 }).toContain(`sel=${id}`);
  });

  test(`with events turned off the lists say so and name no area (${lang})`, async ({ page }) => {
    await page.goto(`/#t=1500&lang=${lang}&l=-events&c=10,48&z=2`);
    await mapIdle(page);
    await expect(page.getByTestId('panel-area')).toHaveCount(0);
    await openPanel(page);
    await expect(page.getByTestId('list-here-off')).toHaveText(c['lists.eventsOff']);
    await expect(page.getByTestId('list-meanwhile-off')).toHaveText(c['lists.eventsOff']);
    await expect(page.getByTestId('list-row')).toHaveCount(0);
  });
}
