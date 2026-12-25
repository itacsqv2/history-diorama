import { expect, test } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { AGG, FILL, jump, mapIdle, pageErrors, politiesAt, rendered, renderedKeys, shot, shownLayer, TILE_FIELDS } from './map-helpers';

/** Issue #10: the map's loading, failure and limit states, and how the filter follows the date. */

const MAP_CHUNK = /\/assets\/MapPanes-[\w-]+\.js$/;

test('a failed map chunk shows an error with Retry, the app stays usable, and Retry loads the map', async ({ page }, info) => {
  const errors = pageErrors(page);
  let aborted = 0;
  await page.route(MAP_CHUNK, (route) => {
    aborted++;
    return route.abort('failed');
  });
  await page.goto('/#t=1500&lang=en');
  const notice = page.getByTestId('map-error');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText(en['map.loadError']);
  expect(aborted).toBeGreaterThan(0); // Vite's preload link and the import itself
  // Never blank: the frame, the timeline and the legend are still there and work.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('DIORAMA');
  await expect(page.getByTestId('timeline-date')).toHaveText('1500');
  await expect(page.getByTestId('map-legend')).toBeVisible();
  await page.getByTestId('timeline-axis').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('timeline-date')).not.toHaveText('1500');
  await shot(page, info, 'map-chunk-failed-en');

  await page.unroute(MAP_CHUNK);
  await notice.getByRole('button', { name: en['map.retry'] }).click();
  await expect(notice).toBeHidden();
  await mapIdle(page);
  await expect.poll(async () => (await rendered(page, [FILL], 'rk')).length).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('MapLibre is not in the initial JS: index.html names only the app entry (design 3.9)', async ({ page }) => {
  const html = await (await page.request.get('/')).text();
  const urls = [...html.matchAll(/(?:src|href)="([^"]+\.js)"/g)].map((m) => m[1]);
  expect(urls).toHaveLength(1);
  expect(urls[0]).toMatch(/\/assets\/index-[\w-]+\.js$/);
  const entry = await (await page.request.get(urls[0])).text();
  expect(entry).not.toContain('maplibregl');
  expect(entry).toMatch(/MapPanes-[\w-]+\.js/); // reached only through the dynamic import
});

test('without WebGL2 a static notice explains the requirement and lists the datasets', async ({ page }, info) => {
  const errors = pageErrors(page);
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, id: string, ...rest: unknown[]) {
      return id === 'webgl2' ? null : (original as (...a: unknown[]) => unknown).call(this, id, ...rest);
    } as typeof original;
  });
  let chunk = false;
  page.on('request', (r) => {
    if (MAP_CHUNK.test(r.url())) chunk = true;
  });
  await page.goto('/#t=1500&lang=en');
  const notice = page.getByTestId('map-nowebgl');
  await expect(notice).toBeVisible();
  await expect(notice.getByRole('heading')).toHaveText(en['map.noWebgl.title']);
  await expect(notice).toContainText('WebGL 2');
  await expect(page.getByTestId('map-nowebgl-datasets').getByRole('listitem')).toContainText([/Cliopatria/, /Natural Earth/, /Wikidata/]);
  await expect(page.getByTestId('timeline-date')).toHaveText('1500');
  expect(chunk).toBe(false);
  expect(await page.evaluate(() => window.__map === undefined)).toBe(true);
  await shot(page, info, 'map-no-webgl2-en');
  expect(errors).toEqual([]);
});

for (const [label, hash, name] of [
  ['an era without an archive (500 BCE)', '#t=-499&lang=en', '500bce'],
  ['a date before every era (5000 BCE)', '#t=-4999&lang=en', '5000bce'],
] as const) {
  test(`${label} draws no polities and does not crash`, async ({ page }, info) => {
    const errors = pageErrors(page);
    await page.goto(`/${hash}`);
    await mapIdle(page);
    expect(await page.evaluate(() => (window.__map as unknown as { getStyle(): { layers: { id: string }[] } }).getStyle().layers.some((l) => l.id.startsWith('polity-')))).toBe(false);
    await expect(page.getByTestId('map-legend')).toBeVisible();
    await expect(page.getByTestId('map-error')).toHaveCount(0);
    await shot(page, info, `map-empty-${name}-en`);
    // Moving back into an era with rows draws polities again.
    await page.getByTestId('timeline-date').click();
    await page.getByTestId('timeline-date-input').fill('1500');
    await page.getByTestId('timeline-date-input').press('Enter');
    await politiesAt(page, 1500);
    expect(errors).toEqual([]);
  });
}

test('while the reader drags, the filter changes at most once per 120 ms and settles on the final date', async ({ page }) => {
  await page.goto('/#t=1400&s=200&lang=en');
  await mapIdle(page);
  await jump(page, [14, 48], 3.2);
  // Records every polity filter change with its time (instrumentation only; the app is not driven through it).
  await page.evaluate(() => {
    const map = window.__map as unknown as { setFilter(id: string, f: unknown): unknown };
    const calls: { at: number; year: number }[] = [];
    (window as unknown as { __filterCalls: typeof calls }).__filterCalls = calls;
    const original = map.setFilter.bind(map);
    map.setFilter = (id: string, f: unknown) => {
      if (id.startsWith('polity-fill@')) calls.push({ at: performance.now(), year: (f as [string, [string, unknown, number]])[1][2] });
      return original(id, f);
    };
  });
  const axis = page.getByTestId('timeline-axis');
  const box = (await axis.boundingBox())!;
  const y = box.y + box.height / 2;
  // Drag right to left by 40% of the axis (80 years forward) in 60 moves, about 1 s.
  await page.mouse.move(box.x + box.width * 0.7, y);
  await page.mouse.down();
  for (let i = 1; i <= 60; i++) {
    await page.mouse.move(box.x + box.width * (0.7 - (0.4 * i) / 60), y);
    await page.waitForTimeout(16);
  }
  await page.mouse.up();
  const final = Number(await axis.getAttribute('aria-valuenow'));
  expect(final).toBeGreaterThan(1460);
  await politiesAt(page, Math.floor(final));
  const calls = await page.evaluate(() => (window as unknown as { __filterCalls: { at: number; year: number }[] }).__filterCalls);
  expect(calls.length).toBeGreaterThan(1);
  for (let i = 1; i < calls.length; i++) expect(calls[i].at - calls[i - 1].at).toBeGreaterThanOrEqual(119);
  // Only on change years: never two calls for the same year in a row.
  for (let i = 1; i < calls.length; i++) expect(calls[i].year).not.toBe(calls[i - 1].year);
  expect((await rendered(page, [FILL], 'rk')).length).toBeGreaterThan(0);
  // The tiles carry only what the map draws and joins on (#107): every fill row has the six tile fields,
  // and an outline is a POLITY row with all six or a RELATION row with neither `e` nor `i` (#108).
  expect(await renderedKeys(page, [FILL])).toEqual([TILE_FIELDS.join(',')]);
  for (const keys of await renderedKeys(page, [AGG])) expect([TILE_FIELDS.join(','), 'agg,c,f,t']).toContain(keys);
});

test('a step inside one change interval does not touch the filter', async ({ page }) => {
  // A start year in era 1000-1500 with no change year in the next 4 years (one keyboard step at s=200).
  const years = (await (await page.request.get('/data/polities.changes.json')).json()) as number[];
  const start = years.find((y, i) => y >= 1300 && y + 8 < 1500 && years[i + 1] > y + 4);
  expect(start).toBeDefined();
  await page.goto(`/#t=${start}&s=200&lang=en`);
  await mapIdle(page);
  await politiesAt(page, start!);
  const fill = await shownLayer(page, FILL);
  const filter = () => page.evaluate((id) => JSON.stringify((window.__map as unknown as { getFilter(id: string): unknown }).getFilter(id)), fill);
  const before = await filter();
  await page.evaluate(() => {
    const w = window as unknown as { __calls: number };
    w.__calls = 0;
    const map = window.__map as unknown as { setFilter(id: string, f: unknown): unknown };
    const original = map.setFilter.bind(map);
    map.setFilter = (id: string, f: unknown) => {
      w.__calls++;
      return original(id, f);
    };
  });
  await page.getByTestId('timeline-axis').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('timeline-date')).toHaveText(String(start! + 4));
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as unknown as { __calls: number }).__calls)).toBe(0);
  expect(await filter()).toBe(before);
});

test('label fades are off right after a timeline step and back to 300 ms 400 ms later (design 3.6, #37 review)', async ({ page }) => {
  // MapLibre has no public setter: fades.ts writes the private _fadeDuration. If an upgrade renames it,
  // this test fails instead of fades silently staying on.
  const years = (await (await page.request.get('/data/polities.changes.json')).json()) as number[];
  const start = years.find((y) => y >= 1300 && y < 1460 && years.includes(y + 4)); // one arrow step at s=200 is 4 years
  expect(start).toBeDefined();
  await page.goto(`/#t=${start}&s=200&lang=en`);
  await mapIdle(page);
  await politiesAt(page, start!);
  const fade = () => page.evaluate(() => (window.__map as unknown as { _fadeDuration: unknown })._fadeDuration);
  // The first archive swapping in also turns fades off for 400 ms: wait until they are back.
  await expect.poll(fade, { timeout: 2000 }).toBe(300);
  await page.getByTestId('timeline-axis').focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(fade, { intervals: [10], timeout: 300 }).toBe(0);
  await page.waitForTimeout(400 + 100);
  expect(await fade()).toBe(300);
});

test('the legend is opaque, open on wide screens and closed on phones until opened', async ({ page }, info) => {
  await page.goto('/#t=1500&lang=it');
  await mapIdle(page);
  const legend = page.getByTestId('map-legend');
  const toggle = page.getByTestId('map-legend-toggle');
  await expect(toggle).toBeVisible();
  // Opaque paper: labels never show through it.
  expect(await legend.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(246, 241, 231)');
  const phone = info.project.name === 'mobile';
  await expect(legend).toHaveJSProperty('open', !phone);
  await expect(page.getByText(it['legend.unrecorded'])).toBeVisible({ visible: !phone });
  await shot(page, info, `map-legend-${phone ? 'closed' : 'open'}-it`);
  await toggle.click();
  await expect(legend).toHaveJSProperty('open', phone);
  await expect(page.getByText(it['legend.unrecorded'])).toBeVisible({ visible: phone });
  await shot(page, info, `map-legend-${phone ? 'open' : 'closed'}-it`);
});

test('a lost WebGL context shows the error notice with Retry, and Retry brings the map back', async ({ page }) => {
  // The map's own disposers must not throw once the map is removed (#58 review M1): only the lost
  // context itself may be reported.
  const typeErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error' && /TypeError/.test(msg.text())) typeErrors.push(msg.text());
  });
  page.on('pageerror', (e) => typeErrors.push(`${e.name}: ${e.message}`));
  await page.goto('/#t=1500&lang=en');
  await mapIdle(page);
  await page.evaluate(() => {
    const map = window.__map as unknown as { getCanvas(): HTMLCanvasElement };
    const w = window as unknown as { __goneInEvent?: boolean };
    // Added after MapLibre's own listener, so it runs right after it: the map must be gone already (#329).
    map.getCanvas().addEventListener('webglcontextlost', () => (w.__goneInEvent = window.__map === undefined));
    const gl = map.getCanvas().getContext('webgl2');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  });
  await expect.poll(() => page.evaluate(() => (window as unknown as { __goneInEvent?: boolean }).__goneInEvent)).toBe(true);
  const notice = page.getByTestId('map-error');
  await expect(notice).toBeVisible();
  await expect(page.getByTestId('timeline-date')).toHaveText('1500');
  await notice.getByRole('button', { name: en['map.retry'] }).click();
  await mapIdle(page);
  await politiesAt(page, 1500);
  expect(typeErrors).toEqual([]);
});

test('Retry reloads the page when the map chunk fails a second time', async ({ page }) => {
  let aborted = 0;
  await page.route(MAP_CHUNK, (route) => {
    aborted++;
    return route.abort('failed');
  });
  await page.goto('/#t=1500&lang=en');
  await expect(page.getByTestId('map-error')).toBeVisible();
  const reload = page.waitForEvent('load');
  await page.getByTestId('map-error').getByRole('button', { name: en['map.retry'] }).click();
  await reload; // the second failure reloads instead of showing the notice again
  await page.unrouteAll();
  // After the reload the chunk loads, so the reload really refetches it.
  await mapIdle(page);
  expect(aborted).toBeGreaterThan(1);
});
