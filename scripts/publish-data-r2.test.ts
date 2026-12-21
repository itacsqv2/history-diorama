import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildManifest,
  contentTypeFor,
  deleteCommands,
  indexAfter,
  isVersionName,
  listFiles,
  manifestBytes,
  parseSize,
  plan,
  publish,
  refusal,
  STORAGE_CAP,
  switchSteps,
  verifyServed,
  WRANGLER_VERSION,
  type Manifest,
  type Put,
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
    const result = await publish({ plan: thePlan, local, root: 'x', versions: ['v1'], put, sleep: noSleep });
    expect(result.ok).toBe(true);
    expect(calls.map((c) => c.key).slice(-2)).toEqual(['manifests/v2.json', 'manifests/index.json']);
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
    await publish({ plan: thePlan, local, root: 'x', versions: ['v1'], put, sleep: noSleep });
    expect(JSON.parse(texts['manifests/v2.json'])).toEqual(local);
    expect(JSON.parse(texts['manifests/index.json'])).toEqual({ versions: ['v1', 'v2'] });
  });

  it('retries a failing file and still finishes', async () => {
    let attempts = 0;
    const put: Put = async (key) => {
      if (key === 'v/v2/b.webp' && ++attempts < 3) throw new Error('network');
    };
    const result = await publish({ plan: thePlan, local, root: 'x', versions: [], put, sleep: noSleep });
    expect(result.ok).toBe(true);
    expect(attempts).toBe(3);
  });

  it('writes no manifest and no index when a file keeps failing', async () => {
    const keys: string[] = [];
    const put: Put = async (key) => {
      keys.push(key);
      if (key === 'v/v2/b.webp') throw new Error('quota');
    };
    const result = await publish({ plan: thePlan, local, root: 'x', versions: [], put, sleep: noSleep, attempts: 2 });
    expect(result.ok).toBe(false);
    expect(result.failures).toEqual([{ rel: 'b.webp', message: 'quota' }]);
    expect(keys.filter((k) => k.startsWith('manifests/'))).toEqual([]);
  });

  it('uploads only the planned files, not the skipped ones', async () => {
    const remote = manifest('v2', { 'a.json': [1, 'a'], 'b.webp': [1, 'b'] });
    const partial = plan({ local, remote, bucketBytes: 0, versions: ['v2'] });
    const keys: string[] = [];
    await publish({ plan: partial, local, root: 'x', versions: ['v2'], put: async (key) => void keys.push(key), sleep: noSleep });
    expect(keys.filter((k) => k.startsWith('v/'))).toEqual(['v/v2/c.pmtiles']);
  });
});

describe('small helpers', () => {
  it('picks content types like the Function and falls back to bytes', () => {
    expect(contentTypeFor('events/a.json')).toBe('application/json; charset=utf-8');
    expect(contentTypeFor('basemap/x.geojson')).toBe('application/geo+json');
    expect(contentTypeFor('media/p.WEBP')).toBe('image/webp');
    expect(contentTypeFor('places.pmtiles')).toBe('application/octet-stream');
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
    expect(lines).toEqual([
      'wrangler r2 object delete diorama-bucket/v/v0/a.json --jurisdiction eu --remote',
      'wrangler r2 object delete diorama-bucket/manifests/v0.json --jurisdiction eu --remote',
      '# v/v1/ has no manifest, so its files cannot be listed here: delete them by hand',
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
