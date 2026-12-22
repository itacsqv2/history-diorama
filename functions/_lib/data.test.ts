import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  cacheControlFor,
  contentTypeFor,
  failedPrecondition,
  handleData,
  ifRangeHolds,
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
  /** When set, every call throws it, as R2 does for a key it refuses or a service error. */
  failure: Error | null = null;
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
    if (this.failure) throw this.failure;
    const data = this.files.get(key);
    return data ? this.object(key, data, undefined, false) : null;
  }
  async get(key: string, options: { range?: R2RangeOption; onlyIf?: Headers } = {}): Promise<R2ObjectLike | null> {
    this.calls.push(`get ${key}${options.range ? ` ${JSON.stringify(options.range)}` : ''}`);
    if (this.failure) throw this.failure;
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

/**
 * Like the Workers cache where the Function depends on it: an entry that says `max-age=0` is never served; a Range on a
 * stored 200 with a Content-Length is cut to a 206; `If-None-Match` gives a 304, a failing `If-Match` a 412, and an
 * `If-Range` that does not match the ETag gives the whole object. `asked` keeps every lookup, so a test can see what the
 * Function passed on.
 */
class FakeCache implements CacheLike {
  readonly store = new Map<string, Response>();
  readonly puts: string[] = [];
  readonly asked: Request[] = [];
  async match(request: Request): Promise<Response | undefined> {
    this.asked.push(request);
    const stored = this.store.get(request.url)?.clone();
    if (!stored) return undefined;
    if (/max-age=0\b/.test(stored.headers.get('Cache-Control') ?? '')) return undefined;
    const etag = stored.headers.get('ETag');
    const ifMatch = request.headers.get('If-Match');
    if (ifMatch !== null && ifMatch !== etag) return new Response(null, { status: 412, headers: stored.headers });
    if (request.headers.get('If-None-Match') === etag) return new Response(null, { status: 304, headers: stored.headers });
    const ifRange = request.headers.get('If-Range');
    const range = ifRange !== null && ifRange !== etag ? null : /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('Range') ?? '');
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
    // A miss also looks for the manifest of the version, to see whether the file is shared with an older one; it never lists.
    expect(bucket.calls).toEqual(['get v/test/nope.json', 'get manifests/test.json']);
    expect((await call('/data/')).status).toBe(400);
    expect(bucket.calls.every((c) => /^(get|head) (v\/test|manifests)\/[^/]/.test(c))).toBe(true);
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

describe('conditional requests, by RFC 9110', () => {
  const etag = '"e"';
  const uploaded = new Date('2026-12-20T10:00:00Z');
  const check = (h: Record<string, string>) => failedPrecondition(new Headers(h), etag, uploaded);

  it('gives 412 for a failing If-Match or If-Unmodified-Since, and 304 for a matching If-None-Match', () => {
    expect(check({})).toBeNull();
    expect(check({ 'If-Match': '"x"' })).toBe(412);
    expect(check({ 'If-Match': '"x", "e"' })).toBeNull();
    expect(check({ 'If-Match': '*' })).toBeNull();
    expect(check({ 'If-Match': 'W/"e"' })).toBe(412); // If-Match compares strongly
    expect(check({ 'If-Unmodified-Since': 'Sat, 19 Dec 2026 10:00:00 GMT' })).toBe(412);
    expect(check({ 'If-Unmodified-Since': 'Sun, 20 Dec 2026 10:00:00 GMT' })).toBeNull();
    expect(check({ 'If-None-Match': '"e"' })).toBe(304);
    expect(check({ 'If-None-Match': 'W/"e"' })).toBe(304); // If-None-Match compares weakly
    expect(check({ 'If-None-Match': '"x"' })).toBeNull();
    expect(check({ 'If-Modified-Since': 'Sun, 20 Dec 2026 10:00:00 GMT' })).toBe(304);
    expect(check({ 'If-Modified-Since': 'Sat, 19 Dec 2026 10:00:00 GMT' })).toBeNull();
  });

  it('lets If-Match decide first: a passing one with a matching If-None-Match is 304, a failing one is 412', () => {
    expect(check({ 'If-Match': '"e"', 'If-None-Match': '"e"' })).toBe(304);
    expect(check({ 'If-Match': '"x"', 'If-None-Match': '"e"' })).toBe(412);
    expect(check({ 'If-None-Match': '"x"', 'If-Modified-Since': 'Sun, 20 Dec 2026 10:00:00 GMT' })).toBeNull(); // IMS is ignored beside INM
  });

  it('answers a GET with a passing If-Match and a matching If-None-Match with 304, and a failing If-Match with 412', async () => {
    const { call } = setup();
    const tag = '"etag-v/test/index.json"';
    expect((await call('/data/index.json', { headers: { 'If-Match': tag, 'If-None-Match': tag } })).status).toBe(304);
    expect((await call('/data/index.json', { headers: { 'If-Match': '"x"', 'If-None-Match': tag } })).status).toBe(412);
    expect((await call('/data/index.json', { headers: { 'If-Match': tag } })).status).toBe(200);
    expect((await call('/data/index.json', { headers: { 'If-Unmodified-Since': 'Sat, 19 Dec 2026 10:00:00 GMT' } })).status).toBe(412);
  });

  it('honours the conditionals on HEAD too', async () => {
    const { call } = setup();
    const tag = '"etag-v/test/index.json"';
    const none = await call('/data/index.json', { method: 'HEAD', headers: { 'If-None-Match': tag } });
    expect(none.status).toBe(304);
    expect(none.headers.get('ETag')).toBe(tag);
    expect((await call('/data/index.json', { method: 'HEAD', headers: { 'If-Match': '"x"' } })).status).toBe(412);
    expect((await call('/data/index.json', { method: 'HEAD', headers: { 'If-Modified-Since': 'Sun, 20 Dec 2026 10:00:00 GMT' } })).status).toBe(304);
    expect((await call('/data/index.json', { method: 'HEAD', headers: { 'If-Match': tag } })).status).toBe(200);
  });

  it('gives the same answers when the edge holds a copy: If-Match and If-Unmodified-Since never read it', async () => {
    const { call, cache, settle } = setup();
    await (await call('/data/index.json')).arrayBuffer();
    await settle();
    cache.asked.length = 0;
    expect((await call('/data/index.json', { headers: { 'If-Match': '"nope"' } })).status).toBe(412);
    expect((await call('/data/index.json', { headers: { 'If-Unmodified-Since': 'Sat, 19 Dec 2026 10:00:00 GMT' } })).status).toBe(412);
    expect(cache.asked).toEqual([]);
    const tag = '"etag-v/test/index.json"';
    expect((await call('/data/index.json', { headers: { 'If-Match': tag } })).status).toBe(200);
    expect((await call('/data/index.json', { headers: { 'If-None-Match': tag } })).status).toBe(304); // this one the edge may answer
    expect(cache.asked).toHaveLength(1);
  });
});

describe('If-Range', () => {
  const tag = '"etag-v/test/polities/a.pmtiles"';
  const date = 'Sun, 20 Dec 2026 10:00:00 GMT';

  it('holds for the strong ETag or the exact date only', () => {
    const uploaded = new Date('2026-12-20T10:00:00Z');
    expect(ifRangeHolds('"e"', '"e"', uploaded)).toBe(true);
    expect(ifRangeHolds('"x"', '"e"', uploaded)).toBe(false);
    expect(ifRangeHolds('W/"e"', 'W/"e"', uploaded)).toBe(false);
    expect(ifRangeHolds('"e"', 'W/"e"', uploaded)).toBe(false);
    expect(ifRangeHolds(date, '"e"', uploaded)).toBe(true);
    expect(ifRangeHolds('Sat, 19 Dec 2026 10:00:00 GMT', '"e"', uploaded)).toBe(false);
    expect(ifRangeHolds('yesterday', '"e"', uploaded)).toBe(false);
  });

  it.each([false, true])('keeps the Range for a current validator and sends the whole object for a stale one (edge copy: %s)', async (cached) => {
    const { call, cache, settle } = setup();
    if (cached) {
      await (await call('/data/polities/a.pmtiles')).arrayBuffer();
      await settle();
      expect(cache.puts).toHaveLength(1);
    }
    const ranged = (ifRange: string) => call('/data/polities/a.pmtiles', { headers: { Range: 'bytes=10-19', 'If-Range': ifRange } });
    const fresh = await ranged(tag);
    expect(fresh.status).toBe(206);
    expect(await bytes(fresh)).toHaveLength(10);
    const freshDate = await ranged(date);
    expect(freshDate.status).toBe(206);
    for (const stale of ['"stale"', 'Sat, 19 Dec 2026 10:00:00 GMT', `W/${tag}`]) {
      const r = await ranged(stale);
      expect(r.status, stale).toBe(200);
      expect(r.headers.get('Content-Range'), stale).toBeNull();
      expect(await bytes(r), stale).toEqual([...BYTES]);
    }
  });

  it('answers 404 for a missing file and 502 when R2 fails while it checks the validator', async () => {
    const { call, bucket } = setup();
    expect((await call('/data/none.pmtiles', { headers: { Range: 'bytes=0-1', 'If-Range': tag } })).status).toBe(404);
    bucket.failure = new Error('R2 is down');
    expect((await call('/data/polities/a.pmtiles', { headers: { Range: 'bytes=0-1', 'If-Range': tag } })).status).toBe(502);
  });

  it('costs no extra R2 call without a Range or without If-Range', async () => {
    const { call, bucket } = setup();
    await call('/data/polities/a.pmtiles', { headers: { 'If-Range': tag } });
    await call('/data/polities/a.pmtiles', { headers: { Range: 'bytes=0-1' } });
    expect(bucket.calls.filter((c) => c.startsWith('head'))).toEqual([]);
  });
});

describe('what the edge may keep', () => {
  it('skips the put and the warm-up for a file that revalidates on every request', async () => {
    const { call, cache, bucket, settle } = setup();
    for (const path of ['/data/basemap/land.geojson', '/data/media/p.webp', '/data/notes.csv']) {
      await (await call(path)).arrayBuffer();
      const ranged = await call(path, { headers: { Range: 'bytes=0-1' } });
      expect(ranged.status, path).toBe(206);
    }
    await settle();
    expect(cache.puts).toEqual([]);
    expect(cache.asked).toEqual([]);
    expect(bucket.calls).toEqual([
      'get v/test/basemap/land.geojson', 'get v/test/basemap/land.geojson {"offset":0,"length":2}',
      'get v/test/media/p.webp', 'get v/test/media/p.webp {"offset":0,"length":2}',
      'get v/test/notes.csv', 'get v/test/notes.csv {"offset":0,"length":2}',
    ]);
  });

  it('still revalidates such a file with the ETag through R2', async () => {
    const { call } = setup();
    const r = await call('/data/media/p.webp', { headers: { 'If-None-Match': '"etag-v/test/media/p.webp"' } });
    expect(r.status).toBe(304);
  });

  it('does not serve an entry that says max-age=0, even if one is there', async () => {
    const { call, cache } = setup();
    cache.store.set(`${ORIGIN}/data/media/p.webp?v=test`, new Response('stale', { headers: { 'Cache-Control': 'public, max-age=0, must-revalidate' } }));
    expect((await (await call('/data/media/p.webp')).arrayBuffer()).byteLength).toBe(100);
  });
});

describe('the cache key', () => {
  it('is built from the raw path, so an encoded dot or an encoded ? never reaches another file', async () => {
    const { call, cache, bucket, settle } = setup();
    await (await call('/data/index.json')).arrayBuffer();
    await settle();
    cache.asked.length = 0;
    const dots = await call('/data/%252e%252e/data/index.json');
    expect(dots.status).toBe(404);
    expect(dots.headers.get('X-Data-Cache')).toBeNull();
    expect(bucket.calls.at(-2)).toBe('get v/test/%2e%2e/data/index.json');
    expect(cache.asked.map((r) => r.url)).toEqual([`${ORIGIN}/data/%252e%252e/data/index.json?v=test`]);

    bucket.files.set('v/test/index?v=t#.json', new TextEncoder().encode('odd'));
    const odd = await call('/data/index%3Fv%3Dt%23.json');
    expect(odd.status).toBe(200);
    expect(await odd.text()).toBe('odd');
    await settle();
    expect(cache.puts).toEqual([`${ORIGIN}/data/index.json?v=test`, `${ORIGIN}/data/index%3Fv%3Dt%23.json?v=test`]);
    expect(new URL(cache.puts[1]!).search).toBe('?v=test');
    expect(new URL(cache.puts[1]!).hash).toBe('');
  });

  it('leaves the Range out for several ranges or another unit, so the edge never builds a multipart answer', async () => {
    const { call, cache, settle } = setup();
    await (await call('/data/polities/a.pmtiles')).arrayBuffer();
    await settle();
    cache.asked.length = 0;
    for (const odd of ['bytes=0-1,5-6', 'items=0-1']) {
      const r = await call('/data/polities/a.pmtiles', { headers: { Range: odd } });
      expect(r.status, odd).toBe(200);
      expect(r.headers.get('X-Data-Cache'), odd).toBe('hit');
      expect(await bytes(r), odd).toHaveLength(100);
    }
    expect(cache.asked.map((r) => r.headers.get('Range'))).toEqual([null, null]);
    await call('/data/polities/a.pmtiles', { headers: { Range: 'bytes=3-4' } });
    expect(cache.asked.at(-1)!.headers.get('Range')).toBe('bytes=3-4');
  });
});

describe('R2 failures', () => {
  it('refuses a key over 1024 bytes before it reaches R2', async () => {
    const { call, bucket } = setup();
    const r = await call(`/data/${'a'.repeat(1100)}.json`);
    expect(r.status).toBe(400);
    expect(bucket.calls).toEqual([]);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(r.headers.get(k), k).toBe(v);
    // The limit counts the whole key, v/<version>/ included, in bytes: 'é' is two.
    expect((await call(`/data/${'a'.repeat(1010)}.json`)).status).toBe(404);
    expect((await call(`/data/${'%C3%A9'.repeat(520)}.json`)).status).toBe(400);
  });

  it('answers 502 with the security headers when R2 throws, and not 1101', async () => {
    const { call, bucket } = setup();
    bucket.failure = new Error('R2 internal error (10001)');
    for (const init of [{}, { method: 'HEAD' }, { headers: { Range: 'bytes=0-9' } }]) {
      const r = await call('/data/index.json', init);
      expect(r.status, JSON.stringify(init)).toBe(502);
      expect(r.headers.get('Cache-Control')).toBe('no-store');
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) expect(r.headers.get(k), k).toBe(v);
    }
  });

  it('answers 502 when the check after a range past the end fails too', async () => {
    const { call, bucket } = setup();
    const real = bucket.head.bind(bucket);
    bucket.head = async (key) => {
      if (bucket.calls.length > 0) throw new Error('head failed');
      return real(key);
    };
    expect((await call('/data/polities/a.pmtiles', { headers: { Range: 'bytes=100-' } })).status).toBe(502);
  });

  it('serves from R2 when the edge cache throws', async () => {
    const { call, cache } = setup();
    cache.match = async () => {
      throw new Error('cache is down');
    };
    expect((await call('/data/index.json')).status).toBe(200);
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

describe('files shared with an older version', () => {
  const OLD = '2026-12-19';
  const NEW = '2026-12-22';
  const manifest = (files: Record<string, { from?: unknown }>) => new TextEncoder().encode(JSON.stringify({ version: NEW, files }));

  /** The new version owns `index.json`; `polities/a.pmtiles` and `media/p.webp` live in the old folder. */
  function shared(files: Record<string, { from?: unknown }> = { 'index.json': {}, 'polities/a.pmtiles': { from: OLD }, 'media/p.webp': { from: OLD } }) {
    const s = setup(NEW);
    for (const k of [...s.bucket.files.keys()]) s.bucket.files.delete(k);
    s.bucket.files.set(`v/${NEW}/index.json`, new TextEncoder().encode('{"new":1}'));
    s.bucket.files.set(`v/${OLD}/polities/a.pmtiles`, BYTES);
    s.bucket.files.set(`v/${OLD}/media/p.webp`, BYTES);
    s.bucket.files.set(`v/${OLD}/gone.json`, new TextEncoder().encode('{}'));
    s.bucket.files.set(`manifests/${NEW}.json`, manifest(files));
    return s;
  }

  it('serves a file from the older folder when the manifest names it, with that object`s own validators', async () => {
    const { call, bucket } = shared();
    const r = await call('/data/polities/a.pmtiles');
    expect(r.status).toBe(200);
    expect(await bytes(r)).toEqual([...BYTES]);
    expect(r.headers.get('ETag')).toBe(`"etag-v/${OLD}/polities/a.pmtiles"`);
    expect(bucket.calls).toEqual([`get v/${NEW}/polities/a.pmtiles`, `get manifests/${NEW}.json`, `get v/${OLD}/polities/a.pmtiles`]);
  });

  it('answers HEAD and a range of a shared file', async () => {
    const { call } = shared();
    const head = await call('/data/polities/a.pmtiles', { method: 'HEAD' });
    expect([head.status, head.headers.get('Content-Length')]).toEqual([200, '100']);
    const part = await call('/data/polities/a.pmtiles', { headers: { Range: 'bytes=10-19' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('Content-Range')).toBe('bytes 10-19/100');
    expect(await bytes(part)).toEqual([...BYTES.slice(10, 20)]);
  });

  it('answers 416 for a range past the end of a shared file', async () => {
    const { call } = shared();
    const r = await call('/data/polities/a.pmtiles', { headers: { Range: 'bytes=500-600' } });
    expect([r.status, r.headers.get('Content-Range')]).toEqual([416, 'bytes */100']);
  });

  it('never reads the manifest for a file the version owns', async () => {
    const { call, bucket } = shared();
    expect((await call('/data/index.json')).status).toBe(200);
    expect(bucket.calls).toEqual([`get v/${NEW}/index.json`]);
  });

  it('reads the manifest once for several shared files inside the minute', async () => {
    const { call, bucket } = shared();
    await call('/data/polities/a.pmtiles');
    await call('/data/media/p.webp');
    expect(bucket.calls.filter((c) => c.startsWith('get manifests/'))).toHaveLength(1);
  });

  it('keeps a deleted file deleted: a path the manifest does not list is a 404 though an older folder holds it', async () => {
    const { call } = shared();
    expect((await call('/data/gone.json')).status).toBe(404);
  });

  it('is a 404 with no manifest, a manifest that is not JSON, or an entry with no `from`', async () => {
    const none = shared();
    none.bucket.files.delete(`manifests/${NEW}.json`);
    expect((await none.call('/data/polities/a.pmtiles')).status).toBe(404);
    const broken = shared();
    broken.bucket.files.set(`manifests/${NEW}.json`, new TextEncoder().encode('not json'));
    expect((await broken.call('/data/polities/a.pmtiles')).status).toBe(404);
    const owned = shared({ 'polities/a.pmtiles': {} });
    expect((await owned.call('/data/polities/a.pmtiles')).status).toBe(404);
  });

  it('ignores a `from` that is not a version name or is the version itself', async () => {
    const bad = shared({ 'polities/a.pmtiles': { from: '../x' }, 'media/p.webp': { from: NEW }, 'index.json': { from: 7 } });
    expect((await bad.call('/data/polities/a.pmtiles')).status).toBe(404);
    expect((await bad.call('/data/media/p.webp')).status).toBe(404);
  });

  it('answers 502 when the store fails while the manifest is read, and does not remember a guess', async () => {
    const { call, bucket } = shared();
    bucket.failure = new Error('R2 down');
    expect((await call('/data/polities/a.pmtiles')).status).toBe(502);
    bucket.failure = null;
    expect((await call('/data/polities/a.pmtiles')).status).toBe(200);
  });

  it('keeps the edge copy under the requested version, whichever folder the bytes came from', async () => {
    const { call, cache, settle } = shared();
    await call('/data/polities/a.pmtiles');
    await settle();
    // `.pmtiles` is reusable, so the copy is stored under the new version`s key.
    expect([...cache.store.keys()]).toEqual([`${ORIGIN}/data/polities/a.pmtiles?v=${NEW}`]);
  });
});
