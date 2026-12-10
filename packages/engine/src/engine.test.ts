import { describe, expect, it } from 'vitest';
import type { HistoricalEvent } from '@diorama/schema';
import { validateDocument } from '@diorama/schema/validate';
import { SpatiotemporalEngine, MIN_MARKERS, byRank, dedupe, focusWindow, type Cap, type ViewQuery } from './engine';
import { BENCH_QUERY, point, seeded, seededEvents } from './fixtures';
import { cellOf, cellsAcross, mercatorY, splitBbox, type Bbox } from './view';

const WORLD: Bbox = [-180, -85, 180, 85];
const ITALY: Bbox = [6, 36, 19, 47.5];
const MILAN = { lon: 9.19, lat: 45.46 };

const ids = (r: { markers: readonly { event: HistoricalEvent }[] }) => r.markers.map((m) => m.event.id);

describe('fixtures', () => {
  it('are valid HistoricalEvent records', () => {
    const records = [point({ id: 'a', ...MILAN, start: 1500 }), point({ id: 'b', ...MILAN, start: 1500, end: null }), ...seededEvents(200)];
    expect(validateDocument({ schemaVersion: 1, kind: 'HistoricalEvent', records })).toEqual([]);
  });

  it('are the same for the same seed', () => {
    expect(seededEvents(50)).toEqual(seededEvents(50));
  });
});

describe('time filter', () => {
  it('returns an event spanning 1494 to 1559 at needle 1550 with a 20-year window (AC-23)', () => {
    const engine = new SpatiotemporalEngine([point({ id: 'span', ...MILAN, start: 1494, end: 1559 })]);
    expect(ids(engine.query({ t: 1550, span: 20, bbox: ITALY, zoom: 6 }))).toEqual(['test:span']);
  });

  it('makes the focus window 1/20 of the window, centred on the needle', () => {
    expect(focusWindow(1500, 400)).toEqual({ start: 1490, end: 1510 });
    expect(focusWindow(-500, 200)).toEqual({ start: -505, end: -495 });
  });

  it('uses half-open intervals on both sides', () => {
    const engine = new SpatiotemporalEngine([
      point({ id: 'ends-at-focus-start', ...MILAN, start: 1499, end: 1500 }),
      point({ id: 'starts-at-focus-end', ...MILAN, start: 1501, end: 1502 }),
      point({ id: 'inside', ...MILAN, start: 1500, end: 1501 }),
    ]);
    // Focus window [1500, 1501).
    expect(ids(engine.query({ t: 1500.5, span: 20, bbox: ITALY, zoom: 6 }))).toEqual(['test:inside']);
  });

  it('treats a missing end as ongoing', () => {
    const engine = new SpatiotemporalEngine([point({ id: 'ongoing', ...MILAN, start: 1800, end: null })]);
    expect(ids(engine.query({ t: 1990, span: 20, bbox: ITALY, zoom: 6 }))).toEqual(['test:ongoing']);
    expect(ids(engine.query({ t: 1700, span: 20, bbox: ITALY, zoom: 6 }))).toEqual([]);
  });

  it('shows an event only when its precision is at most half the window (PRD-EVT-03)', () => {
    const engine = new SpatiotemporalEngine([point({ id: 'century', ...MILAN, start: 1401, end: 1501, precisionYears: 100 })]);
    expect(ids(engine.query({ t: 1450, span: 200, bbox: ITALY, zoom: 6 }))).toEqual(['test:century']);
    expect(ids(engine.query({ t: 1450, span: 199.99, bbox: ITALY, zoom: 6 }))).toEqual([]);
    expect(ids(engine.query({ t: 1450, span: 10, bbox: ITALY, zoom: 6 }))).toEqual([]);
  });

  it('handles BCE years on the astronomical axis (44 BCE is -43)', () => {
    const engine = new SpatiotemporalEngine([point({ id: 'caesar', lon: 12.48, lat: 41.89, start: -43, end: -42 })]);
    expect(ids(engine.query({ t: -42.5, span: 10, bbox: ITALY, zoom: 6 }))).toEqual(['test:caesar']);
    expect(ids(engine.query({ t: -41.5, span: 10, bbox: ITALY, zoom: 6 }))).toEqual([]);
    expect(ids(engine.query({ t: -43.5, span: 10, bbox: ITALY, zoom: 6 }))).toEqual([]);
  });

  it('has no gap or overlap at the year-0 boundary (2 BCE, 1 BCE, 1 CE)', () => {
    const engine = new SpatiotemporalEngine([
      point({ id: 'bce-2', lon: 12.4, lat: 41.9, start: -1, end: 0 }),
      point({ id: 'bce-1', lon: 13.4, lat: 41.9, start: 0, end: 1 }),
      point({ id: 'ce-1', lon: 14.4, lat: 41.9, start: 1, end: 2 }),
    ]);
    const at = (t: number) => ids(engine.query({ t, span: 20, bbox: ITALY, zoom: 6 })).sort();
    expect(at(0)).toEqual(['test:bce-1', 'test:bce-2']); // focus [-0.5, 0.5)
    expect(at(0.5)).toEqual(['test:bce-1']); // focus [0, 1): 2 BCE ends at its start, 1 CE starts at its end
    expect(at(1)).toEqual(['test:bce-1', 'test:ce-1']); // focus [0.5, 1.5)
    expect(at(1.5)).toEqual(['test:ce-1']); // focus [1, 2): 1 BCE ends exactly at its start
  });
});

describe('view', () => {
  it('splits a bbox at the antimeridian', () => {
    expect(splitBbox([170, -10, -170, 10])).toEqual([
      [170, -10, 180, 10],
      [-180, -10, -170, 10],
    ]);
    // MapLibre reports wrapped world copies with longitudes beyond ±180.
    expect(splitBbox([160, -10, 200, 10])).toEqual([
      [160, -10, 180, 10],
      [-180, -10, -160, 10],
    ]);
    expect(splitBbox([-200, 0, -160, 10])).toEqual([
      [160, 0, 180, 10],
      [-180, 0, -160, 10],
    ]);
    expect(splitBbox([-200, 0, 200, 10])).toEqual([[-180, 0, 180, 10]]);
    expect(splitBbox([0, 0, 180, 10])).toEqual([[0, 0, 180, 10]]);
  });

  it('finds events on both sides of the antimeridian and nothing between', () => {
    const engine = new SpatiotemporalEngine([
      point({ id: 'fiji', lon: 178.44, lat: -18.14, start: 1500 }),
      point({ id: 'samoa', lon: -171.76, lat: -13.83, start: 1500 }),
      point({ id: 'greenwich', lon: 0, lat: -15, start: 1500 }),
    ]);
    const r = engine.query({ t: 1500.5, span: 20, bbox: [170, -25, -165, -5], zoom: 4 });
    expect(r.view).toHaveLength(2);
    expect(ids(r).sort()).toEqual(['test:fiji', 'test:samoa']);
  });

  it('returns no markers for an empty view, an empty time or an empty engine', () => {
    const engine = new SpatiotemporalEngine([point({ id: 'milan', ...MILAN, start: 1500 })]);
    expect(engine.query({ t: 1500.5, span: 20, bbox: [100, -10, 110, 0], zoom: 6 }).markers).toEqual([]);
    expect(engine.query({ t: 1700, span: 20, bbox: ITALY, zoom: 6 }).markers).toEqual([]);
    const empty = new SpatiotemporalEngine([]);
    expect(empty.size).toBe(0);
    expect(empty.query({ t: 1500, span: 20, bbox: WORLD, zoom: 2 }).markers).toEqual([]);
  });

  it('does not place events whose geometry is an area reference', () => {
    const area: HistoricalEvent = { ...point({ id: 'area', ...MILAN, start: 1500 }), geometry: { type: 'Area', ref: 'test:place-a' } };
    const engine = new SpatiotemporalEngine([area, point({ id: 'pt', ...MILAN, start: 1500 })]);
    expect(engine.size).toBe(1);
    expect(ids(engine.query({ t: 1500.5, span: 20, bbox: WORLD, zoom: 2 }))).toEqual(['test:pt']);
  });
});

/** Real places far enough apart to sit in different 128 px cells at zoom 2. */
const WORLD_PLACES: [string, number, number][] = [
  ['tenochtitlan', -99.13, 19.43],
  ['cusco', -71.97, -13.53],
  ['lisbon', -9.14, 38.72],
  ['timbuktu', -3.0, 16.77],
  ['milan', 9.19, 45.46],
  ['great-zimbabwe', 30.93, -20.27],
  ['cairo', 31.24, 30.04],
  ['moscow', 37.62, 55.75],
  ['samarkand', 66.96, 39.65],
  ['delhi', 77.21, 28.61],
  ['malacca', 102.25, 2.19],
  ['beijing', 116.4, 39.9],
  ['kyoto', 135.77, 35.01],
  ['sydney', 151.21, -33.87],
];

describe('progressive disclosure (AC-5)', () => {
  // World-level events everywhere, region-level events on a 0.2° by 0.15° grid around Milan (one per cell
  // at zoom 10), and city-level items on a 0.025° grid in Milan (one per cell at zoom 12).
  const world = WORLD_PLACES.map(([id, lon, lat], i) => point({ id, lon, lat, start: 1500, score: 0.9 - i * 0.01, minZoom: 0 }));
  const region = Array.from({ length: 15 }, (_, i) =>
    point({ id: `lombardy-${i}`, lon: 8.8 + (i % 5) * 0.2, lat: 45.25 + Math.floor(i / 5) * 0.15, start: 1500, score: 0.3, minZoom: 8 }),
  );
  const city = Array.from({ length: 20 }, (_, i) =>
    point({ id: `milan-site-${i}`, lon: 9.1 + (i % 5) * 0.025, lat: 45.44 + Math.floor(i / 5) * 0.025, start: 1500, score: 0.1, minZoom: 11 }),
  );
  const engine = new SpatiotemporalEngine([...world, ...region, ...city]);
  const at = (bbox: Bbox, zoom: number) => engine.query({ t: 1500.5, span: 100, bbox, zoom });

  it('shows only world-level events at world zoom', () => {
    const r = at(WORLD, 2);
    expect(ids(r).sort()).toEqual(world.map((e) => e.id).sort());
    expect(r.markers.every((m) => m.event.minZoom <= 2)).toBe(true);
  });

  it('shows city-level items only at city zoom, and more markers there than at world zoom', () => {
    // About one 1280 by 800 px screen at each zoom.
    const lombardy = at([8.75, 45.2, 9.63, 45.72], 10);
    const street = at([9.05, 45.4, 9.25, 45.56], 12);
    // Enough region-level events are disclosed, so no city-level item is needed to fill.
    expect(lombardy.markers.length).toBeGreaterThanOrEqual(MIN_MARKERS);
    expect(ids(lombardy).filter((id) => id.includes('milan-site'))).toHaveLength(0);
    expect(ids(street).filter((id) => id.includes('milan-site'))).toHaveLength(20);
    expect(street.markers.length).toBeGreaterThan(at(WORLD, 2).markers.length);
  });

  it('never decreases the marker count while zooming in on the same area', () => {
    const counts = [0, 3, 6, 9, 11, 12, 14].map((z) => at(WORLD, z).markers.length);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
  });

  it('fills up to 12 markers with the best-ranked held events when too few are disclosed', () => {
    const held = WORLD_PLACES.map(([id, lon, lat], i) => point({ id, lon, lat, start: 1500, score: 0.5 - i * 0.01, minZoom: 9 }));
    const disclosed = point({ id: 'rome', lon: 12.48, lat: 41.89 - 40, start: 1500, score: 0.2, minZoom: 0 });
    const r = new SpatiotemporalEngine([...held, disclosed]).query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 2 });
    expect(r.markers).toHaveLength(MIN_MARKERS);
    // The 11 best held events fill, and the result stays in rank order with the disclosed event last.
    expect(ids(r)).toEqual([...held.slice(0, 11).map((e) => e.id), 'test:rome']);
  });

  it('shows every event of a sparse view, whatever its minZoom', () => {
    const engine = new SpatiotemporalEngine([
      point({ id: 'lo1', lon: 10, lat: 45, start: 1500, score: 0.2, minZoom: 9 }),
      point({ id: 'lo2', lon: 100, lat: 20, start: 1500, score: 0.1, minZoom: 10 }),
    ]);
    expect(ids(engine.query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 1 }))).toEqual(['test:lo1', 'test:lo2']);
  });

  it('does not fill when 12 or more events are disclosed', () => {
    const extra = point({ id: 'held', lon: -150, lat: 60, start: 1500, score: 0.99, minZoom: 5 });
    const r = new SpatiotemporalEngine([...world, extra]).query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 2 });
    expect(ids(r)).not.toContain('test:held');
  });

  it('fills only free cells and does not count held events as hidden', () => {
    const top = point({ id: 'top', lon: 10, lat: 45, start: 1500, score: 0.3, minZoom: 0 });
    const sameCell = point({ id: 'same-cell', lon: 10.1, lat: 45.1, start: 1500, score: 0.9, minZoom: 9 });
    const r = new SpatiotemporalEngine([top, sameCell]).query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 2 });
    expect(r.markers).toEqual([expect.objectContaining({ event: top, hidden: 0 })]);
  });
});

describe('density limit (PRD-EVT-04)', () => {
  it('keeps the best-ranked event per 128 px cell and counts the ones it hides', () => {
    const events = [0.9, 0.8, 0.7].map((score, i) => point({ id: `x${i}`, lon: 10 + i * 0.01, lat: 45, start: 1500, score }));
    const r = new SpatiotemporalEngine(events).query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 2 });
    expect(r.markers).toEqual([expect.objectContaining({ event: events[0], hidden: 2, lon: 10, lat: 45 })]);
  });

  it('sizes a cell at 128 px of a 512 px tile', () => {
    expect(cellsAcross(0)).toBe(4);
    expect(cellsAcross(3)).toBe(32);
    // At zoom 3 a cell is 11.25° wide: 0° and 11.2° share a column, 11.3° does not.
    const across = cellsAcross(3);
    expect(cellOf(0, 0, across)).toBe(cellOf(11.2, 0, across));
    expect(cellOf(0, 0, across)).not.toBe(cellOf(11.3, 0, across));
  });

  it.each([0, 2, 2.37, 5.404, 5.5, 13.91, 24])('puts -180° and 180° in the same column at zoom %s', (zoom) => {
    const across = cellsAcross(zoom);
    const y = mercatorY(10);
    expect(cellOf(-180, y, across)).toBe(cellOf(180, y, across));
    // Every column index stays inside the grid, so no cell spills into the next row.
    // 5.404 (169 columns) and the largest double below 180 failed on the unclamped formula.
    expect(cellOf(179.99999999999997, y, across) % across).toBe(across - 1);
    expect(Math.floor(cellOf(180, y, across) / across)).toBe(Math.floor(cellOf(0, y, across) / across));
  });

  it('never draws more markers than there are cells', () => {
    const r = new SpatiotemporalEngine(seededEvents(5000)).query({ ...BENCH_QUERY, zoom: 0 });
    expect(r.markers.length).toBeLessThanOrEqual(16);
    const shown = r.markers.reduce((n, m) => n + 1 + m.hidden, 0);
    expect(shown).toBeGreaterThan(r.markers.length);
  });

  it('accounts for every disclosed event exactly once', () => {
    const events = seededEvents(3000);
    const r = new SpatiotemporalEngine(events).query({ ...BENCH_QUERY, zoom: 6 });
    const disclosed = events.filter((e) => e.minZoom <= 6).length;
    expect(r.markers.length).toBeGreaterThanOrEqual(MIN_MARKERS);
    expect(r.markers.reduce((n, m) => n + 1 + m.hidden, 0)).toBe(disclosed);
  });
});

describe('ranking ties', () => {
  it('breaks equal relevance by finer precision, then by ID', () => {
    const a = point({ id: 'b-year', ...MILAN, start: 1500, score: 0.5, precisionYears: 1 });
    const b = point({ id: 'a-decade', ...MILAN, start: 1500, score: 0.5, precisionYears: 10 });
    const c = point({ id: 'a-year', ...MILAN, start: 1500, score: 0.5, precisionYears: 1 });
    expect([a, b, c].sort(byRank).map((e) => e.id)).toEqual(['test:a-year', 'test:b-year', 'test:a-decade']);
  });

  it('gives a contested cell to the same event whatever the input order', () => {
    const tied = ['c', 'a', 'b'].map((id) => point({ id, ...MILAN, start: 1500, score: 0.5 }));
    const rand = seeded(7);
    for (let k = 0; k < 6; k++) {
      const shuffled = [...tied].sort(() => rand() - 0.5);
      const r = new SpatiotemporalEngine(shuffled).query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 2 });
      expect(r.markers).toEqual([expect.objectContaining({ hidden: 2 })]);
      expect(ids(r)).toEqual(['test:a']);
    }
  });
});

describe('dedupe', () => {
  it('keeps one copy per ID, the better-ranked one', () => {
    const coarse = point({ id: 'same', ...MILAN, start: 1500, end: 1510, precisionYears: 10 });
    const fine = point({ id: 'same', ...MILAN, start: 1500, precisionYears: 1 });
    expect(dedupe([coarse, fine])).toEqual([fine]);
    expect(new SpatiotemporalEngine([coarse, fine, coarse]).size).toBe(1);
  });
});

describe('double semantic zoom independence (INV-1)', () => {
  const engine = new SpatiotemporalEngine(seededEvents(2000));
  const rand = seeded(1);
  const randomQuery = (): ViewQuery => {
    const w = rand() * 360 - 180;
    const s = rand() * 120 - 60;
    return { t: 1400 + rand() * 200, span: 1 + rand() * 1000, bbox: [w, s, w + rand() * 200, s + rand() * 25], zoom: rand() * 14 };
  };

  it('map inputs never change time outputs', () => {
    for (let k = 0; k < 50; k++) {
      const a = randomQuery();
      const b = { ...randomQuery(), t: a.t, span: a.span };
      expect(engine.query(b).focus).toEqual(engine.query(a).focus);
    }
  });

  it('time inputs never change map outputs', () => {
    for (let k = 0; k < 50; k++) {
      const a = randomQuery();
      const b = { ...randomQuery(), bbox: a.bbox, zoom: a.zoom };
      const ra = engine.query(a);
      const rb = engine.query(b);
      expect(rb.view).toEqual(ra.view);
      const inView = (m: { lon: number; lat: number }) =>
        ra.view.some(([w, s, e, n]) => m.lon >= w && m.lon <= e && m.lat >= s && m.lat <= n);
      expect([...ra.markers, ...rb.markers].every(inView)).toBe(true);
    }
  });
});

describe('memoized query', () => {
  const engine = new SpatiotemporalEngine([point({ id: 'milan', ...MILAN, start: 1500 })]);
  const q: ViewQuery = { t: 1500.5, span: 100, bbox: WORLD, zoom: 2 };

  it('returns the identical frozen result for an identical query', () => {
    const r = engine.query(q);
    expect(engine.query({ ...q, bbox: [...WORLD] })).toBe(r);
    expect(Object.isFrozen(r)).toBe(true);
    expect(Object.isFrozen(r.markers)).toBe(true);
  });

  it('cannot be changed by a caller, so the next caller gets the same answer', () => {
    const r = engine.query({ ...q, bbox: [170, -10, -170, 10] });
    const again = engine.query({ ...q, bbox: [170, -10, -170, 10] });
    expect(again).toBe(r);
    const marker = engine.query(q).markers[0] as { hidden: number; lon: number };
    expect(() => {
      marker.hidden = 99;
    }).toThrow(TypeError);
    expect(() => {
      marker.lon = 0;
    }).toThrow(TypeError);
    expect(() => {
      (r.view[0] as unknown as number[])[0] = 0;
    }).toThrow(TypeError);
    expect(() => {
      (r.focus as { start: number }).start = 0;
    }).toThrow(TypeError);
    expect(engine.query(q).markers[0]).toEqual(expect.objectContaining({ hidden: 0, lon: MILAN.lon }));
    expect(engine.query({ ...q, bbox: [170, -10, -170, 10] }).view[0]).toEqual([170, -10, 180, 10]);
  });

  it('computes again when any input changes', () => {
    const r = engine.query(q);
    expect(engine.query({ ...q, zoom: 2.0001 })).not.toBe(r);
    expect(engine.query({ ...q, t: 1500.5001 })).not.toBe(r);
  });
});

describe('invalid queries', () => {
  const engine = new SpatiotemporalEngine([]);
  const q: ViewQuery = { t: 1500, span: 100, bbox: WORLD, zoom: 2 };

  it.each([
    ['a non-finite needle', { ...q, t: Number.NaN }],
    ['a zero window', { ...q, span: 0 }],
    ['an infinite window', { ...q, span: Infinity }],
    ['a negative zoom', { ...q, zoom: -1 }],
    ['south above north', { ...q, bbox: [0, 10, 10, 0] as Bbox }],
    ['a NaN in the bbox', { ...q, bbox: [0, 0, Number.NaN, 10] as Bbox }],
  ])('rejects %s', (_, bad) => {
    expect(() => engine.query(bad)).toThrow(RangeError);
  });
});

describe('globe horizon cap (#56)', () => {
  /** The whole sphere, poles included: only the cap decides. */
  const GLOBE: Bbox = [-180, -90, 180, 90];
  const at = (engine: SpatiotemporalEngine, cap: Cap | undefined, zoom = 2) =>
    engine.query({ t: 1500.5, span: 100, bbox: GLOBE, zoom, cap });
  const hemisphere = (lon: number, lat: number): Cap => ({ lon, lat, radius: 90 });

  it('keeps a point exactly on the horizon, and drops one just beyond it', () => {
    const engine = new SpatiotemporalEngine([
      point({ id: 'east-limb', lon: 90, lat: 0, start: 1500 }),
      point({ id: 'west-limb', lon: -90, lat: 0, start: 1500 }),
      point({ id: 'just-inside', lon: 89.999, lat: 10, start: 1500 }),
      point({ id: 'just-outside', lon: 90.001, lat: -10, start: 1500 }),
    ]);
    expect(ids(at(engine, hemisphere(0, 0))).sort()).toEqual(['test:east-limb', 'test:just-inside', 'test:west-limb']);
  });

  it('drops the antipode, and keeps it only when the cap is the whole sphere', () => {
    const engine = new SpatiotemporalEngine([
      point({ id: 'centre', lon: 10, lat: 20, start: 1500 }),
      point({ id: 'antipode', lon: -170, lat: -20, start: 1500 }),
    ]);
    expect(ids(at(engine, hemisphere(10, 20)))).toEqual(['test:centre']);
    expect(ids(at(engine, { lon: 10, lat: 20, radius: 179.9 }))).toEqual(['test:centre']);
    expect(ids(at(engine, { lon: 10, lat: 20, radius: 180 })).sort()).toEqual(['test:antipode', 'test:centre']);
    // Facing the antipode, only the antipode is in view.
    expect(ids(at(engine, hemisphere(-170, -20)))).toEqual(['test:antipode']);
  });

  it('handles a cap near the pole, including points above the Mercator limit of 85.05°', () => {
    const engine = new SpatiotemporalEngine([
      point({ id: 'north-pole', lon: 0, lat: 90, start: 1500 }),
      point({ id: 'svalbard', lon: 15.6, lat: 78.2, start: 1500 }),
      point({ id: 'over-the-pole', lon: 180, lat: 87, start: 1500 }),
      point({ id: 'equator-limb', lon: 90, lat: 0, start: 1500 }),
      point({ id: 'behind-limb', lon: 180, lat: -0.5, start: 1500 }),
      point({ id: 'south-pole', lon: 0, lat: -90, start: 1500 }),
    ]);
    // Centred at 89°N on the prime meridian: (90°E, 0°) is exactly 90° away; (180°, 0.5°S) is 90.5° away.
    expect(ids(at(engine, hemisphere(0, 89), 6)).sort()).toEqual([
      'test:equator-limb', 'test:north-pole', 'test:over-the-pole', 'test:svalbard',
    ]);
    // A cap on the pole itself: every longitude at 87°N is 3° away.
    expect(ids(at(engine, { lon: 123, lat: 90, radius: 5 }, 6)).sort()).toEqual(['test:north-pole', 'test:over-the-pole']);
  });

  it('works across the antimeridian', () => {
    const engine = new SpatiotemporalEngine([
      point({ id: 'fiji', lon: 178.44, lat: -18.14, start: 1500 }),
      point({ id: 'samoa', lon: -171.76, lat: -13.83, start: 1500 }),
      point({ id: 'greenwich', lon: 0, lat: -15, start: 1500 }),
    ]);
    // Centre on the antimeridian, written as 180 and as -180, and a cap on one side reaching over it.
    for (const cap of [hemisphere(180, 0), hemisphere(-180, 0), { lon: 175, lat: -15, radius: 20 }]) {
      expect(ids(at(engine, cap)).sort()).toEqual(['test:fiji', 'test:samoa']);
    }
    // With a bbox split at the antimeridian, the cap applies to both halves.
    const r = engine.query({ t: 1500.5, span: 20, bbox: [170, -25, -165, -5], zoom: 4, cap: { lon: -172, lat: -14, radius: 3 } });
    expect(r.view).toHaveLength(2);
    expect(ids(r)).toEqual(['test:samoa']);
  });

  it('drops hidden events before the density grid, so they take no cell and add no hidden count', () => {
    // Same 128 px cell at zoom 0 (cells are 90° wide); the better-ranked one is 31° from the centre.
    const far = point({ id: 'far', lon: 50, lat: 40, start: 1500, score: 0.9 });
    const near = point({ id: 'near', lon: 11, lat: 44, start: 1500, score: 0.1 });
    const engine = new SpatiotemporalEngine([far, near]);
    expect(at(engine, undefined, 0).markers).toEqual([expect.objectContaining({ event: far, hidden: 1 })]);
    expect(at(engine, { lon: 10, lat: 45, radius: 20 }, 0).markers).toEqual([expect.objectContaining({ event: near, hidden: 0 })]);
  });

  it('drops hidden events before the fill to 12, so only visible events fill', () => {
    // Facing (0°, 0°): 14 far-side events, each in its own cell, outrank every near-side one.
    const farLons = [100, 125, 150, 175, -100, -125, -150];
    const farSide = Array.from({ length: 14 }, (_, i) =>
      point({ id: `far-${i}`, lon: farLons[i % 7], lat: i < 7 ? -30 : 30, start: 1500, score: 0.9 - i * 0.01, minZoom: 9 }),
    );
    const nearSide = Array.from({ length: 5 }, (_, i) =>
      point({ id: `near-${i}`, lon: -60 + i * 30, lat: 10 * i - 20, start: 1500, score: 0.5 - i * 0.01, minZoom: 9 }),
    );
    const disclosed = point({ id: 'disclosed', lon: 12.48, lat: 41.89, start: 1500, score: 0.2, minZoom: 0 });
    const engine = new SpatiotemporalEngine([...farSide, ...nearSide, disclosed]);
    // Without the cap the far side fills the map.
    expect(ids(at(engine, undefined)).filter((id) => id.startsWith('test:far'))).toHaveLength(11);
    // With it, every visible event shows and no far-side event takes a filler slot.
    const r = at(engine, hemisphere(0, 0));
    expect(ids(r)).toEqual([...nearSide.map((e) => e.id), 'test:disclosed']);
    expect(r.markers.every((m) => m.hidden === 0)).toBe(true);
  });

  it('gives the bbox-only result when there is no cap (recorded on main at 2b65865)', () => {
    const engine = new SpatiotemporalEngine(seededEvents(2000));
    const rand = seeded(56);
    const queries: ViewQuery[] = Array.from({ length: 60 }, () => {
      const w = rand() * 400 - 200;
      const s = rand() * 140 - 70;
      return { t: 1400 + rand() * 200, span: 1 + rand() * 2000, bbox: [w, s, w + rand() * 360, Math.min(85, s + rand() * 60)], zoom: rand() * 12 };
    });
    const fingerprint = (cap: (q: ViewQuery) => Cap | undefined) => {
      const text = queries
        .map((q) => engine.query({ ...q, cap: cap(q) }).markers.map((m) => `${m.event.id}:${m.hidden}`).join(','))
        .join('|');
      let h = 0x811c9dc5; // FNV-1a, 32 bits
      for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
      return { hash: h.toString(16), length: text.length };
    };
    // The same 60 queries over the seeded fixture gave this on main, before the cap existed.
    const before = { hash: '439c30c2', length: 30834 };
    expect(fingerprint(() => undefined)).toEqual(before);
    // A cap over the whole sphere runs the filter and changes nothing either.
    expect(fingerprint((q) => ({ lon: q.bbox[0], lat: 0, radius: 180 }))).toEqual(before);
  });

  it('memoizes per cap', () => {
    const engine = new SpatiotemporalEngine([point({ id: 'milan', ...MILAN, start: 1500 })]);
    const flat = at(engine, undefined);
    const front = at(engine, hemisphere(0, 30));
    const back = at(engine, hemisphere(180, -30));
    expect(at(engine, hemisphere(0, 30))).toBe(front);
    expect(ids(flat)).toEqual(['test:milan']);
    expect(ids(front)).toEqual(['test:milan']);
    expect(ids(back)).toEqual([]);
    expect(at(engine, undefined)).toBe(flat);
  });

  it.each([
    ['a NaN centre longitude', { lon: Number.NaN, lat: 0, radius: 90 }],
    ['an infinite centre longitude', { lon: Infinity, lat: 0, radius: 90 }],
    ['a latitude above 90', { lon: 0, lat: 90.5, radius: 90 }],
    ['a NaN latitude', { lon: 0, lat: Number.NaN, radius: 90 }],
    ['a negative radius', { lon: 0, lat: 0, radius: -1 }],
    ['a radius above 180', { lon: 0, lat: 0, radius: 180.5 }],
    ['a NaN radius', { lon: 0, lat: 0, radius: Number.NaN }],
  ])('rejects a cap with %s', (_, cap) => {
    expect(() => new SpatiotemporalEngine([]).query({ t: 1500, span: 100, bbox: GLOBE, zoom: 2, cap })).toThrow(RangeError);
  });
});
