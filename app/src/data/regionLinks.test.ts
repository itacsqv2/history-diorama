import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadRegionLinks, NO_LINKS, parseRegionLinks } from './regionLinks';

const REGIONS = ['europe', 'east-asia', 'oceania'];
const PIN = { id: 'wd:Q1', t: 1500, lon: 1, lat: 2, title: { en: 'One' } };
const doc = (records: unknown[], extra: object = {}) => ({ schemaVersion: 1, kind: 'RegionLinks', records, ...extra });
const GOOD = [
  { region: 'europe', pins: [PIN], links: [[2, 1917.5, 0], [1, 1916, 1]] },
  { region: 'east-asia', pins: [], links: [[2, 1900, 1]] },
  { region: 'oceania', pins: [], links: [] },
];
const answer = (body: string, status = 200): typeof fetch => vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch;

afterEach(() => vi.restoreAllMocks());

describe('region-links.json shape (#272)', () => {
  it('reads the pins of each region and every link, by date, as region positions', () => {
    const got = parseRegionLinks(doc(GOOD), REGIONS)!;
    expect(got.pins.get('europe')).toEqual([PIN]);
    expect(got.pins.get('oceania')).toEqual([]);
    expect(got.links).toEqual([
      { a: 1, b: 2, t: 1900, certain: true },
      { a: 0, b: 1, t: 1916, certain: true },
      { a: 0, b: 2, t: 1917.5, certain: false },
    ]);
  });

  it.each([
    ['not an object', null],
    ['another kind', doc(GOOD, { kind: 'RegionDensity' })],
    ['a record missing', doc(GOOD.slice(0, 2))],
    ['regions out of order', doc([GOOD[1], GOOD[0], GOOD[2]])],
    ['a pin without a title', doc([{ region: 'europe', pins: [{ ...PIN, title: {} }], links: [] }, GOOD[1], GOOD[2]])],
    ['a pin with a text title', doc([{ region: 'europe', pins: [{ ...PIN, title: 'One' }], links: [] }, GOOD[1], GOOD[2]])],
    ['a pin with a missing point', doc([{ region: 'europe', pins: [{ id: 'wd:Q1', t: 1, title: { en: 'x' } }], links: [] }, GOOD[1], GOOD[2]])],
    ['a link back to its own region', doc([{ region: 'europe', pins: [], links: [[0, 1900, 0]] }, GOOD[1], GOOD[2]])],
    ['a link past the last region', doc([{ region: 'europe', pins: [], links: [[3, 1900, 0]] }, GOOD[1], GOOD[2]])],
    ['a link flag of 2', doc([{ region: 'europe', pins: [], links: [[1, 1900, 2]] }, GOOD[1], GOOD[2]])],
    ['a link with a short row', doc([{ region: 'europe', pins: [], links: [[1, 1900]] }, GOOD[1], GOOD[2]])],
  ])('rejects %s', (_why, data) => {
    expect(parseRegionLinks(data, REGIONS)).toBeNull();
  });
});

describe('loadRegionLinks', () => {
  it('returns the data of a good file', async () => {
    expect((await loadRegionLinks(REGIONS, '/x', answer(JSON.stringify(doc(GOOD))))).links).toHaveLength(3);
  });

  it.each([
    ['an HTTP error', answer('nope', 500)],
    ['invalid JSON', answer('{')],
    ['a wrong shape', answer('{"schemaVersion":1,"kind":"RegionLinks","records":[]}')],
    ['a network error', vi.fn(async () => Promise.reject(new Error('offline'))) as unknown as typeof fetch],
  ])('gives no pins and no links and one console warning on %s, and never rejects', async (_why, fetchFn) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await loadRegionLinks(REGIONS, '/x', fetchFn)).toBe(NO_LINKS);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
