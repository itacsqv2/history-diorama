import { expect, test, type Page } from '@playwright/test';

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
  const response = await page.goto(staticUrl());
  const headers = response!.headers();
  expect(headers['content-security-policy']).toContain("default-src 'self'");
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
  expect(headers['permissions-policy']).toContain('camera=()');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('DIORAMA');
  await page.waitForLoadState('networkidle');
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

test('hashed assets are cached as immutable', async ({ page }) => {
  await page.goto(staticUrl());
  const src = await page.locator('script[src^="/assets/"]').first().getAttribute('src');
  const res = await page.request.get(staticUrl() + src);
  expect(res.status()).toBe(200);
  expect(res.headers()['cache-control']).toBe('public, max-age=31536000, immutable');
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
