/**
 * The /data/* Pages Function (issue #274, M7 step 1): it answers GET and HEAD from the private R2 bucket, so the
 * app keeps asking for `/data/...` on its own origin and the CSP stays `'self'`.
 *
 * - **Key.** The index of the version names the R2 key of `/data/<path>` (#306, `dataIndex.ts`): the file may live in the
 *   folder of an older version that has the same bytes. The Function never guesses a folder. A path that the index does
 *   not list is a 404; a missing or unreadable index file is a 502, because the version is not published. An index file
 *   comes from the memory of the isolate, else from the edge cache, else from R2. Only finished reads are kept: a
 *   request must not wait for a read that another request started, which Workers may cancel with that request. A new
 *   data version is a new value of the variable: no frontend build, and a rollback is the old value. One exception:
 *   `/data/guide/<path>` is read from `guide/<path>`, outside every version. The video guide shows the app, not a data
 *   version, so it is uploaded once per recording, never copied into each version, and the app names its folder
 *   (`app/src/guide/guide.ts`).
 * - **Range.** One range per request: 206 with `Content-Range`, or 416 with `Content-Range: bytes * /<size>` when it
 *   starts past the end (R2 throws error 10039 for that). Several ranges are ignored and the whole object is sent,
 *   which RFC 9110 allows (the cache lookup leaves the Range out too, so it never answers a multipart 206).
 *   `Accept-Ranges: bytes` is always sent. `If-Range` is decided here: a strong match with the ETag keeps the Range,
 *   anything else drops it and sends the whole object (one `head` call, only when the header is present).
 * - **Conditional.** The preconditions go to R2 (`onlyIf`), which answers without a body when one fails. The Function
 *   then picks the status by RFC 9110: 412 when `If-Match` or `If-Unmodified-Since` fails, else 304. A HEAD is
 *   evaluated the same way. A request with `If-Match` or `If-Unmodified-Since` never reads the edge copy.
 * - **Cache.** `caches.default` holds the full object only: `cache.put` refuses a 206, and `cache.match` cuts the
 *   range and answers conditional requests from the full copy. The key carries `DATA_VERSION`, so a version change
 *   never serves the old copy from the edge. A PMTiles client sends only ranges, so a ranged read that misses is
 *   served from R2 and, after the response (`waitUntil`), the Function reads the whole object once and puts it: the
 *   next ranges come from the edge. This warm-up is for objects up to `WARM_LIMIT_BYTES`. Only files the edge may reuse
 *   are stored: `cache.match` does not serve an entry with `max-age=0`, so the `.geojson` and `.webp` files (rule
 *   `max-age=0, must-revalidate`) skip the put and the warm-up. They are small, read whole, and revalidate with the
 *   ETag through R2 (a 304 costs no body); an `s-maxage` copy would serve a changed file for its lifetime.
 * - **Cache key.** Built from the raw, validated request path, never from the decoded key, so `%252e%252e` or an
 *   encoded `?` cannot reach another file's entry.
 * - **Protection.** Only GET, HEAD and OPTIONS. The bucket is never listed. A path that leaves the data folder
 *   (`..`, an encoded slash, an empty key, a backslash, a control character) gets 400. A cross-site read gets 403:
 *   `Sec-Fetch-Site: cross-site`, or an `Origin` that is not this page's origin. A key over 1024 bytes (R2's limit)
 *   gets 400, and an R2 error other than a range past the end gets 502 with the headers below. A request with neither header (curl,
 *   a script) is allowed. This stops hotlinking from other sites; it does not stop a determined scraper, and it is
 *   not meant to.
 *
 * The Function's responses do not pass through Pages' `_headers`, so the security headers of `vercel.json` are set
 * here, and `data.test.ts` checks they stay equal to the file.
 */

import { indexKey, shardOf } from './dataIndex.ts';

/** The part of an R2 object this Function reads. */
export interface R2ObjectLike {
  size: number;
  httpEtag: string;
  uploaded: Date;
  /** The range R2 served, when one was asked for. */
  range?: { offset: number; length: number };
  /** Absent when a precondition of `onlyIf` failed. */
  body?: ReadableStream<Uint8Array>;
}

export interface R2RangeOption {
  offset?: number;
  length?: number;
  suffix?: number;
}

export interface BucketLike {
  get(key: string, options?: { range?: R2RangeOption; onlyIf?: Headers }): Promise<R2ObjectLike | null>;
  head(key: string): Promise<R2ObjectLike | null>;
}

export interface CacheLike {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

export interface Env {
  /** The private R2 bucket `diorama-bucket`, jurisdiction `eu` (`wrangler.toml`). */
  DATA: BucketLike;
  /** The data version served: its index files are `index/<DATA_VERSION>/` in the bucket. */
  DATA_VERSION: string;
}

export interface Deps {
  cache: CacheLike;
  waitUntil: (promise: Promise<unknown>) => void;
  /** Largest object a ranged miss warms into the cache; `WARM_LIMIT_BYTES` unless a test sets another. */
  warmLimit?: number;
  /** Index files already read; the isolate's own map unless a test sets another. */
  indexMemory?: IndexMemory;
}

/** Index files by `<version>/<shard>`. */
export type IndexMemory = Map<string, Readonly<Record<string, unknown>>>;

/** Two versions' worth of index files, about 3 MB of text at 14,000 files a version. The oldest entry leaves first. */
export const INDEX_MEMORY_LIMIT = 512;
const indexMemory: IndexMemory = new Map();

/**
 * The Cache API's maximum object size is 512 MB (Workers limits, "Cache API limits"), and a warm-up reads the whole
 * object through the Function. 64 MB keeps it far below that limit and bounds the memory of one warm-up: the largest
 * archive today is 9 MB, and the whole data folder is about 85 MB.
 */
export const WARM_LIMIT_BYTES = 64 * 1024 * 1024;

/** Cache keys with a warm-up in flight in this isolate, so a burst of ranged reads on a cold archive warms it once. */
const warming = new Set<string>();

const PREFIX = '/data/';
/** The unversioned folder of the video guide: `/data/guide/<path>` reads `guide/<path>` (see the header). */
const GUIDE = 'guide/';
const VERSION = /^[A-Za-z0-9._-]{1,64}$/;
const ALLOWED = 'GET, HEAD, OPTIONS';

/** The `/(.*)` rule of `vercel.json`. */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};

const TYPES: Readonly<Record<string, string>> = {
  '.json': 'application/json; charset=utf-8',
  '.geojson': 'application/geo+json',
  '.webp': 'image/webp',
  '.pmtiles': 'application/octet-stream',
  // The video guide (`guide/`): a browser shows captions only from `text/vtt`.
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.vtt': 'text/vtt; charset=utf-8',
  // `osm/NOTICE.txt` holds "©" (#61).
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * `vercel.json`: `/data/(.*)\.pmtiles` and `/data/(.*)\.json`; every other file keeps the host's default. A PMTiles URL
 * has no version in it (the version is in the R2 key), so a year-long `immutable` would pin the old file in a browser
 * after a data update or a rollback: the archives stay at one day and revalidate with the ETag.
 */
const REVALIDATING_TILES = 'public, max-age=86400, no-transform';
const SHORT = 'public, max-age=300';
const REVALIDATE = 'public, max-age=0, must-revalidate';
const GUIDE_CACHE = 'public, max-age=31536000, immutable';
/** How long the edge keeps an index file. A published version never changes; the day bounds a mistake. */
const INDEX_CACHE = 'public, max-age=86400';

function extensionOf(key: string): string {
  const dot = key.lastIndexOf('.');
  return dot < 0 ? '' : key.slice(dot).toLowerCase();
}

export function cacheControlFor(key: string): string {
  // A guide folder never changes once uploaded (a new recording gets a new folder), so the browser and the edge keep it.
  if (key.startsWith(GUIDE)) return GUIDE_CACHE;
  const ext = extensionOf(key);
  if (ext === '.pmtiles') return REVALIDATING_TILES;
  if (ext === '.json') return SHORT;
  return REVALIDATE;
}

export function contentTypeFor(key: string): string {
  return TYPES[extensionOf(key)] ?? 'application/octet-stream';
}

/**
 * The path inside the data folder for a request path, or null when it is not a plain file path. The raw path is
 * checked first (an encoded slash or backslash is refused before it can be decoded into a separator), then each
 * decoded segment.
 */
export function relativeKey(pathname: string): string | null {
  if (!pathname.startsWith(PREFIX)) return null;
  const raw = pathname.slice(PREFIX.length);
  if (raw === '' || /%2f|%5c|%00/i.test(raw)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const segments = decoded.split('/');
  for (const s of segments) {
    if (s === '' || s === '.' || s === '..' || hasForbiddenCharacter(s)) return null;
  }
  return decoded;
}

/**
 * The R2 key that holds a checked relative path: the guide's own folder, or what the version's index says. Null when the
 * index does not list the path. Throws when the index file cannot be read.
 */
async function resolveKey(rel: string, env: Env, deps: Deps, origin: string): Promise<string | null> {
  if (rel.startsWith(GUIDE)) return rel;
  const memory = deps.indexMemory ?? indexMemory;
  const shard = shardOf(rel);
  const id = `${env.DATA_VERSION}/${shard}`;
  let entries = memory.get(id);
  if (!entries) {
    entries = await readIndexFile(indexKey(env.DATA_VERSION, shard), env.DATA, deps, origin);
    if (memory.size >= INDEX_MEMORY_LIMIT) memory.delete(memory.keys().next().value!);
    memory.set(id, entries);
  }
  const key = Object.hasOwn(entries, rel) ? entries[rel] : null;
  return typeof key === 'string' ? key : null;
}

/** An index file from the edge cache, else from R2. Its cache URL is outside `/data/`, so no request path reaches it. */
async function readIndexFile(key: string, bucket: BucketLike, deps: Deps, origin: string): Promise<Record<string, unknown>> {
  const url = `${origin}/.data-${key}`;
  const hit = await deps.cache.match(new Request(url)).catch(() => undefined);
  const cached = hit && ((await hit.json().catch(() => undefined)) as Record<string, unknown> | undefined);
  if (cached) return cached; // a copy that does not parse is replaced from R2
  const object = await bucket.get(key);
  if (!object?.body) throw new Error(`${key} is not in the bucket: the data version is not published`);
  const text = await new Response(object.body).text();
  const entries = JSON.parse(text) as Record<string, unknown>;
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': INDEX_CACHE };
  deps.waitUntil(deps.cache.put(new Request(url), new Response(text, { headers })).catch(() => undefined));
  return entries;
}

/** A backslash or a control character (code 0 to 31, or 127) in a decoded segment. */
function hasForbiddenCharacter(segment: string): boolean {
  for (const ch of segment) {
    const code = ch.codePointAt(0)!;
    if (ch === '\\' || code < 32 || code === 127) return true;
  }
  return false;
}

export type ParsedRange = { offset: number; length?: number } | { suffix: number } | 'ignore' | 'invalid';

/** One `bytes=` range. Several ranges, or a unit other than bytes, are ignored (the whole object is sent). */
export function parseRange(header: string): ParsedRange {
  const spec = header.trim();
  if (!/^bytes=/i.test(spec)) return 'ignore';
  const parts = spec.slice(6).split(',');
  if (parts.length > 1) return 'ignore';
  const m = /^\s*(\d*)\s*-\s*(\d*)\s*$/.exec(parts[0]!);
  if (!m || (m[1] === '' && m[2] === '')) return 'invalid';
  if (m[1] === '') {
    const suffix = Number(m[2]);
    return suffix === 0 ? 'invalid' : { suffix };
  }
  const offset = Number(m[1]);
  if (m[2] === '') return { offset };
  const end = Number(m[2]);
  if (end < offset) return 'invalid';
  return { offset, length: end - offset + 1 };
}

function plain(status: number, text: string, extra: Record<string, string> = {}): Response {
  const headers = new Headers({ ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
  return new Response(status === 204 ? null : text, { status, headers });
}

/** True when the browser says the request comes from another site. See the header comment: hotlinking only. */
export function isCrossSite(request: Request): boolean {
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site') return true;
  const origin = request.headers.get('Origin');
  return origin !== null && origin !== new URL(request.url).origin;
}

function isRangeOutOfBounds(error: unknown): boolean {
  return error instanceof Error && /\b10039\b/.test(error.message);
}

/** R2's limit for a key. A longer one would make `get` throw, so it is refused with a 400 before. */
const MAX_KEY_BYTES = 1024;

/** Whether the edge may reuse a stored copy: `cache.match` skips an entry that says `max-age=0`. */
function reusable(rel: string): boolean {
  return cacheControlFor(rel) !== REVALIDATE;
}

const whole = (date: Date): number => Math.floor(date.getTime() / 1000) * 1000;
const isStrong = (tag: string): boolean => !tag.startsWith('W/');

function tagMatches(header: string, etag: string, weak: boolean): boolean {
  return header
    .split(',')
    .map((t) => t.trim())
    .some((t) => t === '*' || (weak ? t.replace(/^W\//, '') === etag.replace(/^W\//, '') : isStrong(t) && isStrong(etag) && t === etag));
}

/**
 * The status the preconditions of RFC 9110 section 13.2.2 give for an existing object: 412 when `If-Match` fails (else
 * when `If-Unmodified-Since` fails), 304 when `If-None-Match` matches (else when `If-Modified-Since` says it is not
 * newer), null when the request goes on.
 */
export function failedPrecondition(headers: Headers, etag: string, uploaded: Date): 412 | 304 | null {
  const ifMatch = headers.get('If-Match');
  if (ifMatch !== null) {
    if (!tagMatches(ifMatch, etag, false)) return 412;
  } else {
    const since = Date.parse(headers.get('If-Unmodified-Since') ?? '');
    if (!Number.isNaN(since) && whole(uploaded) > since) return 412;
  }
  const none = headers.get('If-None-Match');
  if (none !== null) {
    if (tagMatches(none, etag, true)) return 304;
  } else {
    const since = Date.parse(headers.get('If-Modified-Since') ?? '');
    if (!Number.isNaN(since) && whole(uploaded) <= since) return 304;
  }
  return null;
}

/** `If-Range` holds when it is the object's strong ETag, or the exact `Last-Modified` date. */
export function ifRangeHolds(value: string, etag: string, uploaded: Date): boolean {
  const v = value.trim();
  if (v.startsWith('"')) return isStrong(etag) && v === etag;
  if (v.startsWith('W/')) return false;
  return Date.parse(v) === whole(uploaded);
}

const storeError = (): Response => plain(502, 'The data store did not answer.');

export async function handleData(request: Request, env: Env, deps: Deps): Promise<Response> {
  if (!VERSION.test(env.DATA_VERSION ?? '')) return plain(500, 'Data version is not configured.');
  if (isCrossSite(request)) return plain(403, 'Cross-site reads are not allowed.');
  const method = request.method;
  if (method === 'OPTIONS') return plain(204, '', { Allow: ALLOWED });
  if (method !== 'GET' && method !== 'HEAD') return plain(405, 'Method not allowed.', { Allow: ALLOWED });

  const url = new URL(request.url);
  const rel = relativeKey(url.pathname);
  if (rel === null) return plain(400, 'Bad path.');
  if (new TextEncoder().encode(`v/${env.DATA_VERSION}/${rel}`).length > MAX_KEY_BYTES) return plain(400, 'Path too long.');
  let key: string | null = null; // resolved only when R2 is needed: an edge hit costs no index lookup
  let range = method === 'GET' && request.headers.has('Range') ? parseRange(request.headers.get('Range')!) : 'ignore';

  // A Range with an `If-Range` that does not hold is not a range request: the whole object is sent.
  const ifRange = request.headers.get('If-Range');
  if (typeof range === 'object' && ifRange !== null) {
    try {
      key = await resolveKey(rel, env, deps, url.origin);
      const current = key === null ? null : await env.DATA.head(key);
      if (!current) return plain(404, 'Not found.');
      if (!ifRangeHolds(ifRange, current.httpEtag, current.uploaded)) range = 'ignore';
    } catch {
      return storeError();
    }
  }

  // The edge copy, full objects only. `cache.match` cuts a Range and answers `If-None-Match` and `If-Modified-Since`
  // from the headers it is given; it knows nothing of `If-Match`, `If-Unmodified-Since` or `If-Range`, so a request
  // with `If-Match` or `If-Unmodified-Since` skips it. The key is the raw request path, never the decoded key.
  const cacheKey = new Request(`${url.origin}${url.pathname}?v=${env.DATA_VERSION}`, {
    headers: pick(request.headers, typeof range === 'object' ? ['Range', 'If-None-Match', 'If-Modified-Since'] : ['If-None-Match', 'If-Modified-Since']),
  });
  const mayRead = method === 'GET' && range !== 'invalid' && !request.headers.has('If-Match') && !request.headers.has('If-Unmodified-Since');
  if (mayRead && reusable(rel)) {
    const hit = await deps.cache.match(cacheKey).catch(() => undefined);
    if (hit) return tagged(hit, 'hit');
  }

  const headers = baseHeaders(rel);
  headers.set(CACHE_HEADER, 'miss');
  try {
    key ??= await resolveKey(rel, env, deps, url.origin);
  } catch {
    return storeError();
  }
  if (key === null) return plain(404, 'Not found.');
  let object: R2ObjectLike | null;
  try {
    if (method === 'HEAD' || range === 'invalid') object = await env.DATA.head(key);
    else if (range === 'ignore') object = await env.DATA.get(key, { onlyIf: request.headers });
    else object = await env.DATA.get(key, { range, onlyIf: request.headers });
  } catch (error) {
    if (!isRangeOutOfBounds(error)) return storeError();
    try {
      const current = await env.DATA.head(key);
      return current ? rangeNotSatisfiable(current.size) : plain(404, 'Not found.');
    } catch {
      return storeError();
    }
  }
  if (!object) return plain(404, 'Not found.');
  if (range === 'invalid') return rangeNotSatisfiable(object.size);

  headers.set('ETag', object.httpEtag);
  headers.set('Last-Modified', object.uploaded.toUTCString());
  const failed = failedPrecondition(request.headers, object.httpEtag, object.uploaded);
  if (failed !== null || (method === 'GET' && !object.body)) return new Response(null, { status: failed ?? 304, headers });
  if (method === 'HEAD') {
    headers.set('Content-Length', String(object.size));
    return new Response(null, { status: 200, headers });
  }
  const canStore = reusable(rel);
  if (object.range && typeof range === 'object') {
    const { offset, length } = object.range;
    headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${object.size}`);
    headers.set('Content-Length', String(length));
    if (canStore && object.size <= (deps.warmLimit ?? WARM_LIMIT_BYTES)) {
      deps.waitUntil(warm(env.DATA, key, rel, cacheKey.url, deps.cache));
    }
    return new Response(object.body, { status: 206, headers });
  }
  headers.set('Content-Length', String(object.size));
  const response = new Response(object.body, { status: 200, headers });
  // A 200 with the whole body is the only response `cache.put` accepts, and only a file the edge may reuse is worth one.
  if (range === 'ignore' && canStore) deps.waitUntil(deps.cache.put(new Request(cacheKey.url), response.clone()));
  return response;
}

/** Reads the whole object and puts it in the cache. Best effort: a failure only means the next range misses too. */
async function warm(bucket: BucketLike, key: string, rel: string, url: string, cache: CacheLike): Promise<void> {
  if (warming.has(url)) return;
  warming.add(url);
  try {
    const whole = await bucket.get(key);
    if (!whole?.body) return;
    const headers = baseHeaders(rel);
    headers.set(CACHE_HEADER, 'miss');
    headers.set('ETag', whole.httpEtag);
    headers.set('Last-Modified', whole.uploaded.toUTCString());
    headers.set('Content-Length', String(whole.size));
    await cache.put(new Request(url), new Response(whole.body, { status: 200, headers }));
  } catch {
    // Nothing to report: the answer was already sent.
  } finally {
    warming.delete(url);
  }
}

/** Says where an answer came from, so a test or a curl can see the edge copy work. */
export const CACHE_HEADER = 'X-Data-Cache';

function tagged(response: Response, value: 'hit'): Response {
  const headers = new Headers(response.headers);
  headers.set(CACHE_HEADER, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function baseHeaders(rel: string): Headers {
  return new Headers({
    ...SECURITY_HEADERS,
    'Content-Type': contentTypeFor(rel),
    'Cache-Control': cacheControlFor(rel),
    'Accept-Ranges': 'bytes',
  });
}

function rangeNotSatisfiable(size: number): Response {
  return plain(416, 'Range not satisfiable.', { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' });
}

function pick(from: Headers, names: string[]): Headers {
  const out = new Headers();
  for (const n of names) {
    const v = from.get(n);
    if (v !== null) out.set(n, v);
  }
  return out;
}
