import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  batches,
  buildManifest,
  chooseBase,
  contentTypeFor,
  deleteCommands,
  estimateMinutes,
  indexAfter,
  isVersionName,
  listFiles,
  manifestBytes,
  parseSize,
  probePresent,
  plan,
  publish,
  refusal,
  STORAGE_CAP,
  switchSteps,
  verifyServed,
  WRANGLER_VERSION,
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

  it('refuses a base that is not another version, and --base with --full', () => {
    expect(run('--version', 'v2', '--base', 'v2', '--dry-run').stderr).toMatch(/--base needs the name of another version/);
    expect(run('--version', 'v2', '--base', '../x', '--dry-run').stderr).toMatch(/--base needs the name of another version/);
    expect(run('--version', 'v2', '--base', 'v1', '--full', '--dry-run').stderr).toMatch(/exclude each other/);
  });

  it('documents --base and --full in the usage', () => {
    expect(run('--help').stdout).toMatch(/--base <version> \| --full/);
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

describe('files shared with a base version', () => {
  const local = manifest('v3', { 'a.json': [10, 'a'], 'b.json': [20, 'b'], 'c.pmtiles': [30, 'c'], 'd.json': [5, 'd'] });

  it('does not upload a file that did not change, and points its manifest entry at the base folder', () => {
    const base = manifest('v2', { 'a.json': [10, 'a'], 'b.json': [20, 'x'], 'c.pmtiles': [30, 'c'] });
    const result = plan({ local, remote: null, base, bucketBytes: 100, versions: ['v2'] });
    expect(result.shared).toEqual(['a.json', 'c.pmtiles']);
    expect(result.uploads).toEqual(['b.json', 'd.json']);
    expect(result.uploadBytes).toBe(25);
    expect(result.sharedBytes).toBe(40);
    expect(result.projectedBytes).toBe(125);
    expect(result.manifest.files['a.json']).toEqual({ size: 10, sha256: sha('a'), from: 'v2' });
    expect(result.manifest.files['b.json']).toEqual({ size: 20, sha256: sha('b') });
    expect(Object.keys(result.manifest.files)).toEqual(Object.keys(local.files));
  });

  it('shares from the folder that holds the bytes, so a chain of versions does not grow', () => {
    const base: Manifest = { version: 'v2', files: { 'a.json': { size: 10, sha256: sha('a'), from: 'v1' } } };
    expect(plan({ local, remote: null, base, bucketBytes: 0, versions: [] }).manifest.files['a.json'].from).toBe('v1');
  });

  it('needs the same size and the same hash, and never shares with itself', () => {
    expect(plan({ local, remote: null, base: manifest('v2', { 'a.json': [11, 'a'], 'b.json': [20, 'x'] }), bucketBytes: 0, versions: [] }).shared).toEqual([]);
    expect(plan({ local, remote: null, base: manifest('v3', { 'a.json': [10, 'a'] }), bucketBytes: 0, versions: [] }).shared).toEqual([]);
  });

  it('keeps `from` of a file the version`s own manifest already has, on a second run', () => {
    const remote: Manifest = { version: 'v3', files: { 'a.json': { size: 10, sha256: sha('a'), from: 'v2' }, 'b.json': { size: 20, sha256: sha('b') } } };
    const result = plan({ local, remote, base: manifest('v2', { 'a.json': [10, 'a'] }), bucketBytes: 0, versions: [] });
    expect(result.skipped).toEqual(['a.json', 'b.json']);
    expect(result.manifest.files['a.json'].from).toBe('v2');
    expect(result.manifest.files['b.json'].from).toBeUndefined();
  });

  it('counts only the uploaded bytes against the storage cap', () => {
    const base = manifest('v2', { 'a.json': [10, 'a'], 'b.json': [20, 'b'], 'c.pmtiles': [30, 'c'] });
    expect(plan({ local, remote: null, base, bucketBytes: STORAGE_CAP - 5, versions: [] }).problems).toEqual([]);
    expect(plan({ local, remote: null, base, bucketBytes: STORAGE_CAP - 4, versions: [] }).problems).toHaveLength(1);
  });

  it('picks the newest other version that has a manifest, or the one asked for', () => {
    const manifests = { v1: manifest('v1', {}), v2: null, v3: manifest('v3', {}) };
    expect(chooseBase(['v1', 'v2', 'v3', 'v4'], 'v4', undefined, manifests)).toBe('v3');
    expect(chooseBase(['v1', 'v2', 'v3'], 'v3', undefined, manifests)).toBe('v1');
    expect(chooseBase(['v1'], 'v1', undefined, { v1: null })).toBeNull();
    expect(chooseBase(['v1', 'v3'], 'v4', 'v1', manifests)).toBe('v1');
  });

  it('does not delete a file of a retired version that a kept version reads from there', () => {
    const old = manifest('v0', { 'a.json': [1, 'a'], 'b.json': [1, 'b'] });
    const keptManifest: Manifest = { version: 'v3', files: { 'a.json': { size: 1, sha256: sha('a'), from: 'v0' }, 'b.json': { size: 1, sha256: sha('x') } } };
    const lines = deleteCommands(['v0'], { v0: old }, [keptManifest]);
    expect(lines).toEqual([
      'wrangler r2 object delete diorama-bucket/v/v0/b.json --jurisdiction eu --remote',
      '# 1 files of v/v0/ stay: a kept version reads them from there',
      'wrangler r2 object delete diorama-bucket/manifests/v0.json --jurisdiction eu --remote',
    ]);
  });

  it('leaves out a retired entry that points to another folder: that folder`s turn deletes it', () => {
    const old: Manifest = { version: 'v1', files: { 'a.json': { size: 1, sha256: sha('a'), from: 'v0' }, 'b.json': { size: 1, sha256: sha('b') } } };
    const lines = deleteCommands(['v1'], { v1: old });
    expect(lines.filter((l) => l.includes('/v/v1/'))).toEqual(['wrangler r2 object delete diorama-bucket/v/v1/b.json --jurisdiction eu --remote']);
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

  it('uploads every planned file through putMany, then the manifest of the plan with its `from`, then the index', async () => {
    const base = manifest('v1', { 'a.json': [1, 'a'] });
    const thePlan = plan({ local, remote: null, base, bucketBytes: 0, versions: ['v1'] });
    const events: string[] = [];
    const putMany: PutMany = async (items, type) => void events.push(`many ${type} ${items.map((i) => i.key).join(',')}`);
    const put: Put = async (key, source) => void events.push(`put ${key} ${'text' in source ? source.text.includes('"from": "v1"') : ''}`);
    const result = await publish({ plan: thePlan, local, root: '/data', versions: ['v1'], put, putMany, sleep: noSleep, batchSize: 3 });
    expect(result).toEqual({ ok: true, failures: [] });
    expect(events).toEqual([
      'many application/json; charset=utf-8 v/v2/b.json,v/v2/c.json,v/v2/f.json',
      'many application/octet-stream v/v2/e.pmtiles',
      'many image/webp v/v2/d.webp',
      'put manifests/v2.json true',
      'put manifests/index.json false',
    ]);
  });

  it('passes the local path of each file to the batch', async () => {
    const thePlan = plan({ local, remote: null, bucketBytes: 0, versions: [] });
    const seen: string[] = [];
    await publish({ plan: thePlan, local, root: '/data', versions: [], put: async () => {}, putMany: async (items) => void seen.push(...items.map((i) => i.path.replaceAll('\\', '/'))), sleep: noSleep });
    expect(seen.sort()).toEqual(rels.map((r) => `/data/${r}`).sort());
  });

  it('retries a failing batch as a whole and finishes', async () => {
    const thePlan = plan({ local, remote: null, bucketBytes: 0, versions: [] });
    let calls = 0;
    const putMany: PutMany = async () => {
      if (++calls === 1) throw new Error('rate limited');
    };
    const result = await publish({ plan: thePlan, local, root: '/data', versions: [], put: async () => {}, putMany, sleep: noSleep, attempts: 3 });
    expect(result.ok).toBe(true);
    expect(calls).toBe(4); // json (retried once), pmtiles, webp
  });

  it('writes no manifest and no index when a batch keeps failing, and names every file of it', async () => {
    const thePlan = plan({ local, remote: null, bucketBytes: 0, versions: [] });
    const puts: string[] = [];
    const putMany: PutMany = async (_items, type) => {
      if (type === 'image/webp') throw new Error('boom');
    };
    const result = await publish({ plan: thePlan, local, root: '/data', versions: [], put: async (key) => void puts.push(key), putMany, sleep: noSleep, attempts: 2 });
    expect(result.ok).toBe(false);
    expect(result.failures).toEqual([{ rel: 'd.webp', message: 'boom' }]);
    expect(puts).toEqual([]);
  });

  it('estimates the time from the rate limit of one wrangler run', () => {
    expect(estimateMinutes(0)).toBe(0);
    expect(estimateMinutes(1)).toBe(5);
    expect(estimateMinutes(1100)).toBe(5);
    expect(estimateMinutes(1101)).toBe(10);
    expect(estimateMinutes(12_231)).toBe(60);
    expect(estimateMinutes(2_000)).toBe(10);
  });
});

describe('resume an upload that stopped before its manifest', () => {
  const local = manifest('v2', { 'a.json': [5, 'a'], 'b.json': [5, 'b'], 'c.webp': [5, 'c'], 'd.json': [5, 'd'] });
  const noSleep = async () => {};
  const answer = (status: number, length: string | null = '5') => async () => ({ status, headers: new Headers(length === null ? {} : { 'content-length': length }) });

  it('lists the files whose HEAD answers 200 with the manifest size, and no other', async () => {
    const seen: string[] = [];
    const byPath: Record<string, () => Promise<unknown>> = {
      'a.json': answer(200),
      'b.json': answer(200, '4'), // another size
      'c.webp': answer(404),
      'd.json': answer(200, null), // no length
    };
    const fetchFn = (async (url: string, init: { method?: string; headers?: Record<string, string> }) => {
      seen.push(`${init.method} ${init.headers?.['Accept-Encoding']} ${url}`);
      return byPath[new URL(url).pathname.replace('/data/', '')]!();
    }) as unknown as typeof fetch;
    const present = await probePresent({ rels: Object.keys(local.files), manifest: local, base: 'https://x.pages.dev/', fetchFn, sleep: noSleep });
    expect([...present]).toEqual(['a.json']);
    expect(seen).toContain('HEAD identity https://x.pages.dev/data/a.json');
    expect(seen).toHaveLength(4);
  });

  it('retries a 5xx and a network error, then counts the file as missing', async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      if (calls === 1) throw new Error('reset');
      if (calls === 2) return { status: 503, headers: new Headers() };
      return { status: 200, headers: new Headers({ 'content-length': '5' }) };
    }) as unknown as typeof fetch;
    expect([...(await probePresent({ rels: ['a.json'], manifest: local, base: 'https://x', fetchFn, sleep: noSleep }))]).toEqual(['a.json']);
    const down = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    expect((await probePresent({ rels: ['a.json'], manifest: local, base: 'https://x', fetchFn: down, sleep: noSleep, attempts: 2 })).size).toBe(0);
  });

  it('encodes each path segment and reports progress', async () => {
    const urls: string[] = [];
    const progress: number[] = [];
    const m = manifest('v2', { 'a b/c#d.json': [5, 'a'] });
    const fetchFn = (async (url: string) => {
      urls.push(url);
      return { status: 404, headers: new Headers() };
    }) as unknown as typeof fetch;
    await probePresent({ rels: ['a b/c#d.json'], manifest: m, base: 'https://x', fetchFn, sleep: noSleep, onProgress: (d) => void progress.push(d) });
    expect(urls).toEqual(['https://x/data/a%20b/c%23d.json']);
    expect(progress).toEqual([1]);
  });

  it('skips the present files in the plan, keeps them as the version`s own, and uploads the rest', () => {
    const present = new Set(['a.json', 'c.webp']);
    const base = manifest('v1', { 'b.json': [5, 'b'] });
    const result = plan({ local, remote: null, base, present, bucketBytes: 0, versions: [] });
    expect(result.skipped).toEqual(['a.json', 'c.webp']);
    expect(result.shared).toEqual(['b.json']);
    expect(result.uploads).toEqual(['d.json']);
    expect(result.manifest.files['a.json']).toEqual({ size: 5, sha256: sha('a') });
    expect(result.uploadBytes).toBe(5);
  });

  it('needs a URL after --resume', () => {
    const script = join(import.meta.dirname, 'publish-data-r2.mjs');
    const out = spawnSync(process.execPath, [script, '--version', 'v2', '--resume', 'nope', '--dry-run'], { encoding: 'utf-8' });
    expect(out.stderr).toMatch(/--resume needs a base URL/);
  });
});
