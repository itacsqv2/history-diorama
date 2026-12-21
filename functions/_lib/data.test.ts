import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  cacheControlFor,
  contentTypeFor,
  handleData,
  parseRange,
  relativeKey,
  SECURITY_HEADERS,
  type BucketLike,
  type CacheLike,
  type Env,
  type R2ObjectLike,
  type R2RangeOption,
} from './data';

const ORIGIN = 'https://diorama.example';
const BYTES = Uint8Array.from({ length: 100 }, (_, i) => i);

/** A bucket in memory that behaves as R2 does where the Function depends on it: range, preconditions, error 10039. */
class FakeBucket implements BucketLike {
  readonly calls: string[] = [];
  readonly files = new Map<string, Uint8Array>();
  etag(key: string): string {
    return `"etag-${key}"`;
  }
  private object(key: string, data: Uint8Array, range?: { offset: number; length: number }, withBody = true): R2ObjectLike {
    const slice = range ? data.slice(range.offset, range.offset + range.length) : data;
    return {
      size: data.length,
      httpEtag: this.etag(key),
      uploaded: new Date('2026-12-20T10:00:00Z'),
      range,
      body: withBody ? new Response(slice).body! : undefined,
    };
  }
  async head(key: string): Promise<R2ObjectLike | null> {
    this.calls.push(`head ${key}`);
    const data = this.files.get(key);
    return data ? this.object(key, data, undefined, false) : null;
  }
  async get(key: string, options: { range?: R2RangeOption; onlyIf?: Headers } = {}): Promise<R2ObjectLike | null> {
    this.calls.push(`get ${key}${options.range ? ` ${JSON.stringify(options.range)}` : ''}`);
    const data = this.files.get(key);
    if (!data) return null;
    const none = options.onlyIf?.get('If-None-Match');
    const match = options.onlyIf?.get('If-Match');
    if ((none && none === this.etag(key)) || (match && match !== this.etag(key))) return this.object(key, data, undefined, false);
    const r = options.range;
    if (!r) return this.object(key, data);
    let offset = r.offset ?? 0;
    let length = r.length ?? data.length - offset;
    if (r.suffix !== undefined) {
      offset = Math.max(0, data.length - r.suffix);
      length = data.length - offset;
    }
    if (offset >= data.length) throw new Error('get: The requested range is not satisfiable (10039)');
    return this.object(key, data, { offset, length: Math.min(length, data.length - offset) });
  }
}

class FakeCache implements CacheLike {
  readonly store = new Map<string, Response>();
  readonly puts: string[] = [];
  /** Like `cache.match`: a Range on a stored 200 with a Content-Length is cut to a 206; If-None-Match gives a 304. */
  async match(request: Request): Promise<Response | undefined> {
    const stored = this.store.get(request.url)?.clone();
    if (!stored) return undefined;
    if (request.headers.get('If-None-Match') === stored.headers.get('ETag')) return new Response(null, { status: 304, headers: stored.headers });
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('Range') ?? '');
    if (!range) return stored;
    const all = new Uint8Array(await stored.arrayBuffer());
    const [from, to] = [Number(range[1]), Math.min(Number(range[2]), all.length - 1)];
    const headers = new Headers(stored.headers);
    headers.set('Content-Range', `bytes ${from}-${to}/${all.length}`);
    headers.set('Content-Length', String(to - from + 1));
    return new Response(all.slice(from, to + 1), { status: 206, headers });
  }
  async put(request: Request, response: Response): Promise<void> {
    if (response.status === 206) throw new TypeError('Cache API does not support 206');
    this.puts.push(request.url);
    this.store.set(request.url, new Response(await response.arrayBuffer(), { status: response.status, headers: response.headers }));
  }
}

function setup(version = 'test', warmLimit?: number) {
  const bucket = new FakeBucket();
  bucket.files.set(`v/${version}/polities/a.pmtiles`, BYTES);
  bucket.files.set(`v/${version}/index.json`, new TextEncoder().encode('{"a":1}'));
  bucket.files.set(`v/${version}/basemap/land.geojson`, new TextEncoder().encode('{}'));
  bucket.files.set(`v/${version}/media/p.webp`, BYTES);
  bucket.files.set(`v/${version}/notes.csv`, BYTES);
  const cache = new FakeCache();
  const pending: Promise<unknown>[] = [];
  const env: Env = { DATA: bucket, DATA_VERSION: version };
  const call = (path: string, init: RequestInit = {}) =>
    handleData(new Request(`${ORIGIN}${path}`, init), env, { cache, waitUntil: (p) => void pending.push(p), warmLimit });
  return { bucket, cache, env, call, settle: () => Promise.all(pending) };
}

const bytes = async (r: Response): Promise<number[]> => [...new Uint8Array(await r.arrayBuffer())];

describe('full reads', () => {
  it('answers 200 with the object, its type, length, validators and the security headers', async () => {
    const { call, bucket } = setup();
    const r = await call('/data/polities/a.pmtiles');
    expect(r.status).toBe(200);
    expect(await bytes(r)).toEqual([...BYTES]);
    expect(r.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(r.headers.get('Content-Length')).toBe('100');
    expect(r.headers.get('Accept-Ranges')).toBe('bytes');
    expect(r.headers.get('ETag')).toBe('"etag-v/test/polities/a.pmtiles"');
    expect(r.headers.get('Last-Modified')).toBe('Sun, 20 Dec 2026 10:00:00 GMT');
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(r.headers.get(k), k).toBe(v);
    expect(bucket.calls).toEqual(['get v/test/polities/a.pmtiles']);
  });

  it('reads the key v/<DATA_VERSION>/<path>, so another version is another folder', async () => {
    const { call, bucket } = setup('2026-12-19');
    expect((await call('/data/index.json')).status).toBe(200);
    expect(bucket.calls).toEqual(['get v/2026-12-19/index.json']);
    const old = setup('2026-12-18');
    old.bucket.files.clear();
    expect((await old.call('/data/index.json')).status).toBe(404);
  });

  it('answers 404 for a missing key and never lists the bucket', async () => {
    const { call, bucket } = setup();
    const r = await call('/data/nope.json');
    expect(r.status).toBe(404);
    expect(bucket.calls).toEqual(['get v/test/nope.json']);
    expect((await call('/data/')).status).toBe(400);
    expect(bucket.calls.every((c) => /^(get|head) v\/test\/[^/]/.test(c))).toBe(true);
  });

  it('sends the content type and cache rule of each kind of file', async () => {
    const { call } = setup();
    const kinds: [string, string, string][] = [
      ['/data/polities/a.pmtiles', 'application/octet-stream', 'public, max-age=86400, no-transform'],
      ['/data/index.json', 'application/json; charset=utf-8', 'public, max-age=300'],
      ['/data/basemap/land.geojson', 'application/geo+json', 'public, max-age=0, must-revalidate'],
      ['/data/media/p.webp', 'image/webp', 'public, max-age=0, must-revalidate'],
      ['/data/notes.csv', 'application/octet-stream', 'public, max-age=0, must-revalidate'],
    ];
    for (const [path, type, cache] of kinds) {
      const r = await call(path);
      expect(r.headers.get('Content-Type'), path).toBe(type);
      expect(r.headers.get('Cache-Control'), path).toBe(cache);
      expect(r.headers.get('Content-Encoding'), path).toBeNull();
    }
    expect(contentTypeFor('X.PMTILES')).toBe('application/octet-stream');
    expect(cacheControlFor('a/B.JSON')).toBe('public, max-age=300');
  });
});

describe('Range', () => {
  it('answers 206 with Content-Range for a closed range', async () => {
    const { call } = setup();
    const r = await call('/data/polities/a.pmtiles', { headers: { Range: 'bytes=10-19' } });
    expect(r.status).toBe(206);
    expect(r.headers.get('Content-Range')).toBe('bytes 10-19/100');
    expect(r.headers.get('Content-Length')).toBe('10');
    expect(await bytes(r)).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    expect(r.headers.get('Accept-Ranges')).toBe('bytes');
  });

  it('answers an open range, a suffix and an end past the file', async () => {
    const { call } = setup();
    const open = await call('/data/polities/a.pmtiles', { headers: { Range: 'bytes=95-' } });
    expect(open.headers.get('Content-Range')).toBe('bytes 95-99/100');
    const suffix = await call('/data/polities/a.pmtiles', { headers: { Range: 'bytes=-4' } });
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get('Content-Range')).toBe('bytes 96-99/100');
    const past = await call('/data/polities/a.pmtiles', { headers: { Range: 'bytes=90-500' } });
    expect(past.headers.get('Content-Range')).toBe('bytes 90-99/100');
    expect(await bytes(past)).toEqual([90, 91, 92, 93, 94, 95, 96, 97, 98, 99]);
  });

  it('answers 416 with the size when the range starts past the end (R2 error 10039)', async () => {
    const { call, bucket } = setup();
    const r = await call('/data/polities/a.pmtiles', { headers: { Range: 'bytes=100-' } });
    expect(r.status).toBe(416);
    expect(r.headers.get('Content-Range')).toBe('bytes */100');
    expect(bucket.calls.at(-1)).toBe('head v/test/polities/a.pmtiles');
    const missing = await call('/data/none.pmtiles', { headers: { Range: 'bytes=100-' } });
    expect(missing.status).toBe(404);
  });

  it('answers 416 for a malformed range without reading the body, and ignores several ranges or another unit', async () => {
    const { call, bucket } = setup();
    for (const bad of ['bytes=', 'bytes=-', 'bytes=9-3', 'bytes=-0']) {
      const r = await call('/data/polities/a.pmtiles', { headers: { Range: bad } });
      expect(r.status, bad).toBe(416);
      expect(r.headers.get('Content-Range'), bad).toBe('bytes */100');
    }
    expect(bucket.calls.every((c) => c.startsWith('head '))).toBe(true);
    for (const ignored of ['bytes=0-1,5-6', 'items=0-1']) {
      const r = await call('/data/polities/a.pmtiles', { headers: { Range: ignored } });
      expect(r.status, ignored).toBe(200);
      expect(await bytes(r)).toHaveLength(100);
    }
  });

  it('parses one range', () => {
    expect(parseRange('bytes=0-0')).toEqual({ offset: 0, length: 1 });
    expect(parseRange('bytes=5-')).toEqual({ offset: 5 });
    expect(parseRange('bytes=-5')).toEqual({ suffix: 5 });
    expect(parseRange('BYTES=1-2')).toEqual({ offset: 1, length: 2 });
    expect(parseRange('bytes=1-2,4-5')).toBe('ignore');
  });
});

describe('HEAD and conditional requests', () => {
  it('answers HEAD with the headers and no body, from one head call', async () => {
    const { call, bucket } = setup();
    const r = await call('/data/polities/a.pmtiles', { method: 'HEAD' });
    expect(r.status).toBe(200);
    expect(r.body).toBeNull();
    expect(r.headers.get('Content-Length')).toBe('100');
    expect(r.headers.get('ETag')).toBe('"etag-v/test/polities/a.pmtiles"');
    expect(bucket.calls).toEqual(['head v/test/polities/a.pmtiles']);
    expect((await call('/data/none.json', { method: 'HEAD' })).status).toBe(404);
  });

  it('answers 304 on If-None-Match with the validators and no body', async () => {
    const { call } = setup();
    const r = await call('/data/index.json', { headers: { 'If-None-Match': '"etag-v/test/index.json"' } });
    expect(r.status).toBe(304);
    expect(r.body).toBeNull();
    expect(r.headers.get('ETag')).toBe('"etag-v/test/index.json"');
    expect(r.headers.get('Cache-Control')).toBe('public, max-age=300');
    const other = await call('/data/index.json', { headers: { 'If-None-Match': '"x"' } });
    expect(other.status).toBe(200);
  });

  it('answers 412 when If-Match fails', async () => {
    const { call } = setup();
    const r = await call('/data/index.json', { headers: { 'If-Match': '"x"' } });
    expect(r.status).toBe(412);
  });
});

describe('protection', () => {
  it('answers only GET, HEAD and OPTIONS', async () => {
    const { call, bucket } = setup();
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const r = await call('/data/index.json', { method, body: '{}' });
      expect(r.status, method).toBe(405);
      expect(r.headers.get('Allow')).toBe('GET, HEAD, OPTIONS');
    }
    const options = await call('/data/index.json', { method: 'OPTIONS' });
    expect(options.status).toBe(204);
    expect(options.headers.get('Allow')).toBe('GET, HEAD, OPTIONS');
    expect(options.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(bucket.calls).toEqual([]);
  });

  it('refuses a key outside v/<DATA_VERSION>/', async () => {
    const { call, bucket } = setup();
    const bad = [
      '/data/../secret.json',
      '/data/%2e%2e/secret.json',
      '/data/a/../../secret.json',
      '/data/a/%2e%2e/%2e%2e/secret.json',
      '/data/a%2fb.json',
      '/data/a%2Fb.json',
      '/data/a%5cb.json',
      '/data//index.json',
      '/data/a//b.json',
      '/data/a/',
      '/data/',
      '/data/%00.json',
      '/data/a%0a.json',
      '/data/%',
      '/data/%e0%a4%a.json',
    ];
    for (const path of bad) {
      const r = await call(path);
      expect(r.status, path).toBe(400);
    }
    expect(bucket.calls).toEqual([]);
    expect(relativeKey('/data/a/b.json')).toBe('a/b.json');
    expect(relativeKey('/elsewhere/a.json')).toBeNull();
    expect(relativeKey('/data/caf%C3%A9.json')).toBe('café.json');
  });

  it('refuses a cross-site read and allows the page itself, curl and a same-origin Origin', async () => {
    const { call, bucket } = setup();
    expect((await call('/data/index.json', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403);
    expect((await call('/data/index.json', { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    expect((await call('/data/index.json', { headers: { Origin: 'null' } })).status).toBe(403);
    expect((await call('/data/index.json', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    expect(bucket.calls).toEqual([]);
    expect((await call('/data/index.json', { headers: { 'Sec-Fetch-Site': 'same-origin' } })).status).toBe(200);
    expect((await call('/data/index.json', { headers: { 'Sec-Fetch-Site': 'none' } })).status).toBe(200);
    expect((await call('/data/index.json', { headers: { Origin: ORIGIN } })).status).toBe(200);
    expect((await call('/data/index.json')).status).toBe(200);
  });

  it('fails closed when DATA_VERSION is missing or not a plain name', async () => {
    for (const version of ['', '../x', 'a/b', 'a b']) {
      const { call, bucket } = setup();
      const r = await handleData(new Request(`${ORIGIN}/data/index.json`), { DATA: bucket, DATA_VERSION: version }, { cache: new FakeCache(), waitUntil: () => {} });
      expect(r.status, version).toBe(500);
      expect(bucket.calls).toEqual([]);
      void call;
    }
  });
});

describe('cache', () => {
  it('stores the full object of a plain GET and answers the next one from the cache', async () => {
    const { call, cache, bucket, settle } = setup();
    const first = await call('/data/index.json');
    await first.arrayBuffer();
    await settle();
    expect(cache.puts).toEqual([`${ORIGIN}/data/index.json?v=test`]);
    expect(first.headers.get('X-Data-Cache')).toBe('miss');
    const again = await call('/data/index.json');
    expect(again.headers.get('X-Data-Cache')).toBe('hit');
    expect(await again.text()).toBe('{"a":1}');
    expect(bucket.calls).toEqual(['get v/test/index.json']);
  });

  it('never stores a 206, a HEAD, a 404 or a 304', async () => {
    const { call, cache, settle } = setup();
    await call('/data/polities/a.pmtiles', { method: 'HEAD' });
    await call('/data/none.json');
    await call('/data/none.json', { headers: { Range: 'bytes=0-9' } });
    await call('/data/index.json', { headers: { 'If-None-Match': '"etag-v/test/index.json"' } });
    await settle();
    expect(cache.puts).toEqual([]);
  });

  it('warms the whole object after a ranged miss, then answers the next ranges from the cache', async () => {
    const { call, cache, bucket, settle } = setup();
    const first = await call('/data/polities/a.pmtiles', { headers: { Range: 'bytes=10-19' } });
    expect(first.status).toBe(206);
    expect(first.headers.get('X-Data-Cache')).toBe('miss');
    expect(await bytes(first)).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    await settle();
    // What was put is the full object as a 200, never the 206.
    expect(cache.puts).toEqual([`${ORIGIN}/data/polities/a.pmtiles?v=test`]);
    const stored = cache.store.get(cache.puts[0]!)!;
    expect(stored.status).toBe(200);
    expect(stored.headers.get('Content-Length')).toBe('100');
    expect(stored.headers.get('ETag')).toBe('"etag-v/test/polities/a.pmtiles"');
    expect(stored.headers.get('Cache-Control')).toBe('public, max-age=86400, no-transform');
    expect(bucket.calls).toEqual(['get v/test/polities/a.pmtiles {"offset":10,"length":10}', 'get v/test/polities/a.pmtiles']);

    const second = await call('/data/polities/a.pmtiles', { headers: { Range: 'bytes=40-44' } });
    expect(second.status).toBe(206);
    expect(second.headers.get('X-Data-Cache')).toBe('hit');
    expect(second.headers.get('Content-Range')).toBe('bytes 40-44/100');
    expect(await bytes(second)).toEqual([40, 41, 42, 43, 44]);
    expect(bucket.calls).toHaveLength(2);
  });

  it('warms a burst of ranged reads once, and keeps the first answers correct', async () => {
    const { call, bucket, settle } = setup();
    const answers = await Promise.all([0, 10, 20].map((n) => call('/data/polities/a.pmtiles', { headers: { Range: `bytes=${n}-${n + 1}` } })));
    expect(answers.map((r) => r.status)).toEqual([206, 206, 206]);
    await settle();
    expect(bucket.calls.filter((c) => c === 'get v/test/polities/a.pmtiles')).toHaveLength(1);
  });

  it('does not warm an object over the limit, and a failed warm-up does not break the answer', async () => {
    const big = setup('test', 50);
    const r = await big.call('/data/polities/a.pmtiles', { headers: { Range: 'bytes=0-9' } });
    expect(r.status).toBe(206);
    await big.settle();
    expect(big.cache.puts).toEqual([]);
    expect(big.bucket.calls).toHaveLength(1);

    const broken = setup();
    broken.cache.put = async () => {
      throw new Error('cache is down');
    };
    const ok = await broken.call('/data/polities/a.pmtiles', { headers: { Range: 'bytes=0-9' } });
    expect(ok.status).toBe(206);
    await expect(broken.settle()).resolves.toBeDefined();
  });

  it('keys the copy by data version, so a new version never serves the old copy', async () => {
    const a = setup('v1');
    await (await a.call('/data/index.json')).arrayBuffer();
    await a.settle();
    expect([...a.cache.store.keys()]).toEqual([`${ORIGIN}/data/index.json?v=v1`]);
    const b = setup('v2');
    b.cache.store.set(`${ORIGIN}/data/index.json?v=v1`, new Response('old'));
    expect(await (await b.call('/data/index.json')).text()).toBe('{"a":1}');
  });

  it('does not read the cache for a refused request', async () => {
    const { call, cache } = setup();
    cache.store.set(`${ORIGIN}/data/index.json?v=test`, new Response('cached'));
    expect((await call('/data/index.json', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403);
    expect((await call('/data/../index.json')).status).toBe(400);
  });
});

describe('headers stay equal to vercel.json', () => {
  const config = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8')) as {
    headers: { source: string; headers: { key: string; value: string }[] }[];
  };
  const rule = (source: string) => Object.fromEntries(config.headers.find((h) => h.source === source)!.headers.map((h) => [h.key, h.value]));

  it('sends the `/(.*)` rule on every file', () => {
    expect(SECURITY_HEADERS).toEqual(rule('/(.*)'));
  });

  it('sends the content type of the pmtiles rule and the json cache rule', () => {
    expect(contentTypeFor('a.pmtiles')).toBe(rule('/data/(.*)\\.pmtiles')['Content-Type']);
    expect(cacheControlFor('a.json')).toBe(rule('/data/(.*)\\.json')['Cache-Control']);
    expect(cacheControlFor('a.pmtiles')).toBe(rule('/data/(.*)\\.pmtiles')['Cache-Control']);
  });
});
