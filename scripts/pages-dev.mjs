#!/usr/bin/env node
/**
 * Runs the Pages Function of issue #274 locally, for tests only: `wrangler pages dev` on `app/dist`, with a local R2
 * bucket that holds the build's `dist/data` as the version `DATA_VERSION` (`wrangler.toml` names it, `test`). About half of
 * the files go to the folder of an older version, `v/<DATA_VERSION>-older/`, with a wrong object left at their place in
 * `v/<DATA_VERSION>/`, so every run also proves that the Function follows the index (#306).
 *
 * Everything stays on this machine. The bucket is the one wrangler simulates in `.wrangler/state`; this script never
 * logs in, never passes an account, and runs no `wrangler r2`, `deploy` or `pages project` command. It seeds the local
 * bucket through wrangler's `getPlatformProxy`, which reads the binding from `wrangler.toml`.
 *
 * Usage: node scripts/pages-dev.mjs --port 4173 [--dist app/dist] [--state .wrangler/state]
 * It needs the `wrangler` package (see TESTING.md, "Against the Pages Function").
 */
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { indexFiles, shardOf } from '../functions/_lib/dataIndex.ts';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

export function parseArgs(argv) {
  const args = { port: 4173, dist: 'app/dist', state: '.wrangler/state' };
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if (flag === '--port') args.port = Number(value);
    else if (flag === '--dist') args.dist = value;
    else if (flag === '--state') args.state = value;
    else throw new Error(`unknown flag ${flag}`);
  }
  return args;
}

/** Every file under `dir`, as keys below it with `/` separators, in a stable order. */
export function filesUnder(dir) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(dir, p).split(sep).join('/'));
    }
  };
  walk(dir);
  return out;
}

async function seed({ dist, state }) {
  const { getPlatformProxy } = await import('wrangler');
  // `wrangler pages dev --persist-to <dir>` keeps its simulated storage in `<dir>/v3`.
  const proxy = await getPlatformProxy({ configPath: join(repoRoot, 'wrangler.toml'), persist: { path: join(state, 'v3') } });
  try {
    const version = proxy.env.DATA_VERSION;
    if (!/^[A-Za-z0-9._-]+$/.test(version)) throw new Error(`DATA_VERSION ${version} is not a plain name`);
    const data = join(dist, 'data');
    const keys = {};
    let count = 0;
    for (const rel of filesUnder(data)) {
      const older = parseInt(shardOf(rel), 16) % 2 === 1;
      keys[rel] = `v/${version}${older ? '-older' : ''}/${rel}`;
      await proxy.env.DATA.put(keys[rel], readFileSync(join(data, rel)));
      if (older) await proxy.env.DATA.put(`v/${version}/${rel}`, 'stale: the index names another object');
      count += 1;
    }
    for (const { key, text } of indexFiles(version, keys)) await proxy.env.DATA.put(key, text);
    console.log(`pages-dev: ${count} files from ${relative(repoRoot, data)} into the local bucket as version ${version}`);
  } finally {
    await proxy.dispose();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dist = resolve(repoRoot, args.dist);
  const state = resolve(repoRoot, args.state);
  rmSync(state, { recursive: true, force: true }); // a fresh bucket every run: no leftover of an older build
  await seed({ dist, state });
  const bin = join(repoRoot, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  const child = spawn(process.execPath, [bin, 'pages', 'dev', dist, '--port', String(args.port), '--persist-to', state, '--ip', '127.0.0.1'], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_API_TOKEN: '', CLOUDFLARE_ACCOUNT_ID: '' },
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  child.on('exit', (code) => process.exit(code ?? 0));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
