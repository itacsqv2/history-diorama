import { describe, expect, it } from 'vitest';
import { DOMAINS, REGIONS, type HistoricalEvent } from '@diorama/schema';
import { validateDocument } from '@diorama/schema/validate';
import {
  SpatiotemporalEngine, BALANCE_BELOW_ZOOM, DOMAIN_SHARE_PERCENT, MAX_MARKERS, MIN_MARKERS, REGION_SHARE_PERCENT, byRank, dedupe, focusWindow, placeSubject,
  type Cap, type QueryResult, type ViewQuery,
} from './engine';
import { BENCH_QUERY, mixedEvents, point, seeded, seededEvents } from './fixtures';
import { cellOf, cellsAcross, mercatorY, splitBbox, type Bbox } from './view';

const WORLD: Bbox = [-180, -85, 180, 85];
const ITALY: Bbox = [6, 36, 19, 47.5];
const MILAN = { lon: 9.19, lat: 45.46 };

const ids = (r: { markers: readonly { event: HistoricalEvent }[] }) => r.markers.map((m) => m.event.id);

/** The longitude and latitude of a fixture event, which always has a point geometry. */
const coords = (e: HistoricalEvent) => (e.geometry.type === 'Point' ? (e.geometry.coordinates as [number, number]) : [NaN, NaN]);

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

  it('shows city-level items only at city zoom, and more markers in Milan there than at world zoom', () => {
    // About one 1280 by 800 px screen at each zoom.
    const lombardy = at([8.75, 45.2, 9.63, 45.72], 10);
    const streetBox: Bbox = [9.05, 45.4, 9.25, 45.56];
    const street = at(streetBox, 12);
    // Enough region-level events are disclosed, so no city-level item is needed to fill.
    expect(lombardy.markers.length).toBeGreaterThanOrEqual(MIN_MARKERS);
    expect(ids(lombardy).filter((id) => id.includes('milan-site'))).toHaveLength(0);
    // The street view holds 23 events in 23 cells: the limit keeps 14 markers, city items among them,
    // and the other 9 events fold into their halos (#115).
    const inStreet = [...world, ...region, ...city].filter((e) => {
      const [lon, lat] = coords(e);
      return lon >= streetBox[0] && lon <= streetBox[2] && lat >= streetBox[1] && lat <= streetBox[3];
    });
    expect(inStreet).toHaveLength(23);
    expect(street.markers).toHaveLength(MAX_MARKERS);
    expect(street.markers.reduce((n, m) => n + 1 + m.hidden, 0)).toBe(inStreet.length);
    expect(ids(street).filter((id) => id.includes('milan-site')).length).toBeGreaterThan(0);
    // Compared inside the Milan box, as the e2e test does: the world view holds one marker there.
    const inMilan = (r: { markers: readonly { lon: number; lat: number }[] }) =>
      r.markers.filter((m) => m.lon >= 9.05 && m.lon <= 9.25 && m.lat >= 45.4 && m.lat <= 45.56).length;
    expect(inMilan(street)).toBeGreaterThan(inMilan(at(WORLD, 2)));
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

describe('upper limit of 14 markers (AC-5, #115)', () => {
  const total = (r: { markers: readonly { hidden: number }[] }) => r.markers.reduce((n, m) => n + 1 + m.hidden, 0);
  /** 20 places in 20 different cells at zoom 4: the 14 world places and 6 more. */
  const PLACES: [number, number][] = [
    ...WORLD_PLACES.map(([, lon, lat]): [number, number] => [lon, lat]),
    [-58.38, -34.6], [-43.2, -22.9], [18.42, -33.92], [-122.42, 37.77], [100.5, 13.75], [174.78, -41.29],
  ];

  it('never sets the limit below the fill, so the fill to 12 cannot exceed it', () => {
    expect(MAX_MARKERS).toBe(14);
    expect(MAX_MARKERS).toBeGreaterThanOrEqual(MIN_MARKERS);
  });

  it('keeps the 14 best-ranked of 20 events in 20 cells, and the other 6 fold into halos', () => {
    const events = PLACES.map(([lon, lat], i) => point({ id: `p${i}`, lon, lat, start: 1500, score: ((i * 7) % 20) / 20 + 0.01 }));
    const engine = new SpatiotemporalEngine([...events].reverse());
    // Without the limit every event has its own cell.
    const cells = new Set(events.map((e) => {
      const [lon, lat] = coords(e);
      return cellOf(lon, mercatorY(lat), cellsAcross(4));
    }));
    expect(cells.size).toBe(20);
    const r = engine.query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 4 });
    expect(ids(r)).toEqual([...events].sort(byRank).slice(0, MAX_MARKERS).map((e) => e.id));
    expect(total(r)).toBe(20);
  });

  it('breaks equal scores by finer precision, then by ID, whatever the input order', () => {
    const events = PLACES.map(([lon, lat], i) =>
      point({ id: `t${String.fromCharCode(116 - i)}`, lon, lat, start: 1500, end: 1501, score: 0.5, precisionYears: i % 3 === 0 ? 10 : 1 }),
    );
    const expected = [...events].sort(byRank).slice(0, MAX_MARKERS).map((e) => e.id);
    // The 7 decade-precision events lose to the 13 year-precision ones; the last place goes by ID.
    expect(expected.slice(0, 13).every((id) => events.find((e) => e.id === id)!.precisionYears === 1)).toBe(true);
    const rand = seeded(115);
    let first: string | null = null;
    for (let k = 0; k < 6; k++) {
      const r = new SpatiotemporalEngine([...events].sort(() => rand() - 0.5)).query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 4 });
      expect(ids(r)).toEqual(expected);
      const text = JSON.stringify(r.markers.map((m) => [m.event.id, m.hidden]));
      first ??= text;
      expect(text).toBe(first);
    }
  });

  it('folds a dropped event into the nearest kept marker; at equal distance, into the better-ranked one', () => {
    // 12 far-away kept markers, then A and B 10° either side of (0°, 0°), in their own cells at zoom 4.
    const far = WORLD_PLACES.slice(0, 12).map(([id, lon, lat], i) => point({ id, lon, lat, start: 1500, score: 0.9 - i * 0.01 }));
    const run = (scoreA: number, scoreB: number) => {
      const a = point({ id: 'a', lon: -10, lat: 0, start: 1500, score: scoreA });
      const b = point({ id: 'b', lon: 10, lat: 0, start: 1500, score: scoreB });
      const middle = point({ id: 'middle', lon: 0, lat: 0, start: 1500, score: 0.1 });
      // In B's column, a row above it: its own cell, nearer B than A.
      const nearB = point({ id: 'near-b', lon: 6, lat: 10, start: 1500, score: 0.05 });
      const r = new SpatiotemporalEngine([...far, a, b, middle, nearB]).query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 4 });
      expect(r.markers).toHaveLength(MAX_MARKERS);
      const hidden = (id: string) => r.markers.find((m) => m.event.id === `test:${id}`)!.hidden;
      return { a: hidden('a'), b: hidden('b') };
    };
    // A ranks above B: the middle event goes to A, the one nearer B goes to B.
    expect(run(0.3, 0.2)).toEqual({ a: 1, b: 1 });
    // B ranks above A: the middle event goes to B, and so does the one nearer B.
    expect(run(0.2, 0.3)).toEqual({ a: 0, b: 2 });
  });

  it('later events of a folded cell follow its first event into the same halo, even when nearer another kept marker', () => {
    // 12 far-away kept markers, then `kept` and `other`: 14 markers at zoom 4.
    const far = WORLD_PLACES.slice(0, 12).map(([id, lon, lat], i) => point({ id, lon, lat, start: 1500, score: 0.9 - i * 0.01 }));
    const kept = point({ id: 'kept', lon: -10, lat: 0, start: 1500, score: 0.5 });
    const other = point({ id: 'other', lon: 2, lat: 4, start: 1500, score: 0.45 });
    // Three events in one cell. Its best, cell-0, is nearest `kept`, so the cell folds there. cell-1 alone
    // is nearer `other` (about 2.5° against 9.9°), but it follows the cell, not its own nearest marker.
    const cell = [
      point({ id: 'cell-0', lon: -5, lat: 1, start: 1500, score: 0.4 }),
      point({ id: 'cell-1', lon: -0.5, lat: 4, start: 1500, score: 0.3 }),
      point({ id: 'cell-2', lon: -4, lat: 2, start: 1500, score: 0.2 }),
    ];
    const across = cellsAcross(4);
    const cellIds = new Set([...cell, kept, other].map((e) => {
      const [lon, lat] = coords(e);
      return cellOf(lon, mercatorY(lat), across);
    }));
    expect(cellIds.size).toBe(3);
    const r = new SpatiotemporalEngine([...far, kept, other, ...cell]).query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 4 });
    expect(r.markers).toHaveLength(MAX_MARKERS);
    const hidden = (id: string) => r.markers.find((m) => m.event.id === `test:${id}`)!.hidden;
    expect({ kept: hidden('kept'), other: hidden('other') }).toEqual({ kept: 3, other: 0 });
  });

  it.each([2, 6, 12])('accounts for every disclosed event exactly once at zoom %s, flat and on the globe', (zoom) => {
    const events = seededEvents(3000);
    const engine = new SpatiotemporalEngine(events);
    const flat = engine.query({ ...BENCH_QUERY, zoom });
    const disclosed = events.filter((e) => e.minZoom <= zoom);
    expect(flat.markers).toHaveLength(MAX_MARKERS);
    expect(total(flat)).toBe(disclosed.length);

    const cap: Cap = { lon: 20, lat: 30, radius: 90 };
    const globe = engine.query({ ...BENCH_QUERY, bbox: [-180, -90, 180, 90], zoom, cap });
    const r = Math.PI / 180;
    const facing = disclosed.filter((e) => {
      const [lon, lat] = coords(e);
      return Math.sin(cap.lat * r) * Math.sin(lat * r) + Math.cos(cap.lat * r) * Math.cos(lat * r) * Math.cos((lon - cap.lon) * r) >= 0;
    });
    expect(globe.markers).toHaveLength(MAX_MARKERS);
    expect(total(globe)).toBe(facing.length);
  });
});

describe('world view balance below zoom 3 (AC-27, #126)', () => {
  const total = (r: { markers: readonly { hidden: number }[] }) => r.markers.reduce((n, m) => n + 1 + m.hidden, 0);
  /** 20 points in 20 different cells at zoom 2 and above: 10 columns, 2 rows. */
  const GRID: [number, number][] = Array.from({ length: 20 }, (_, i) => [-168.75 + 22.5 * (i % 10), i < 10 ? 5 : -35]);
  /** 20 events in rank order, one per GRID cell. */
  const grid = (spec: (i: number) => { domain: HistoricalEvent['domain']; region: HistoricalEvent['region'] }, minZoom = 0) =>
    GRID.map(([lon, lat], i) => point({ id: `g${String(i).padStart(2, '0')}`, lon, lat, start: 1500, score: 0.9 - i * 0.01, minZoom, ...spec(i) }));
  const query = (zoom: number): ViewQuery => ({ t: 1500.5, span: 100, bbox: WORLD, zoom });
  const nth = (...ks: number[]) => ks.map((k) => `test:g${String(k).padStart(2, '0')}`);
  const range = (a: number, b: number) => Array.from({ length: b - a }, (_, k) => a + k);
  const share = (r: QueryResult, key: 'domain' | 'region') => {
    const counts = new Map<string, number>();
    for (const m of r.markers) counts.set(m.event[key], (counts.get(m.event[key]) ?? 0) + 1);
    return Math.max(0, ...counts.values());
  };
  /** 10 politics events first, then one event of each other domain; every region twice. */
  const politicsFirst = () => {
    const others = DOMAINS.filter((d) => d !== 'politics');
    return grid((i) => ({ domain: i < 10 ? 'politics' : others[i - 10], region: REGIONS[i % 10] }));
  };

  it('has 20 grid points in 20 cells at zoom 2 and 3', () => {
    for (const zoom of [2, 3]) {
      expect(new Set(GRID.map(([lon, lat]) => cellOf(lon, mercatorY(lat), cellsAcross(zoom)))).size).toBe(20);
    }
    expect(BALANCE_BELOW_ZOOM).toBe(3);
    expect([REGION_SHARE_PERCENT, DOMAIN_SHARE_PERCENT]).toEqual([40, 30]);
  });

  it('keeps at most 4 politics markers of 14 when 10 of 20 events are politics, and folds the rest (fails before #126)', () => {
    const events = politicsFirst();
    const r = new SpatiotemporalEngine(events).query(query(2));
    expect(r.markers).toHaveLength(MAX_MARKERS);
    // The 4 best politics events, then the next-ranked events of the other 10 domains.
    expect(ids(r)).toEqual(nth(0, 1, 2, 3, ...range(10, 20)));
    expect(r.markers.filter((m) => m.event.domain === 'politics')).toHaveLength(4);
    expect(total(r)).toBe(20);
  });

  it('caps a region at 5 of 14 when the domains are spread', () => {
    // Events 0 to 7 are in Europe; domains cycle, so no domain reaches 4 among the kept.
    const events = grid((i) => ({ domain: DOMAINS[i % DOMAINS.length], region: i < 8 ? 'europe' : REGIONS[1 + (i % 9)] }));
    const r = new SpatiotemporalEngine(events).query(query(2));
    expect(ids(r)).toEqual(nth(...range(0, 5), ...range(8, 17)));
    expect(share(r, 'region')).toBe(5);
    expect(total(r)).toBe(20);
  });

  it('applies both caps together', () => {
    // 0 to 5: Europe, six different domains. 6 to 11: politics outside Europe. 12 to 19: other domains and regions.
    const rest = DOMAINS.filter((d) => d !== 'politics');
    const events = grid((i) => ({
      domain: i < 6 ? rest[i] : i < 12 ? 'politics' : rest[(i - 12 + 6) % rest.length],
      region: i < 6 ? 'europe' : REGIONS[1 + (i % 9)],
    }));
    const r = new SpatiotemporalEngine(events).query(query(2));
    // Europe stops at 5 (event 5 skipped) and politics at 4 (events 10 and 11 skipped).
    expect(ids(r)).toEqual(nth(...range(0, 5), ...range(6, 10), ...range(12, 17)));
    expect(share(r, 'region')).toBeLessThanOrEqual(5);
    expect(share(r, 'domain')).toBeLessThanOrEqual(4);
  });

  it('fills the slots the caps cannot fill with the skipped candidates in rank order', () => {
    // 16 politics events and 4 others: pass 1 keeps 4 politics and the 4 others, pass 2 adds politics 4 to 9.
    const rest = DOMAINS.filter((d) => d !== 'politics');
    const events = grid((i) => ({ domain: i < 16 ? 'politics' : rest[i - 16], region: REGIONS[i % 10] }));
    const r = new SpatiotemporalEngine(events).query(query(2));
    expect(r.markers).toHaveLength(MAX_MARKERS);
    expect(ids(r)).toEqual(nth(...range(0, 10), ...range(16, 20)));
    expect(total(r)).toBe(20);
  });

  it('gives the rank-only result with one region and one domain', () => {
    const events = grid(() => ({ domain: 'war', region: 'east-asia' }));
    expect(ids(new SpatiotemporalEngine(events).query(query(2)))).toEqual(nth(...range(0, 14)));
  });

  it.each([3, 4, 12])('does not balance at zoom %s', (zoom) => {
    const r = new SpatiotemporalEngine(politicsFirst()).query(query(zoom));
    expect(ids(r)).toEqual(nth(...range(0, 14)));
    expect(total(r)).toBe(20);
  });

  it('balances just below zoom 3', () => {
    expect(ids(new SpatiotemporalEngine(politicsFirst()).query(query(2.999)))).toEqual(nth(0, 1, 2, 3, ...range(10, 20)));
  });

  it('never shows an event above its minZoom when 12 or more cells are disclosed', () => {
    // Held events of other domains in free cells could meet the caps, but with 13 disclosed cells they are no candidates.
    const held = (['science', 'art', 'economy', 'religion'] as const).map((domain, k) =>
      point({ id: `held-${domain}`, lon: 100 + k * 25, lat: 60, start: 1500, score: 0.99 - k * 0.01, minZoom: 9, domain, region: 'east-asia' }),
    );
    const politics = grid((i) => ({ domain: 'politics', region: REGIONS[i % 10] })).slice(0, 13);
    const r = new SpatiotemporalEngine([...politics, ...held]).query(query(2));
    expect(r.markers.every((m) => m.event.minZoom <= 2)).toBe(true);
    // Pass 1 stops at 3 politics of 13; pass 2 restores the rank-only set.
    expect(ids(r)).toEqual(nth(...range(0, 13)));
    expect(total(r)).toBe(13);
    // With 14 spread disclosed events pass 1 fills every slot, and the held events stay out as well.
    const spread = grid((i) => ({ domain: DOMAINS[i % DOMAINS.length], region: REGIONS[i % 10] })).slice(0, 14);
    expect(ids(new SpatiotemporalEngine([...spread, ...held]).query(query(2)))).toEqual(nth(...range(0, 14)));
  });

  it('below 12 disclosed cells, lets a held event in a free cell take a slot that pass 1 needs', () => {
    const held = (['science', 'art'] as const).map((domain, k) =>
      point({ id: `held-${domain}`, lon: 100 + k * 25, lat: 60, start: 1500, score: 0.99 - k * 0.01, minZoom: 9, domain, region: 'east-asia' }),
    );
    // 11 disclosed politics events and 2 held ones: 12 markers, as the fill gives. Pass 1 keeps 3 politics
    // and both held events; pass 2 adds politics 3 to 9; politics 10 folds into a kept marker.
    const politics = grid((i) => ({ domain: 'politics', region: REGIONS[i % 10] })).slice(0, 11);
    const r = new SpatiotemporalEngine([...politics, ...held]).query(query(2));
    expect(ids(r)).toEqual(['test:held-science', 'test:held-art', ...nth(...range(0, 10))]);
    // The held markers hide nothing: their cells hold no disclosed event.
    expect(r.markers.slice(0, 2).map((m) => m.hidden)).toEqual([0, 0]);
    expect(total(r)).toBe(13);
  });

  it('fills to 12 from held events in free cells, balanced', () => {
    // One disclosed event and 19 held ones: 12 markers, as before #126, with at most 3 of one domain.
    const events = grid((i) => ({ domain: i < 10 ? 'politics' : DOMAINS[i - 9], region: REGIONS[i % 10] }), 9);
    events[19] = { ...events[19], minZoom: 0 };
    const r = new SpatiotemporalEngine(events).query(query(2));
    expect(r.markers).toHaveLength(MIN_MARKERS);
    expect(share(r, 'domain')).toBe(3);
    // The disclosed event comes first in the pool, then the held ones: 3 politics and 8 others.
    expect(ids(r)).toEqual(nth(0, 1, 2, ...range(10, 18), 19));
    expect(total(r)).toBe(12);
  });

  /** `grid` with a title for each event; every domain and region in turn. */
  const titled = (titles: (i: number) => string, minZoom = 0) =>
    grid((i) => ({ domain: DOMAINS[i % DOMAINS.length], region: REGIONS[i % REGIONS.length] }), minZoom)
      .map((e, i) => ({ ...e, title: { en: titles(i) } }));

  it('gives one marker to a subject told country by country, and counts the rest as hidden (#347)', () => {
    const covid = ['COVID-19 pandemic in Europe', '2020 COVID-19 pandemic in Serbia', 'COVID-19 pandemic', 'COVID-19 pandemic in the United States'];
    const r = new SpatiotemporalEngine(titled((i) => covid[i] ?? `Event ${i}`)).query(query(2));
    expect(ids(r)).toEqual(nth(0, ...range(4, 17)));
    expect(total(r)).toBe(20);
  });

  it('shows fewer than 12 markers instead of a repeated subject, also among held events', () => {
    for (const minZoom of [0, 9]) {
      const r = new SpatiotemporalEngine(titled((i) => (i < 15 ? `COVID-19 pandemic in Place${i}` : `Event ${i}`), minZoom)).query(query(2));
      expect(ids(r)).toEqual(nth(0, ...range(15, 20)));
      expect(total(r)).toBe(minZoom === 0 ? 20 : 6);
    }
  });

  it('fills the places of disclosed repeats with held events, up to 12', () => {
    // 14 disclosed cells tell one subject; 6 held events are in other cells and one is in the cell of a repeat.
    const events = titled((i) => (i < 14 ? `COVID-19 pandemic in Place${i}` : `Event ${i}`))
      .map((e, i) => (i < 14 ? e : { ...e, minZoom: 9 }));
    events.push({ ...events[19], id: 'test:g20', geometry: events[1].geometry });
    const r = new SpatiotemporalEngine(events).query(query(2));
    expect(ids(r).sort()).toEqual(nth(0, ...range(14, 21)));
    expect(total(r)).toBe(14 + 7);
  });

  it('gives the cell of a repeated subject to the next event there', () => {
    const events = titled((i) => (i < 2 ? `COVID-19 pandemic in Place${i}` : `Event ${i}`));
    events[19] = { ...events[19], geometry: events[1].geometry };
    const r = new SpatiotemporalEngine(events.filter((_, i) => i < 5 || i === 19)).query(query(2));
    expect(ids(r)).toEqual(nth(0, 2, 3, 4, 19));
    expect(total(r)).toBe(6);
  });

  it('keeps every country of a subject from zoom 3', () => {
    const r = new SpatiotemporalEngine(titled((i) => `COVID-19 pandemic in Place${i}`)).query(query(3));
    expect(r.markers).toHaveLength(MAX_MARKERS);
  });

  it.each([
    ['COVID-19 pandemic in Italy', 'covid-19 pandemic'],
    ['2020 COVID-19 pandemic in the Czech Republic', 'covid-19 pandemic'],
    ['War in Darfur', null],
    ['COVID-19 pandemic', null],
    ['Protests in late 2019', null],
    [undefined, null],
  ])('reads the subject of %s as %s', (title, subject) => {
    expect(placeSubject(title)).toBe(subject);
  });

  it('returns no markers for an empty view', () => {
    const r = new SpatiotemporalEngine(politicsFirst()).query({ ...query(2), t: 900 });
    expect(r.markers).toEqual([]);
  });

  it.each([undefined, { lon: 20, lat: 30, radius: 90 }])('accounts for every disclosed event exactly once on mixed events at zoom 2 (cap %o)', (cap) => {
    const events = mixedEvents(3000);
    const r = new SpatiotemporalEngine(events).query({ ...BENCH_QUERY, bbox: cap ? [-180, -90, 180, 90] : BENCH_QUERY.bbox, cap });
    const rad = Math.PI / 180;
    const inView = events.filter((e) => {
      if (!cap) return true;
      const [lon, lat] = coords(e);
      return Math.sin(cap.lat * rad) * Math.sin(lat * rad) + Math.cos(cap.lat * rad) * Math.cos(lat * rad) * Math.cos((lon - cap.lon) * rad) >= 0;
    });
    const disclosed = inView.filter((e) => e.minZoom <= 2).length;
    // A held event kept to meet a cap is a marker of its own and hides nothing.
    const heldKept = r.markers.filter((m) => m.event.minZoom > 2).length;
    expect(r.markers).toHaveLength(MAX_MARKERS);
    expect(total(r)).toBe(disclosed + heldKept);
    expect(share(r, 'region')).toBeLessThanOrEqual(5);
    expect(share(r, 'domain')).toBeLessThanOrEqual(4);
  });

  it('returns the same markers whatever the input order', () => {
    const events = mixedEvents(3000);
    const rand = seeded(126);
    const text = (r: QueryResult) => JSON.stringify(r.markers.map((m) => [m.event.id, m.hidden]));
    const first = text(new SpatiotemporalEngine(events).query(BENCH_QUERY));
    for (let k = 0; k < 4; k++) {
      expect(text(new SpatiotemporalEngine([...events].sort(() => rand() - 0.5)).query(BENCH_QUERY))).toBe(first);
    }
  });

  it('keeps the marker count of the same events with one region and one domain: the limit of 14 and the fill to 12', () => {
    // With one region and one domain the balance gives the rank-only set; the fingerprint test of the
    // globe cap proves that set equals the path before #126. So the counts here must agree with it.
    const mixed = mixedEvents(2000);
    const uniform = mixed.map((e) => ({ ...e, domain: 'politics' as const, region: 'europe' as const }));
    const a = new SpatiotemporalEngine(mixed);
    const b = new SpatiotemporalEngine(uniform);
    const rand = seeded(1260);
    let filled = 0;
    for (let k = 0; k < 60; k++) {
      const w = rand() * 400 - 200;
      const s = rand() * 140 - 70;
      const q: ViewQuery = { t: 1400 + rand() * 200, span: 1 + rand() * 2000, bbox: [w, s, w + rand() * 360, Math.min(85, s + rand() * 60)], zoom: rand() * 3 };
      const n = b.query(q).markers.length;
      if (n === MIN_MARKERS) filled++;
      expect(a.query(q).markers.length, JSON.stringify(q)).toBe(n);
      expect(n).toBeLessThanOrEqual(MAX_MARKERS);
    }
    expect(filled).toBeGreaterThan(0);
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

  it('gives the bbox-only result when there is no cap (recorded with the 14-marker limit, #115)', () => {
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
    // The same 60 queries over the seeded fixture gave 439c30c2 (length 30834) on main at 2b65865, before
    // the cap existed. The 14-marker limit (#115) changed 28 of them, all with more than 14 markers, to this.
    const before = { hash: '94b47f82', length: 10140 };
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

describe('"verified only" filter (#156, design 3.3, 3.7)', () => {
  const total = (r: { markers: readonly { hidden: number }[] }) => r.markers.reduce((n, m) => n + 1 + m.hidden, 0);
  /** 20 points in 20 different cells from zoom 2: 10 columns, 2 rows. */
  const GRID: [number, number][] = Array.from({ length: 20 }, (_, i) => [-168.75 + 22.5 * (i % 10), i < 10 ? 5 : -35]);
  type Status = HistoricalEvent['verification'];
  /** 20 events in rank order, one per GRID cell; the status of each comes from `status`. */
  const grid = (status: (i: number) => Status, minZoom = 0) =>
    GRID.map(([lon, lat], i) =>
      point({ id: `v${String(i).padStart(2, '0')}`, lon, lat, start: 1500, score: 0.9 - i * 0.01, minZoom, region: REGIONS[i % 10], verification: status(i) }));
  /** The three lowest-ranked of the 20 are verified; one more is disputed. */
  const lastThree = (i: number): Status => (i === 17 ? 'reviewed' : i >= 18 ? 'cross-checked' : i === 5 ? 'disputed' : 'unreviewed');
  const query = (zoom: number, verified?: boolean): ViewQuery => ({ t: 1500.5, span: 100, bbox: WORLD, zoom, verified });

  it.each([4, 2])('applies before the 14-marker limit (zoom %d): the 3 verified events ranked 18th to 20th become the markers', (zoom) => {
    const events = grid(lastThree);
    const engine = new SpatiotemporalEngine(events);
    const off = engine.query(query(zoom));
    expect(off.markers).toHaveLength(MAX_MARKERS);
    expect(total(off)).toBe(20);
    const on = engine.query(query(zoom, true));
    expect(ids(on)).toEqual(['test:v17', 'test:v18', 'test:v19']);
    expect(on.markers.map((m) => m.hidden)).toEqual([0, 0, 0]);
  });

  it('keeps reviewed and cross-checked, never unreviewed or disputed', () => {
    const statuses: Status[] = ['unreviewed', 'cross-checked', 'reviewed', 'disputed'];
    const engine = new SpatiotemporalEngine(grid((i) => statuses[i % 4]));
    const on = engine.query(query(4, true));
    expect(new Set(on.markers.map((m) => m.event.verification))).toEqual(new Set(['cross-checked', 'reviewed']));
    expect(total(on)).toBe(10);
  });

  it('counts in a halo only the events that pass the filter', () => {
    const at = (id: string, score: number, verification: Status) => point({ id, ...MILAN, start: 1500, score, verification });
    const engine = new SpatiotemporalEngine([
      at('a', 0.9, 'unreviewed'), at('b', 0.8, 'reviewed'), at('c', 0.7, 'unreviewed'), at('d', 0.6, 'cross-checked'),
    ]);
    expect(engine.query(query(4)).markers.map((m) => [m.event.id, m.hidden])).toEqual([['test:a', 3]]);
    expect(engine.query(query(4, true)).markers.map((m) => [m.event.id, m.hidden])).toEqual([['test:b', 1]]);
  });

  it('fills to 12 only with verified held events', () => {
    // Every event is held (minZoom 10 at zoom 4), so only the fill to 12 places markers.
    const engine = new SpatiotemporalEngine(grid((i) => (i % 5 === 0 ? 'reviewed' : 'unreviewed'), 10));
    expect(engine.query(query(4)).markers).toHaveLength(MIN_MARKERS);
    expect(ids(engine.query(query(4, true)))).toEqual(['test:v00', 'test:v05', 'test:v10', 'test:v15']);
  });

  it('applies before both lists', () => {
    const engine = new SpatiotemporalEngine(grid(lastThree));
    const off = engine.query({ ...query(2), region: 'europe' });
    expect(off.here.length + off.meanwhile.length).toBeGreaterThan(3);
    const on = engine.query({ ...query(2, true), region: REGIONS[7] });
    expect(on.here.map((r) => r.event.id)).toEqual(['test:v17']);
    expect(on.meanwhile.map((r) => r.event.id)).toEqual(['test:v18', 'test:v19']);
  });

  it('keeps the flag in the memo key; off and absent are the same query', () => {
    const engine = new SpatiotemporalEngine(grid(lastThree));
    const absent = engine.query(query(4));
    expect(engine.query(query(4, false))).toBe(absent);
    const on = engine.query(query(4, true));
    expect(on).not.toBe(absent);
    expect(engine.query(query(4, true))).toBe(on);
    expect(engine.query(query(4))).toBe(absent);
  });

  it('leaves no marker and no row when nothing passes', () => {
    const engine = new SpatiotemporalEngine(grid(() => 'unreviewed'));
    const on = engine.query({ ...query(2, true), region: 'europe' });
    expect(on.markers).toEqual([]);
    expect(on.here).toEqual([]);
    expect(on.meanwhile).toEqual([]);
    expect(on.area).toEqual({ kind: 'region', region: 'europe' });
  });
});
