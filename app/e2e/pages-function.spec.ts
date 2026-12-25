import { statSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { mapIdle } from './map-helpers';

/**
 * Issue #274: `/data/*` served by the Cloudflare Pages Function from a local R2 bucket. These tests run only when
 * `PW_PAGES=1` starts the first server as `wrangler pages dev` (playwright.config.ts, TESTING.md); against
 * `vite preview` there is no Function, so they skip. The unit tests of the Function are `functions/_lib/data.test.ts`.
 */
test.skip(process.env.PW_PAGES !== '1', 'needs PW_PAGES=1: the Pages Function behind a local R2 bucket');

const DIST = resolve(import.meta.dirname, '../dist/data');
const JSON_FILE = 'geologic-scale.json';
const TILES_FILE = 'places.pmtiles';

test.describe('the Function over HTTP', () => {
  test('a full read sends the headers of vercel.json, validators, and the edge copy answers the next read', async ({ request }) => {
    const first = await request.get(`/data/${JSON_FILE}`);
    expect(first.status()).toBe(200);
    expect(first.headers()['content-type']).toBe('application/json; charset=utf-8');
    expect(first.headers()['cache-control']).toBe('public, max-age=300');
    expect(first.headers()['x-content-type-options']).toBe('nosniff');
    expect(first.headers()['content-security-policy']).toContain("default-src 'self'");
    expect(first.headers()['accept-ranges']).toBe('bytes');
    expect(Buffer.from(await first.body()).equals(readFileSync(resolve(DIST, JSON_FILE)))).toBe(true);
    const etag = first.headers().etag!;
    expect(etag).toMatch(/^"[0-9a-f]+"$/);
    // Cloudflare's Cache API works on this runtime: the copy put by the first read answers the second, a range of it, and a conditional.
    const again = await request.get(`/data/${JSON_FILE}`);
    expect(again.headers()['x-data-cache']).toBe('hit');
    const part = await request.get(`/data/${JSON_FILE}`, { headers: { Range: 'bytes=0-9' } });
    expect(part.status()).toBe(206);
    expect(part.headers()['content-range']).toBe(`bytes 0-9/${statSync(resolve(DIST, JSON_FILE)).size}`);
    const conditional = await request.get(`/data/${JSON_FILE}`, { headers: { 'If-None-Match': etag } });
    expect(conditional.status()).toBe(304);
  });

  test('a PMTiles archive: octet-stream, one day, 206 for one range, 416 past the end, HEAD with the size', async ({ request }) => {
    const size = statSync(resolve(DIST, TILES_FILE)).size;
    const head = await request.head(`/data/${TILES_FILE}`);
    expect(head.status()).toBe(200);
    expect(head.headers()['content-length']).toBe(String(size));
    expect(head.headers()['content-type']).toBe('application/octet-stream');
    expect(head.headers()['cache-control']).toBe('public, max-age=86400, no-transform');
    expect(head.headers()['content-encoding']).toBeUndefined();

    const range = await request.get(`/data/${TILES_FILE}`, { headers: { Range: 'bytes=0-6' } });
    expect(range.status()).toBe(206);
    expect(range.headers()['content-range']).toBe(`bytes 0-6/${size}`);
    expect((await range.body()).toString('latin1')).toBe('PMTiles');
    const tail = await request.get(`/data/${TILES_FILE}`, { headers: { Range: 'bytes=-4' } });
    expect(tail.headers()['content-range']).toBe(`bytes ${size - 4}-${size - 1}/${size}`);

    const past = await request.get(`/data/${TILES_FILE}`, { headers: { Range: `bytes=${size}-` } });
    expect(past.status()).toBe(416);
    expect(past.headers()['content-range']).toBe(`bytes */${size}`);
  });

  test('a missing file is 404; a write, a cross-site read and an escaping key are refused', async ({ request }) => {
    expect((await request.get('/data/no-such-file.json')).status()).toBe(404);
    expect((await request.post(`/data/${JSON_FILE}`, { data: '{}' })).status()).toBe(405);
    expect((await request.get(`/data/${JSON_FILE}`, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status()).toBe(403);
    expect((await request.get(`/data/${JSON_FILE}`, { headers: { Origin: 'https://evil.example' } })).status()).toBe(403);
    expect((await request.get(`/data/${JSON_FILE}`, { headers: { Origin: new URL(test.info().project.use.baseURL!).origin } })).status()).toBe(200);
    expect((await request.get('/data/basemap%2f..%2f..%2fwrangler.toml')).status()).toBe(400);
    expect((await request.get('/data/')).status()).toBe(400);
  });

  test('preconditions, If-Range, an encoded path and an over-long key behave the same from the edge copy', async ({ request }) => {
    const first = await request.get(`/data/${JSON_FILE}`);
    const etag = first.headers()['etag']!;
    await request.get(`/data/${JSON_FILE}`); // the edge copy now exists
    expect((await request.get(`/data/${JSON_FILE}`, { headers: { 'If-Match': '"nope"' } })).status()).toBe(412);
    expect((await request.get(`/data/${JSON_FILE}`, { headers: { 'If-Match': etag, 'If-None-Match': etag } })).status()).toBe(304);
    expect((await request.head(`/data/${JSON_FILE}`, { headers: { 'If-None-Match': etag } })).status()).toBe(304);
    const stale = await request.get(`/data/${JSON_FILE}`, { headers: { Range: 'bytes=0-9', 'If-Range': '"stale"' } });
    expect(stale.status()).toBe(200);
    expect(stale.headers()['content-range']).toBeUndefined();
    const current = await request.get(`/data/${JSON_FILE}`, { headers: { Range: 'bytes=0-9', 'If-Range': etag } });
    expect(current.status()).toBe(206);
    expect((await request.get('/data/%252e%252e/data/geologic-scale.json')).status()).toBe(404);
    const long = await request.get(`/data/${'a'.repeat(1100)}.json`);
    expect(long.status()).toBe(400);
    expect(long.headers()['content-security-policy']).toContain("default-src 'self'");
  });

  test('static files are not served by the Function', async ({ request }) => {
    const page = await request.get('/');
    expect(page.status()).toBe(200);
    expect(page.headers()['x-data-cache']).toBeUndefined();
  });

  test('a missing static file is 404 and is not kept as a real asset (#354)', async ({ request }) => {
    for (const path of ['/assets/no-such-chunk-abc123.js', '/no-such-page']) {
      const missing = await request.get(path);
      expect(missing.status(), path).toBe(404);
      expect(missing.headers()['cache-control'] ?? '', path).not.toContain('immutable');
      expect(await missing.text(), path).not.toContain('id="root"');
    }
  });
});

test('the app draws its map from /data served by the Function', async ({ page }) => {
  const served: string[] = [];
  page.on('response', (r) => {
    if (new URL(r.url()).pathname.startsWith('/data/') && r.headers()['x-data-cache']) served.push(new URL(r.url()).pathname);
  });
  await page.goto('/#t=1500&s=200&c=9.17,45.46&z=5&lang=en');
  await mapIdle(page);
  expect(served.length, 'files the Function answered').toBeGreaterThan(3);
  expect(served.some((p) => p.endsWith('.pmtiles'))).toBe(true);
  await expect(page.getByTestId('map-canvas')).toBeVisible();
});
