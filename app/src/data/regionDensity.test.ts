import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadRegionDensity, parseRegionDensity } from './regionDensity';

const REGIONS = ['europe', 'east-asia'];
const doc = (records: unknown[], extra: object = {}) => ({ schemaVersion: 1, kind: 'RegionDensity', records, ...extra });
const GOOD = [
  { region: 'europe', buckets: [[1500, 5, 2, 1], [1505, 5, 0, 3]] },
  { region: 'east-asia', buckets: [] },
];
const answer = (body: string, status = 200): typeof fetch => vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch;

afterEach(() => vi.restoreAllMocks());

describe('density-regions.json shape (#272)', () => {
  it('reads one record per region, in order, empty regions included', () => {
    const got = parseRegionDensity(doc(GOOD), REGIONS);
    expect([...(got?.keys() ?? [])]).toEqual(REGIONS);
    expect(got?.get('europe')).toEqual([
      { start: 1500, years: 5, certain: 2, estimate: 1 },
      { start: 1505, years: 5, certain: 0, estimate: 3 },
    ]);
    expect(got?.get('east-asia')).toEqual([]);
  });

  it.each([
    ['not an object', null],
    ['another kind', doc(GOOD, { kind: 'DensityHistogram' })],
    ['another version', doc(GOOD, { schemaVersion: 2 })],
    ['a record missing', doc(GOOD.slice(0, 1))],
    ['regions out of order', doc([GOOD[1], GOOD[0]])],
    ['a short cell', doc([{ region: 'europe', buckets: [[1500, 5, 2]] }, GOOD[1]])],
    ['a fractional count', doc([{ region: 'europe', buckets: [[1500, 5, 2.5, 1]] }, GOOD[1]])],
    ['a negative count', doc([{ region: 'europe', buckets: [[1500, 5, -1, 1]] }, GOOD[1]])],
    ['a cell of no years', doc([{ region: 'europe', buckets: [[1500, 0, 1, 1]] }, GOOD[1]])],
    ['cells that overlap', doc([{ region: 'europe', buckets: [[1500, 10, 1, 1], [1505, 5, 1, 1]] }, GOOD[1]])],
  ])('rejects %s', (_why, data) => {
    expect(parseRegionDensity(data, REGIONS)).toBeNull();
  });
});

describe('loadRegionDensity', () => {
  it('returns the cells of a good file', async () => {
    const got = await loadRegionDensity(REGIONS, '/x', answer(JSON.stringify(doc(GOOD))));
    expect(got.get('europe')).toHaveLength(2);
  });

  it.each([
    ['an HTTP error', answer('nope', 404)],
    ['invalid JSON', answer('{')],
    ['a file of the wrong shape', answer('{"schemaVersion":1,"kind":"RegionDensity","records":[]}')],
    ['a network error', vi.fn(async () => Promise.reject(new Error('offline'))) as unknown as typeof fetch],
  ])('gives no cells and one console warning on %s, and never rejects', async (_why, fetchFn) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const got = await loadRegionDensity(REGIONS, '/x', fetchFn);
    expect(got.size).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
