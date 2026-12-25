import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  addProgress,
  BATCH_BACKOFF_MS,
  batches,
  buildManifest,
  contentTypeFor,
  createPacer,
  deleteCommands,
  estimateMinutes,
  indexAfter,
  indexOf,
  isVersionName,
  keyOf,
  listFiles,
  manifestBytes,
  parseSize,
  plan,
  publish,
  putBatch,
  readProgress,
  refusal,
  STORAGE_CAP,
  storedBytes,
  switchSteps,
  verifyServed,
  withKeys,
  WRANGLER_VERSION,
  writeIndex,
  type Manifest,
  type Put,
  type PutMany,
} from './publish-data-r2.mjs';

const sha = (c: string) => c.repeat(64);

function manifest(version: string, files: Record<string, [number, string]>): Manifest {
  return { version, files: Object.fromEntries(Object.entries(files).map(([rel, [size, hash]]) => [rel, { size, sha256: sha(hash) }])) };
}

const fullSources = JSON.stringify({ kind: 'sources', records: [{ id: 'src:a', changes: ['rounded'] }, { id: 'src:b' }] });

describe('refusal of a folder that is not a full build', () => {
  it('refuses the fixture build (fixture_cut in any record)', () => {
    const fixtures = JSON.stringify({ records: [{ id: 'src:a', changes: ['rounded', 'fixture_cut'] }] });
    expect(refusal(fixtures)).toMatch(/fixture_cut/);
  });

  it('refuses a missing, broken or empty sources.json', () => {
    expect(refusal(null)).toMatch(/missing/);
    expect(refusal('{not json')).toMatch(/not valid JSON/);
    expect(refusal(JSON.stringify({ records: [] }))).toMatch(/no records/);
    expect(refusal(JSON.stringify({}))).toMatch(/no records/);
  });

  it('accepts a full build', () => {
    expect(refusal(fullSources)).toBeNull();
  });
});

describe('manifest', () => {
  it('lists every file with its size and sha256, in the published format, sorted', async () => {
    const root = mkdtempSync(join(tmpdir(), 'diorama-publish-'));
    mkdirSync(join(root, 'events'));
    writeFileSync(join(root, 'sources.json'), 'abc');
    writeFileSync(join(root, 'events', 'a.json'), '');
    expect(listFiles(root)).toEqual(['events/a.json', 'sources.json']);
    const built = await buildManifest(root, '2026-12-19');
    expect(built).toEqual({
      version: '2026-12-19',
      files: {
        'events/a.json': { size: 0, sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' },
        'sources.json': { size: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' },
      },
    });
    expect(manifestBytes(built)).toBe(3);
  });
});

describe('plan', () => {
  const local = manifest('v2', { 'a.json': [10, 'a'], 'b.json': [20, 'b'], 'c.pmtiles': [30, 'c'] });

  it('uploads everything for a new version', () => {
    const result = plan({ local, remote: null, bucketBytes: 100, versions: ['v1'] });
    expect(result.uploads).toEqual(['a.json', 'b.json', 'c.pmtiles']);
    expect(result.skipped).toEqual([]);
    expect(result.uploadBytes).toBe(60);
    expect(result.projectedBytes).toBe(160);
    expect(result.problems).toEqual([]);
  });

  it('skips a file with the same sha256 in the version`s own manifest, and uploads a changed or new one', () => {
    const remote = manifest('v2', { 'a.json': [10, 'a'], 'b.json': [20, 'x'] });
    const result = plan({ local, remote, bucketBytes: 30, versions: ['v2'] });
    expect(result.skipped).toEqual(['a.json']);
    expect(result.uploads).toEqual(['b.json', 'c.pmtiles']);
    expect(result.uploadBytes).toBe(50);
  });

  it('does not skip a file when only the size matches, or only the hash matches', () => {
    const remote = manifest('v2', { 'a.json': [11, 'a'], 'b.json': [20, 'x'] });
    expect(plan({ local, remote, bucketBytes: 0, versions: [] }).skipped).toEqual([]);
  });

  it('refuses an upload that would pass the cap, and accepts one exactly at it', () => {
    const over = plan({ local, remote: null, bucketBytes: STORAGE_CAP - 59, versions: [] });
    expect(over.problems).toHaveLength(1);
    expect(over.problems[0]).toMatch(/over the 3,000,000,000 B cap/);
    expect(plan({ local, remote: null, bucketBytes: STORAGE_CAP - 60, versions: [] }).problems).toEqual([]);
  });

  it('keeps the 3 newest versions and retires the older ones, oldest first, without duplicates', () => {
    const result = plan({ local: manifest('2026-12-19', {}), remote: null, bucketBytes: 0, versions: ['2026-10-01', '2026-12-19', '2026-11-01', '2026-09-01'] });
    expect(result.keep).toEqual(['2026-10-01', '2026-11-01', '2026-12-19']);
    expect(result.retire).toEqual(['2026-09-01']);
    expect(plan({ local: manifest('a', {}), remote: null, bucketBytes: 0, versions: [] }).retire).toEqual([]);
  });

  it('adds the new version to the index once', () => {
    expect(indexAfter(['b', 'a'], 'c')).toEqual({ versions: ['a', 'b', 'c'] });
    expect(indexAfter(['a'], 'a')).toEqual({ versions: ['a'] });
  });
});

describe('publish', () => {
  const local = manifest('v2', { 'a.json': [1, 'a'], 'b.webp': [1, 'b'], 'c.pmtiles': [1, 'c'] });
  const thePlan = plan({ local, remote: null, bucketBytes: 0, versions: ['v1'] });
  const noSleep = async () => {};

  it('uploads the manifest after every file, then the index, with content types', async () => {
    const calls: { key: string; type: string }[] = [];
    const put: Put = async (key, _source, type) => {
      await new Promise((done) => setTimeout(done, key.endsWith('a.json') ? 15 : 1));
      calls.push({ key, type });
    };
    const result = await publish({ plan: thePlan, root: 'x', versions: ['v1'], put, sleep: noSleep });
    expect(result.ok).toBe(true);
    expect(calls.map((c) => c.key).slice(-2)).toEqual(['manifests/v2.json', 'manifests/index.json']);
    expect(calls.slice(3, -2).map((c) => c.key).sort()).toEqual(indexOf(thePlan.manifest).map((f) => f.key));
    expect(calls.slice(0, 3).map((c) => c.key).sort()).toEqual(['v/v2/a.json', 'v/v2/b.webp', 'v/v2/c.pmtiles']);
    expect(Object.fromEntries(calls.map((c) => [c.key, c.type]))).toMatchObject({
      'v/v2/a.json': 'application/json; charset=utf-8',
      'v/v2/b.webp': 'image/webp',
      'v/v2/c.pmtiles': 'application/octet-stream',
    });
  });

  it('writes the manifest and the index with the content of the plan', async () => {
    const texts: Record<string, string> = {};
    const put: Put = async (key, source) => {
      if ('text' in source) texts[key] = source.text;
    };
    await publish({ plan: thePlan, root: 'x', versions: ['v1'], put, sleep: noSleep });
    expect(JSON.parse(texts['manifests/v2.json'])).toEqual(withKeys(local));
    expect(JSON.parse(texts['manifests/index.json'])).toEqual({ versions: ['v1', 'v2'] });
  });

  it('retries a failing file and still finishes', async () => {
    let attempts = 0;
    const put: Put = async (key) => {
      if (key === 'v/v2/b.webp' && ++attempts < 3) throw new Error('network');
    };
    const result = await publish({ plan: thePlan, root: 'x', versions: [], put, sleep: noSleep });
    expect(result.ok).toBe(true);
    expect(attempts).toBe(3);
  });

  it('writes no manifest and no index when a file keeps failing', async () => {
    const keys: string[] = [];
    const put: Put = async (key) => {
      keys.push(key);
      if (key === 'v/v2/b.webp') throw new Error('quota');
    };
    const result = await publish({ plan: thePlan, root: 'x', versions: [], put, sleep: noSleep, attempts: 2 });
    expect(result.ok).toBe(false);
    expect(result.failures).toEqual([{ key: 'v/v2/b.webp', message: 'quota' }]);
    expect(keys.filter((k) => !k.startsWith('v/'))).toEqual([]);
  });

  it('uploads only the planned files, not the skipped ones', async () => {
    const remote = manifest('v2', { 'a.json': [1, 'a'], 'b.webp': [1, 'b'] });
    const partial = plan({ local, remote, bucketBytes: 0, versions: ['v2'] });
    const keys: string[] = [];
    await publish({ plan: partial, root: 'x', versions: ['v2'], put: async (key) => void keys.push(key), sleep: noSleep });
    expect(keys.filter((k) => k.startsWith('v/'))).toEqual(['v/v2/c.pmtiles']);
  });
});

describe('small helpers', () => {
  it('picks content types like the Function and falls back to bytes', () => {
    expect(contentTypeFor('events/a.json')).toBe('application/json; charset=utf-8');
    expect(contentTypeFor('basemap/x.geojson')).toBe('application/geo+json');
    expect(contentTypeFor('media/p.WEBP')).toBe('image/webp');
    expect(contentTypeFor('places.pmtiles')).toBe('application/octet-stream');
    expect(contentTypeFor('osm/NOTICE.txt')).toBe('text/plain; charset=utf-8'); // #61: it holds "©"
    expect(contentTypeFor('LICENSE')).toBe('application/octet-stream');
  });

  it('accepts the version names the Function accepts', () => {
    expect(isVersionName('2026-12-19')).toBe(true);
    expect(isVersionName('')).toBe(false);
    expect(isVersionName('../x')).toBe(false);
    expect(isVersionName('a/b')).toBe(false);
    expect(isVersionName('x'.repeat(65))).toBe(false);
  });

  it('reads the sizes wrangler prints', () => {
    expect(parseSize('0 B')).toBe(0);
    expect(parseSize('85.7 MB')).toBe(85_700_000);
    expect(parseSize('1.5 GB')).toBe(1_500_000_000);
    expect(parseSize('12 kB')).toBe(12_000);
    expect(parseSize('lots')).toBeNull();
    expect(parseSize(undefined)).toBeNull();
  });

  it('prints delete commands for retired versions and a warning for one without a manifest', () => {
    const lines = deleteCommands(['v0', 'v1'], { v0: manifest('v0', { 'a.json': [1, 'a'] }), v1: null });
    expect(lines.filter((l) => l.includes('/index/v0/'))).toHaveLength(256);
    expect(lines.filter((l) => !l.includes('/index/v0/'))).toEqual([
      'wrangler r2 object delete diorama-bucket/v/v0/a.json --jurisdiction eu --remote',
      'wrangler r2 object delete diorama-bucket/manifests/v0.json --jurisdiction eu --remote',
      '# v/v1/ has no manifest, so its files cannot be listed here. No kept version uses the folder',
    ]);
  });

  it('names both wrangler.toml places in the switch step', () => {
    const text = switchSteps('v9').join('\n');
    expect(text).toContain('[env.production.vars]');
    expect(text).toContain('[env.preview.vars]');
    expect(text).toContain('DATA_VERSION = "v9"');
    expect(text).toMatch(/revert/);
  });
});

describe('command line', () => {
  const script = join(import.meta.dirname, 'publish-data-r2.mjs');
  const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf-8', env: { ...process.env, DIORAMA_WRANGLER: join(tmpdir(), 'no-wrangler.js') } });

  it('refuses a fixture folder before it reaches the bucket', () => {
    const root = mkdtempSync(join(tmpdir(), 'diorama-publish-fx-'));
    writeFileSync(join(root, 'sources.json'), JSON.stringify({ records: [{ changes: ['fixture_cut'] }] }));
    const result = run('--version', '2026-12-19', '--data', root, '--dry-run');
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/refused: .*fixture_cut/);
  });

  it('prints the usage and exits 0 on --help', () => {
    const result = run('--help');
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/Usage:[\s\S]*--verify <base url>/);
  });

  it('needs a valid --version', () => {
    expect(run('--dry-run').status).toBe(1);
    expect(run('--version', '../x', '--dry-run').stderr).toMatch(/--version <name> is required/);
  });

  it('documents --write-index and --progress in the usage, and no longer --base or --resume', () => {
    const out = run('--help').stdout;
    expect(out).toMatch(/--write-index/);
    expect(out).not.toMatch(/--resume/);
    expect(out).toMatch(/--progress <file>/);
    expect(out).not.toMatch(/--base|--full/);
  });

  it('refuses --base, --full and --resume, which are gone', () => {
    expect(run('--version', 'v2', '--resume', 'https://x', '--dry-run').stderr).toMatch(/unknown argument --resume/);
    expect(run('--version', 'v2', '--base', 'v1', '--dry-run').stderr).toMatch(/unknown argument --base/);
    expect(run('--version', 'v2', '--full', '--dry-run').stderr).toMatch(/unknown argument --full/);
  });
});

describe('verify a site that serves the version', () => {
  const body = new TextEncoder().encode('hello');
  const good = { size: 5, sha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824' };
  const theManifest: Manifest = { version: 'v', files: { 'a.json': good, 'b/c.webp': good } };

  /** A fake site: `overrides` maps a path to `{ status, length, body }`. */
  const site = (overrides: Record<string, { status?: number; length?: string | null; body?: Uint8Array }> = {}) => {
    const seen: { url: string; method: string; encoding: string | null }[] = [];
    const fetchFn = (async (url: string, init: { method?: string; headers?: Record<string, string> } = {}) => {
      const method = init.method ?? 'GET';
      seen.push({ url, method, encoding: init.headers?.['Accept-Encoding'] ?? null });
      const o = overrides[new URL(url).pathname.replace('/data/', '')] ?? {};
      const headers = new Headers();
      if (o.length !== null) headers.set('content-length', o.length ?? '5');
      return { status: o.status ?? 200, headers, arrayBuffer: async () => (o.body ?? body).slice().buffer };
    }) as unknown as typeof fetch;
    return { fetchFn, seen };
  };

  it('passes when every HEAD answers 200 with the manifest size and the sample matches', async () => {
    const { fetchFn, seen } = site();
    expect(await verifyServed({ manifest: theManifest, base: 'https://x.pages.dev/', fetchFn })).toEqual([]);
    expect(seen.filter((c) => c.method === 'HEAD').map((c) => c.url).sort()).toEqual(['https://x.pages.dev/data/a.json', 'https://x.pages.dev/data/b/c.webp']);
    expect(seen.every((c) => c.encoding === 'identity')).toBe(true);
  });

  it('reports a missing file, a wrong size and a missing length', async () => {
    const { fetchFn } = site({ 'a.json': { status: 404 }, 'b/c.webp': { length: '6' } });
    const problems = await verifyServed({ manifest: theManifest, base: 'https://x', fetchFn });
    expect(problems).toContain('a.json: HEAD answered 404, not 200');
    expect(problems).toContain('b/c.webp: Content-Length is 6, the manifest says 5');
    const noLength = await verifyServed({ manifest: theManifest, base: 'https://x', fetchFn: site({ 'a.json': { length: null } }).fetchFn });
    expect(noLength).toContain('a.json: Content-Length is missing, the manifest says 5');
  });

  it('reports a sampled file whose bytes differ though its size matches', async () => {
    const { fetchFn } = site({ 'a.json': { body: new TextEncoder().encode('jello') } });
    expect(await verifyServed({ manifest: theManifest, base: 'https://x', fetchFn })).toEqual(['a.json: sha256 differs from the manifest']);
  });

  it('retries a HEAD and a GET after a network error or a 5xx, and reports a file only after the last try', async () => {
    const calls: Record<string, number> = {};
    const flaky = (async (url: string, init: { method?: string } = {}) => {
      const key = `${init.method ?? 'GET'} ${new URL(url).pathname}`;
      calls[key] = (calls[key] ?? 0) + 1;
      if (key === 'HEAD /data/a.json' && calls[key] < 3) throw new Error('fetch failed');
      if (key === 'HEAD /data/b/c.webp' && calls[key] < 3) return { status: 503, headers: new Headers() };
      if (key === 'GET /data/a.json' && calls[key] < 2) throw new Error('reset');
      return { status: 200, headers: new Headers({ 'content-length': '5' }), arrayBuffer: async () => body.slice().buffer };
    }) as unknown as typeof fetch;
    expect(await verifyServed({ manifest: theManifest, base: 'https://x', fetchFn: flaky, sleep: async () => {} })).toEqual([]);
    expect(calls['HEAD /data/a.json']).toBe(3);
    expect(calls['HEAD /data/b/c.webp']).toBe(3);
    expect(calls['GET /data/a.json']).toBe(2);

    const down = (async () => ({ status: 502, headers: new Headers() })) as unknown as typeof fetch;
    const problems = await verifyServed({ manifest: theManifest, base: 'https://x', fetchFn: down, sleep: async () => {} });
    expect(problems).toContain('a.json: HEAD answered 502, not 200');
  });

  it('does not retry a 404', async () => {
    let heads = 0;
    const missing = (async (_url: string, init: { method?: string } = {}) => {
      if (init.method === 'HEAD') heads++;
      return { status: 404, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0) };
    }) as unknown as typeof fetch;
    await verifyServed({ manifest: { version: 'v', files: { 'a.json': good } }, base: 'https://x', fetchFn: missing, sleep: async () => {} });
    expect(heads).toBe(1);
  });

  it('reports a network failure instead of throwing', async () => {
    const fetchFn = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    const problems = await verifyServed({ manifest: theManifest, base: 'https://x', fetchFn, sleep: async () => {} });
    expect(problems).toContain('a.json: HEAD failed: offline');
  });

  it('samples at most `sample` files and always the largest', async () => {
    const files = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${String(i).padStart(2, '0')}.json`, { size: i === 17 ? 99 : 5, sha256: good.sha256 }]));
    const { fetchFn, seen } = site({ 'f17.json': { length: '99' } });
    const problems = await verifyServed({ manifest: { version: 'v', files }, base: 'https://x', fetchFn, sample: 4 });
    const gets = seen.filter((c) => c.method === 'GET').map((c) => c.url);
    expect(gets).toHaveLength(4);
    expect(gets).toContain('https://x/data/f17.json');
    expect(problems.some((p) => p.startsWith('f17.json: downloaded'))).toBe(true);
  });
});

describe('wrangler pin', () => {
  it('is an exact version number', () => {
    expect(WRANGLER_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe('batched upload', () => {
  const rels = ['a.json', 'b.json', 'c.json', 'd.webp', 'e.pmtiles', 'f.json'];
  const local = manifest('v2', Object.fromEntries(rels.map((r, i) => [r, [1, String.fromCharCode(97 + i)]])) as Record<string, [number, string]>);
  const noSleep = async () => {};

  it('groups by content type and cuts batches of the given size, in a stable order', () => {
    expect(batches(rels, 2)).toEqual([
      { contentType: 'application/json; charset=utf-8', rels: ['a.json', 'b.json'] },
      { contentType: 'application/json; charset=utf-8', rels: ['c.json', 'f.json'] },
      { contentType: 'application/octet-stream', rels: ['e.pmtiles'] },
      { contentType: 'image/webp', rels: ['d.webp'] },
    ]);
    expect(batches([])).toEqual([]);
  });

  it('uploads every planned file through putMany, then the manifest, then the index', async () => {
    const thePlan = plan({ local, remote: null, present: new Set(['a.json']), bucketBytes: 0, versions: ['v1'] });
    const events: string[] = [];
    const putMany: PutMany = async (items, type) => void events.push(`many ${type} ${items.map((i) => i.key).join(',')}`);
    const put: Put = async (key, source) => void events.push(`put ${key} ${'text' in source ? source.text.includes('a.json') : ''}`);
    const result = await publish({ plan: thePlan, root: '/data', versions: ['v1'], put, putMany, sleep: noSleep, batchSize: 3 });
    expect(result).toEqual({ ok: true, failures: [] });
    expect(events).toEqual([
      'many application/json; charset=utf-8 v/v2/b.json,v/v2/c.json,v/v2/f.json',
      'many application/octet-stream v/v2/e.pmtiles',
      'many image/webp v/v2/d.webp',
      `many application/json; charset=utf-8 ${indexOf(thePlan.manifest).map((f) => f.key).join(',')}`,
      'put manifests/v2.json true',
      'put manifests/index.json false',
    ]);
  });

  it('passes the local path of each file to the batch', async () => {
    const thePlan = plan({ local, remote: null, bucketBytes: 0, versions: [] });
    const seen: string[] = [];
    await publish({ plan: thePlan, root: '/data', versions: [], put: async () => {}, putMany: async (items) => void seen.push(...items.filter((i) => i.key.startsWith('v/')).map((i) => i.path.replaceAll('\\', '/'))), sleep: noSleep });
    expect(seen.sort()).toEqual(rels.map((r) => `/data/${r}`).sort());
  });

  it('retries a failing batch as a whole after the 5 minute back-off, and finishes', async () => {
    const thePlan = plan({ local, remote: null, bucketBytes: 0, versions: [] });
    let calls = 0;
    const sleeps: number[] = [];
    const putMany: PutMany = async () => {
      if (++calls === 1) throw new Error('429 rate limited');
    };
    const result = await publish({ plan: thePlan, root: '/data', versions: [], put: async () => {}, putMany, sleep: async (ms) => void sleeps.push(ms), attempts: 3 });
    expect(result.ok).toBe(true);
    expect(calls).toBe(5); // json (retried once), pmtiles, webp, index files
    expect(sleeps).toEqual([300_000]);
    expect(BATCH_BACKOFF_MS).toBe(300_000);
  });

  it('stops at the first batch that keeps failing, writes no manifest and no index, and names every file of it', async () => {
    const thePlan = plan({ local, remote: null, bucketBytes: 0, versions: [] });
    const puts: string[] = [];
    const types: string[] = [];
    const putMany: PutMany = async (_items, type) => {
      types.push(type);
      if (type === 'application/json; charset=utf-8') throw new Error('429');
    };
    const result = await publish({ plan: thePlan, root: '/data', versions: [], put: async (key) => void puts.push(key), putMany, sleep: noSleep, attempts: 2 });
    expect(result.ok).toBe(false);
    expect(result.failures.map((f) => f.key)).toEqual(['v/v2/a.json', 'v/v2/b.json', 'v/v2/c.json', 'v/v2/f.json']);
    expect(result.failures[0]!.message).toBe('429');
    expect(types).toEqual(['application/json; charset=utf-8', 'application/json; charset=utf-8']); // no later batch was tried
    expect(puts).toEqual([]);
  });

  it('paces every try, a retry included, and reports each batch that went up', async () => {
    const thePlan = plan({ local, remote: null, bucketBytes: 0, versions: [] });
    const paced: number[] = [];
    const done: string[][] = [];
    let calls = 0;
    const putMany: PutMany = async () => {
      if (++calls === 1) throw new Error('boom');
    };
    await publish({ plan: thePlan, root: '/data', versions: [], put: async () => {}, putMany, sleep: noSleep, pace: async (n) => { paced.push(n); return () => {}; }, onBatch: (r) => void done.push(r) });
    expect(paced).toEqual([4, 4, 1, 1, 256]);
    expect(done).toEqual([['a.json', 'b.json', 'c.json', 'f.json'], ['e.pmtiles'], ['d.webp']]);
  });

  it('estimates the time at the paced speed', () => {
    expect(estimateMinutes(0)).toBe(0);
    expect(estimateMinutes(1)).toBe(5);
    expect(estimateMinutes(1000)).toBe(5);
    expect(estimateMinutes(1001)).toBe(10);
    expect(estimateMinutes(12_231)).toBe(65);
    expect(estimateMinutes(2_000)).toBe(10);
  });
});

describe('pacing on a fake clock', () => {
  const clock = () => {
    let t = 0;
    const sleeps: number[] = [];
    return { now: () => t, sleep: async (ms: number) => { sleeps.push(ms); t += ms; }, sleeps, advance: (ms: number) => void (t += ms) };
  };

  /** Run one batch of `n` requests that takes `ms`: pace, work, settle. Returns when it settled. */
  const batch = async (c: ReturnType<typeof clock>, pace: ReturnType<typeof createPacer>, n: number, ms: number) => {
    const settle = await pace(n);
    last.start = c.now(); // after any wait: the batch starts sending now
    c.advance(ms);
    settle();
    return c.now();
  };
  const last = { start: 0 };

  it('lets 1,000 requests through at once and holds the next until the window rolls over', async () => {
    const c = clock();
    const pace = createPacer({ now: c.now, sleep: c.sleep });
    await batch(c, pace, 500, 0);
    await batch(c, pace, 500, 0);
    expect(c.sleeps).toEqual([]);
    await batch(c, pace, 1, 0);
    expect(c.sleeps).toEqual([300_000]);
    expect(c.now()).toBe(300_000);
  });

  it('counts a batch from the moment it returns: a slow batch does not leave the window while it runs', async () => {
    const c = clock();
    const pace = createPacer({ now: c.now, sleep: c.sleep });
    await batch(c, pace, 500, 200_000); // runs 0 to 200 s, counts from 200 s
    await batch(c, pace, 500, 200_000); // runs 200 to 400 s, counts from 400 s
    await batch(c, pace, 500, 0); // stamped at the start, the first batch would leave at 300 s
    expect(c.sleeps).toEqual([100_000]);
    expect(c.now()).toBe(500_000);
  });

  it('counts a batch that failed too, from the moment it failed', async () => {
    const c = clock();
    const pace = createPacer({ limit: 10, windowMs: 100, now: c.now, sleep: c.sleep });
    const settle = await pace(10);
    c.advance(30);
    settle(); // a failed try: the caller settles in `finally`
    await pace(1);
    expect(c.now()).toBe(130);
  });

  it('never sends more than the limit in any 5 minute window across 12,000 files of batches that take a while', async () => {
    const c = clock();
    const pace = createPacer({ now: c.now, sleep: c.sleep });
    const log: { start: number; end: number; n: number }[] = [];
    for (let i = 0; i < 24; i++) {
      const end = await batch(c, pace, 500, 90_000 + (i % 3) * 60_000);
      log.push({ start: last.start, end, n: 500 });
    }
    // The requests of a batch are somewhere between its start and its end: the worst case puts them all inside the window.
    for (const { start } of log) {
      const inWindow = log.filter((e) => e.end > start && e.start < start + 300_000).reduce((sum, e) => sum + e.n, 0);
      expect(inWindow).toBeLessThanOrEqual(1000);
    }
    expect(c.now()).toBeGreaterThanOrEqual(11 * 300_000); // 12,000 files take about an hour
  });

  it('counts a spent request again after the window, and waits only as long as needed', async () => {
    const c = clock();
    const pace = createPacer({ limit: 10, windowMs: 100, now: c.now, sleep: c.sleep });
    await batch(c, pace, 6, 0);
    c.advance(40);
    await batch(c, pace, 4, 0);
    c.advance(10); // t = 50: 10 used
    await batch(c, pace, 6, 0); // the first 6 leave at t = 100
    expect(c.sleeps).toEqual([50]);
    expect(c.now()).toBe(100);
  });

  it('lets a batch bigger than the limit through when nothing else is in the window', async () => {
    const c = clock();
    await createPacer({ limit: 10, now: c.now, sleep: c.sleep })(25);
    expect(c.sleeps).toEqual([]);
  });
});

describe('progress file', () => {
  const local = manifest('v2', { 'a.json': [1, 'a'], 'b.json': [1, 'b'] });
  const file = () => join(mkdtempSync(join(tmpdir(), 'r2-progress-')), 'p.json');

  it('keeps the batches that went up and returns them to a rerun', () => {
    const f = file();
    expect(readProgress(f, local)).toEqual([]);
    addProgress(f, local, ['a.json']);
    addProgress(f, local, ['b.json']);
    expect(readProgress(f, local).sort()).toEqual(['a.json', 'b.json']);
  });

  it('ignores a file whose content changed, another version, and a damaged file', () => {
    const f = file();
    addProgress(f, local, ['a.json', 'b.json']);
    const changed = manifest('v2', { 'a.json': [1, 'a'], 'b.json': [1, 'z'] });
    expect(readProgress(f, changed)).toEqual(['a.json']);
    expect(readProgress(f, manifest('v3', { 'a.json': [1, 'a'] }))).toEqual([]);
    writeFileSync(f, '{not json');
    expect(readProgress(f, local)).toEqual([]);
    addProgress(f, local, ['a.json']); // starts again over the damaged file
    expect(readProgress(f, local)).toEqual(['a.json']);
  });

  it('is not carried over to another version', () => {
    const f = file();
    addProgress(f, local, ['a.json']);
    addProgress(f, manifest('v3', { 'a.json': [1, 'a'] }), ['a.json']);
    expect(readProgress(f, local)).toEqual([]);
  });

  it('makes the plan skip the confirmed files', () => {
    const f = file();
    addProgress(f, local, ['a.json']);
    const result = plan({ local, remote: null, present: new Set(readProgress(f, local)), bucketBytes: 0, versions: [] });
    expect(result.skipped).toEqual(['a.json']);
    expect(result.uploads).toEqual(['b.json']);
  });
});

describe('sharing unchanged files between versions (#306)', () => {
  const noSleep = async () => {};
  const v1 = manifest('v1', { 'a.json': [10, 'a'], 'b.json': [20, 'b'], 'c.json': [30, 'c'] });
  const v2 = manifest('v2', { 'a.json': [10, 'a'], 'b.json': [20, 'x'], 'moved/c.json': [30, 'c'] });
  const publishPlan = (local: Manifest, others: Record<string, Manifest | null>, keepVersions = 3) =>
    plan({ local, remote: null, others, bucketBytes: 0, versions: Object.keys(others), keepVersions });

  it('uploads only changed content and names the object that already holds the rest, moved files included', () => {
    const result = publishPlan(v2, { v1 });
    expect(result.uploads).toEqual(['b.json']);
    expect(result.uploadBytes).toBe(20);
    expect(result.shared).toEqual(['a.json', 'moved/c.json']);
    expect(Object.fromEntries(Object.keys(v2.files).map((rel) => [rel, keyOf(result.manifest, rel)]))).toEqual({
      'a.json': 'v/v1/a.json',
      'b.json': 'v/v2/b.json',
      'moved/c.json': 'v/v1/c.json',
    });
  });

  it('follows the keys through a chain of versions, so no version depends on another manifest', () => {
    const second = publishPlan(v2, { v1 }).manifest;
    const third = publishPlan(manifest('v3', { 'a.json': [10, 'a'], 'b.json': [20, 'x'] }), { v1, v2: second });
    expect(third.uploads).toEqual([]);
    expect(keyOf(third.manifest, 'a.json')).toBe('v/v1/a.json');
    expect(keyOf(third.manifest, 'b.json')).toBe('v/v2/b.json');
  });

  it('does not share with a version that was already retired: its files may be deleted', () => {
    const others = { v0: manifest('v0', { 'a.json': [10, 'a'] }), v1: manifest('v1', {}) };
    expect(publishPlan(v2, others, 1).uploads).toContain('a.json');
    expect(publishPlan(v2, others, 2).uploads).not.toContain('a.json');
  });

  it('needs the same size and the same sha256', () => {
    expect(publishPlan(manifest('v2', { 'a.json': [11, 'a'], 'b.json': [20, 'z'] }), { v1 }).shared).toEqual([]);
  });

  it('refuses to overwrite an object that another version uses', () => {
    const second = publishPlan(v2, { v1 }).manifest;
    const again = plan({ local: manifest('v1', { 'a.json': [10, 'q'] }), remote: v1, others: { v2: second }, bucketBytes: 0, versions: ['v1', 'v2'] });
    expect(again.problems.join()).toMatch(/v\/v1\/a\.json is used by another version/);
  });

  it('refuses a changed, added or removed file in a published version', () => {
    const run = (files: Record<string, [number, string]>) => plan({ local: manifest('v1', files), remote: v1, bucketBytes: 0, versions: ['v1'] }).problems;
    const all: Record<string, [number, string]> = { 'a.json': [10, 'a'], 'b.json': [20, 'b'], 'c.json': [30, 'c'] };
    expect(run(all)).toEqual([]);
    expect(run({ ...all, 'a.json': [10, 'q'] }).join()).toMatch(/already published and 1 files differ .*a\.json/);
    expect(run({ ...all, 'new.json': [1, 'n'] }).join()).toMatch(/new\.json/);
    expect(run({ 'a.json': [10, 'a'], 'b.json': [20, 'b'] }).join()).toMatch(/c\.json/);
  });

  it('never asks to delete the folder of a cleaned-up version that kept versions still use', () => {
    // The owner publishes A to E and runs the printed commands each time. A's manifest goes away; its shared file stays.
    const manifests: Record<string, Manifest | null> = {};
    const stored = new Set<string>();
    let notes: string[] = [];
    for (const name of ['A', 'B', 'C', 'D', 'E']) {
      const local = manifest(name, { 'same.json': [10, 'same'], 'own.json': [20, `own-${name}`] });
      const result = publishPlan(local, { ...manifests });
      for (const rel of result.uploads) stored.add(keyOf(result.manifest, rel));
      manifests[name] = result.manifest;
      const lines = deleteCommands(result.retire, manifests);
      notes = lines.filter((line) => line.startsWith('#'));
      for (const line of lines) {
        const key = / object delete diorama-bucket\/(\S+)/.exec(line)?.[1];
        if (key) stored.delete(key);
        const gone = /^manifests\/(.+)\.json$/.exec(key ?? '')?.[1];
        if (gone) manifests[gone] = null;
      }
      for (const version of result.keep) {
        for (const rel of Object.keys(manifests[version]!.files)) expect(stored).toContain(keyOf(manifests[version]!, rel));
      }
    }
    expect(notes).toEqual(['# v/A/ has no manifest and holds 1 files that kept versions use: do NOT delete the folder']);
  });

  it('says that the version is published but not listed when only the last write fails', async () => {
    const thePlan = publishPlan(manifest('v2', {}), { v1 });
    const put = async (key: string) => {
      if (key === 'manifests/index.json') throw new Error('429');
    };
    await expect(publish({ plan: thePlan, root: '.', versions: ['v1'], put, sleep: noSleep })).rejects.toThrow(/v2 is published but not listed .*429.*same command again/);
  });

  it('keeps the shared keys when a published version is run again', () => {
    const second = publishPlan(v2, { v1 }).manifest;
    const again = plan({ local: v2, remote: second, others: { v1 }, bucketBytes: 0, versions: ['v1', 'v2'] });
    expect(again.uploads).toEqual([]);
    expect(again.manifest).toEqual(second);
  });

  it('counts each stored object once', () => {
    const second = publishPlan(v2, { v1 }).manifest;
    expect(manifestBytes(v1) + manifestBytes(second)).toBe(120);
    expect(storedBytes([v1, second, null])).toBe(80);
  });

  it('lists for deletion only what no kept version uses', () => {
    const second = publishPlan(v2, { v1 }).manifest;
    const files = (lines: string[]) => lines.filter((l) => l.includes('/v/')).map((l) => /diorama-bucket\/(\S+)/.exec(l)![1]);
    expect(files(deleteCommands(['v1'], { v1, v2: second }))).toEqual(['v/v1/b.json']);
    // Once v2 goes too, the files it took from v1 go with it, each once.
    expect(files(deleteCommands(['v2'], { v2: second, v3: manifest('v3', {}) }))).toEqual(['v/v1/a.json', 'v/v2/b.json', 'v/v1/c.json']);
    expect(files(deleteCommands(['v1', 'v2'], { v1, v2: second, v3: manifest('v3', {}) }))).toHaveLength(4);
  });

  it('lists nothing when a kept version has no manifest, because it may use any file', () => {
    expect(deleteCommands(['v1'], { v1, v2: null })).toEqual(['# v2 is kept but has no manifest, so the files it uses are not known: delete nothing']);
  });

  it('writes no manifest when the index files fail, and names them', async () => {
    const puts: string[] = [];
    const putMany: PutMany = async (items) => {
      if (items[0]!.key.startsWith('index/')) throw new Error('429');
    };
    const result = await publish({ plan: publishPlan(v2, { v1 }), root: '/data', versions: ['v1'], put: async (key) => void puts.push(key), putMany, sleep: noSleep, attempts: 2 });
    expect(result.ok).toBe(false);
    expect(result.failures).toHaveLength(256);
    expect(result.failures[0]).toEqual({ key: 'index/v2/00.json', message: '429' });
    expect(puts).toEqual([]);
  });

  it('writes the index of a version from before the index, then its manifest with the keys', async () => {
    const written: Record<string, string> = {};
    const order: string[] = [];
    const failures = await writeIndex(withKeys(v1), {
      put: async (key, source) => { order.push(key); if ('text' in source) written[key] = source.text; },
      putMany: async (items) => { for (const { key, path } of items) { order.push(key); written[key] = readFileSync(path, 'utf-8'); } },
      sleep: noSleep,
    });
    expect(failures).toEqual([]);
    expect(order).toHaveLength(257);
    expect(order.at(-1)).toBe('manifests/v1.json');
    const index = Object.assign({}, ...order.slice(0, 256).map((key) => JSON.parse(written[key]!)));
    expect(index).toEqual({ 'a.json': 'v/v1/a.json', 'b.json': 'v/v1/b.json', 'c.json': 'v/v1/c.json' });
    expect(JSON.parse(written['manifests/v1.json']!).files['a.json']).toEqual({ size: 10, sha256: sha('a'), key: 'v/v1/a.json' });
  });
});

describe('putBatch runs wrangler bulk put', () => {
  it('passes the list, the content type, the concurrency, --force and the EU remote bucket, and writes the key and file of each item', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fake-wrangler-'));
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: WRANGLER_VERSION, bin: 'bin/wrangler.js' }));
    const record = join(dir, 'record.json');
    writeFileSync(
      join(dir, 'bin', 'wrangler.js'),
      `const fs = require('fs'); const a = process.argv.slice(2); const list = a[a.indexOf('--filename') + 1];
       fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ args: a, list: JSON.parse(fs.readFileSync(list, 'utf-8')) }));
       if (process.env.FAKE_WRANGLER_FAIL) { console.error('429 Too Many Requests'); process.exit(1); }`,
    );
    const before = process.env.DIORAMA_WRANGLER;
    process.env.DIORAMA_WRANGLER = join(dir, 'bin', 'wrangler.js');
    try {
      await putBatch([{ key: 'v/v2/a.json', path: '/data/a.json' }, { key: 'v/v2/b/c.json', path: '/data/b/c.json' }], 'application/json; charset=utf-8');
      const got = JSON.parse(readFileSync(record, 'utf-8'));
      const args: string[] = got.args;
      expect(args.slice(0, 4)).toEqual(['r2', 'bulk', 'put', 'diorama-bucket']);
      expect(args[args.indexOf('--content-type') + 1]).toBe('application/json; charset=utf-8');
      expect(args[args.indexOf('--concurrency') + 1]).toBe('20');
      expect(args).toContain('--force');
      expect(args[args.indexOf('--jurisdiction') + 1]).toBe('eu');
      expect(args).toContain('--remote');
      expect(got.list).toEqual([{ key: 'v/v2/a.json', file: '/data/a.json' }, { key: 'v/v2/b/c.json', file: '/data/b/c.json' }]);
      process.env.FAKE_WRANGLER_FAIL = '1';
      await expect(putBatch([{ key: 'v/v2/a.json', path: '/data/a.json' }], 'application/json')).rejects.toThrow();
    } finally {
      delete process.env.FAKE_WRANGLER_FAIL;
      if (before === undefined) delete process.env.DIORAMA_WRANGLER;
      else process.env.DIORAMA_WRANGLER = before;
    }
  });
});
