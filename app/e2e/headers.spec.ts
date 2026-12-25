import { expect, test, type Page } from '@playwright/test';
import { FILL, LABEL, mapIdle, rendered, serveReference } from './map-helpers';

/**
 * Issue #16: the build served with the vercel.json header rules by scripts/serve-static.mjs.
 * This proves our config and the app under these headers, not Vercel's behaviour.
 */

const staticUrl = (): string => test.info().config.metadata.staticUrl as string;

/** Records every CSP violation, from the DOM event and from the console, from the first script on. */
async function watchCsp(page: Page): Promise<() => Promise<string[]>> {
  const consoleViolations: string[] = [];
  page.on('console', (msg) => {
    if (/Content Security Policy/i.test(msg.text())) consoleViolations.push(msg.text());
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      w.__csp.push(`${e.violatedDirective} blocked ${e.blockedURI}`);
    });
  });
  return async () => [
    ...(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)),
    ...consoleViolations,
  ];
}

test('app loads under the CSP with zero violations and the security headers', async ({ page }, info) => {
  const violations = await watchCsp(page);
  const workers: string[] = [];
  page.on('worker', (w) => workers.push(w.url()));
  const response = await page.goto(`${staticUrl()}/#t=1500&lang=it`);
  const headers = response!.headers();
  expect(headers['content-security-policy']).toContain("default-src 'self'");
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
  expect(headers['permissions-policy']).toContain('camera=()');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('DIORAMA');
  // Issue #10: MapLibre, its worker, the PMTiles archive, the basemap and the label fonts all load
  // under the policy. Labels need glyphs, so a drawn label proves the font files loaded too.
  await mapIdle(page);
  await expect.poll(async () => (await rendered(page, [FILL], 'id')).length, { timeout: 60_000 }).toBeGreaterThan(0);
  await expect.poll(async () => (await rendered(page, [LABEL], 'n')).length, { timeout: 60_000 }).toBeGreaterThan(0);
  await page.waitForLoadState('networkidle');
  // No blob: worker: MapLibre and the event engine (#56) start the same-origin files the build emits (design 3.11).
  const maplibre = new RegExp(`^${staticUrl()}/assets/maplibre-gl-worker-[\\w-]+\\.mjs$`);
  const engine = new RegExp(`^${staticUrl()}/assets/engine\\.worker-[\\w-]+\\.js$`);
  await expect.poll(() => workers.filter((url) => engine.test(url)).length).toBe(1);
  expect(workers.filter((url) => maplibre.test(url)).length).toBeGreaterThan(0);
  for (const url of workers) expect(maplibre.test(url) || engine.test(url), url).toBe(true);
  expect(await violations()).toEqual([]);
  await page.screenshot({ path: `test-results/shots/headers-${info.project.name}.png` });
});

test('the violation watcher catches a blocked inline script (control for the test above)', async ({ page }) => {
  const violations = await watchCsp(page);
  await page.goto(staticUrl());
  await page.evaluate(() => {
    const s = document.createElement('script');
    s.textContent = 'window.__inlineRan = true';
    document.head.append(s);
  });
  await expect.poll(violations).toContainEqual(expect.stringContaining('script-src'));
  expect(await page.evaluate(() => (window as unknown as { __inlineRan?: boolean }).__inlineRan)).toBeUndefined();
});

test('the policy blocks a blob: worker, so the map passing above uses none (control, issue #10)', async ({ page }) => {
  const violations = await watchCsp(page);
  await page.goto(staticUrl());
  await page.evaluate(() => {
    try {
      new Worker(URL.createObjectURL(new Blob(['postMessage(1)'], { type: 'text/javascript' })));
    } catch {
      // Chrome may throw instead of only reporting; the violation event fires either way.
    }
  });
  await expect.poll(violations).toContainEqual(expect.stringMatching(/worker-src.*blob/));
});

test('Milan at zoom 11 loads the places archive and draws the SDF square with zero violations (#58)', async ({ page }, info) => {
  const violations = await watchCsp(page);
  const archive: number[] = [];
  page.context().on('response', (r) => {
    if (new URL(r.url()).pathname === '/data/places.pmtiles') archive.push(r.status());
  });
  // Santa Maria delle Grazie, wd:Q244952 (its detail record's point, rounded to the hash's 5 decimals).
  await page.goto(`${staticUrl()}/#t=1500&s=200&c=9.17111,45.46583&z=11&lang=it`);
  await mapIdle(page);
  await page.waitForFunction(() => (window as unknown as { __places?: { year: number | null } }).__places?.year === 1500, null, { timeout: 30_000 });
  await mapIdle(page);
  const squares = () => page.evaluate(() => (window.__map as unknown as { queryRenderedFeatures(g: unknown, o: { layers: string[] }): { properties: { id: string } }[] })
    .queryRenderedFeatures(undefined, { layers: ['place-square'] }).map((f) => f.properties.id));
  await expect.poll(squares, { timeout: 60_000 }).toContain('wd:Q244952');
  await page.waitForLoadState('networkidle');
  // The archive is read by byte ranges under the policy's connect-src.
  expect(archive.length).toBeGreaterThan(0);
  expect(archive.every((s) => s === 200 || s === 206), archive.join(',')).toBe(true);
  expect(await violations()).toEqual([]);
  await page.screenshot({ path: `test-results/shots/headers-places-${info.project.name}.png` });
});

test('Milan at zoom 13 draws the modern reference with zero violations and still one engine worker (#61)', async ({ page, context }, info) => {
  // The SYNTHETIC reference archive (not OpenStreetMap data), routed in: a fixture build publishes no extract.
  const served = await serveReference(context);
  const violations = await watchCsp(page);
  const workers: string[] = [];
  page.on('worker', (w) => workers.push(w.url()));
  await page.goto(`${staticUrl()}/#t=1500&s=200&c=9.19,45.4642&z=13&lang=en`);
  await mapIdle(page);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __reference?: { shown: boolean } }).__reference?.shown), { timeout: 30_000 }).toBe(true);
  await mapIdle(page);
  const drawn = await page.evaluate(() => {
    const map = window.__map as unknown as { getStyle(): { layers: { id: string }[] }; queryRenderedFeatures(g: unknown, o: { layers: string[] }): unknown[] };
    return map.queryRenderedFeatures(undefined, { layers: map.getStyle().layers.map((l) => l.id).filter((id) => id.startsWith('ref-')) }).length;
  });
  expect(drawn).toBeGreaterThan(0);
  await expect(page.getByTestId('attribution-reference')).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(served.ranges.length).toBeGreaterThan(0);
  const engine = new RegExp(`^${staticUrl()}/assets/engine\\.worker-[\\w-]+\\.js$`);
  await expect.poll(() => workers.filter((url) => engine.test(url)).length).toBe(1);
  expect(await violations()).toEqual([]);
  await page.screenshot({ path: `test-results/shots/headers-reference-${info.project.name}.png` });
});

test('hashed assets are cached as immutable', async ({ page }) => {
  await page.goto(staticUrl());
  const src = await page.locator('script[src^="/assets/"]').first().getAttribute('src');
  const res = await page.request.get(staticUrl() + src);
  expect(res.status()).toBe(200);
  expect(res.headers()['cache-control']).toBe('public, max-age=31536000, immutable');
});

test('the third-party licences file is served as plain text under the CSP, not cached as immutable (#38)', async ({ request }) => {
  const res = await request.get(`${staticUrl()}/third-party-licenses.txt`);
  expect(res.status()).toBe(200);
  const h = res.headers();
  expect(h['content-type']).toBe('text/plain; charset=utf-8');
  expect(h['content-security-policy']).toContain("default-src 'self'");
  expect(h['x-content-type-options']).toBe('nosniff');
  expect(h['cache-control']).toBeUndefined();
  expect(await res.text()).toContain('maplibre-gl ');
});

test('a .pmtiles byte range returns 206 with the exact bytes and the .pmtiles headers', async ({ request }) => {
  const url = `${staticUrl()}/data/test/range-test.pmtiles`;
  const full = await request.get(url);
  expect(full.status()).toBe(200);
  const whole = await full.body();
  expect(whole.length).toBe(1024);

  const res = await request.get(url, { headers: { Range: 'bytes=0-15' } });
  expect(res.status()).toBe(206);
  const h = res.headers();
  expect(h['content-range']).toBe('bytes 0-15/1024');
  expect(h['content-length']).toBe('16');
  expect(h['content-type']).toBe('application/octet-stream');
  expect(h['cache-control']).toBe('public, max-age=86400, no-transform');
  const bytes = await res.body();
  expect(bytes.subarray(0, 7).toString('latin1')).toBe('PMTiles');
  expect(bytes.equals(whole.subarray(0, 16))).toBe(true);
});

test('an unsatisfiable range returns 416 with the file size', async ({ request }) => {
  const res = await request.get(`${staticUrl()}/data/test/range-test.pmtiles`, { headers: { Range: 'bytes=5000-' } });
  expect(res.status()).toBe(416);
  expect(res.headers()['content-range']).toBe('bytes */1024');
});

test('a satisfiable multi-part range is ignored: 200 with the whole file', async ({ request }) => {
  const res = await request.get(`${staticUrl()}/data/test/range-test.pmtiles`, { headers: { Range: 'bytes=0-1,4-5' } });
  expect(res.status()).toBe(200);
  expect((await res.body()).length).toBe(1024);
});

test('data indexes get a short cache', async ({ request }) => {
  const res = await request.get(`${staticUrl()}/data/test/index-test.json`);
  expect(res.status()).toBe(200);
  expect(res.headers()['cache-control']).toBe('public, max-age=300');
});
