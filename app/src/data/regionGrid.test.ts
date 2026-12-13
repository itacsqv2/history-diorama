import { describe, expect, it } from 'vitest';
import type { FetchJson } from '@diorama/engine';
import { regionAt, RegionGridFormatError, REGION_GRID, REGIONS } from '@diorama/schema';
import { createRegionGridLoader } from './regionGrid';

/** #148: the region grid loader. The grid is synthetic: west half `northern-america`, east half `europe`. */

const grid = () => ({
  schemaVersion: 1,
  kind: 'RegionGrid',
  records: [{ ...REGION_GRID, regions: [...REGIONS], runs: Array.from({ length: 360 }, () => [7, 360, 0, 360]), sources: ['test:region-grid'] }],
});

function fake(answers: (() => unknown)[]) {
  const calls: string[] = [];
  const fetchJson: FetchJson = async (path) => {
    calls.push(path);
    const answer = answers.shift();
    if (!answer) throw new Error(`${path}: no answer left`);
    return answer();
  };
  return { fetchJson, calls };
}

describe('the region grid loader', () => {
  it('fetches regions.json once and keeps the decoded grid', async () => {
    const { fetchJson, calls } = fake([grid]);
    const load = createRegionGridLoader(fetchJson);
    const [a, b] = await Promise.all([load(), load()]);
    expect(a).toBe(b);
    expect(await load()).toBe(a);
    expect(calls).toEqual(['regions.json']);
    expect(regionAt(a, -40, 30)).toBe('northern-america');
    expect(regionAt(a, 9.19, 45.464)).toBe('europe');
  });

  it('drops a failed fetch, so a Retry fetches again', async () => {
    const { fetchJson, calls } = fake([() => { throw new Error('HTTP 404'); }, grid]);
    const load = createRegionGridLoader(fetchJson);
    await expect(load()).rejects.toThrow('HTTP 404');
    expect(regionAt(await load(), 0, 0)).toBe('europe');
    expect(calls).toEqual(['regions.json', 'regions.json']);
  });

  it('drops a grid it cannot decode, so a Retry fetches again', async () => {
    const { fetchJson, calls } = fake([() => ({ ...grid(), kind: 'Redirect' }), grid]);
    const load = createRegionGridLoader(fetchJson);
    await expect(load()).rejects.toThrow(RegionGridFormatError);
    await expect(load()).resolves.toBeDefined();
    expect(calls).toHaveLength(2);
  });
});
