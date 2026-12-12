import { afterEach, describe, expect, it, vi } from 'vitest';
import { DENSITY_URL, densityBars, densityPaths, loadDensity, parseDensity, type Bucket } from './density';

const envelope = (records: unknown[]) => ({ schemaVersion: 1, kind: 'DensityHistogram', records });
const bucket = (start: number, years: number, counts: [number, number, number]): Bucket => ({ start, years, counts });
const total = (b: { heights: readonly number[] }) => b.heights.reduce((a, h) => a + h, 0);

function answer(body: string, status = 200): typeof fetch {
  return vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch;
}

afterEach(() => vi.restoreAllMocks());

describe('density.json shape (design 3.7)', () => {
  it('accepts a DensityHistogram envelope of ascending buckets, gaps allowed', () => {
    const doc = envelope([
      { start: 1500, years: 5, counts: [1, 2, 3] },
      { start: 1505, years: 5, counts: [0, 0, 0] },
      { start: 1520, years: 1, counts: [4, 0, 1] },
    ]);
    expect(parseDensity(doc)).toEqual([bucket(1500, 5, [1, 2, 3]), bucket(1505, 5, [0, 0, 0]), bucket(1520, 1, [4, 0, 1])]);
    expect(parseDensity(envelope([]))).toEqual([]);
  });

  it('rejects anything else', () => {
    const ok = { start: 1500, years: 5, counts: [1, 2, 3] };
    expect(parseDensity(null)).toBeNull();
    expect(parseDensity([ok])).toBeNull();
    expect(parseDensity({ ...envelope([ok]), schemaVersion: 2 })).toBeNull();
    expect(parseDensity({ ...envelope([ok]), kind: 'EventChunkIndex' })).toBeNull();
    expect(parseDensity({ schemaVersion: 1, kind: 'DensityHistogram' })).toBeNull();
    expect(parseDensity(envelope([{ ...ok, start: 1500.5 }]))).toBeNull();
    expect(parseDensity(envelope([{ ...ok, years: 0 }]))).toBeNull();
    expect(parseDensity(envelope([{ ...ok, counts: [1, 2] }]))).toBeNull();
    expect(parseDensity(envelope([{ ...ok, counts: [1, 2, -1] }]))).toBeNull();
    expect(parseDensity(envelope([{ ...ok, counts: [1, 2, '3'] }]))).toBeNull();
    expect(parseDensity(envelope([null]))).toBeNull();
    // Integers past 2^53 are not exact in JSON numbers.
    expect(parseDensity(envelope([{ ...ok, start: 2 ** 53 }]))).toBeNull();
    expect(parseDensity(envelope([{ ...ok, years: 2 ** 53 }]))).toBeNull();
    expect(parseDensity(envelope([{ ...ok, counts: [1, 2, 2 ** 53] }]))).toBeNull();
    // Out of order, or overlapping.
    expect(parseDensity(envelope([{ ...ok, start: 1505 }, ok]))).toBeNull();
    expect(parseDensity(envelope([ok, { ...ok, start: 1504 }]))).toBeNull();
  });
});

describe('loading density.json', () => {
  it('reads the documented URL', async () => {
    const fetchFn = answer(JSON.stringify(envelope([{ start: 1500, years: 5, counts: [1, 2, 3] }])));
    expect(await loadDensity(undefined, fetchFn)).toEqual([bucket(1500, 5, [1, 2, 3])]);
    expect(fetchFn).toHaveBeenCalledWith(DENSITY_URL);
    expect(DENSITY_URL).toBe('/data/events/density.json');
  });

  it('gives no buckets and a warning, never an error, when the file is missing, broken or the wrong shape', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failing = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    await expect(loadDensity(DENSITY_URL, failing)).resolves.toEqual([]);
    await expect(loadDensity(DENSITY_URL, answer('not found', 404))).resolves.toEqual([]);
    await expect(loadDensity(DENSITY_URL, answer('<!doctype html><html></html>'))).resolves.toEqual([]);
    await expect(loadDensity(DENSITY_URL, answer('{"records":[]}'))).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledTimes(4);
    for (const [message] of warn.mock.calls) expect(message).toContain('event density histogram unavailable');
  });
});

describe('bucket to pixel', () => {
  it('places each bucket linearly in the window and clips it to the edges', () => {
    // 1400-1600 over 200 px: 1 px a year.
    const bars = densityBars([bucket(1390, 25, [1, 0, 0]), bucket(1500, 5, [1, 0, 0]), bucket(1595, 25, [1, 0, 0])], 1400, 1600, 200, 20);
    expect(bars.map(({ x, w }) => [x, w])).toEqual([
      [0, 15],
      [100, 5],
      [195, 5],
    ]);
  });

  it('drops buckets outside the window and empty buckets', () => {
    const buckets = [bucket(1000, 25, [9, 9, 9]), bucket(1500, 5, [0, 0, 0]), bucket(1505, 5, [1, 0, 0]), bucket(1700, 5, [9, 9, 9])];
    expect(densityBars(buckets, 1400, 1600, 200, 20).map((b) => b.x)).toEqual([105]);
  });

  it('uses a square-root height scale', () => {
    // Twenty buckets, so the 95th percentile (nearest rank) is the 19th smallest: 16 here.
    const counts = [1, 4, ...Array<number>(18).fill(16)];
    const buckets = counts.map((n, i) => bucket(1500 + i, 1, [n, 0, 0]));
    const bars = densityBars(buckets, 1500, 1520, 200, 20);
    expect(total(bars[0])).toBeCloseTo(20 * Math.sqrt(1 / 16));
    expect(total(bars[1])).toBeCloseTo(20 * Math.sqrt(4 / 16));
    expect(total(bars[2])).toBeCloseTo(20);
    // Four times the events, twice the height.
    expect(total(bars[1]) / total(bars[0])).toBeCloseTo(2);
  });

  it("clamps at the window's 95th-percentile bar, so one dense bucket does not flatten the rest", () => {
    const counts = [...Array<number>(19).fill(9), 10_000];
    const buckets = counts.map((n, i) => bucket(1500 + i, 1, [0, 0, n]));
    const bars = densityBars(buckets, 1500, 1520, 200, 20);
    // The outlier is drawn at full height, not 33 times it; the rest are full height too.
    for (const b of bars) expect(total(b)).toBeCloseTo(20);
    // The percentile is of the window: a window without the outlier scales to its own bars.
    const quiet = densityBars([bucket(1500, 1, [1, 0, 0]), bucket(1501, 1, [4, 0, 0]), bucket(1600, 1, [10_000, 0, 0])], 1500, 1510, 100, 20);
    expect(quiet.map(total)).toEqual([10, 20]);
  });

  it('draws events per year: a 5-year cell beside 1-year cells at the same rate is as tall (the 1800 step)', () => {
    // 1795-1800 is one 5-year cell with 10 events; from 1800 the cells are 1 year with 2 events each.
    const buckets = [bucket(1795, 5, [10, 0, 0]), ...Array.from({ length: 5 }, (_, i) => bucket(1800 + i, 1, [2, 0, 0]))];
    const bars = densityBars(buckets, 1795, 1805, 100, 20);
    expect(bars).toHaveLength(6);
    for (const b of bars) expect(total(b)).toBeCloseTo(20);
    // The same holds at 1000, where 25-year cells meet 5-year ones.
    const at1000 = densityBars([bucket(975, 25, [50, 0, 0]), bucket(1000, 5, [10, 0, 0])], 975, 1005, 300, 20);
    expect(at1000.map(total)).toEqual([20, 20]);
  });

  it('gives a cell the window cuts its own rate, not its whole count', () => {
    // The window starts 20 years into a 25-year cell of 50 events: 2 a year, as in the 5-year cells of
    // 10 events after it. By raw count the cut cell would tower over them.
    const fives = Array.from({ length: 5 }, (_, i) => bucket(1400 + 5 * i, 5, [10, 0, 0]));
    const bars = densityBars([bucket(1375, 25, [50, 0, 0]), ...fives], 1395, 1425, 300, 20);
    expect(bars.map(({ x, w }) => [x, w])).toEqual([
      [0, 50],
      [50, 50],
      [100, 50],
      [150, 50],
      [200, 50],
      [250, 50],
    ]);
    expect(bars.map(total)).toEqual([20, 20, 20, 20, 20, 20]);
  });

  it('weights a cut cell by its share when it merges into a pixel with other cells', () => {
    // 10 years a pixel. The first pixel holds the last 3 years of a 25-year cell (6 of its 50 events)
    // and two 5-year cells of 10: 26 events in 13 years, 2 a year like every other pixel.
    const fives = Array.from({ length: 20 }, (_, i) => bucket(1400 + 5 * i, 5, [10, 0, 0]));
    const bars = densityBars([bucket(1375, 25, [50, 0, 0]), ...fives], 1397, 1497, 10, 20);
    expect(bars).toHaveLength(10);
    for (const b of bars) expect(total(b)).toBeCloseTo(20);
  });

  it('gives a cell an era boundary cuts short its rate over its own years', () => {
    // An era boundary at 1453 cuts the 25-year cell 1450-1475 into 1450-1453 (3 years) and 1453-1475.
    const buckets = [bucket(1425, 25, [25, 0, 0]), bucket(1450, 3, [3, 0, 0]), bucket(1453, 22, [22, 0, 0])];
    const bars = densityBars(buckets, 1425, 1475, 500, 20);
    expect(bars.map(total)).toEqual([20, 20, 20]);
    // Twice the rate in the short cell: the tallest bar, and the others at sqrt(1/2) of it.
    const busy = densityBars([buckets[0], bucket(1450, 3, [6, 0, 0]), buckets[2]], 1425, 1475, 500, 20);
    expect(busy.map(total)).toEqual([expect.closeTo(20 * Math.SQRT1_2), 20, expect.closeTo(20 * Math.SQRT1_2)]);
  });

  it('splits a bar between relevance bands in proportion to their counts', () => {
    const [bar] = densityBars([bucket(1500, 5, [1, 1, 2])], 1400, 1600, 200, 20);
    expect(bar.heights).toEqual([5, 5, 10]);
  });

  it('merges buckets that start in the same pixel, so a wide window draws at most one bar per pixel', () => {
    // 1-year buckets over 1,000 years in 100 px: ten buckets per pixel.
    const buckets = Array.from({ length: 1000 }, (_, i) => bucket(1000 + i, 1, [1, 0, 1]));
    const bars = densityBars(buckets, 1000, 2000, 100, 20);
    expect(bars).toHaveLength(100);
    expect(bars[0].x).toBe(0);
    expect(bars[0].w).toBeCloseTo(1);
    expect(bars[0].heights).toEqual([10, 0, 10]);
  });

  it('zooming rescales the same buckets', () => {
    const buckets = [bucket(1495, 5, [2, 0, 0]), bucket(1500, 5, [8, 0, 0])];
    const wide = densityBars(buckets, 1400, 1600, 200, 20);
    const narrow = densityBars(buckets, 1490, 1510, 200, 20);
    expect(wide.map(({ x, w }) => [x, w])).toEqual([
      [95, 5],
      [100, 5],
    ]);
    expect(narrow.map(({ x, w }) => [x, w])).toEqual([
      [50, 50],
      [100, 50],
    ]);
  });

  it('gives no bars for empty input, an empty window or no room', () => {
    expect(densityBars([], 1400, 1600, 200, 20)).toEqual([]);
    expect(densityBars([bucket(1500, 5, [0, 0, 0])], 1400, 1600, 200, 20)).toEqual([]);
    expect(densityBars([bucket(1500, 5, [1, 0, 0])], -66e6, -65e6, 200, 20)).toEqual([]);
    expect(densityBars([bucket(1500, 5, [1, 0, 0])], 1400, 1600, 0, 20)).toEqual([]);
    expect(densityBars([bucket(1500, 5, [1, 0, 0])], 1600, 1400, 200, 20)).toEqual([]);
  });
});

describe('strip paths', () => {
  it('stacks the most relevant band on the baseline, with a 1 px gap after bars wider than 3 px', () => {
    const [low, mid, high] = densityPaths([{ x: 10, w: 5, heights: [2, 0, 4] }, { x: 15, w: 1, heights: [0, 3, 0] }], 34);
    expect(high).toBe('M10 30h4v4h-4z');
    expect(low).toBe('M10 28h4v2h-4z');
    expect(mid).toBe('M15 31h1v3h-1z');
    expect(densityPaths([], 34)).toEqual(['', '', '']);
  });
});
