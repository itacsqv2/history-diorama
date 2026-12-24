import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { hashKey, onScreen } from './lists-helpers';
import { camera, mapIdle, pageErrors, shot } from './map-helpers';

/**
 * Issue #155: the search UI on the fixture build (`npm run data:fixtures`), on desktop and mobile, in
 * English and Italian (PRD-SRC-01, SRC-02, design 3.8). It proves:
 * - no `search/` request on load or on focus, and one bucket per first letter;
 * - "Firenze", "Milano", "orabi" (a routed bucket: the fixture build has no such name) and a digit-led
 *   name next to "Go to <date>";
 * - what a pick does per kind: the date, the window, the camera (zoom kept) and `sel`;
 * - the failed state with Retry, and an offline condition;
 * - the keyboard model and axe, the failed state included.
 * Screenshots go to test-results/shots/.
 */

type Lang = 'en' | 'it';
const catalogues: Record<Lang, Record<string, string>> = { en, it };

interface Entry {
  id: string;
  k: number;
  n: Record<string, string>;
  alt?: string[];
  f?: number;
  t?: number;
  p?: number;
  x?: [number, number];
}

const BUCKETS = [...'abcdefghijklmnopqrstuvwxyz', '0', '_'];

test.beforeEach(({ page: _page }, info) => {
  test.skip(info.project.name === 'desktop-gpu', 'search is proven on desktop and mobile; desktop-gpu runs the budgets');
});

const isMobile = (info: TestInfo) => info.project.name === 'mobile';

/** The longitude opposite `lon`, so the item starts out of view, on the far side of the globe. */
const antipode = (lon: number) => ((lon + 360) % 360) - 180;

/** Every request for a search bucket the page makes, by bucket key, in order. */
function searchRequests(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', (r) => {
    const m = /\/data\/search\/([^/]+)\.json$/.exec(new URL(r.url()).pathname);
    if (m) seen.push(m[1]);
  });
  return seen;
}

/** The records of a served bucket, read outside the page so the page's request log does not see it. */
async function bucket(page: Page, key: string): Promise<Entry[]> {
  const res = await page.request.get(`/data/search/${key}.json`);
  expect(res.ok(), `search/${key}.json is served`).toBe(true);
  return ((await res.json()) as { records: Entry[] }).records;
}

/** The first record of the served index that `test` accepts, with its bucket. */
async function findRecord(page: Page, test: (e: Entry) => boolean): Promise<Entry | null> {
  for (const key of BUCKETS) {
    const found = (await bucket(page, key)).find(test);
    if (found) return found;
  }
  return null;
}

/** The search field, opened first on the phone. */
async function field(page: Page, info: TestInfo) {
  if (isMobile(info)) await page.getByTestId('search-toggle').click();
  const input = page.getByTestId('search-input');
  await expect(input).toBeVisible();
  return input;
}

async function open(page: Page, hash: string) {
  await page.goto(`/#${hash}`);
  await mapIdle(page);
}

/** Waits until the options answer the text now in the field (the list is no longer busy). */
async function answered(page: Page): Promise<void> {
  await expect(page.getByTestId('search-list')).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 });
}

const optionIds = (page: Page) => page.getByTestId('search-option').evaluateAll((els) => els.map((el) => el.getAttribute('data-id')));

/** No axe violation in the search box and its popup. */
async function axeSearch(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include('[data-testid="search"]').analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
}

/** A routed bucket holding `records` only. */
function serveBucket(page: Page, key: string, records: Entry[]) {
  return page.route(`**/data/search/${key}.json`, (route) =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ kind: 'SearchEntry', schemaVersion: 1, records }) }),
  );
}

for (const lang of ['en', 'it'] as const) {
  test(`"Firenze" loads one bucket, none on load or focus, and lists both Florentine records (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    const requests = searchRequests(page);
    await open(page, `t=1500&lang=${lang}`);
    const input = await field(page, info);
    await input.focus();
    // Focus alone loads nothing: the first letter is not known yet.
    await page.waitForTimeout(300);
    expect(requests).toEqual([]);
    await input.pressSequentially('Firenze', { delay: 40 });
    await answered(page);
    const ids = await optionIds(page);
    expect(ids).toEqual(expect.arrayContaining(['wd:Q148540', 'wd:Q2252973']));
    expect(requests).toEqual(['f']);
    await expect(input).toHaveAttribute('aria-expanded', 'true');
    const active = await input.getAttribute('aria-activedescendant');
    expect(active).toBeTruthy();
    await expect(page.locator(`[id="${active}"]`)).toHaveAttribute('aria-selected', 'true');
    // The count is announced once the typing pauses.
    await expect(page.getByTestId('search-announce')).toHaveText(/\d/);
    await axeSearch(page);
    await shot(page, info, `search-firenze-${lang}`);
    expect(errors).toEqual([]);
  });
}

test('a wrapped line of a result\'s meta never starts with the "·" separator (#209)', async ({ page }, info) => {
  await open(page, 'lang=en&t=1500&s=200');
  const input = await field(page, info);
  await input.fill('mil');
  await answered(page);
  await expect(page.getByTestId('search-option').first()).toBeVisible();
  await shot(page, info, 'search-meta-wrap');
  // Narrow every meta line so each one wraps, then read what starts each line.
  const starts = await page.evaluate(() => {
    const out: string[] = [];
    for (const meta of document.querySelectorAll<HTMLElement>('.search-option-meta')) {
      meta.style.width = '40px';
      let top = -1;
      for (const item of meta.querySelectorAll<HTMLElement>(':scope > span')) {
        const y = Math.round(item.getBoundingClientRect().top);
        if (top !== -1 && y > top) out.push(`${getComputedStyle(item, '::before').content}|${(item.textContent || '').trim().slice(0, 12)}`);
        top = y;
      }
    }
    return out;
  });
  expect(starts.length, 'the narrowed results wrap, so the check looks at line starts').toBeGreaterThan(0);
  expect(starts.filter((s) => !s.startsWith('none|') && !s.startsWith('normal|'))).toEqual([]);
});

test('"Milano" far from its years: the pick moves the date inside them, keeps the zoom and selects the polity (#155, D2 polity rule, D5)', async ({ page }, info) => {
  const milan = (await bucket(page, 'm')).find((e) => e.id === 'wd:Q153529');
  expect(milan, 'the fixture index holds the Duchy of Milan').toBeTruthy();
  // Start on the far side of the globe, so the reveal has to move the map (D5).
  await open(page, `lang=it&t=1900&z=3&c=${antipode(9.19)},-45.46`);
  expect(await onScreen(page, 9.19, 45.46)).toBe(false);
  const before = await camera(page);
  const input = await field(page, info);
  await input.pressSequentially('Milano', { delay: 40 });
  const option = page.locator('[data-testid="search-option"][data-id="wd:Q153529"]');
  await expect(option).toBeVisible();
  await expect(option).toContainText(it['search.kind.polity']);
  await option.click();
  // After its end: the last year before `t`.
  const year = Math.ceil(milan!.t!) - 1;
  await expect.poll(() => hashKey(page, 't')).toBe(String(year));
  await expect.poll(() => hashKey(page, 'sel'), { timeout: 30_000 }).toBe(`wd:Q153529,${year}`);
  await expect(page.getByTestId('polity-name')).toBeFocused();
  await expect(page.getByTestId('polity-name')).toContainText('Ducato di Milano');
  await expect.poll(() => onScreen(page, 9.19, 45.46), { timeout: 15_000 }).toBe(true);
  await mapIdle(page);
  expect((await camera(page)).zoom).toBeCloseTo(before.zoom, 2);
  await shot(page, info, 'search-milano-it');
});

test('"orabi" finds "Aḥmad ʿOrābī" through the browser\'s fold of U+02BF (a routed bucket)', async ({ page }, info) => {
  await serveBucket(page, 'o', [{ id: 'wd:Q4115251', k: 3, n: { en: 'Aḥmad ʿOrābī' }, f: 1841, t: 1911, p: 1 }]);
  await open(page, 't=1500&lang=en');
  const input = await field(page, info);
  await input.pressSequentially('orabi', { delay: 40 });
  await expect(page.getByTestId('search-option')).toHaveCount(1);
  await expect(page.getByTestId('search-option')).toContainText('Aḥmad ʿOrābī');
  await expect(page.getByTestId('search-option')).toContainText(en['search.kind.person']);
});

test('a digit-led name is found next to "Go to <date>", and the date parser never takes the query away (design 3.8)', async ({ page }, info) => {
  const requests = searchRequests(page);
  await serveBucket(page, '0', [{ id: 'wd:Q1', k: 0, n: { en: '1556 Shaanxi earthquake' }, f: 1556.06, p: 1 / 365, x: [109.7, 34.5] }]);
  await open(page, 'lang=en&t=1500');
  const input = await field(page, info);
  await input.pressSequentially('1556 sh', { delay: 40 });
  await expect(page.getByTestId('search-option')).toContainText('1556 Shaanxi earthquake');
  await expect(page.getByTestId('search-date')).toHaveCount(0);
  await input.fill('1556');
  await expect(page.getByTestId('search-date')).toHaveText(en['search.date'].replace('{date}', '1556'));
  await expect(page.getByTestId('search-option')).toContainText('1556 Shaanxi earthquake');
  // The date comes first and is active: Enter goes to it, and selects nothing.
  const options = page.getByRole('option');
  await expect(options.first()).toHaveAttribute('data-testid', 'search-date');
  await input.press('Enter');
  await expect(page.getByTestId('timeline-date')).toHaveText('1556');
  expect(await hashKey(page, 'sel')).toBeNull();
  expect(requests).toEqual(['0']);
});

test('an event far from the date: the pick sets the date to its start, reveals it with the zoom kept and focuses its title', async ({ page }, info) => {
  const event = await findRecord(page, (e) => e.k === 0 && !!e.x && e.f !== undefined && e.f > 1000 && !!e.n.en && (e.p ?? 1) <= 1);
  expect(event, 'the fixture index holds a dated event with a point').toBeTruthy();
  const e = event!;
  await open(page, `lang=en&t=${Math.round(e.f!) + 400 > 2025 ? Math.round(e.f!) - 400 : Math.round(e.f!) + 400}&z=4&c=${antipode(e.x![0])},${-e.x![1]}`);
  const before = await camera(page);
  const input = await field(page, info);
  await input.pressSequentially(e.n.en, { delay: 20 });
  const option = page.locator(`[data-testid="search-option"][data-id="${e.id}"]`);
  await expect(option).toBeVisible();
  await option.click();
  await expect.poll(async () => Number(await hashKey(page, 't'))).toBeCloseTo(e.f!, 4);
  await expect.poll(() => hashKey(page, 'sel')).toBe(e.id.replace('#', '%23'));
  await expect(page.getByTestId('event-title')).toBeFocused();
  await expect.poll(() => onScreen(page, e.x![0], e.x![1]), { timeout: 15_000 }).toBe(true);
  await mapIdle(page);
  expect((await camera(page)).zoom).toBeCloseTo(before.zoom, 2);
  await shot(page, info, 'search-event-en');
});

for (const point of [true, false]) {
  test(`a person ${point ? 'with' : 'without'} a point: the date goes to the death, and the map ${point ? 'moves to it' : 'stays'}`, async ({ page }, info) => {
    const person = await findRecord(page, (e) => e.k === 3 && !!e.x === point && !!e.n.en);
    test.skip(!person, 'the fixture index has no person of this kind');
    const p = person!;
    await open(page, `lang=en&t=1000&z=4&c=${p.x ? `${antipode(p.x[0])},${-p.x[1]}` : '0,0'}`);
    const before = await camera(page);
    const input = await field(page, info);
    await input.pressSequentially(p.n.en, { delay: 20 });
    await page.locator(`[data-testid="search-option"][data-id="${p.id}"]`).click();
    await expect.poll(async () => Number(await hashKey(page, 't'))).toBeCloseTo(p.t!, 4);
    await expect.poll(() => hashKey(page, 'sel')).toBe(p.id);
    await expect(page.getByTestId('event-title')).toBeFocused();
    await mapIdle(page);
    const after = await camera(page);
    if (p.x) await expect.poll(() => onScreen(page, p.x![0], p.x![1])).toBe(true);
    else expect([after.lng, after.lat]).toEqual([before.lng, before.lat]);
    expect(after.zoom).toBeCloseTo(before.zoom, 2);
  });
}

for (const lang of ['en', 'it'] as const) {
  test(`a failed bucket shows the notice with Retry, never the empty text, and Retry recovers (${lang})`, async ({ page }, info) => {
    const c = catalogues[lang];
    let fail = true;
    await page.route('**/data/search/f.json', (route) => (fail ? route.abort() : route.fallback()));
    await open(page, `t=1500&lang=${lang}`);
    const input = await field(page, info);
    await input.pressSequentially('firenze', { delay: 40 });
    await expect(page.getByTestId('search-notice')).toContainText(c['search.failed']);
    await expect(page.getByTestId('search-empty')).toHaveCount(0);
    await axeSearch(page);
    await shot(page, info, `search-failed-${lang}`);
    // Tab goes on to Retry: the popup stays open.
    await input.press('Tab');
    await expect(page.getByTestId('search-notice-retry')).toBeFocused();
    fail = false;
    await page.getByTestId('search-notice-retry').click();
    await expect(page.getByTestId('search-option').first()).toBeVisible();
    await expect(input).toBeFocused();
  });
}

test('a search chunk that fails to load shows the failed notice, and Retry imports it again (#155 review)', async ({ page }, info) => {
  let fail = true;
  const hits: string[] = [];
  // Only the search client chunk: the one that starts the search worker.
  await page.route(/\/assets\/[^/]+\.js$/, async (route) => {
    if (!fail) return route.fallback();
    const response = await route.fetch();
    const body = await response.text();
    if (!body.includes('search.worker')) return route.fulfill({ response, body });
    hits.push(new URL(route.request().url()).pathname);
    return route.abort();
  });
  await open(page, 't=1500&lang=en');
  const input = await field(page, info);
  await input.pressSequentially('firenze', { delay: 40 });
  await expect(page.getByTestId('search-notice')).toContainText(en['search.failed']);
  console.log(`[search ${info.project.name}] aborted chunk: ${hits.join(', ')}`);
  expect(hits.length).toBeGreaterThan(0);
  fail = false;
  await page.getByTestId('search-notice-retry').click();
  await answered(page);
  expect(await optionIds(page)).toEqual(expect.arrayContaining(['wd:Q148540', 'wd:Q2252973']));
});

test('offline: a bucket already loaded still answers; a new one fails with Retry, which works once back online', async ({ page, context }, info) => {
  await open(page, 't=1500&lang=it');
  const input = await field(page, info);
  await input.pressSequentially('firenze', { delay: 40 });
  await expect(page.getByTestId('search-option').first()).toBeVisible();
  await context.setOffline(true);
  await input.fill('fi');
  await expect(page.getByTestId('search-option').first()).toBeVisible();
  await input.fill('milano');
  await expect(page.getByTestId('search-notice')).toContainText(it['search.failed']);
  await context.setOffline(false);
  await page.getByTestId('search-notice-retry').click();
  await expect(page.locator('[data-testid="search-option"][data-id="wd:Q153529"]')).toBeVisible();
});

test('keyboard: Down and Up move, Escape closes then clears (then folds the phone field), Tab closes, Enter picks the first', async ({ page }, info) => {
  await open(page, 't=1500&lang=en');
  const input = await field(page, info);
  await input.pressSequentially('firenze', { delay: 40 });
  await answered(page);
  const options = page.getByRole('option');
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await input.press('ArrowDown');
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
  await input.press('ArrowUp');
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await input.press('ArrowUp'); // wraps to the last
  await expect(options.last()).toHaveAttribute('aria-selected', 'true');
  await input.press('Escape');
  await expect(page.getByTestId('search-popup')).toBeHidden();
  await expect(input).toHaveValue('firenze');
  await input.press('ArrowDown');
  await expect(page.getByTestId('search-popup')).toBeVisible();
  await input.press('Escape');
  await input.press('Escape');
  await expect(input).toHaveValue('');
  if (isMobile(info)) {
    await input.press('Escape');
    await expect(page.getByTestId('search-toggle')).toBeFocused();
    await expect(input).toBeHidden();
    await page.getByTestId('search-toggle').click();
  }
  await input.pressSequentially('firenze', { delay: 40 });
  await answered(page);
  await input.press('Tab');
  await expect(page.getByTestId('search-popup')).toBeHidden();
  await input.focus();
  await input.press('ArrowDown'); // opens the popup on the first option
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  const first = await options.first().getAttribute('data-id');
  await input.press('Enter');
  await expect.poll(() => hashKey(page, 'sel'), { timeout: 30_000 }).toMatch(new RegExp(`^${first!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
});

for (const lang of ['en', 'it'] as const) {
  test(`the empty state and axe on the phone's open field (${lang})`, async ({ page }, info) => {
    await open(page, `t=1500&lang=${lang}`);
    const input = await field(page, info);
    await input.pressSequentially('zzqx', { delay: 40 });
    await expect(page.getByTestId('search-empty')).toHaveText(catalogues[lang]['search.empty'].replace(/\{query\}/, 'zzqx'));
    await expect(input).toHaveAttribute('aria-expanded', 'false');
    await axeSearch(page);
    if (isMobile(info)) {
      await expect(page.locator('.topbar-rest')).toHaveAttribute('inert', '');
      await shot(page, info, `search-field-open-${lang}`);
    }
  });
}

test('recorded, not enforced: the "c" keystroke to the first options, the longest long task and the worker cache', async ({ page }, info) => {
  await open(page, 't=1500&lang=en');
  const input = await field(page, info);
  await page.evaluate(() => {
    const w = window as unknown as { __longest: number };
    w.__longest = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__longest = Math.max(w.__longest, e.duration);
    }).observe({ type: 'longtask', buffered: false });
  });
  const start = Date.now();
  await input.press('c');
  await expect(page.getByTestId('search-option').first()).toBeVisible({ timeout: 30_000 });
  const firstMs = Date.now() - start;
  for (const letter of 'abdef') {
    await input.fill(letter);
    await expect(page.getByTestId('search-popup')).toBeVisible();
    await expect(page.getByTestId('search-loading')).toHaveCount(0, { timeout: 30_000 });
  }
  const { longest, loads } = await page.evaluate(() => ({
    longest: (window as unknown as { __longest: number }).__longest,
    loads: (window as unknown as { __dioramaSearchLoads?: { bucket: string; bytes: number; ms: number; cachedBytes: number }[] }).__dioramaSearchLoads ?? [],
  }));
  console.log(`[search ${info.project.name}] "c" to first options ${firstMs} ms; longest main-thread long task ${longest.toFixed(0)} ms`);
  for (const l of loads) console.log(`[search ${info.project.name}] bucket ${l.bucket}: ${l.bytes} B, parse and fold ${l.ms.toFixed(1)} ms, cache ${l.cachedBytes} B`);
  expect(loads.map((l) => l.bucket)).toEqual(['c', 'a', 'b', 'd', 'e', 'f']);
});
