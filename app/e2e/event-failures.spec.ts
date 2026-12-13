import { expect, test, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { jump, mapIdle, pageErrors, setDate, shot } from './map-helpers';

/**
 * Issue #59: events that fail to load, and a cache that drops events (design 2 "Empty, failed and
 * limited states", 3.7 "Cache"; AC-24, AC-28, INV-3). On the real fixture build (`npm run data:fixtures`).
 * At 1550 with a 200-year window the focus window 1545–1555 needs one regular chunk, `1500-1585`, and the
 * era's long-items chunk. The worker's requests are failed with a context route, which catches them.
 */

const FAILED_KEY = '1500-1585';
const FAILED_PATH = `events/${FAILED_KEY}.json`;
const EVENTS = '**/data/events/**';

type Load = { index: string; ready: boolean; partial: boolean; chunks: { key: string; role: string; state: string }[] };
type Marker = { id: string };

/** Records every event file the page or its worker asks for; fails those in `blocked`. */
async function watchEvents(context: BrowserContext, blocked: Set<string>): Promise<string[]> {
  const requests: string[] = [];
  await context.route(EVENTS, (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/data\//, '');
    requests.push(path);
    return blocked.has(path) ? route.abort('failed') : route.continue();
  });
  return requests;
}

const load = (page: Page) => page.evaluate(() => (window.__events?.load ?? null) as Load | null);
const markers = (page: Page) => page.evaluate(() => (window.__events?.markers ?? []).map((m) => ({ id: m.id })) as Marker[]);
const notice = (page: Page) => page.getByTestId('events-notice');
const retry = (page: Page) => page.getByTestId('events-notice-retry');

async function openAt(page: Page, hash: string, openPanel = true): Promise<void> {
  await page.goto(`/#${hash}`);
  await mapIdle(page);
  await page.waitForFunction(() => !!window.__events, null, { timeout: 30_000 });
  if (!openPanel) return;
  await page.getByTestId('panel-toggle').click();
  await expect(page.getByTestId('panel-toggle')).toHaveAttribute('aria-expanded', 'true');
}

/** The IDs in one served chunk. */
async function chunkIds(page: Page, path: string): Promise<Set<string>> {
  const doc = (await (await page.request.get(`/data/${path}`)).json()) as { records: { id: string }[] };
  return new Set(doc.records.map((r) => r.id));
}

/** Screenshots in English and Italian; `testId`'s text must be `key` in each catalogue. */
async function shotsEnIt(page: Page, info: TestInfo, name: string, check: () => Promise<void>, checkIt: () => Promise<void>): Promise<void> {
  await check();
  await shot(page, info, `${name}-en`);
  await page.getByTestId('lang-it').click();
  await checkIt();
  await shot(page, info, `${name}-it`);
  await page.getByTestId('lang-en').click();
  await check();
}

test('a blocked chunk shows "could not be loaded" with Retry, never the empty text; Retry reloads only it (AC-24)', async ({ page, context }, info) => {
  const errors = pageErrors(page);
  const blocked = new Set([FAILED_PATH]);
  const requests = await watchEvents(context, blocked);
  await openAt(page, 't=1550&s=200&lang=en');
  await expect.poll(async () => (await load(page))?.chunks.find((c) => c.key === FAILED_KEY)?.state).toBe('failed');

  await expect(notice(page)).toContainText(en['events.failed']);
  await expect(retry(page)).toHaveText(en['events.retry']);
  await expect(page.getByTestId('events-empty')).toHaveCount(0);
  await expect(page.getByTestId('panel')).not.toContainText(en['events.empty']);
  // One polite live region, outside the panel body, says it; #12's notice is not a second one. Retry is
  // outside the region and at least 44 × 44 px.
  const region = page.getByTestId('events-announce');
  await expect(region).toHaveAttribute('aria-live', 'polite');
  await expect(region).toHaveText(en['events.failed']);
  await expect(page.getByTestId('panel').locator('.panel-body [aria-live]')).toHaveCount(0);
  await expect(region.getByTestId('events-notice-retry')).toHaveCount(0);
  const box = (await retry(page).boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
  await shotsEnIt(
    page,
    info,
    'event-failures-failed',
    () => expect(notice(page)).toContainText(en['events.failed']),
    async () => {
      await expect(notice(page)).toContainText(it['events.failed']);
      await expect(retry(page)).toHaveText(it['events.retry']);
    },
  );
  const failedIds = await chunkIds(page, FAILED_PATH);
  expect((await markers(page)).some((m) => failedIds.has(m.id))).toBe(false);

  // Retry with the network back: only the failed chunk is asked for again, and its markers appear.
  blocked.clear();
  const before = requests.length;
  await retry(page).click();
  await expect(notice(page)).toHaveCount(0);
  await expect(page.getByTestId('panel-here')).toBeFocused();
  await expect.poll(async () => (await markers(page)).some((m) => failedIds.has(m.id)), { timeout: 30_000 }).toBe(true);
  expect(requests.slice(before)).toEqual([FAILED_PATH]);
  await expect(page.getByTestId('events-empty')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('with the panel closed a failure marks its handle; opening the panel shows the notice with Retry (INV-3)', async ({ page, context }, info) => {
  const errors = pageErrors(page);
  await watchEvents(context, new Set([FAILED_PATH]));
  await openAt(page, 't=1550&s=200&lang=en', false);
  const toggle = page.getByTestId('panel-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('events-mark')).toBeVisible();
  // Its name carries the failure, and the mark is a glyph, not a colour alone.
  await expect(toggle).toHaveAccessibleName(new RegExp(en['events.failed'].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  await expect(page.getByTestId('events-mark').locator('[aria-hidden="true"]')).toHaveText('!');
  await expect(page.getByTestId('events-announce')).toHaveText(en['events.failed']);
  await shot(page, info, 'event-failures-closed-en');

  await toggle.click();
  await expect(notice(page)).toContainText(en['events.failed']);
  await expect(retry(page)).toBeVisible();
  expect(errors).toEqual([]);
});

test('a failure stays shown while the date moves off the failed chunk, until Retry', async ({ page, context }, info) => {
  const errors = pageErrors(page);
  await watchEvents(context, new Set([FAILED_PATH]));
  await openAt(page, 't=1550&s=200&lang=en');
  await expect(notice(page)).toBeVisible();
  // Record every time the notice leaves the page.
  await page.evaluate(() => {
    const w = window as unknown as { __noticeGone: number };
    w.__noticeGone = 0;
    new MutationObserver(() => {
      if (!document.querySelector('[data-testid="events-notice"]')) w.__noticeGone++;
    }).observe(document.body, { childList: true, subtree: true, attributes: true });
  });

  if (info.project.name === 'mobile') {
    await setDate(page, '1600');
  } else {
    // Drag the axis a quarter of its width to the left: the date moves a quarter of the window, to 1600.
    const axis = (await page.getByTestId('timeline-axis').boundingBox())!;
    const y = axis.y + axis.height / 2;
    await page.mouse.move(axis.x + axis.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(axis.x + axis.width / 4, y, { steps: 12 });
    await page.mouse.up();
  }
  // The focus window left the failed chunk: the loader no longer counts it as a required chunk.
  await expect.poll(async () => (await load(page))?.chunks.some((c) => c.key === FAILED_KEY && c.role !== 'neighbour') ?? true).toBe(false);
  await expect.poll(async () => (await load(page))?.ready).toBe(true);
  await expect(notice(page)).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __noticeGone: number }).__noticeGone)).toBe(0);
  expect(errors).toEqual([]);
});

test('with every chunk loaded and nothing in view, "Here" says it has nothing, in the gap-in-the-data words, while "Meanwhile" lists the rest (#154)', async ({ page, context }, info) => {
  // Before #154 this view showed the shared empty-data text, because no marker was drawn. The panel now
  // lists the window's events off screen under "Meanwhile", so the window is not empty: the shared text
  // needs no marker and both lists empty (design 2, the approved #154 plan), and "Here" says its own.
  const errors = pageErrors(page);
  const requests = await watchEvents(context, new Set());
  await openAt(page, 't=1550&s=200&lang=en');
  // Mid-Pacific: no event of the fixture build lies there.
  await jump(page, [-140, -20], 5);
  await expect.poll(async () => {
    const l = await load(page);
    return !!l && l.ready && !l.partial && (await markers(page)).length === 0;
  }, { timeout: 30_000 }).toBe(true);
  expect(requests).toContain(FAILED_PATH);
  // TRU-04: the text says the gap is in the data, never that nothing happened.
  expect(en['lists.here.empty']).toContain('That is a gap in the data, not proof that nothing happened.');
  expect(it['lists.here.empty']).toContain('È una lacuna nei dati, non la prova che non sia successo nulla.');
  await shotsEnIt(
    page,
    info,
    'event-failures-here-empty',
    () => expect(page.getByTestId('list-here-empty')).toHaveText(en['lists.here.empty']),
    () => expect(page.getByTestId('list-here-empty')).toHaveText(it['lists.here.empty']),
  );
  await expect(page.getByTestId('list-meanwhile').getByTestId('list-row').first()).toBeVisible();
  await expect(page.getByTestId('events-empty')).toHaveCount(0);
  await expect(notice(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('with every chunk loaded and no event anywhere in the window, the panel shows the shared empty-data text', async ({ page }, info) => {
  const errors = pageErrors(page);
  // 1000 BCE: no chunk of the fixture build holds that year, so no marker and neither list has a row.
  await openAt(page, 't=-1000&s=200&lang=en&c=10,48&z=4');
  await expect.poll(async () => {
    const l = await load(page);
    return !!l && l.ready && !l.partial && (await markers(page)).length === 0;
  }, { timeout: 30_000 }).toBe(true);
  await shotsEnIt(
    page,
    info,
    'event-failures-empty',
    () => expect(page.getByTestId('events-empty')).toHaveText(en['events.empty']),
    () => expect(page.getByTestId('events-empty')).toHaveText(it['events.empty']),
  );
  await expect(page.getByTestId('list-row')).toHaveCount(0);
  await expect(page.getByTestId('list-here-empty')).toHaveCount(0);
  await expect(notice(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('with the cache forced to 1 MB the panel says partial and the page does not crash (AC-28)', async ({ page }, info) => {
  const errors = pageErrors(page);
  await page.addInitScript(() => {
    window.__dioramaCacheLimit = 1024 * 1024;
  });
  await openAt(page, 't=1550&s=200&lang=en');
  await expect.poll(async () => (await load(page))?.partial, { timeout: 30_000 }).toBe(true);
  await expect.poll(async () => (await markers(page)).length).toBeGreaterThan(0);
  await shotsEnIt(
    page,
    info,
    'event-failures-partial',
    () => expect(page.getByTestId('events-partial')).toHaveText(en['events.partial']),
    () => expect(page.getByTestId('events-partial')).toHaveText(it['events.partial']),
  );
  await expect(notice(page)).toHaveCount(0);
  await expect(page.getByTestId('events-empty')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('without the test hook the cache is not limited: the same view is complete', async ({ page }) => {
  await openAt(page, 't=1550&s=200&lang=en');
  await expect.poll(async () => (await load(page))?.ready, { timeout: 30_000 }).toBe(true);
  expect((await load(page))?.partial).toBe(false);
  await expect(page.getByTestId('events-partial')).toHaveCount(0);
});
