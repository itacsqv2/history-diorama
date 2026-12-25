#!/usr/bin/env node
/**
 * Publish a data version to R2 (M7, #276).
 *
 * `app/public/data` from a full build becomes the folder `v/<version>/` of the bucket `diorama-bucket` (EU
 * jurisdiction). The Pages Function (`functions/data/[[path]].ts`) reads `v/<DATA_VERSION>/<path>`, so a new version
 * is a new folder and nothing live changes until `DATA_VERSION` in `wrangler.toml` does.
 *
 * Steps, in order:
 *   1. Refuse a folder that is not a full build (`sources.json` missing, empty, or holding `fixture_cut`).
 *   2. Build the manifest: the size and sha256 of every file.
 *   3. Plan. Read `manifests/<version>.json` if the version is already published: a file with the same sha256 there is
 *      skipped. With `--resume <base url>` or a progress file, a file that an earlier, unfinished run already uploaded is
 *      skipped too. Every other file is uploaded. Check the 3 GB storage cap and pick the versions to retire.
 *   4. Upload the files in batches through `wrangler r2 bulk put` (one process and 20 uploads in flight per batch, one
 *      content type per batch). The batches are paced to at most 1,000 PUTs per 5 minutes, because the Cloudflare API
 *      allows 1,200 requests per 5 minutes for the whole account, across every run. A failed batch, a 429 included, waits
 *      5 minutes and is tried again. Each batch that succeeds goes into a progress file.
 *   5. Upload the manifest, then `manifests/index.json`. A version without a manifest is incomplete.
 *   6. Print the pull request that switches the site, and the commands that delete old versions.
 *
 * The script never deletes. Agents run it only with `--dry-run`, which prints the plan and writes nothing; the
 * coordinator runs the real publish. See `docs/DEPLOY-CLOUDFLARE.md`.
 *
 * Usage: node scripts/publish-data-r2.mjs --version <name> [--data app/public/data] [--dry-run] [--resume <base url>]
 *        node scripts/publish-data-r2.mjs --version <name> --verify <base url>   (read only; checks a site that serves it)
 * `DIORAMA_WRANGLER` overrides the path of wrangler's entry file (default: the `wrangler` package of this checkout).
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BUCKET = 'diorama-bucket';
export const JURISDICTION = 'eu';
/** Total bytes in the bucket across every kept version, checked before uploading (decimal GB). */
export const STORAGE_CAP = 3_000_000_000;
/** How many versions stay in the bucket: the new one and the newest before it. */
export const KEEP_VERSIONS = 3;
export const CONCURRENCY = 6;
/** Files per `wrangler r2 bulk put` run: a failed run is retried whole, so a smaller number wastes less. */
export const BATCH_SIZE = 500;
/** Uploads in flight inside one bulk run (wrangler's own default, and the number it rate-limits for). */
export const BULK_CONCURRENCY = 20;
/**
 * PUTs the script sends in any 5 minutes. The Cloudflare API allows 1,200 requests per 5 minutes for the whole account,
 * across every run and tool, and wrangler does not retry a 429. 1,000 leaves room for the manifest, other tools and
 * `r2 bucket info`. It sets the speed of a full upload: 12,000 files take about an hour.
 */
export const BULK_REQUESTS_PER_WINDOW = 1000;
export const BULK_WINDOW_MINUTES = 5;
/** How long a failed batch waits before its next try: a 429 clears when the window rolls over. */
export const BATCH_BACKOFF_MS = BULK_WINDOW_MINUTES * 60_000;
export const ATTEMPTS = 4;
/** Tries per request of `--verify`: one network error or 5xx on a busy machine is not a finding. */
export const VERIFY_ATTEMPTS = 3;
/** The same pattern `functions/_lib/data.ts` accepts for `DATA_VERSION`. */
const VERSION = /^[A-Za-z0-9._-]{1,64}$/;

/** The content types of `functions/_lib/data.ts`, which serves them. Anything else is stored as plain bytes. */
const TYPES = {
  '.json': 'application/json; charset=utf-8',
  '.geojson': 'application/geo+json',
  '.webp': 'image/webp',
  '.pmtiles': 'application/octet-stream',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.vtt': 'text/vtt; charset=utf-8',
  // `osm/NOTICE.txt` holds "©" (#61).
  '.txt': 'text/plain; charset=utf-8',
};

export function contentTypeFor(rel) {
  const dot = rel.lastIndexOf('.');
  return (dot < 0 ? undefined : TYPES[rel.slice(dot).toLowerCase()]) ?? 'application/octet-stream';
}

export function isVersionName(name) {
  return VERSION.test(name);
}

/**
 * The reason a data folder may not be published, or null when it is a full build. `sourcesText` is the content of
 * `sources.json`, or null when the file is missing. The test fixtures mark their records with `fixture_cut`.
 */
export function refusal(sourcesText) {
  if (sourcesText === null) return 'sources.json is missing: this is not a data build';
  let records;
  try {
    records = JSON.parse(sourcesText).records;
  } catch {
    return 'sources.json is not valid JSON';
  }
  if (!Array.isArray(records) || records.length === 0) return 'sources.json has no records';
  if (records.some((record) => Array.isArray(record?.changes) && record.changes.includes('fixture_cut'))) {
    return 'sources.json holds `fixture_cut`: this is the test-fixture build, not the full data (run `npm run data`)';
  }
  return null;
}

/** Every file under `root` as a slash-separated path relative to it, sorted. */
export function listFiles(root) {
  const out = [];
  const walk = (folder, prefix) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(join(folder, entry.name), rel);
      else out.push(rel);
    }
  };
  walk(root, '');
  return out.sort();
}

function md5File(path) {
  return new Promise((done, fail) => {
    const hash = createHash('md5');
    createReadStream(path).on('data', (chunk) => hash.update(chunk)).on('end', () => done(hash.digest('hex'))).on('error', fail);
  });
}

function sha256Of(path) {
  return new Promise((done, fail) => {
    const hash = createHash('sha256');
    createReadStream(path).on('data', (chunk) => hash.update(chunk)).on('end', () => done(hash.digest('hex'))).on('error', fail);
  });
}

/** `{ version, files: { <rel>: { size, sha256 } } }` for the folder, keys sorted. */
export async function buildManifest(root, version) {
  const files = {};
  for (const rel of listFiles(root)) {
    const path = join(root, ...rel.split('/'));
    files[rel] = { size: statSync(path).size, sha256: await sha256Of(path) };
  }
  return { version, files };
}

export function manifestBytes(manifest) {
  return Object.values(manifest.files).reduce((sum, file) => sum + file.size, 0);
}

/**
 * What a publish does. Pure: every fact it needs is an argument.
 *
 * - `local`: the manifest of the folder to publish.
 * - `remote`: `manifests/<version>.json` when the version is already published, else null. A file whose sha256 matches
 *   it is skipped, because the folder of the version already holds it.
 * - `present`: files already in `v/<version>/`, found by `probePresent` (HEAD, size) or the progress file (sha256) for a
 *   run that resumes an upload which stopped before its manifest. They are skipped.
 * - `bucketBytes`: bytes now in the whole bucket (every kept version).
 * - `versions`: the versions known to the bucket, from `manifests/index.json`. The new version is added to them.
 *
 * Returns `{ uploads, skipped, uploadBytes, projectedBytes, manifest, keep, retire, problems }`.
 * `manifest` is what goes to the bucket: `local`. `problems` is empty when the publish may go
 * ahead. `retire` is the versions beyond the newest `keepVersions`, oldest first; names sort by date.
 */
export function plan({ local, remote, present = new Set(), bucketBytes, versions, storageCap = STORAGE_CAP, keepVersions = KEEP_VERSIONS }) {
  const uploads = [];
  const skipped = [];
  const files = {};
  const same = (a, b) => a && a.sha256 === b.sha256 && a.size === b.size;
  for (const [rel, file] of Object.entries(local.files)) {
    const old = remote?.files?.[rel];
    files[rel] = { ...file };
    if (same(old, file) || present.has(rel)) skipped.push(rel);
    else uploads.push(rel);
  }
  const uploadBytes = uploads.reduce((sum, rel) => sum + local.files[rel].size, 0);
  const projectedBytes = bucketBytes + uploadBytes;
  const all = [...new Set([...versions, local.version])].sort();
  const keep = all.slice(-keepVersions);
  const retire = all.slice(0, Math.max(0, all.length - keepVersions));
  const problems = [];
  if (projectedBytes > storageCap) {
    problems.push(
      `the bucket would hold ${projectedBytes.toLocaleString('en-US')} B, over the ${storageCap.toLocaleString('en-US')} B cap: delete an old version first`,
    );
  }
  return { uploads, skipped, uploadBytes, projectedBytes, manifest: { version: local.version, files }, keep, retire, problems };
}

/**
 * Which of `rels` are already in the folder of the version, as a site that serves it shows (`--resume <base url>`): the HEAD
 * of `<base>/data/<path>` answers 200 with the manifest's size in `Content-Length`. Wrangler has no listing command, so
 * this is the only way to ask without a new credential. A single-part R2 object has its MD5 as ETag: when the ETag is an
 * MD5 and `md5Of(rel)` (the MD5 of the local file) is given, it must match too, so a stale object of the same size does not
 * pass. Any other ETag (a multipart object) falls back to the size alone. Any other answer, or a network error after the
 * tries, means "upload it". Call `proveServes` first: this trusts that the site reads the folder of the version.
 */
export async function probePresent({ rels, manifest, base, md5Of = null, fetchFn = fetch, concurrency = 20, attempts = VERIFY_ATTEMPTS, sleep = sleepFor, onProgress = () => {} }) {
  const root = base.replace(/\/+$/, '');
  const url = (rel) => `${root}/data/${rel.split('/').map(encodeURIComponent).join('/')}`;
  const present = new Set();
  let done = 0;
  await inParallel(rels, concurrency, async (rel) => {
    for (let tries = 1; ; tries++) {
      try {
        const response = await fetchFn(url(rel), { method: 'HEAD', headers: { 'Accept-Encoding': 'identity' } });
        if (response.status === 200 && Number(response.headers.get('content-length')) === manifest.files[rel].size) {
          const etag = (response.headers.get('etag') ?? '').replace(/^W\//, '').replace(/"/g, '').toLowerCase();
          if (md5Of && /^[0-9a-f]{32}$/.test(etag)) {
            if ((await md5Of(rel)) === etag) present.add(rel);
          } else present.add(rel);
        }
        if (response.status < 500 || tries >= attempts) break;
      } catch {
        if (tries >= attempts) break;
      }
      await sleep(500 * tries);
    }
    onProgress(++done, rels.length);
  });
  return present;
}

/**
 * Prove that the site at `base` reads the version of `manifest` before `--resume` trusts it: download one file by GET and
 * compare its sha256 with the manifest. The file is `sources.json` (it holds the records of this build), else the smallest
 * file. Returns `{ ok, rel, reason }`. A 404 counts as a failure too: either the site serves another version or that file
 * is not uploaded yet, and in both cases a HEAD answer cannot be trusted.
 */
export async function proveServes({ manifest, base, fetchFn = fetch }) {
  const rels = Object.keys(manifest.files);
  const rel = 'sources.json' in manifest.files ? 'sources.json' : rels.sort((a, b) => manifest.files[a].size - manifest.files[b].size)[0];
  if (rel === undefined) return { ok: false, rel: null, reason: 'the manifest has no files' };
  const root = base.replace(/\/+$/, '');
  let response;
  try {
    response = await fetchFn(`${root}/data/${rel.split('/').map(encodeURIComponent).join('/')}`, { headers: { 'Accept-Encoding': 'identity' } });
  } catch (error) {
    return { ok: false, rel, reason: `${rel} could not be read: ${error.message}` };
  }
  if (response.status !== 200) return { ok: false, rel, reason: `${rel} answers ${response.status}: the site does not serve this version, or that file is not uploaded yet` };
  const got = createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex');
  if (got !== manifest.files[rel].sha256) return { ok: false, rel, reason: `${rel} differs from this version (sha256): the site serves another version` };
  return { ok: true, rel, reason: null };
}

/** A rough time for the uploads at the paced speed. */
export function estimateMinutes(fileCount) {
  return fileCount === 0 ? 0 : Math.ceil(fileCount / BULK_REQUESTS_PER_WINDOW) * BULK_WINDOW_MINUTES;
}

/** The versions after a publish: the known ones plus the new one, sorted. This is the body of `manifests/index.json`. */
export function indexAfter(versions, version) {
  return { versions: [...new Set([...versions, version])].sort() };
}

/**
 * The delete commands for versions that fall out of the kept set. `manifests` maps a version to its manifest, or to
 * null when it has none (an incomplete version, which cannot be listed). Printed, never run.
 */
export function deleteCommands(retire, manifests) {
  const lines = [];
  const del = (key) => `wrangler r2 object delete ${BUCKET}/${key} --jurisdiction ${JURISDICTION} --remote`;
  for (const version of retire) {
    const manifest = manifests[version];
    if (!manifest) {
      lines.push(`# v/${version}/ has no manifest, so its files cannot be listed here: delete them by hand`);
      continue;
    }
    for (const rel of Object.keys(manifest.files)) lines.push(del(`v/${version}/${rel}`));
    lines.push(del(`manifests/${version}.json`));
  }
  return lines;
}

async function sleepFor(ms) {
  await new Promise((done) => setTimeout(done, ms));
}

/** Run `task(item)` for every item, `limit` at a time. Resolves to the failures as `{ item, error }`. */
async function inParallel(items, limit, task) {
  const failures = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      try {
        await task(item);
      } catch (error) {
        failures.push({ item, error });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return failures;
}

/**
 * A rolling window over the PUTs this run sends: `const settle = await pace(n)` returns when `n` more fit in `limit` per
 * `windowMs`, and reserves them. Call `settle()` when the batch returns, failed or not: the requests count from that
 * moment, because a slow batch sends its PUTs until it ends, and stamping them at the start would let them leave the
 * window while they still run. A reserved batch counts in full until it settles. Batches call `pace` before every try, a
 * retry included, because a failed try spent requests too. `now` and `sleep` are arguments so a test runs on a fake clock.
 */
export function createPacer({ limit = BULK_REQUESTS_PER_WINDOW, windowMs = BULK_WINDOW_MINUTES * 60_000, now = Date.now, sleep = sleepFor } = {}) {
  const sent = [];
  return async (count) => {
    for (;;) {
      const at = now();
      for (let k = sent.length - 1; k >= 0; k--) if (sent[k].at !== null && sent[k].at <= at - windowMs) sent.splice(k, 1);
      const used = sent.reduce((sum, entry) => sum + entry.count, 0);
      if (used === 0 || used + count <= limit) {
        const entry = { at: null, count }; // in flight: it stays in the window until `settle`
        sent.push(entry);
        return () => {
          entry.at = now();
        };
      }
      const leaving = sent.filter((entry) => entry.at !== null).map((entry) => entry.at + windowMs - at);
      await sleep(leaving.length > 0 ? Math.max(1, Math.min(...leaving)) : 1000);
    }
  };
}

async function withRetries(action, attempts, sleep) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await action();
    } catch (error) {
      if (attempt >= attempts) throw error;
      await sleep(3000 * attempt);
    }
  }
}

/** The uploads of a plan grouped by content type and cut into batches of at most `size` files. */
export function batches(rels, size = BATCH_SIZE) {
  const byType = new Map();
  for (const rel of rels) {
    const type = contentTypeFor(rel);
    if (!byType.has(type)) byType.set(type, []);
    byType.get(type).push(rel);
  }
  const out = [];
  for (const [contentType, list] of [...byType].sort((x, y) => x[0].localeCompare(y[0]))) {
    for (let i = 0; i < list.length; i += size) out.push({ contentType, rels: list.slice(i, i + size) });
  }
  return out;
}

/**
 * Carry the plan out. The files go first, each batch retried; with `putMany(items, contentType)` (one wrangler bulk run
 * per batch, in series, each paced by `pace` and, after a failure, retried only after `backoffMs`) or, without it, one `put(key, source, contentType)` per file in
 * parallel. If any file still fails, nothing else is written and the result lists the failures: the version has no
 * manifest, so it is not published. Otherwise the manifest of the plan goes up, then the index, one after the other.
 */
export async function publish({ plan: thePlan, local, root, versions, put, putMany, sleep = sleepFor, pace = async () => () => {}, backoffMs = BATCH_BACKOFF_MS, onBatch = () => {}, concurrency = CONCURRENCY, attempts = ATTEMPTS, batchSize = BATCH_SIZE, onProgress = () => {} }) {
  let done = 0;
  const total = thePlan.uploads.length;
  const at = (rel) => join(root, ...rel.split('/'));
  let failures;
  if (putMany) {
    failures = [];
    for (const { contentType, rels } of batches(thePlan.uploads, batchSize)) {
      const items = rels.map((rel) => ({ key: `v/${local.version}/${rel}`, path: at(rel) }));
      let failed = null;
      for (let attempt = 1; attempt <= attempts; attempt++) {
        const settle = await pace(items.length);
        try {
          await putMany(items, contentType);
          failed = null;
          break;
        } catch (error) {
          failed = error;
        } finally {
          settle();
        }
        if (attempt < attempts) await sleep(backoffMs);
      }
      if (failed) {
        for (const rel of rels) failures.push({ item: rel, error: failed });
        break; // the next batches would meet the same limit: stop and let the owner run it again
      }
      done += rels.length;
      onBatch(rels);
      onProgress(done, total);
    }
  } else {
    failures = await inParallel(thePlan.uploads, concurrency, async (rel) => {
      await withRetries(() => put(`v/${local.version}/${rel}`, { path: at(rel) }, contentTypeFor(rel)), attempts, sleep);
      onProgress(++done, total);
    });
  }
  if (failures.length > 0) return { ok: false, failures: failures.map(({ item, error }) => ({ rel: item, message: String(error?.message ?? error) })) };
  const json = 'application/json; charset=utf-8';
  await withRetries(() => put(`manifests/${local.version}.json`, { text: JSON.stringify(local, null, 1) }, json), attempts, sleep);
  await withRetries(() => put('manifests/index.json', { text: JSON.stringify(indexAfter(versions, local.version), null, 1) }, json), attempts, sleep);
  return { ok: true, failures: [] };
}

/** The pull request that switches the site to a published version, as printed lines. */
export function switchSteps(version) {
  return [
    `The site serves ${version} only once DATA_VERSION names it; until then it serves the old version.`,
    'To switch, open a pull request that sets DATA_VERSION in wrangler.toml, in both places:',
    `  [env.production.vars]  DATA_VERSION = "${version}"`,
    `  [env.preview.vars]     DATA_VERSION = "${version}"`,
    'Cloudflare Pages deploys on merge. To roll back, revert that pull request.',
  ];
}

/**
 * Check a published version through a site that reads it, such as a Pages preview (`--verify <base url>`). Sends a
 * HEAD to `<base>/data/<path>` for every file of the manifest and requires status 200 and the manifest size in
 * `Content-Length` (it asks for no compression, so the length is the file's). Then downloads `sample` files, spread
 * over the sorted list and always including the largest, and compares size and sha256. `fetchFn` is `fetch`.
 * Returns the problems as sentences; empty means the version is served as published.
 */
export async function verifyServed({ manifest, base, fetchFn = fetch, sample = 20, concurrency = CONCURRENCY, attempts = VERIFY_ATTEMPTS, sleep = sleepFor }) {
  const root = base.replace(/\/+$/, '');
  const url = (rel) => `${root}/data/${rel.split('/').map(encodeURIComponent).join('/')}`;
  const headers = { 'Accept-Encoding': 'identity' };
  const rels = Object.keys(manifest.files).sort();
  const problems = [];
  /** One request, tried up to `attempts` times on a network error or a 5xx; the last outcome is the answer. */
  const attempt = async (request) => {
    for (let tries = 1; ; tries++) {
      try {
        const result = await request();
        if ((result.status ?? 0) < 500 || tries >= attempts) return result;
      } catch (error) {
        if (tries >= attempts) throw error;
      }
      await sleep(500 * tries);
    }
  };
  await inParallel(rels, concurrency, async (rel) => {
    let response;
    try {
      response = await attempt(() => fetchFn(url(rel), { method: 'HEAD', headers }));
    } catch (error) {
      problems.push(`${rel}: HEAD failed: ${error?.message ?? error}`);
      return;
    }
    const length = response.headers.get('content-length');
    if (response.status !== 200) problems.push(`${rel}: HEAD answered ${response.status}, not 200`);
    else if (length === null || Number(length) !== manifest.files[rel].size) {
      problems.push(`${rel}: Content-Length is ${length ?? 'missing'}, the manifest says ${manifest.files[rel].size}`);
    }
  });
  const picked = new Set();
  const largest = rels.reduce((best, rel) => (best === undefined || manifest.files[rel].size > manifest.files[best].size ? rel : best), undefined);
  if (largest !== undefined) picked.add(largest);
  const step = Math.max(1, Math.floor(rels.length / Math.max(1, sample)));
  for (let i = 0; i < rels.length && picked.size < sample; i += step) picked.add(rels[i]);
  await inParallel([...picked], concurrency, async (rel) => {
    try {
      const { response, bytes } = await attempt(async () => {
        const got = await fetchFn(url(rel), { headers });
        return { response: got, bytes: Buffer.from(await got.arrayBuffer()), status: got.status };
      });
      const want = manifest.files[rel];
      if (response.status !== 200) problems.push(`${rel}: GET answered ${response.status}, not 200`);
      else if (bytes.length !== want.size) problems.push(`${rel}: downloaded ${bytes.length} B, the manifest says ${want.size}`);
      else if (createHash('sha256').update(bytes).digest('hex') !== want.sha256) problems.push(`${rel}: sha256 differs from the manifest`);
    } catch (error) {
      problems.push(`${rel}: GET failed: ${error?.message ?? error}`);
    }
  });
  return problems.sort();
}

// ---------------------------------------------------------------- wrangler

/**
 * The wrangler version this script is written for: the `wrangler` devDependency of the root `package.json`, an exact
 * version. The script runs the installed package, never `npx wrangler`, which fetches whatever the registry serves
 * today; that failed mid-upload on 2026-12-21 when a new patch version appeared.
 */
export const WRANGLER_VERSION = '4.176.1';

/** The entry file of the installed wrangler, after checking it is `WRANGLER_VERSION`. */
function wranglerEntry() {
  let pkgPath;
  if (process.env.DIORAMA_WRANGLER) pkgPath = join(dirname(process.env.DIORAMA_WRANGLER), '..', 'package.json');
  else {
    try {
      pkgPath = createRequire(import.meta.url).resolve('wrangler/package.json');
    } catch {
      throw new Error(`wrangler is not installed: run \`npm ci\` (wrangler ${WRANGLER_VERSION} is a devDependency), or set DIORAMA_WRANGLER to its entry file`);
    }
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
  if (pkg.version !== WRANGLER_VERSION) throw new Error(`wrangler ${pkg.version} is installed, this script is pinned to ${WRANGLER_VERSION}: run \`npm ci\``);
  return process.env.DIORAMA_WRANGLER ?? join(dirname(pkgPath), typeof pkg.bin === 'string' ? pkg.bin : pkg.bin.wrangler);
}

/** Run wrangler with the arguments, as a child Node process (no shell, so no quoting and no .cmd shim). */
function wrangler(args) {
  return new Promise((done, fail) => {
    execFile(
      process.execPath,
      [wranglerEntry(), ...args],
      { maxBuffer: 256 * 1024 * 1024, env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' }, encoding: 'buffer' },
      (error, stdout, stderr) => {
        if (error) fail(new Error(`${stderr.toString('utf-8') || stdout.toString('utf-8') || error.message}`.trim().slice(-400)));
        else done(stdout.toString('utf-8'));
      },
    );
  });
}

const REMOTE = ['--jurisdiction', JURISDICTION, '--remote'];
const MISSING = /does not exist|NoSuchKey|not found|10007/i;

/** A JSON object of the bucket, or null when the key does not exist. Read only. */
async function getJson(key) {
  let text;
  try {
    text = await wrangler(['r2', 'object', 'get', `${BUCKET}/${key}`, '--pipe', ...REMOTE]);
  } catch (error) {
    if (MISSING.test(error.message)) return null;
    throw error;
  }
  return JSON.parse(text);
}

const UNITS = { B: 1, kB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 };

/**
 * Bytes from the size wrangler prints in `r2 bucket info`, such as `85.7 MB` or `0 B`. Wrangler rounds to three
 * digits and uses decimal units, so the result is approximate. Null when the text is not a size.
 */
export function parseSize(text) {
  const match = /^\s*([\d.]+)\s*([kMGT]?B)\s*$/.exec(String(text));
  if (!match || !(match[2] in UNITS)) return null;
  return Math.round(Number(match[1]) * UNITS[match[2]]);
}

/**
 * Bytes now in the bucket, from `wrangler r2 bucket info --json`. Read only. R2 updates this figure a few minutes
 * after an upload, and it is rounded, so `main` also adds up the manifests it knows and takes the larger number.
 */
async function bucketBytes() {
  const info = JSON.parse(await wrangler(['r2', 'bucket', 'info', BUCKET, '--jurisdiction', JURISDICTION, '--json']));
  const bytes = parseSize(info.bucket_size);
  if (bytes === null) throw new Error(`wrangler r2 bucket info gave no readable bucket size: ${JSON.stringify(info)}`);
  return bytes;
}

/**
 * The files an earlier run of this version confirmed, from the progress file, as the rels whose sha256 still matches the
 * folder. The file is `{ version, files: { <rel>: <sha256> } }`. A missing, unreadable or other-version file means none.
 */
export function readProgress(file, local) {
  try {
    const saved = JSON.parse(readFileSync(file, 'utf-8'));
    if (saved?.version !== local.version) return [];
    return Object.entries(saved.files ?? {}).filter(([rel, sha]) => local.files[rel]?.sha256 === sha).map(([rel]) => rel);
  } catch {
    return [];
  }
}

/** Record the rels of a batch that uploaded, keeping what the file already holds. */
export function addProgress(file, local, rels) {
  let saved = { version: local.version, files: {} };
  try {
    const old = JSON.parse(readFileSync(file, 'utf-8'));
    if (old?.version === local.version) saved = { version: local.version, files: old.files ?? {} };
  } catch {
    /* no file yet, or a damaged one: start again */
  }
  for (const rel of rels) saved.files[rel] = local.files[rel].sha256;
  writeFileSync(file, JSON.stringify(saved));
}

/** Write one object. A `{ path }` source is a file; a `{ text }` source goes through a temporary file. */
async function putObject(key, source, contentType) {
  let temp = null;
  let file = source.path;
  if (file === undefined) {
    temp = mkdtempSync(join(tmpdir(), 'diorama-r2-'));
    file = join(temp, 'object');
    writeFileSync(file, source.text);
  }
  try {
    await wrangler(['r2', 'object', 'put', `${BUCKET}/${key}`, '--file', file, '--content-type', contentType, ...REMOTE]);
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true });
  }
}

/**
 * Write many objects of one content type with a single `wrangler r2 bulk put` run: one process, `BULK_CONCURRENCY` uploads
 * in flight, no per-file start-up. The run reads a JSON list of `{ key, file }` pairs from a temporary file. It stops at
 * the first error and exits non-zero, so the caller retries the whole batch (an upload is a plain overwrite).
 */
export async function putBatch(items, contentType) {
  const temp = mkdtempSync(join(tmpdir(), 'diorama-r2-'));
  try {
    const list = join(temp, 'bulk.json');
    writeFileSync(list, JSON.stringify(items.map(({ key, path }) => ({ key, file: path }))));
    await wrangler([
      'r2', 'bulk', 'put', BUCKET, '--filename', list, '--content-type', contentType, '--concurrency', String(BULK_CONCURRENCY), '--force', ...REMOTE,
    ]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- command line

const USAGE = `Usage:
  node scripts/publish-data-r2.mjs --version <name> [--data <folder>] [--dry-run] [--resume <base url>] [--progress <file>]
      Upload <folder> (default app/public/data) to v/<name>/ of the bucket. --dry-run prints the plan and writes nothing.
      Uploads are paced to ${BULK_REQUESTS_PER_WINDOW} PUTs per ${BULK_WINDOW_MINUTES} minutes (the account limit is shared). A rerun skips the files that an
      earlier run of this version confirmed in its progress file (default: in the temp folder; --progress names another).
      --resume <base url>: for a version whose upload stopped before its manifest. Asks the site at <base url> (a preview that
      serves this version) which files are already in v/<name>/ with the right size, and skips them too.
      Never publish changed content under a version name that was already uploaded: use a new name.
  node scripts/publish-data-r2.mjs --version <name> --verify <base url>
      Read only. Check that the site at <base url> serves v/<name>/ as published (HEAD of every file, sha256 of a sample).
  --help   Print this text.
See docs/DEPLOY-CLOUDFLARE.md.`;

function parseArgs(argv) {
  const out = { data: 'app/public/data', version: undefined, dryRun: false, verify: undefined, resume: undefined, progress: undefined };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--version') out.version = argv[++i];
    else if (arg === '--data') out.data = argv[++i];
    else if (arg === '--verify') out.verify = argv[++i];
    else if (arg === '--progress') out.progress = argv[++i];
    else if (arg === '--resume') out.resume = argv[++i];
    else throw new Error(`unknown argument ${arg}`);
  }
  if (out.help) return out;
  if (!out.version || !isVersionName(out.version)) {
    throw new Error('--version <name> is required: letters, digits, dot, dash and underscore, 1 to 64 characters, such as 2026-12-19');
  }
  if (out.progress !== undefined && !out.progress) throw new Error('--progress needs a file name');
  if (out.resume !== undefined && !/^https?:\/\/[^\s/]+/.test(out.resume)) throw new Error('--resume needs a base URL, such as https://<hash>.diorama-7qy.pages.dev');
  if (out.verify !== undefined && !/^https?:\/\/[^\s/]+/.test(out.verify)) throw new Error('--verify needs a base URL, such as https://<hash>.diorama-7qy.pages.dev');
  return out;
}

const n = (value) => value.toLocaleString('en-US');

async function main(argv) {
  const { data, version, dryRun, verify, help, resume, progress } = parseArgs(argv);
  if (help) {
    console.log(USAGE);
    return;
  }
  if (verify !== undefined) {
    const manifest = await getJson(`manifests/${version}.json`);
    if (!manifest) throw new Error(`manifests/${version}.json is not in the bucket: the version is not published`);
    const problems = await verifyServed({ manifest, base: verify });
    for (const problem of problems) console.error(`  ${problem}`);
    if (problems.length > 0) {
      console.error(`STOP: ${problems.length} problems: ${verify} does not serve v/${version}/ as published`);
      process.exit(1);
    }
    console.log(`verified: ${Object.keys(manifest.files).length} files answer 200 with their size at ${verify}/data/, and the sampled files match their sha256`);
    return;
  }
  const root = resolve(data);
  if (!existsSync(root)) throw new Error(`${root} does not exist`);

  const sourcesPath = join(root, 'sources.json');
  const reason = refusal(existsSync(sourcesPath) ? readFileSync(sourcesPath, 'utf-8') : null);
  if (reason) throw new Error(`refused: ${reason}`);

  const local = await buildManifest(root, version);
  console.log(`data: ${Object.keys(local.files).length} files, ${n(manifestBytes(local))} B, from ${root}`);

  const [remote, index, bytes] = await Promise.all([getJson(`manifests/${version}.json`), getJson('manifests/index.json'), bucketBytes()]);
  const versions = index?.versions ?? [];
  const others = await oldManifests(versions.filter((v) => v !== version));
  const progressFile = progress ? resolve(progress) : join(tmpdir(), `diorama-r2-progress-${version}.json`);
  const present = new Set(readProgress(progressFile, local));
  if (present.size > 0) console.log(`progress: ${present.size} files were confirmed by an earlier run (${progressFile})`);
  if (resume !== undefined) {
    if (remote) throw new Error(`--resume is for a version with no manifest, and manifests/${version}.json exists: run the command without it, which skips by sha256`);
    const proof = await proveServes({ manifest: local, base: resume });
    if (!proof.ok) throw new Error(`--resume refused: ${proof.reason}. Point it at a preview whose DATA_VERSION is ${version}, or rerun without --resume to use the progress file`);
    console.log(`resume: ${resume} serves this version (${proof.rel} matches its sha256)`);
    const probed = await probePresent({
      rels: Object.keys(local.files),
      manifest: local,
      base: resume,
      md5Of: (rel) => md5File(join(root, ...rel.split('/'))),
      onProgress: (done, total) => {
        if (done % 1000 === 0 || done === total) console.log(`resume: asked ${done}/${total}`);
      },
    });
    for (const rel of probed) present.add(rel);
    console.log(`resume: ${probed.size} files are already in v/${version}/ with the right size at ${resume}`);
  }
  const listed = Object.values(others).reduce((sum, m) => sum + (m ? manifestBytes(m) : 0), 0) + (remote ? manifestBytes(remote) : 0);
  const thePlan = plan({ local, remote, present, bucketBytes: Math.max(bytes, listed), versions });

  console.log(`bucket ${BUCKET} (${JURISDICTION}): ${n(Math.max(bytes, listed))} B now (wrangler reports ${n(bytes)}, the manifests add up to ${n(listed)}), known versions: ${versions.join(', ') || 'none recorded'}`);
  console.log(remote ? `v/${version}/ is already published: ${thePlan.skipped.length} unchanged files skipped` : `v/${version}/ is new`);
  console.log(`plan: upload ${thePlan.uploads.length} files (${n(thePlan.uploadBytes)} B), skip ${thePlan.skipped.length} already in v/${version}/, then the manifest and the index`);
  console.log(`time: about ${estimateMinutes(thePlan.uploads.length)} min (at most ${BULK_REQUESTS_PER_WINDOW} PUTs per ${BULK_WINDOW_MINUTES} min, the account limit is shared)`);
  console.log(`after: ${n(thePlan.projectedBytes)} B of ${n(STORAGE_CAP)} B cap; kept versions: ${thePlan.keep.join(', ')}`);
  for (const rel of thePlan.uploads.slice(0, 5)) console.log(`  put v/${version}/${rel}  ${contentTypeFor(rel)}`);
  if (thePlan.uploads.length > 5) console.log(`  ... and ${thePlan.uploads.length - 5} more`);
  for (const problem of thePlan.problems) console.error(`STOP: ${problem}`);
  if (thePlan.problems.length > 0) process.exit(1);

  if (dryRun) {
    console.log('dry run: nothing was uploaded');
    printRetire(thePlan.retire, await oldManifests(thePlan.retire));
    for (const line of switchSteps(version)) console.log(line);
    return;
  }

  const result = await publish({
    plan: thePlan,
    local,
    root,
    versions,
    put: putObject,
    putMany: putBatch,
    pace: createPacer(),
    onBatch: (rels) => addProgress(progressFile, local, rels),
    onProgress: (done, total) => console.log(`uploaded ${done}/${total}`),
  });
  if (!result.ok) {
    for (const { rel, message } of result.failures) console.error(`FAILED v/${version}/${rel}: ${message}`);
    console.error(`STOP: ${result.failures.length} files failed, so v/${version}/ has no manifest and is not published. Run the same command again.`);
    process.exit(1);
  }
  rmSync(progressFile, { force: true });
  console.log(`published v/${version}/ and manifests/${version}.json`);
  printRetire(thePlan.retire, await oldManifests(thePlan.retire));
  for (const line of switchSteps(version)) console.log(line);
}

async function oldManifests(retire) {
  const out = {};
  for (const version of retire) out[version] = await getJson(`manifests/${version}.json`);
  return out;
}

function printRetire(retire, manifests) {
  if (retire.length === 0) return;
  console.log(`older than the ${KEEP_VERSIONS} newest versions (nothing is deleted here; the owner runs these once the site no longer reads them):`);
  for (const line of deleteCommands(retire, manifests)) console.log(line);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`publish-data-r2: ${error.message}`);
    process.exit(1);
  });
}
