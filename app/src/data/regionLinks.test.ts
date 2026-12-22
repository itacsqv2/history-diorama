import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadRegionLinks, parseRegionLinks, regionLinksOnce } from './regionLinks';

const REGIONS = ['europe', 'east-asia', 'oceania'];
const PIN = { id: 'wd:Q1', t: 1500, lon: 1, lat: 2, title: { en: 'One' }, precisionYears: 100, verified: 1, certain: 0 };
const doc = (records: unknown[], extra: object = {}) => ({ schemaVersion: 1, kind: 'RegionLinks', records, ...extra });
const GOOD = [
  { region: 'europe', pins: [PIN], links: [[2, 1917.5, 0, 1], [1, 1916, 1, 2]] },
  { region: 'east-asia', pins: [], links: [[2, 1900, 1, 1]] },
  { region: 'oceania', pins: [], links: [] },
];
const answer = (body: string, status = 200): typeof fetch => vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch;

afterEach(() => vi.restoreAllMocks());

describe('region-links.json shape (#272)', () => {
  it('reads the pins of each region and every link, by date, as region positions', () => {
    const got = parseRegionLinks(doc(GOOD), REGIONS)!;
    expect(got.pins.get('europe')).toEqual([{ ...PIN, verified: true, certain: false }]);
    expect(got.pins.get('oceania')).toEqual([]);
    expect(got.links).toEqual([
      { a: 1, b: 2, t: 1900, certain: true, n: 1 },
      { a: 0, b: 1, t: 1916, certain: true, n: 2 },
      { a: 0, b: 2, t: 1917.5, certain: false, n: 1 },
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
    ['a link back to its own region', doc([{ region: 'europe', pins: [], links: [[0, 1900, 0, 1]] }, GOOD[1], GOOD[2]])],
    ['a link past the last region', doc([{ region: 'europe', pins: [], links: [[3, 1900, 0, 1]] }, GOOD[1], GOOD[2]])],
    ['a link flag of 2', doc([{ region: 'europe', pins: [], links: [[1, 1900, 2, 1]] }, GOOD[1], GOOD[2]])],
    ['a link with a count of 0', doc([{ region: 'europe', pins: [], links: [[1, 1900, 0, 0]] }, GOOD[1], GOOD[2]])],
    ['a pin without a precision', doc([{ region: 'europe', pins: [{ ...PIN, precisionYears: undefined }], links: [] }, GOOD[1], GOOD[2]])],
    ['a pin with a verified flag of 2', doc([{ region: 'europe', pins: [{ ...PIN, verified: 2 }], links: [] }, GOOD[1], GOOD[2]])],
    ['a link with a short row', doc([{ region: 'europe', pins: [], links: [[1, 1900]] }, GOOD[1], GOOD[2]])],
  ])('rejects %s', (_why, data) => {
    expect(parseRegionLinks(data, REGIONS)).toBeNull();
  });
});

describe('loadRegionLinks', () => {
  it('returns the data of a good file', async () => {
    expect((await loadRegionLinks(REGIONS, '/x', answer(JSON.stringify(doc(GOOD))))).links).toHaveLength(3);
  });

  it('reads a 404 as no pins and no links, without a warning and without a failure to retry', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const got = await loadRegionLinks(REGIONS, '/x', answer('not found', 404));
    expect(got.failed).toBeUndefined();
    expect(got.links).toEqual([]);
    expect(got.pins.size).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['an HTTP error', answer('nope', 500)],
    ['invalid JSON', answer('{')],
    ['a wrong shape', answer('{"schemaVersion":1,"kind":"RegionLinks","records":[]}')],
    ['a network error', vi.fn(async () => Promise.reject(new Error('offline'))) as unknown as typeof fetch],
  ])('gives no pins and no links and one console warning on %s, and never rejects', async (_why, fetchFn) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const got = await loadRegionLinks(REGIONS, '/x', fetchFn);
    expect(got.failed).toBe(true);
    expect(got.links).toEqual([]);
    expect(got.pins.size).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('regionLinksOnce', () => {
  it('loads once while it works, and tries again after a failure', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('nope', { status: 500 }))
      .mockResolvedValue(new Response(JSON.stringify(doc(GOOD)), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    expect((await regionLinksOnce(REGIONS)).failed).toBe(true);
    const good = await regionLinksOnce(REGIONS);
    expect(good.failed).toBeUndefined();
    expect(good.links).toHaveLength(3);
    await regionLinksOnce(REGIONS);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });
});
