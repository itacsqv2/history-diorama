#!/usr/bin/env node
/**
 * Size checks for the build in `app/dist`, one per place the build goes (#210, #277). All numbers live in
 * `scripts/deploy-budget.json`, which the Python budget (`pipeline/publish/budget.py`) reads too.
 *
 * - `pages` (Cloudflare Pages, the app): at most `pagesMaxFiles` files and `pagesMaxFileBytes` per file in the build,
 *   and the part outside `data/` at most `appReserve`. That reserve is what the data cap leaves room for, so a larger
 *   app would break the data cap's arithmetic.
 * - `r2` (the data in R2): `data/` at most `r2VersionCap` per version; a warning above `r2VersionWarn`.
 * - `vercel` (the live host until the switch, `scripts/deploy-vercel.ps1`): the build and `data/` together at most
 *   `deployCap` (95 MB, below Vercel Hobby's 100 MB CLI upload limit), and the app reserve.
 *
 * Usage: node scripts/check-deploy-size.mjs [dist] [--target pages|r2|vercel]   (default dist app/dist; without
 * --target, `pages` and `r2` run, which is what `npm run build` does). Exits 1 over a cap.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const budget = JSON.parse(readFileSync(join(here, 'deploy-budget.json'), 'utf-8'));

export const DEPLOY_CAP = budget.deployCap;
export const APP_RESERVE = budget.appReserve;
export const PAGES_MAX_FILES = budget.pagesMaxFiles;
export const PAGES_MAX_FILE_BYTES = budget.pagesMaxFileBytes;
export const R2_VERSION_CAP = budget.r2VersionCap;
export const R2_VERSION_WARN = budget.r2VersionWarn;
export const TARGETS = ['pages', 'r2', 'vercel'];

const n = (value) => value.toLocaleString('en-US');

/** `{ files, largest }` for every file under `folder`: the count and the biggest file's size and path. */
export function fileStats(folder) {
  let files = 0;
  let largest = { bytes: 0, path: '' };
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      files += 1;
      const bytes = statSync(path).size;
      if (bytes > largest.bytes) largest = { bytes, path };
    }
  };
  if (existsSync(folder)) walk(folder);
  return { files, largest };
}

/** Bytes of every file under `folder` (0 when it does not exist). */
export function folderBytes(folder) {
  if (!existsSync(folder)) return 0;
  let total = 0;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    total += entry.isDirectory() ? folderBytes(path) : statSync(path).size;
  }
  return total;
}

/** `{ app, data, total }` for the build in `dist`: `data` is `dist/data`, `app` is everything else. */
export function measure(dist) {
  const total = folderBytes(dist);
  const data = folderBytes(join(dist, 'data'));
  return { app: total - data, data, total };
}

/** The failures of a measurement, as sentences; empty when both caps hold. */
export function failures({ app, total }, deployCap = DEPLOY_CAP, appReserve = APP_RESERVE) {
  const out = [];
  if (total > deployCap) out.push(`the build is ${n(total)} B, over the ${deployCap.toLocaleString('en-US')} B deploy cap`);
  if (app > appReserve) {
    out.push(`the app is ${app.toLocaleString('en-US')} B, over its ${appReserve.toLocaleString('en-US')} B reserve (scripts/deploy-budget.json): the data cap was computed with less room than it takes`);
  }
  return out;
}

/** Cloudflare Pages: file count, size of the largest file, and the app reserve. Empty when all hold. */
export function pagesFailures({ app, files, largest }, limits = {}) {
  const maxFiles = limits.maxFiles ?? PAGES_MAX_FILES;
  const maxFileBytes = limits.maxFileBytes ?? PAGES_MAX_FILE_BYTES;
  const reserve = limits.appReserve ?? APP_RESERVE;
  const out = [];
  if (files > maxFiles) out.push(`the build has ${n(files)} files, over the ${n(maxFiles)} files Cloudflare Pages accepts`);
  if (largest.bytes > maxFileBytes) {
    out.push(`${largest.path} is ${n(largest.bytes)} B, over the ${n(maxFileBytes)} B Cloudflare Pages accepts for one file`);
  }
  if (app > reserve) {
    out.push(`the app is ${n(app)} B, over its ${n(reserve)} B reserve (scripts/deploy-budget.json): the data cap was computed with less room than it takes`);
  }
  return out;
}

/** The R2 data: `{ failures, warnings }` for the bytes of `data/` as one version. */
export function r2Result(data, cap = R2_VERSION_CAP, warn = R2_VERSION_WARN) {
  const failures = data > cap ? [`the data is ${n(data)} B, over the ${n(cap)} B cap for one R2 version`] : [];
  const warnings = data <= cap && data > warn ? [`the data is ${n(data)} B, over ${n(warn)} B: check the R2 storage cost before publishing`] : [];
  return { failures, warnings };
}

/** Runs the checks of one target on `dist`; returns `{ line, problems, warnings }`. */
export function runTarget(target, dist) {
  const sizes = measure(dist);
  if (target === 'vercel') {
    // The Vercel upload leaves `data/roads` out (scripts/deploy-vercel.ps1): the roads are served from R2 only, and the layer shows its notice.
    const roads = folderBytes(join(dist, 'data', 'roads'));
    sizes.data -= roads;
    sizes.total -= roads;
    const line = `deploy (vercel): app ${n(sizes.app)} + data ${n(sizes.data)} = ${n(sizes.total)} B of ${n(DEPLOY_CAP)} (margin ${n(DEPLOY_CAP - sizes.total)}; app ${n(sizes.app)} of its ${n(APP_RESERVE)} reserve)`;
    return { line, problems: failures(sizes), warnings: [] };
  }
  if (target === 'r2') {
    const line = `deploy (r2): data ${n(sizes.data)} B of ${n(R2_VERSION_CAP)} per version (warning above ${n(R2_VERSION_WARN)})`;
    const { failures: problems, warnings } = r2Result(sizes.data);
    return { line, problems, warnings };
  }
  const stats = fileStats(dist);
  const line = `deploy (pages): ${n(stats.files)} of ${n(PAGES_MAX_FILES)} files, largest ${n(stats.largest.bytes)} of ${n(PAGES_MAX_FILE_BYTES)} B, app ${n(sizes.app)} of its ${n(APP_RESERVE)} B reserve (data ${n(sizes.data)} B)`;
  return { line, problems: pagesFailures({ app: sizes.app, ...stats }), warnings: [] };
}

/** `{ dist, targets }` from the command line; throws on an unknown target. */
export function parseArgs(argv) {
  let dist = 'app/dist';
  let targets = ['pages', 'r2'];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--target') {
      const value = argv[i + 1];
      if (!TARGETS.includes(value)) throw new Error(`--target must be one of ${TARGETS.join(', ')}, got "${value ?? ''}"`);
      targets = [value];
      i += 1;
    } else {
      dist = argv[i];
    }
  }
  return { dist, targets };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`deploy size: ${error.message}`);
    process.exit(2);
  }
  let failed = false;
  for (const target of parsed.targets) {
    const { line, problems, warnings } = runTarget(target, parsed.dist);
    for (const warning of warnings) console.warn(`deploy size (${target}) warning: ${warning}`);
    for (const problem of problems) console.error(`deploy size (${target}): ${problem}`);
    if (problems.length > 0) failed = true;
    (problems.length > 0 ? console.error : console.log)(problems.length > 0 ? `${line}: OVER BUDGET` : line);
  }
  if (failed) process.exit(1);
}
