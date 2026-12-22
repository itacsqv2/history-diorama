import { mkdirSync, mkdtempSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  APP_RESERVE,
  DEPLOY_CAP,
  PAGES_MAX_FILE_BYTES,
  PAGES_MAX_FILES,
  R2_VERSION_CAP,
  R2_VERSION_WARN,
  failures,
  fileStats,
  folderBytes,
  measure,
  pagesFailures,
  parseArgs,
  r2Result,
  runTarget,
} from './check-deploy-size.mjs';

/** A build folder: `app` bytes outside `data/` and `data` bytes inside it (sparse files, so the test writes nothing). */
function build(app: number, data: number | null, parts = 1): string {
  const dist = mkdtempSync(join(tmpdir(), 'diorama-deploy-'));
  mkdirSync(join(dist, 'assets'));
  writeFileSync(join(dist, 'assets', 'index.js'), '');
  truncateSync(join(dist, 'assets', 'index.js'), app);
  if (data !== null) {
    mkdirSync(join(dist, 'data', 'events'), { recursive: true });
    for (let i = 0; i < parts; i += 1) {
      const file = join(dist, 'data', 'events', i === 0 ? 'a.json' : `a${i}.json`);
      writeFileSync(file, '');
      truncateSync(file, Math.floor(data / parts));
    }
  }
  return dist;
}

/** #210: the build and its data stay at or under 95 MB together, and the app under its reserve. */
describe('deploy size check', () => {
  it('reads the caps of scripts/deploy-budget.json', () => {
    const file = JSON.parse(readFileSync(new URL('./deploy-budget.json', import.meta.url), 'utf-8'));
    expect([DEPLOY_CAP, APP_RESERVE]).toEqual([file.deployCap, file.appReserve]);
    expect([DEPLOY_CAP, APP_RESERVE]).toEqual([95_000_000, 3_700_000]);
    expect(DEPLOY_CAP).toBeLessThan(100_000_000);
  });

  it('counts the app as everything but data/, and the data apart', () => {
    expect(measure(build(1_000, 4_000))).toEqual({ app: 1_000, data: 4_000, total: 5_000 });
    expect(measure(build(1_000, null))).toEqual({ app: 1_000, data: 0, total: 1_000 });
    expect(folderBytes(join(tmpdir(), 'diorama-no-such-folder'))).toBe(0);
  });

  it('passes a build under both caps, and one exactly at them', () => {
    expect(failures(measure(build(3_344_590, 85_500_000)))).toEqual([]);
    expect(failures({ app: APP_RESERVE, total: DEPLOY_CAP })).toEqual([]);
  });

  it('fails a build over the deploy cap, and names both sizes', () => {
    const [problem, ...rest] = failures(measure(build(3_000_000, 92_000_001)));
    expect(rest).toEqual([]);
    expect(problem).toBe('the build is 95,000,001 B, over the 95,000,000 B deploy cap');
  });

  it('fails an app over its reserve even when the total fits', () => {
    const [problem, ...rest] = failures(measure(build(APP_RESERVE + 1, 10_000_000)));
    expect(rest).toEqual([]);
    expect(problem).toContain(`the app is ${(APP_RESERVE + 1).toLocaleString('en-US')} B, over its 3,700,000 B reserve`);
  });

  it('reports both failures at once', () => {
    expect(failures({ app: APP_RESERVE + 1, total: DEPLOY_CAP + 1 })).toHaveLength(2);
  });
});

/** #277: Cloudflare Pages and R2 have their own limits; the 95 MB check stays for Vercel behind `--target vercel`. */
describe('deploy size check per target', () => {
  const none = { bytes: 0, path: '' };

  it('reads the Pages and R2 limits of scripts/deploy-budget.json', () => {
    expect([PAGES_MAX_FILES, PAGES_MAX_FILE_BYTES]).toEqual([20_000, 25 * 1024 * 1024]);
    expect([R2_VERSION_CAP, R2_VERSION_WARN]).toEqual([3_000_000_000, 1_000_000_000]);
  });

  it('counts files and finds the largest one', () => {
    const dist = build(1_000, 4_000);
    expect(fileStats(dist)).toEqual({ files: 2, largest: { bytes: 4_000, path: join(dist, 'data', 'events', 'a.json') } });
    expect(fileStats(join(tmpdir(), 'diorama-no-such-folder'))).toEqual({ files: 0, largest: none });
  });

  it('passes a Pages build at its limits and fails one past each, naming the problem', () => {
    expect(pagesFailures({ app: APP_RESERVE, files: PAGES_MAX_FILES, largest: { bytes: PAGES_MAX_FILE_BYTES, path: 'a' } })).toEqual([]);
    expect(pagesFailures({ app: 1, files: PAGES_MAX_FILES + 1, largest: none })).toEqual([
      'the build has 20,001 files, over the 20,000 files Cloudflare Pages accepts',
    ]);
    expect(pagesFailures({ app: 1, files: 1, largest: { bytes: PAGES_MAX_FILE_BYTES + 1, path: 'data/big.pmtiles' } })).toEqual([
      'data/big.pmtiles is 26,214,401 B, over the 26,214,400 B Cloudflare Pages accepts for one file',
    ]);
    expect(pagesFailures({ app: APP_RESERVE + 1, files: 1, largest: none })[0]).toContain('over its 3,700,000 B reserve');
  });

  it('leaves data/roads out of the Vercel check, because the fallback upload has no roads (#302)', () => {
    const dist = build(1_000_000, 90_000_000);
    mkdirSync(join(dist, 'data', 'roads'));
    truncateSync((writeFileSync(join(dist, 'data', 'roads', 'roads.json'), ''), join(dist, 'data', 'roads', 'roads.json')), 4_000_000);
    expect(measure(dist).total).toBe(95_000_000);
    expect(runTarget('vercel', dist).problems).toEqual([]); // 91 MB without the roads
    expect(runTarget('vercel', dist).line).toContain('= 91,000,000 B');
    expect(runTarget('r2', dist).line).toContain('data 94,000,000 B'); // R2 holds the roads
  });

  it('does not apply the 95 MB Vercel cap to the Pages check', () => {
    const dist = build(3_000_000, 96_000_000, 8);
    expect(runTarget('pages', dist).problems).toEqual([]);
    expect(runTarget('vercel', dist).problems).toEqual(['the build is 99,000,000 B, over the 95,000,000 B deploy cap']);
  });

  it('passes R2 data up to 1 GB silently, warns up to 3 GB, fails above', () => {
    expect(r2Result(R2_VERSION_WARN)).toEqual({ failures: [], warnings: [] });
    const warned = r2Result(R2_VERSION_WARN + 1);
    expect(warned.failures).toEqual([]);
    expect(warned.warnings).toHaveLength(1);
    expect(r2Result(R2_VERSION_CAP)).toEqual({ failures: [], warnings: expect.any(Array) });
    expect(r2Result(R2_VERSION_CAP + 1)).toEqual({
      failures: ['the data is 3,000,000,001 B, over the 3,000,000,000 B cap for one R2 version'],
      warnings: [],
    });
  });

  it('runs pages and r2 by default, and one target with --target', () => {
    expect(parseArgs([])).toEqual({ dist: 'app/dist', targets: ['pages', 'r2'] });
    expect(parseArgs(['x', '--target', 'vercel'])).toEqual({ dist: 'x', targets: ['vercel'] });
    expect(() => parseArgs(['--target', 'aws'])).toThrow('--target must be one of pages, r2, vercel');
    expect(() => parseArgs(['--target'])).toThrow('--target must be one of');
  });

  it('exits 1 on the command line when a target is over, 0 otherwise, 2 for an unknown target', () => {
    const script = join(import.meta.dirname, 'check-deploy-size.mjs');
    const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    const dist = build(3_000_000, 96_000_000, 8);
    expect(run(dist).status).toBe(0);
    expect(run(dist, '--target', 'vercel').status).toBe(1);
    expect(run(dist, '--target', 'vercel').stderr).toContain('OVER BUDGET');
    expect(run(build(APP_RESERVE + 1, null)).status).toBe(1);
    expect(run(dist, '--target', 'aws').status).toBe(2);
  }, 60_000); // six node processes, slow on a busy machine
});
