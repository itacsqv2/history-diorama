import { describe, expect, it } from 'vitest';
import { type HistoricalEvent, SpatiotemporalEngine, balanceByRegion, byRank, densityLimit, focusWindow, minZoomFor, splitBbox } from './engine';
import { BIG_BANG, eraOf, formatYear, fromIsoLike, intersects, intervalOf, resolutionForSpan } from './time';

let n = 0;
function ev(p: Partial<HistoricalEvent> & { lon: number; lat: number; year: number }): HistoricalEvent {
  return {
    id: p.id ?? `t:${n++}`,
    title: p.title ?? 'event',
    interval: p.interval ?? { start: p.year, end: p.year + 1 },
    precision: p.precision ?? 'year',
    lon: p.lon,
    lat: p.lat,
    domain: p.domain ?? 'politics',
    region: p.region ?? 'Europe',
    relevance: p.relevance ?? 0.5,
    sources: [],
  };
}

const WORLD: [number, number, number, number] = [-180, -85, 180, 85];
const ITALY: [number, number, number, number] = [6, 36, 19, 47.5];

describe('time model', () => {
  it('uses astronomical years: 1 BCE is 0 and 100 BCE is -99', () => {
    expect(fromIsoLike('-0099-01-01T00:00:00Z')).toBe(-99);
    expect(formatYear(-99)).toBe('100 BCE');
    expect(formatYear(0)).toBe('1 BCE');
    expect(formatYear(1)).toBe('1 CE');
    expect(formatYear(1500)).toBe('1500');
  });

  it('formats deep time without a calendar', () => {
    expect(formatYear(BIG_BANG)).toBe('13.8 billion years ago');
    expect(formatYear(2000 - 66e6)).toBe('66 million years ago');
  });

  it('expands coarse precision to its whole bucket', () => {
    // Santa Maria delle Grazie is dated "15th century" on Wikidata.
    expect(intervalOf(1401, 'century')).toEqual({ start: 1400, end: 1500 });
    expect(intervalOf(1498.4, 'day')).toEqual({ start: 1498.4, end: 1498.4 + 1 / 365.25 });
  });

  it('treats intervals as half-open', () => {
    expect(intersects({ start: 1400, end: 1500 }, { start: 1500, end: 1501 })).toBe(false);
    expect(intersects({ start: 1400, end: 1500 }, { start: 1499.9, end: 1501 })).toBe(true);
  });

  it('derives resolution from span and era from instant', () => {
    expect(resolutionForSpan(13.8e9)).toBe('eon');
    expect(resolutionForSpan(100)).toBe('decade');
    expect(resolutionForSpan(0.05)).toBe('day');
    expect(eraOf(BIG_BANG + 1e6)).toBe('cosmic');
    expect(eraOf(2000 - 200e6)).toBe('geologic');
    expect(eraOf(1500)).toBe('history');
  });
});

describe('bbox', () => {
  it('splits a view crossing the antimeridian', () => {
    expect(splitBbox([170, -10, -170, 10])).toEqual([
      [170, -10, 180, 10],
      [-180, -10, -170, 10],
    ]);
    expect(splitBbox([-200, 0, 200, 10])).toEqual([[-180, 0, 180, 10]]);
  });

  it('finds events on both sides of the antimeridian', () => {
    const e = new SpatiotemporalEngine([ev({ lon: 179, lat: 0, year: 1500 }), ev({ lon: -179, lat: 0, year: 1500 })]);
    const r = e.query({ t: 1500.5, span: 100, bbox: [170, -10, -170, 10], zoom: 11 });
    expect(r.here).toHaveLength(2);
  });
});

describe('globe horizon', () => {
  it('excludes events on the far side of the globe from "here"', () => {
    const e = new SpatiotemporalEngine([
      ev({ id: 'timbuktu', lon: -3, lat: 16.8, year: 1500, region: 'Africa' }),
      ev({ id: 'tenochtitlan', lon: -99.13, lat: 19.43, year: 1500, region: 'Americas' }),
    ]);
    const r = e.query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 1.6, horizon: { center: [20, 30], radiusDeg: 75 } });
    expect(r.here.map((x) => x.id)).toEqual(['timbuktu']);
    expect(r.meanwhile.map((x) => x.id)).toEqual(['tenochtitlan']);
  });
});

describe('temporal filtering', () => {
  const milan = { lon: 9.17, lat: 45.47 };
  const engine = new SpatiotemporalEngine([
    ev({ id: 'a', ...milan, year: 1495, relevance: 0.9 }),
    ev({ id: 'b', ...milan, year: 1520, relevance: 0.9 }),
    ev({ id: 'c', ...milan, year: 1401, precision: 'century', interval: { start: 1400, end: 1500 }, relevance: 0.9 }),
  ]);

  it('shows only events whose interval meets the focus window around the needle', () => {
    const r = engine.query({ t: 1495.5, span: 40, bbox: ITALY, zoom: 6 });
    expect(r.here.map((x) => x.id)).toEqual(['a']);
  });

  it('hides century-precision items at year resolution but shows them at century resolution', () => {
    expect(engine.query({ t: 1450, span: 10, bbox: ITALY, zoom: 6 }).here).toHaveLength(0);
    expect(engine.query({ t: 1450, span: 2000, bbox: ITALY, zoom: 6 }).here.map((x) => x.id)).toContain('c');
  });

  it('focus window scales with the temporal zoom', () => {
    expect(focusWindow(1500, 400)).toEqual({ start: 1490, end: 1510 });
    const day = focusWindow(1500, 0.01);
    expect(day.end - day.start).toBeCloseTo(1 / 365.25, 6);
  });
});

describe('double semantic zoom independence', () => {
  const events = [
    ev({ id: 'rome', lon: 12.5, lat: 41.9, year: 1500 }),
    ev({ id: 'beijing', lon: 116.4, lat: 39.9, year: 1500, region: 'East Asia' }),
  ];
  const engine = new SpatiotemporalEngine(events);

  it('changing the map view never changes the time result', () => {
    const a = engine.query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 2 });
    const b = engine.query({ t: 1500.5, span: 100, bbox: ITALY, zoom: 6 });
    expect(a.focus).toEqual(b.focus);
    expect(a.resolution).toEqual(b.resolution);
  });

  it('changing time never changes which area counts as "here"', () => {
    const a = engine.query({ t: 1500.5, span: 100, bbox: ITALY, zoom: 6 });
    expect(a.here.map((x) => x.id)).toEqual(['rome']);
    expect(a.meanwhile.map((x) => x.id)).toEqual(['beijing']);
  });
});

describe('progressive disclosure and density', () => {
  it('maps relevance to a minimum zoom', () => {
    expect(minZoomFor(1)).toBe(0);
    expect(minZoomFor(0)).toBe(11);
    expect(minZoomFor(0.5)).toBeLessThan(minZoomFor(0.2));
  });

  it('reveals local events only when zoomed in', () => {
    const engine = new SpatiotemporalEngine([
      ev({ id: 'major', lon: 9.19, lat: 45.46, year: 1500, relevance: 0.95 }),
      ev({ id: 'local', lon: 9.17, lat: 45.47, year: 1500, relevance: 0.1 }),
    ]);
    const far = engine.query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 2, minMarkers: 1 });
    const near = engine.query({ t: 1500.5, span: 100, bbox: [9.0, 45.3, 9.4, 45.6], zoom: 12 });
    expect(far.markers.map((m) => m.event.id)).toEqual(['major']);
    expect(near.markers.map((m) => m.event.id).sort()).toEqual(['local', 'major']);
  });

  it('fills a sparse map with the best-ranked events up to minMarkers', () => {
    const engine = new SpatiotemporalEngine([
      ev({ id: 'lo1', lon: 10, lat: 45, year: 1500, relevance: 0.2 }),
      ev({ id: 'lo2', lon: 100, lat: 20, year: 1500, relevance: 0.1, region: 'Southeast Asia' }),
    ]);
    const r = engine.query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 1 });
    expect(r.markers.map((m) => m.event.id)).toEqual(['lo1', 'lo2']);
  });

  it('keeps one marker per cell and counts the rest', () => {
    const ranked = [0.9, 0.8, 0.7].map((r, i) => ev({ id: `x${i}`, lon: 10 + i * 0.01, lat: 45, year: 1500, relevance: r }));
    const m = densityLimit(ranked, 2, 4);
    expect(m).toHaveLength(1);
    expect(m[0].event.id).toBe('x0');
    expect(m[0].clustered).toBe(2);
  });

  it('never draws more markers than cells', () => {
    const many = Array.from({ length: 5000 }, (_, i) =>
      ev({ lon: -180 + ((i * 7.3) % 360), lat: -60 + ((i * 3.1) % 120), year: 1500, relevance: (i % 100) / 100 }),
    );
    const m = densityLimit(many.sort(byRank), 0, 4);
    expect(m.length).toBeLessThanOrEqual(16);
  });
});

describe('meanwhile balance', () => {
  it('round-robins regions so Europe cannot fill the panel', () => {
    const eu = Array.from({ length: 10 }, (_, i) => ev({ lon: 10, lat: 45, year: 1500, relevance: 0.99 - i * 0.01 }));
    const others = [
      ev({ id: 'af', lon: 30, lat: 0, year: 1500, region: 'Africa', relevance: 0.3 }),
      ev({ id: 'am', lon: -70, lat: -13, year: 1500, region: 'Americas', relevance: 0.2 }),
    ];
    const out = balanceByRegion([...eu, ...others], 4);
    expect(out.map((e) => e.region)).toEqual(['Europe', 'Africa', 'Americas', 'Europe']);
  });
});

describe('dedupe and cache', () => {
  it('keeps one copy per stable ID, the more precise one', () => {
    const engine = new SpatiotemporalEngine([
      ev({ id: 'same', lon: 0, lat: 0, year: 1500, precision: 'decade', interval: { start: 1500, end: 1510 } }),
      ev({ id: 'same', lon: 0, lat: 0, year: 1500, precision: 'day', interval: { start: 1500.3, end: 1500.31 } }),
    ]);
    expect(engine.size).toBe(1);
  });

  it('returns the identical object for an identical query', () => {
    const engine = new SpatiotemporalEngine([ev({ lon: 0, lat: 0, year: 1500 })]);
    const q = { t: 1500.5, span: 100, bbox: WORLD, zoom: 2 };
    expect(engine.query(q)).toBe(engine.query({ ...q }));
  });
});
