#!/usr/bin/env node
/**
 * Deploy size (#210, owner decision D1): one upload holds the app build and `data/`, and together they stay at or
 * under `deployCap` (95 MB, below Vercel Hobby's 100 MB CLI upload limit). The app part, everything in the build
 * but `data/`, also stays at or under `appReserve`: that reserve is what `pipeline/publish/budget.py` takes off the
 * data cap, so a larger app would let the data cap pass a build the deploy cap rejects.
 *
 * Both numbers live in `scripts/deploy-budget.json`, which the Python budget reads too.
 *
 * Usage: node scripts/check-deploy-size.mjs [dist]   (default app/dist). Exits 1 over either cap.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const budget = JSON.parse(readFileSync(join(here, 'deploy-budget.json'), 'utf-8'));

export const DEPLOY_CAP = budget.deployCap;
export const APP_RESERVE = budget.appReserve;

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
  if (total > deployCap) out.push(`the build is ${total.toLocaleString('en-US')} B, over the ${deployCap.toLocaleString('en-US')} B deploy cap`);
  if (app > appReserve) {
    out.push(`the app is ${app.toLocaleString('en-US')} B, over its ${appReserve.toLocaleString('en-US')} B reserve (scripts/deploy-budget.json): the data cap was computed with less room than it takes`);
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = process.argv[2] ?? 'app/dist';
  const sizes = measure(dist);
  const n = (value) => value.toLocaleString('en-US');
  const line = `deploy: app ${n(sizes.app)} + data ${n(sizes.data)} = ${n(sizes.total)} B of ${n(DEPLOY_CAP)} (margin ${n(DEPLOY_CAP - sizes.total)}; app ${n(sizes.app)} of its ${n(APP_RESERVE)} reserve)`;
  const problems = failures(sizes);
  for (const problem of problems) console.error(`deploy size: ${problem}`);
  if (problems.length > 0) {
    console.error(`${line}: OVER BUDGET`);
    process.exit(1);
  }
  console.log(line);
}
