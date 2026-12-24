import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { camera, jump, mapIdle, pageErrors, politiesAt, setDate, shot } from './map-helpers';

/**
 * Issue #15: the URL hash holds the whole view (design 3.8), a link restores it field by field (AC-12),
 * the map and the timeline never move each other (AC-1, AC-2, INV-1), switching language keeps the view
 * (AC-33), and the globe/flat toggle and full screen work from the keyboard. Desktop and mobile.
 */

test.beforeEach(({ page: _page }, info) => {
  test.skip(info.project.name === 'desktop-gpu', 'URL state is proven on desktop and mobile; desktop-gpu runs the budgets');
});

const ITALY: { center: [number, number]; zoom: number } = { center: [10.25, 45.25], zoom: 5.6 };
/** Longer than the writer's 150 ms interval, so a write that was due has happened. */
const SETTLE_MS = 400;

type MapHandle = { getProjection(): { type: string } | undefined };

const hashOf = (page: Page) => page.evaluate(() => window.location.hash);

/**
 * Whether the link's `c` and `z` match the camera, within the rounding of the hash (5 decimals, 3 for the zoom).
 * The hash writer runs on a 150 ms timer, so a test that expects a new value polls this (#181); a test that
 * checks that nothing changed still waits `SETTLE_MS` first.
 */
async function linkAtCamera(page: Page): Promise<boolean> {
  const hash = await hashOf(page);
  const cam = await camera(page);
  const [lng, lat] = (key(hash, 'c') ?? '').split(',').map(Number);
  return Math.abs(lng - cam.lng) <= 5e-6 && Math.abs(lat - cam.lat) <= 5e-6 && Math.abs(Number(key(hash, 'z')) - cam.zoom) <= 5e-4;
}
const key = (hash: string, k: string) => new URLSearchParams(hash.slice(1)).get(k);
const projection = (page: Page) => page.evaluate(() => (window.__map as unknown as MapHandle).getProjection()?.type ?? 'globe');

/**
 * Presses Tab until `testId` has focus, as a keyboard reader reaches it. The limit is the number of
 * focusable elements on the page plus a margin, so a phone layout with more stops cannot run out.
 */
async function tabTo(page: Page, testId: string): Promise<void> {
  const stops = await page.evaluate(() => document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]').length);
  for (let i = 0; i < stops + 10; i++) {
    if (await page.evaluate((id) => document.activeElement?.getAttribute('data-testid') === id, testId)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Tab never reached ${testId}`);
}

test('a link restores date, window, centre, zoom, projection, language and selection (AC-12)', async ({ page }, info) => {
  const errors = pageErrors(page);
  await page.goto('/#t=1500&s=100&c=10.25,45.25&z=5.6&p=flat&lang=it&sel=wd:Q153529,1500');
  await mapIdle(page);
  await politiesAt(page, 1500);
  await expect(page.getByTestId('timeline-date')).toHaveText('1500');
  await expect(page.getByTestId('timeline-resolution')).toHaveText(it['timeline.res.decades']);
  const cam = await camera(page);
  expect(Math.abs(cam.lng - 10.25)).toBeLessThan(1e-6);
  expect(Math.abs(cam.lat - 45.25)).toBeLessThan(1e-6);
  expect(Math.abs(cam.zoom - 5.6)).toBeLessThan(1e-6);
  expect(await projection(page)).toBe('mercator');
  await expect(page.getByTestId('projection-flat')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('html')).toHaveAttribute('lang', 'it');
  await expect(page.getByTestId('polity-name').getByTestId('polity-name-text')).toHaveText('Ducato di Milano');
  await page.waitForTimeout(SETTLE_MS);
  // The restored selection stays in the link.
  expect(key(await hashOf(page), 'sel')).toBe('wd:Q153529,1500');
  await shot(page, info, 'url-restore-it');
  expect(errors).toEqual([]);
});

test('a link restores an aggregate selection apart from its member row', async ({ page }) => {
  await page.goto('/#t=1500&c=10.25,47&z=4&lang=en&sel=wd:Q12548,1500,agg');
  await mapIdle(page);
  await expect(page.getByTestId('polity-aggregate')).toBeVisible();
  await expect(page.getByTestId('polity-name').getByTestId('polity-name-text')).toHaveText('(Holy Roman Empire)');
});

test('each invalid field falls back to its own default and the valid ones stay (AC-12)', async ({ page }, info) => {
  await page.goto('/#t=abc&s=100&c=999,0&z=5&p=bogus&sel=nope&lang=en');
  await mapIdle(page);
  await expect(page.getByTestId('timeline-date')).toHaveText('2024');
  await expect(page.getByTestId('timeline-resolution')).toHaveText(en['timeline.res.decades']);
  const cam = await camera(page);
  expect(Math.abs(cam.lng - 20)).toBeLessThan(1e-6); // WORLD_CENTER
  expect(Math.abs(cam.lat - 30)).toBeLessThan(1e-6);
  expect(Math.abs(cam.zoom - 5)).toBeLessThan(1e-6);
  expect(await projection(page)).toBe('globe');
  await expect(page.getByTestId('projection-globe')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('polity')).toHaveCount(0);
  // A malformed selection is removed; the other keys keep the reader's text until they change. An invalid
  // p is the default, written back so the link says what the page shows.
  await expect
    .poll(async () => {
      const hash = await hashOf(page);
      return { sel: key(hash, 'sel'), t: key(hash, 't'), p: key(hash, 'p') };
    }, { timeout: 5_000 })
    .toEqual({ sel: null, t: 'abc', p: 'globe' });
  await shot(page, info, 'url-invalid-en');
});

for (const lang of ['en', 'it'] as const) {
  test(`a selection the data cannot resolve is dropped with a notice (${lang})`, async ({ page }, info) => {
    const c = lang === 'en' ? en : it;
    await page.goto(`/#t=1500&lang=${lang}&sel=wd:Q999999999,1500`);
    await mapIdle(page);
    await politiesAt(page, 1500);
    const note = page.getByTestId('polity-unresolved');
    await expect(note).toHaveText(c['polity.unresolved'].replace('{id}', 'wd:Q999999999'));
    await expect(page.getByTestId('panel-toggle')).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(async () => key(await hashOf(page), 'sel'), { timeout: 5_000 }).toBeNull();
    await shot(page, info, `url-unresolved-${lang}`);
  });
}

// #69: a link with a merged polity ID. The fixture build's redirects.json holds the recorded pair
// wd:Q19701754 -> wd:Q12560, the Ottoman Empire, whose fixture rows run from 1395 to 1601.
const MERGED_POLITY = 'wd:Q19701754';
const OTTOMAN = 'wd:Q12560';
const REDIRECTS_URL = '**/data/redirects.json';

for (const lang of ['en', 'it'] as const) {
  test(`a link with a merged polity ID selects its target and rewrites sel (#69, ${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    await page.goto(`/#t=1500&c=32,40&z=4&lang=${lang}&sel=${MERGED_POLITY},1500`);
    await mapIdle(page);
    await politiesAt(page, 1500);
    await expect(page.getByTestId('polity-name').getByTestId('polity-name-text')).toHaveText(lang === 'it' ? 'Impero ottomano' : 'Ottoman Empire');
    await expect(page.getByTestId('polity-unresolved')).toHaveCount(0);
    await expect.poll(async () => key(await hashOf(page), 'sel'), { timeout: 5_000 }).toBe(`${OTTOMAN},1500`);
    await shot(page, info, `url-merged-polity-${lang}`);
    expect(errors).toEqual([]);
  });
}

test('a merged polity ID at a date where its target has no row is dropped with the notice (#69)', async ({ page }, info) => {
  await page.goto(`/#t=1700&lang=en&sel=${MERGED_POLITY},1700`);
  await mapIdle(page);
  await politiesAt(page, 1700);
  const note = page.getByTestId('polity-gone');
  await expect(note).toContainText('Ottoman Empire');
  await expect(note).toContainText('1700');
  await expect(page.getByTestId('polity-name')).toHaveCount(0);
  await expect.poll(async () => key(await hashOf(page), 'sel'), { timeout: 5_000 }).toBeNull();
  await shot(page, info, 'url-merged-polity-gone');
});

test('a redirect cycle drops a polity link with the notice (#69)', async ({ page }, info) => {
  // A route-served map: the merged ID and a reserved `test:` ID point at each other.
  const records = [{ from: MERGED_POLITY, to: 'test:cycle-a' }, { from: 'test:cycle-a', to: MERGED_POLITY }];
  await page.route(REDIRECTS_URL, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ schemaVersion: 1, kind: 'Redirect', records }) }),
  );
  await page.goto(`/#t=1500&lang=en&sel=${MERGED_POLITY},1500`);
  await mapIdle(page);
  await politiesAt(page, 1500);
  await expect(page.getByTestId('polity-unresolved')).toHaveText(en['polity.unresolved'].replace('{id}', MERGED_POLITY));
  await expect.poll(async () => key(await hashOf(page), 'sel'), { timeout: 5_000 }).toBeNull();
  await shot(page, info, 'url-merged-polity-cycle');
});

test('a failed redirect map tries a polity link as written: no Retry, the notice and a warning (#69 Q5)', async ({ page }, info) => {
  const warnings: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'warning') warnings.push(m.text());
  });
  await page.route(REDIRECTS_URL, (route) => route.fulfill({ status: 500, body: 'boom' }));
  await page.goto(`/#t=1500&lang=en&sel=${MERGED_POLITY},1500`);
  await mapIdle(page);
  await politiesAt(page, 1500);
  await expect(page.getByTestId('polity-unresolved')).toHaveText(en['polity.unresolved'].replace('{id}', MERGED_POLITY));
  await expect(page.getByTestId('panel').getByRole('button', { name: en['event.retry'] })).toHaveCount(0);
  expect(warnings.some((w) => w.includes('redirect map could not be loaded'))).toBe(true);

  // An ID that needs no redirect still opens when the map fails.
  await page.evaluate((id) => (window.location.hash = `#t=1500&lang=en&sel=${id},1500`), OTTOMAN);
  await expect(page.getByTestId('polity-name').getByTestId('polity-name-text')).toHaveText('Ottoman Empire');
  await shot(page, info, 'url-merged-polity-failed');
});

test('a link without sel never requests redirects.json (#69)', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (r) => asked.push(new URL(r.url()).pathname));
  await page.goto('/#t=1500&c=10.25,45.25&z=5.6&lang=en');
  await mapIdle(page);
  await politiesAt(page, 1500);
  await page.waitForTimeout(SETTLE_MS);
  expect(asked.some((p) => p.startsWith('/data/polities/'))).toBe(true); // the tracking sees data requests
  expect(asked).not.toContain('/data/redirects.json');
});

test('panning and zooming the map never change the date, window or resolution (AC-1, INV-1)', async ({ page }, info) => {
  await page.goto('/#t=1500&s=200&lang=en');
  await mapIdle(page);
  const before = {
    date: await page.getByTestId('timeline-date').textContent(),
    res: await page.getByTestId('timeline-resolution').textContent(),
    now: await page.getByTestId('timeline-axis').getAttribute('aria-valuenow'),
  };
  const box = (await page.getByTestId('map-canvas').boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 3;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(x - 12 * i, y + 6 * i);
  await page.mouse.up();
  await jump(page, ITALY.center, ITALY.zoom);
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, -300);
  await mapIdle(page);
  await page.waitForTimeout(SETTLE_MS);

  expect(await page.getByTestId('timeline-date').textContent()).toBe(before.date);
  expect(await page.getByTestId('timeline-resolution').textContent()).toBe(before.res);
  expect(await page.getByTestId('timeline-axis').getAttribute('aria-valuenow')).toBe(before.now);
  const hash = await hashOf(page);
  expect([key(hash, 't'), key(hash, 's')]).toEqual(['1500', '200']);
  // The camera went to the hash: poll, because the writer's 150 ms timer may not have run yet (#181).
  await expect.poll(() => linkAtCamera(page), { timeout: 5_000, message: 'the link c and z follow the camera' }).toBe(true);
  await shot(page, info, 'url-pan-zoom');
});

test('changing the date or window never moves the map or its URL keys (AC-2, INV-1)', async ({ page }) => {
  await page.goto('/#t=1500&lang=en');
  await mapIdle(page);
  await jump(page, ITALY.center, ITALY.zoom);
  // The link takes the jump on the writer's 150 ms timer: wait for it, or `hashBefore` may be the old link (#181).
  await expect.poll(() => linkAtCamera(page), { timeout: 5_000, message: 'the link c and z follow the jump' }).toBe(true);
  const before = await camera(page);
  const hashBefore = await hashOf(page);
  await setDate(page, '1450');
  await politiesAt(page, 1450);
  await page.getByTestId('timeline-axis').focus();
  await page.keyboard.press('-');
  await page.keyboard.press('ArrowRight');
  await mapIdle(page);
  await page.waitForTimeout(SETTLE_MS);
  const after = await camera(page);
  expect(Math.abs(after.lng - before.lng)).toBeLessThan(1e-6);
  expect(Math.abs(after.lat - before.lat)).toBeLessThan(1e-6);
  expect(Math.abs(after.zoom - before.zoom)).toBeLessThan(1e-6);
  const hash = await hashOf(page);
  expect([key(hash, 'c'), key(hash, 'z')]).toEqual([key(hashBefore, 'c'), key(hashBefore, 'z')]);
  expect(key(hash, 't')).not.toBe(key(hashBefore, 't'));
});

test('the URL is written with replaceState, at most once per 150 ms, during a continuous move', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __writes: number[] };
    w.__writes = [];
    const replace = history.replaceState.bind(history);
    history.replaceState = (...args: Parameters<History['replaceState']>) => {
      w.__writes.push(performance.now());
      replace(...args);
    };
  });
  await page.goto('/#t=1500&lang=en');
  await mapIdle(page);
  const length = await page.evaluate(() => history.length);
  // The page records each write's time and the time of the first and last camera move. A loaded machine
  // stretches the move and so may add writes, never closer ones, so every bound below is measured in the
  // page, not against a fixed wall-clock window (issue #75).
  const { writes, moveStart, moveEnd } = await page.evaluate(async () => {
    const w = window as unknown as { __writes: number[]; __map: { jumpTo(o: object): void } };
    // A write queued while the page opened lands first, so it cannot count against the move.
    await new Promise((r) => setTimeout(r, 400));
    w.__writes = [];
    let moveStart = 0;
    let moveEnd = 0;
    for (let i = 0; i < 60; i++) {
      moveEnd = performance.now();
      if (i === 0) moveStart = moveEnd;
      w.__map.jumpTo({ center: [10 + i * 0.05, 45], zoom: 4 });
      await new Promise((r) => setTimeout(r, 20));
    }
    await new Promise((r) => setTimeout(r, 400));
    return { writes: w.__writes, moveStart, moveEnd };
  });
  // Never two writes within 150 ms; 1 ms of slack for timer and clock rounding.
  for (let i = 1; i < writes.length; i++) expect(writes[i] - writes[i - 1]).toBeGreaterThanOrEqual(149);
  // Each move queues its keys at once, and each write's wait starts at a move after the write before, so
  // n writes need n - 1 waits between the first and last move. 149 ms keeps the same 1 ms of slack.
  expect(writes.length).toBeLessThanOrEqual(Math.floor((moveEnd - moveStart) / 149) + 1);
  // A throttle, not a debounce: the URL follows the map while it moves, not only after it stops.
  expect(writes.filter((at) => at < moveEnd).length).toBeGreaterThanOrEqual(2);
  expect(key(await hashOf(page), 'c')).toBe('12.95,45');
  expect(await page.evaluate(() => history.length)).toBe(length);
});

test('a view moved without touching the timeline keeps its date in the link; an old link without t opens on 1500 (#330)', async ({ page }) => {
  await page.goto('/#lang=en');
  await mapIdle(page);
  await page.waitForTimeout(SETTLE_MS);
  expect(await hashOf(page)).toBe('#lang=en'); // an untouched page leaves the URL alone
  await jump(page, ITALY.center, ITALY.zoom);
  await expect.poll(async () => key(await hashOf(page), 't')).toBe('2024.997268');
  expect(key(await hashOf(page), 's')).toBe('200');
  await page.reload();
  await mapIdle(page);
  await expect(page.getByTestId('timeline-date')).toHaveText('2024');
  await expect.poll(() => linkAtCamera(page)).toBe(true);
  // The same link as the app wrote it before #330, pasted over this one, then loaded afresh.
  await page.evaluate(() => (window.location.hash = '#lang=en&c=10.25,45.25&z=5.6'));
  await expect(page.getByTestId('timeline-date')).toHaveText('1500');
  await page.reload();
  await mapIdle(page);
  await expect(page.getByTestId('timeline-date')).toHaveText('1500');
});

test('a URL made by moving around opens on the same view (round trip)', async ({ page, context }) => {
  await page.goto('/#t=1500&lang=en');
  await mapIdle(page);
  await jump(page, ITALY.center, ITALY.zoom);
  await setDate(page, '1525');
  await page.getByTestId('projection-flat').click();
  await politiesAt(page, 1525);
  // Wait for the writer to put the date and the projection in the URL before it is copied. The camera
  // moved first, so the write that carries t and p carries its c and z too.
  await expect
    .poll(async () => {
      const hash = await hashOf(page);
      return { t: key(hash, 't'), p: key(hash, 'p') };
    }, { timeout: 5_000 })
    .toEqual({ t: '1525', p: 'flat' });
  const url = page.url();

  const other = await context.newPage();
  await other.goto(url);
  await mapIdle(other);
  await expect(other.getByTestId('timeline-date')).toHaveText('1525');
  expect(await projection(other)).toBe('mercator');
  const a = await camera(page);
  const b = await camera(other);
  expect(Math.abs(a.lng - b.lng)).toBeLessThanOrEqual(5e-6);
  expect(Math.abs(a.lat - b.lat)).toBeLessThanOrEqual(5e-6);
  expect(Math.abs(a.zoom - b.zoom)).toBeLessThanOrEqual(5e-4);
});

test('a hand-edited hash moves the map and the timeline without a reload', async ({ page }) => {
  await page.goto('/#t=1500&lang=en');
  await mapIdle(page);
  await page.evaluate(() => (window as unknown as { __marker: boolean }).__marker = true);
  await page.evaluate(() => (window.location.hash = '#lang=en&t=1450&s=100&c=10.25,45.25&z=5.6&p=flat'));
  await expect(page.getByTestId('timeline-date')).toHaveText('1450');
  await expect.poll(() => projection(page)).toBe('mercator');
  const cam = await camera(page);
  expect(Math.abs(cam.lng - 10.25)).toBeLessThan(1e-6);
  expect(Math.abs(cam.zoom - 5.6)).toBeLessThan(1e-6);
  expect(await page.evaluate(() => (window as unknown as { __marker?: boolean }).__marker)).toBe(true);
});

test('a link with another selection pasted into the open page selects it (review minor 2)', async ({ page }) => {
  await page.goto('/#t=1500&c=10.25,45.25&z=5.6&lang=en&sel=wd:Q153529,1500');
  await mapIdle(page);
  const name = page.getByTestId('polity-name').getByTestId('polity-name-text');
  await expect(name).toHaveText('Duchy of Milan');
  await page.evaluate(() => (window.location.hash = '#t=1500&c=10.25,45.25&z=5.6&lang=en&sel=wd:Q4948,1500'));
  await expect(name).toHaveText('Republic of Venice');
  await page.waitForTimeout(SETTLE_MS);
  expect(key(await hashOf(page), 'sel')).toBe('wd:Q4948,1500');
  // An edit of the date alone leaves the camera exactly where it was (review minor 3, AC-2). The camera
  // first goes where the hash rounds it (to 5 and 3 decimals), so a jump to the hash would move it.
  await jump(page, [10.250004, 45.249996], 5.60004);
  await expect.poll(async () => [key(await hashOf(page), 'c'), key(await hashOf(page), 'z')], { timeout: 5_000 }).toEqual(['10.25,45.25', '5.6']);
  const before = await camera(page);
  await page.evaluate(() => (window.location.hash = window.location.hash.replace('t=1500', 't=1501')));
  await expect(page.getByTestId('timeline-date')).toHaveText('1501');
  const after = await camera(page);
  expect(Math.abs(after.lng - before.lng)).toBeLessThan(1e-6);
  expect(Math.abs(after.lat - before.lat)).toBeLessThan(1e-6);
  expect(Math.abs(after.zoom - before.zoom)).toBeLessThan(1e-6);
});

test('a pasted link with a date in another era selects its polity once that era is drawn (review on #68)', async ({ page }, info) => {
  // The Sultanate of Banjar (wd:Q1660566) has rows from 1526, so the 1500 archive on screen when the
  // link is pasted knows it but not at 1500: looking there would drop it as "no recorded shape".
  await page.route(/\/data\/polities\/era_1800_2025\./, async (route) => {
    await new Promise((r) => setTimeout(r, 1000));
    await route.continue();
  });
  await page.goto('/#t=1500&lang=en');
  await mapIdle(page);
  await politiesAt(page, 1500);
  await page.evaluate(() => (window.location.hash = '#t=1800&lang=en&sel=wd:Q1660566,1800'));
  await expect(page.getByTestId('timeline-date')).toHaveText('1800');
  await politiesAt(page, 1800);
  await expect(page.getByTestId('polity-name').getByTestId('polity-name-text')).toHaveText('Sultanate of Banjar');
  await expect(page.getByTestId('polity-gone')).toHaveCount(0);
  await expect(page.getByTestId('polity-unresolved')).toHaveCount(0);
  await page.waitForTimeout(SETTLE_MS);
  expect(key(await hashOf(page), 'sel')).toBe('wd:Q1660566,1800');
  await shot(page, info, 'url-paste-other-era');
});

test('a hand edit that removes p keeps the projection and writes it back; a link without p stays without it (review round 3)', async ({ page, context }) => {
  await page.goto('/#t=1500&lang=en&p=flat');
  await mapIdle(page);
  expect(await projection(page)).toBe('mercator');
  await page.evaluate(() => (window.location.hash = '#t=1450&lang=en'));
  await expect(page.getByTestId('timeline-date')).toHaveText('1450');
  await expect.poll(async () => key(await hashOf(page), 'p'), { timeout: 5_000 }).toBe('flat');
  expect(await projection(page)).toBe('mercator');
  await expect(page.getByTestId('projection-flat')).toHaveAttribute('aria-pressed', 'true');

  // A fresh page: a goto that changes only the hash would not reload this one.
  const other = await context.newPage();
  await other.goto('/#t=1500&lang=en');
  await mapIdle(other);
  await other.evaluate(() => (window.location.hash = '#t=1450&lang=en'));
  await expect(other.getByTestId('timeline-date')).toHaveText('1450');
  await other.waitForTimeout(SETTLE_MS);
  expect(key(await hashOf(other), 'p')).toBeNull();
  expect(await projection(other)).toBe('globe');
});

test('switching language keeps date, window, centre and zoom, in the page and in the URL (AC-33)', async ({ page }, info) => {
  await page.goto('/#t=1450&s=100&c=10.25,45.25&z=5.6&lang=en');
  await mapIdle(page);
  const before = await camera(page);
  await tabTo(page, 'lang-it');
  await page.keyboard.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('lang', 'it');
  await page.waitForTimeout(SETTLE_MS);
  expect(await camera(page)).toEqual(before);
  await expect(page.getByTestId('timeline-date')).toHaveText('1450');
  await expect(page.getByTestId('timeline-resolution')).toHaveText(it['timeline.res.decades']);
  const hash = await hashOf(page);
  expect({ t: key(hash, 't'), s: key(hash, 's'), c: key(hash, 'c'), z: key(hash, 'z'), lang: key(hash, 'lang') }).toEqual({ t: '1450', s: '100', c: '10.25,45.25', z: '5.6', lang: 'it' });
  await shot(page, info, 'url-lang-switch-it');
});

for (const lang of ['en', 'it'] as const) {
  test(`the globe/flat toggle and full screen work from the keyboard (${lang})`, async ({ page }, info) => {
    const c = lang === 'en' ? en : it;
    await page.goto(`/#t=1500&lang=${lang}`);
    await mapIdle(page);
    await jump(page, ITALY.center, 3);
    const before = await camera(page);

    await tabTo(page, 'projection-flat');
    await expect(page.getByTestId('projection-flat')).toHaveText(c['map.projection.flat']);
    await page.keyboard.press('Enter');
    await expect.poll(() => projection(page)).toBe('mercator');
    await expect(page.getByTestId('projection-flat')).toHaveAttribute('aria-pressed', 'true');
    await mapIdle(page);
    await expect.poll(async () => key(await hashOf(page), 'p'), { timeout: 5_000 }).toBe('flat');
    const flat = await camera(page);
    expect(Math.abs(flat.lng - before.lng)).toBeLessThan(1e-6);
    expect(Math.abs(flat.lat - before.lat)).toBeLessThan(1e-6);
    await shot(page, info, `url-flat-${lang}`);

    await page.keyboard.press('Shift+Tab');
    await expect(page.getByTestId('projection-globe')).toBeFocused();
    await page.keyboard.press('Space');
    await expect.poll(() => projection(page)).toBe('globe');
    // Back to the value the page opened with: the link must say so too (review important 1).
    await expect.poll(async () => key(await hashOf(page), 'p'), { timeout: 5_000 }).toBe('globe');

    await tabTo(page, 'fullscreen');
    await expect(page.getByTestId('fullscreen')).toHaveText(c['map.fullscreen.enter']);
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => document.fullscreenElement === document.documentElement)).toBe(true);
    await expect(page.getByTestId('fullscreen')).toHaveText(c['map.fullscreen.exit']);
    await expect(page.getByTestId('timeline-area')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();
    await expect(page.getByTestId('fullscreen')).toHaveText(c['map.fullscreen.enter']);
  });
}
