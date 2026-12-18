import { mkdirSync, mkdtempSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_RESERVE, DEPLOY_CAP, failures, folderBytes, measure } from './check-deploy-size.mjs';

/** A build folder: `app` bytes outside `data/` and `data` bytes inside it (sparse files, so the test writes nothing). */
function build(app: number, data: number | null): string {
  const dist = mkdtempSync(join(tmpdir(), 'diorama-deploy-'));
  mkdirSync(join(dist, 'assets'));
  writeFileSync(join(dist, 'assets', 'index.js'), '');
  truncateSync(join(dist, 'assets', 'index.js'), app);
  if (data !== null) {
    mkdirSync(join(dist, 'data', 'events'), { recursive: true });
    writeFileSync(join(dist, 'data', 'events', 'a.json'), '');
    truncateSync(join(dist, 'data', 'events', 'a.json'), data);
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
