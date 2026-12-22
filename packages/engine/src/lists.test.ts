/** The "here" and "meanwhile" lists (design 3.7, #149; AC-7, AC-19, PRD-MWA-03, PRD-MWA-04). */
import { describe, expect, it } from 'vitest';
import { DOMAINS, REGIONS, intervalEnd, type HistoricalEvent } from '@diorama/schema';
import { HISTORY_START } from '@diorama/time';
import {
  SpatiotemporalEngine, LIST_REGION_CAP, LIST_ROWS, REGION_AREA_BELOW_ZOOM, byRank, dedupe, focusWindow,
  type Cap, type QueryResult, type Region, type ViewQuery,
} from './engine';
import { mixedEvents, point, seeded, type PointSpec } from './fixtures';
import { splitBbox, wrapLon, type Bbox } from './view';

const WORLD: Bbox = [-180, -85, 180, 85];
const GLOBE: Bbox = [-180, -90, 180, 90];

/** A city in each region. Only the view rule reads the position; the region rule reads the published `region`. */
const CITY: Record<Region, { lon: number; lat: number }> = {
  europe: { lon: 2.35, lat: 48.85 },
  'west-asia-north-africa': { lon: 31.24, lat: 30.04 },
  'sub-saharan-africa': { lon: 36.82, lat: -1.29 },
  'central-asia': { lon: 69.24, lat: 41.31 },
  'south-asia': { lon: 77.21, lat: 28.61 },
  'east-asia': { lon: 116.4, lat: 39.9 },
  'southeast-asia': { lon: 106.85, lat: -6.21 },
  'northern-america': { lon: -74.0, lat: 40.71 },
  'latin-america-caribbean': { lon: -58.38, lat: -34.6 },
  oceania: { lon: 151.21, lat: -33.87 },
};

/** An event at 1500 in a region's city, so it is in the focus window of every query below. */
const ev = (id: string, region: Region, score: number, more: Partial<PointSpec> = {}) =>
  point({ id, ...CITY[region], start: 1500, score, region, ...more });

/** The two projections the app queries below zoom 3: flat (bbox only) and globe (whole sphere plus the facing hemisphere). */
const PROJECTIONS: [string, (zoom: number, region?: Region | null, centre?: { lon: number; lat: number }) => ViewQuery][] = [
  ['flat', (zoom, region) => ({ t: 1500.5, span: 100, bbox: WORLD, zoom, region })],
  [
    'globe',
    (zoom, region, centre = { lon: -150, lat: 0 }) => ({
      t: 1500.5, span: 100, bbox: GLOBE, zoom, region, cap: { lon: centre.lon, lat: centre.lat, radius: 90 },
    }),
  ],
];

const hereIds = (r: QueryResult) => r.here.map((row) => row.event.id);
const awayIds = (r: QueryResult) => r.meanwhile.map((row) => row.event.id);
const t = (...names: string[]) => names.map((n) => `test:${n}`);
const perRegion = (rows: QueryResult['meanwhile']) => {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.event.region, (counts.get(row.event.region) ?? 0) + 1);
  return counts;
};

describe.each(PROJECTIONS)('meanwhile balance (AC-7), %s', (_, query) => {
  it('takes the one Africa event and the best 5 of 10 Europe events: 6 rows, no region above 5 (fails before #149)', () => {
    const europe = Array.from({ length: 10 }, (_, i) => ev(`eu${i}`, 'europe', 0.9 - i * 0.01));
    const engine = new SpatiotemporalEngine([...europe, ev('af', 'sub-saharan-africa', 0.1), ev('ea', 'east-asia', 0.5)]);
    const r = engine.query(query(2, 'east-asia'));
    expect(r.area).toEqual({ kind: 'region', region: 'east-asia' });
    expect(hereIds(r)).toEqual(t('ea'));
    expect(awayIds(r)).toEqual(t('eu0', 'eu1', 'eu2', 'eu3', 'eu4', 'af'));
    expect(LIST_REGION_CAP).toBe(5);
    expect(Math.max(...perRegion(r.meanwhile).values())).toBeLessThanOrEqual(LIST_REGION_CAP);
  });

  it('stops at 5 rows when every other candidate is in one region', () => {
    const engine = new SpatiotemporalEngine(Array.from({ length: 8 }, (_, i) => ev(`eu${i}`, 'europe', 0.9 - i * 0.01)));
    const r = engine.query(query(2, 'east-asia'));
    expect(hereIds(r)).toEqual([]);
    expect(awayIds(r)).toEqual(t('eu0', 'eu1', 'eu2', 'eu3', 'eu4'));
  });

  it('is empty only when no other region has a candidate', () => {
    const engine = new SpatiotemporalEngine(Array.from({ length: 12 }, (_, i) => ev(`eu${i}`, 'europe', 0.9 - i * 0.01)));
    const r = engine.query(query(2, 'europe'));
    expect(hereIds(r)).toEqual(t(...Array.from({ length: LIST_ROWS }, (_, i) => `eu${i}`)));
    expect(awayIds(r)).toEqual([]);
  });

  it('takes each region\'s best first: with 10 regions, round 1 fills the list even when a region\'s second outranks another\'s first', () => {
    const events = REGIONS.flatMap((region, k) => [ev(`${k}a`, region, 0.9 - k * 0.01), ev(`${k}b`, region, 0.895 - k * 0.01)]);
    const r = new SpatiotemporalEngine(events).query(query(2, 'oceania'));
    // Oceania is "here", so 9 regions give 9 firsts and the best second (europe's) takes the tenth row.
    expect(awayIds(r)).toEqual(t('0a', '0b', '1a', '2a', '3a', '4a', '5a', '6a', '7a', '8a'));
  });

  it('cuts a round in rank order at 10 rows', () => {
    const regions: Region[] = ['europe', 'south-asia', 'northern-america'];
    const events = regions.flatMap((region, k) => Array.from({ length: 5 }, (_, i) => ev(`${k}${i}`, region, 0.9 - k * 0.1 - i * 0.01)));
    const r = new SpatiotemporalEngine(events).query(query(2, 'oceania'));
    // Rounds 1 to 3 give 9 rows; round 4's best (europe's fourth) is the tenth.
    expect(awayIds(r)).toEqual(t('00', '01', '02', '03', '10', '11', '12', '20', '21', '22'));
  });
});

describe.each(PROJECTIONS)('region rule below zoom 3 (AC-19), %s', (_, query) => {
  const engine = new SpatiotemporalEngine([
    ev('paris', 'europe', 0.9),
    point({ id: 'lisbon', lon: -9.14, lat: 38.72, start: 1500, score: 0.8, region: 'europe' }),
    ev('cairo', 'west-asia-north-africa', 0.7),
    ev('beijing', 'east-asia', 0.6),
    ev('nyc', 'northern-america', 0.5),
  ]);

  it.each([2, 2.99])('at zoom %s lists only the centre\'s region in "here" and only the others in "meanwhile"', (zoom) => {
    const r = engine.query(query(zoom, 'europe'));
    expect(r.area).toEqual({ kind: 'region', region: 'europe' });
    expect(hereIds(r)).toEqual(t('paris', 'lisbon'));
    expect(awayIds(r)).toEqual(t('cairo', 'beijing', 'nyc'));
  });

  it('reads the whole region and the whole world, on screen or not', () => {
    // On the globe the cap faces the Pacific, so Paris, Lisbon and Cairo are on the far side.
    const r = engine.query({ ...query(2, 'europe'), bbox: [-170, -10, -160, 10] });
    expect(hereIds(r)).toEqual(t('paris', 'lisbon'));
    expect(awayIds(r)).toEqual(t('cairo', 'beijing', 'nyc'));
  });

  it('lists nothing and gives no area without a region', () => {
    for (const region of [undefined, null]) {
      const r = engine.query(query(2, region));
      expect(r.area).toBeNull();
      expect(r.here).toEqual([]);
      expect(r.meanwhile).toEqual([]);
    }
  });

  it('never changes the markers', () => {
    const markers = (r: QueryResult) => r.markers.map((m) => `${m.event.id}:${m.hidden}`);
    expect(markers(engine.query(query(2, 'europe')))).toEqual(markers(engine.query(query(2, null))));
    expect(markers(engine.query(query(2, 'east-asia')))).toEqual(markers(engine.query(query(2, null))));
  });
});

describe('view rule from zoom 3 (AC-19)', () => {
  const ITALY: Bbox = [6, 36, 19, 47.5];
  const engine = new SpatiotemporalEngine([
    point({ id: 'milan', lon: 9.19, lat: 45.46, start: 1500, score: 0.5, region: 'europe' }),
    point({ id: 'rome', lon: 12.5, lat: 41.9, start: 1500, score: 0.4, region: 'europe' }),
    ev('paris', 'europe', 0.9),
    ev('cairo', 'west-asia-north-africa', 0.7),
    point({ id: 'fiji-east', lon: 179, lat: 0, start: 1500, score: 0.3, region: 'oceania' }),
    point({ id: 'samoa-west', lon: -179, lat: 0, start: 1500, score: 0.2, region: 'oceania' }),
  ]);

  it.each([REGION_AREA_BELOW_ZOOM, 5])('at zoom %s lists the bbox in "here" and the rest in "meanwhile", whatever the region', (zoom) => {
    for (const region of [undefined, null, 'east-asia' as const]) {
      const r = engine.query({ t: 1500.5, span: 100, bbox: ITALY, zoom, region });
      expect(r.area).toEqual({ kind: 'view' });
      expect(hereIds(r)).toEqual(t('milan', 'rome'));
      expect(awayIds(r)).toEqual(t('paris', 'cairo', 'fiji-east', 'samoa-west'));
    }
  });

  it('counts an event exactly on the bbox edge as in view, in the lists and on the map (fails before the wrapLon fix)', () => {
    // Milan lies on the west and north edges, Rome on the south and east edges.
    const r = engine.query({ t: 1500.5, span: 100, bbox: [9.19, 41.9, 12.5, 45.46], zoom: 5 });
    expect(hereIds(r)).toEqual(t('milan', 'rome'));
    expect(awayIds(r)).toEqual(t('paris', 'cairo', 'fiji-east', 'samoa-west'));
    expect(r.markers.map((m) => m.event.id)).toEqual(t('milan', 'rome'));
    expect(wrapLon(9.19)).toBe(9.19);
    expect(wrapLon(369.19)).toBeCloseTo(9.19, 12);
    expect(wrapLon(-180)).toBe(-180);
    expect(wrapLon(540)).toBe(180);
  });

  it('reads a bbox across the antimeridian', () => {
    const r = engine.query({ t: 1500.5, span: 100, bbox: [170, -10, -170, 10], zoom: 5 });
    expect(hereIds(r)).toEqual(t('fiji-east', 'samoa-west'));
    expect(awayIds(r)).toEqual(t('paris', 'cairo', 'milan', 'rome'));
  });

  it('on the globe, puts an event inside the bbox but past the cap in "meanwhile"', () => {
    const cap: Cap = { lon: 12, lat: 42, radius: 2 };
    const r = engine.query({ t: 1500.5, span: 100, bbox: ITALY, zoom: 5, cap });
    expect(hereIds(r)).toEqual(t('rome'));
    expect(awayIds(r)).toEqual(t('paris', 'cairo', 'milan', 'fiji-east', 'samoa-west'));
  });
});

describe('domain pass (PRD-MWA-03)', () => {
  const others = ['art', 'science', 'war', 'religion', 'economy'] as const;

  it('swaps the lowest-ranked duplicates in "here" for the best of missing domains, up to 5 domains', () => {
    const events = [
      ...Array.from({ length: 10 }, (_, i) => ev(`p${i}`, 'europe', 0.9 - i * 0.01)),
      ...others.map((domain, k) => ev(domain, 'europe', 0.5 - k * 0.01, { domain })),
    ];
    const r = new SpatiotemporalEngine(events).query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 2, region: 'europe' });
    expect(hereIds(r)).toEqual(t('p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'art', 'science', 'war', 'religion'));
  });

  it('keeps as many domains as the candidates have when they have fewer than 5', () => {
    const events = [
      ...Array.from({ length: 10 }, (_, i) => ev(`p${i}`, 'europe', 0.9 - i * 0.01)),
      ev('art', 'europe', 0.2, { domain: 'art' }),
      ev('war', 'europe', 0.1, { domain: 'war' }),
    ];
    const r = new SpatiotemporalEngine(events).query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 2, region: 'europe' });
    expect(hereIds(r)).toEqual(t('p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'art', 'war'));
  });

  it('keeps the region cap in "meanwhile": a full region swaps only its own row', () => {
    const events = [
      ...Array.from({ length: 5 }, (_, i) => ev(`eu${i}`, 'europe', 0.9 - i * 0.01)),
      ...Array.from({ length: 5 }, (_, i) => ev(`af${i}`, 'sub-saharan-africa', 0.5 - i * 0.01)),
      ev('eu-art', 'europe', 0.1, { domain: 'art' }),
    ];
    const r = new SpatiotemporalEngine(events).query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 2, region: 'oceania' });
    // The lowest-ranked duplicate is af4, but taking it would give Europe 6 rows.
    expect(awayIds(r)).toEqual(t('eu0', 'eu1', 'eu2', 'eu3', 'af0', 'af1', 'af2', 'af3', 'af4', 'eu-art'));
    expect(Math.max(...perRegion(r.meanwhile).values())).toBe(LIST_REGION_CAP);
  });

  it('never takes a region\'s last row in "meanwhile"', () => {
    const events = [
      ...Array.from({ length: 5 }, (_, i) => ev(`eu${i}`, 'europe', 0.9 - i * 0.01)),
      ...Array.from({ length: 5 }, (_, i) => ev(`wa${i}`, 'west-asia-north-africa', 0.8 - i * 0.01)),
      ev('sa', 'south-asia', 0.05),
      ev('wa-art', 'west-asia-north-africa', 0.01, { domain: 'art' }),
    ];
    const r = new SpatiotemporalEngine(events).query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 2, region: 'oceania' });
    // The cut at 10 drops wa4. South Asia's one row is the lowest-ranked duplicate, but it stays;
    // wa3 is the lowest-ranked duplicate whose swap keeps every region.
    expect(awayIds(r)).toEqual(t('eu0', 'eu1', 'eu2', 'eu3', 'eu4', 'wa0', 'wa1', 'wa2', 'sa', 'wa-art'));
  });
});

describe('candidates', () => {
  it('keep the precision rule and ignore minZoom', () => {
    const engine = new SpatiotemporalEngine([
      ev('coarse', 'europe', 0.9, { start: 1401, end: 1501, precisionYears: 100 }),
      ev('held', 'europe', 0.5, { minZoom: 9 }),
      ev('coarse-away', 'east-asia', 0.9, { start: 1401, end: 1501, precisionYears: 100 }),
      ev('held-away', 'east-asia', 0.5, { minZoom: 9 }),
    ]);
    // Window 100, so precision 50 at most.
    const r = engine.query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 1, region: 'europe' });
    expect(hereIds(r)).toEqual(t('held'));
    expect(awayIds(r)).toEqual(t('held-away'));
    expect(r.markers.map((m) => m.event.id)).toEqual(t('held', 'held-away'));
    expect(hereIds(engine.query({ t: 1450, span: 200, bbox: WORLD, zoom: 1, region: 'europe' }))).toEqual(t('coarse'));
  });

  it('are empty for an empty engine and for an empty focus window', () => {
    const empty = new SpatiotemporalEngine([]).query({ t: 1500, span: 100, bbox: WORLD, zoom: 2, region: 'europe' });
    expect(empty.area).toEqual({ kind: 'region', region: 'europe' });
    expect([empty.here, empty.meanwhile]).toEqual([[], []]);
    const none = new SpatiotemporalEngine([ev('paris', 'europe', 0.9)]).query({ t: 1000, span: 100, bbox: WORLD, zoom: 5 });
    expect([none.here, none.meanwhile]).toEqual([[], []]);
  });

  it('break equal scores by finer precision, then by ID', () => {
    const engine = new SpatiotemporalEngine([
      ev('b', 'europe', 0.5),
      ev('a', 'europe', 0.5),
      ev('decade', 'europe', 0.5, { precisionYears: 10, end: 1510 }),
      ev('month', 'europe', 0.5, { precisionYears: 1 / 12 }),
    ]);
    expect(hereIds(engine.query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 2, region: 'europe' }))).toEqual(t('month', 'a', 'b', 'decade'));
  });

  it('give each row the event\'s own position', () => {
    const r = new SpatiotemporalEngine([ev('cairo', 'west-asia-north-africa', 0.5)]).query({ t: 1500.5, span: 100, bbox: WORLD, zoom: 2, region: 'europe' });
    expect(r.meanwhile[0]).toEqual(expect.objectContaining(CITY['west-asia-north-africa']));
  });
});

describe('lists and the memo', () => {
  const engine = new SpatiotemporalEngine([ev('paris', 'europe', 0.9), ev('beijing', 'east-asia', 0.5)]);
  const q: ViewQuery = { t: 1500.5, span: 100, bbox: WORLD, zoom: 2, region: 'europe' };

  it('computes again for another region below zoom 3', () => {
    const r = engine.query(q);
    const other = engine.query({ ...q, region: 'east-asia' });
    expect(other).not.toBe(r);
    expect(hereIds(other)).toEqual(t('beijing'));
  });

  it('ignores the region from zoom 3', () => {
    const r = engine.query({ ...q, zoom: 5 });
    expect(engine.query({ ...q, zoom: 5, region: 'east-asia' })).toBe(r);
    expect(engine.query({ ...q, zoom: 5, region: null })).toBe(r);
  });

  it('freezes the rows and the area', () => {
    const r = engine.query(q);
    expect(Object.isFrozen(r.here)).toBe(true);
    expect(Object.isFrozen(r.meanwhile)).toBe(true);
    expect(Object.isFrozen(r.here[0])).toBe(true);
    expect(Object.isFrozen(r.area)).toBe(true);
  });

  it('rejects a region that is not a macro-region slug', () => {
    expect(() => engine.query({ ...q, region: 'atlantis' as Region })).toThrow(RangeError);
  });

  it('rejects an event whose region or domain is unknown, instead of filing it under another', () => {
    expect(() => new SpatiotemporalEngine([{ ...ev('x', 'europe', 0.5), region: 'atlantis' as Region }])).toThrow(RangeError);
    expect(() => new SpatiotemporalEngine([{ ...ev('x', 'europe', 0.5), domain: 'alchemy' as HistoricalEvent['domain'] }])).toThrow(RangeError);
  });
});

/**
 * The rules of design 3.7 written plainly: full sorts, every candidate kept, no buffers. The engine
 * must give the same lists.
 */
function reference(
  events: HistoricalEvent[],
  q: ViewQuery,
  swaps = { here: 0, meanwhile: 0 },
): { area: string; here: string[]; meanwhile: string[] } {
  const byRegion = q.zoom < REGION_AREA_BELOW_ZOOM;
  if (byRegion && !q.region) return { area: 'none', here: [], meanwhile: [] };
  const focus = focusWindow(q.t, q.span);
  const all = dedupe(events).filter((e) => e.geometry.type === 'Point').sort(byRank);
  const candidates = all.filter((e) => e.interval.start < focus.end && focus.start < intervalEnd(e.interval) && e.precisionYears <= q.span / 2);
  const boxes = splitBbox(q.bbox);
  const inView = (e: HistoricalEvent) => {
    if (e.geometry.type !== 'Point') return false;
    const [lon, lat] = e.geometry.coordinates as [number, number];
    if (!boxes.some(([w, s, east, n]) => lon >= w && lon <= east && lat >= s && lat <= n)) return false;
    if (!q.cap) return true;
    const rad = Math.PI / 180;
    const v = (lo: number, la: number) => [Math.cos(la * rad) * Math.cos(lo * rad), Math.cos(la * rad) * Math.sin(lo * rad), Math.sin(la * rad)];
    const [a, b] = [v(lon, lat), v(q.cap.lon, q.cap.lat)];
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] >= Math.cos(q.cap.radius * rad) - 1e-12;
  };
  const inArea = (e: HistoricalEvent) => (byRegion ? e.region === q.region : inView(e));
  const hereC = candidates.filter(inArea);
  const awayC = candidates.filter((e) => !inArea(e));

  const here = hereC.slice(0, LIST_ROWS);
  const groups = new Map<string, HistoricalEvent[]>();
  for (const e of awayC) groups.set(e.region, [...(groups.get(e.region) ?? []), e]);
  const away: HistoricalEvent[] = [];
  for (let k = 0; k < LIST_REGION_CAP; k++) {
    const round = [...groups.values()].filter((g) => g.length > k).map((g) => g[k]).sort(byRank);
    for (const e of round) if (away.length < LIST_ROWS) away.push(e);
  }

  const pass = (list: HistoricalEvent[], pool: HistoricalEvent[], capped: boolean) => {
    const target = Math.min(5, new Set(pool.map((e) => e.domain)).size);
    const count = (key: 'domain' | 'region', value: string) => list.filter((e) => e[key] === value).length;
    while (new Set(list.map((e) => e.domain)).size < target) {
      let done = false;
      for (const c of pool) {
        if (count('domain', c.domain) > 0) continue;
        const outs = list
          .filter((o) => count('domain', o.domain) >= 2)
          .filter((o) => !capped || o.region === c.region || (count('region', o.region) >= 2 && count('region', c.region) < LIST_REGION_CAP))
          .sort(byRank);
        const out = outs.at(-1);
        if (!out) continue;
        list[list.indexOf(out)] = c;
        if (capped) swaps.meanwhile++;
        else swaps.here++;
        done = true;
        break;
      }
      if (!done) break;
    }
    return list.sort(byRank).map((e) => e.id);
  };
  return { area: byRegion ? `region:${q.region}` : 'view', here: pass(here, hereC, false), meanwhile: pass(away, awayC, true) };
}

/**
 * `mixedEvents` skewed as the real data is: about 60% Europe, 20% East Asia and 15% South Asia, then any
 * region; about 85% politics and 5% war, then any domain; 30% of scores equal. Uniform regions and domains
 * rarely reach a swap or the region cap, so they would leave the domain pass untested.
 */
function skewedEvents(count: number, seed: number): HistoricalEvent[] {
  const rand = seeded(seed * 31);
  return mixedEvents(count, seed).map((e) => {
    const x = rand();
    const region = x < 0.6 ? 'europe' : x < 0.8 ? 'east-asia' : x < 0.95 ? 'south-asia' : REGIONS[Math.floor(rand() * REGIONS.length)];
    const y = rand();
    const domain = y < 0.85 ? 'politics' : y < 0.9 ? 'war' : DOMAINS[Math.floor(rand() * DOMAINS.length)];
    const score = rand() < 0.3 ? 0.5 : e.relevance.score;
    return { ...e, region, domain, relevance: { ...e.relevance, score } };
  });
}

describe('naive reference', () => {
  it('gives the same lists as the engine on 200 seeded views, and reaches the domain pass and the region cap', () => {
    const events = skewedEvents(3000, 149);
    const engine = new SpatiotemporalEngine(events);
    const rand = seeded(149);
    const swaps = { here: 0, meanwhile: 0 };
    let capped = 0;
    let listed = 0;
    for (let k = 0; k < 200; k++) {
      const w = rand() * 400 - 200;
      const s = rand() * 140 - 70;
      const pick = rand();
      const q: ViewQuery = {
        t: 1400 + rand() * 200,
        span: 1 + rand() * 600,
        bbox: [w, s, w + rand() * 360, Math.min(85, s + rand() * 80)],
        zoom: rand() * 6,
        cap: rand() < 0.5 ? { lon: rand() * 360 - 180, lat: rand() * 160 - 80, radius: 20 + rand() * 70 } : undefined,
        region: pick < 0.1 ? null : REGIONS[Math.floor(rand() * REGIONS.length)],
      };
      const r = engine.query(q);
      const got = { area: r.area ? (r.area.kind === 'region' ? `region:${r.area.region}` : 'view') : 'none', here: hereIds(r), meanwhile: awayIds(r) };
      expect(got, `view ${k}`).toEqual(reference(events, q, swaps));
      listed += r.here.length + r.meanwhile.length;
      if ([...perRegion(r.meanwhile).values()].includes(LIST_REGION_CAP)) capped++;
    }
    process.stdout.write(`[lists reference] 200 views: ${listed} rows, ${swaps.here} here swaps, ${swaps.meanwhile} meanwhile swaps, ${capped} views with a region at ${LIST_REGION_CAP}\n`);
    // Floors, so the fixture cannot quietly stop exercising the rules it is here to check.
    expect(listed).toBeGreaterThan(1000);
    expect(swaps.here).toBeGreaterThanOrEqual(20);
    expect(swaps.meanwhile).toBeGreaterThanOrEqual(50);
    expect(capped).toBeGreaterThanOrEqual(20);
  });
});

describe('determinism', () => {
  it('gives the same lists whatever the input order, with ties and repeated IDs deciding rows', () => {
    const events = skewedEvents(2000, 7);
    // 300 copies at one top score, so the first rows of each list rest on the tie rules (precision, then ID).
    const ties = events.slice(0, 300).map((e) => ({ ...e, id: `${e.id}-tie`, relevance: { ...e.relevance, score: 0.999 } }));
    // Lower-ranked repeats of the same IDs, as chunks repeat an event: dedupe must keep the best copy in either order.
    const repeats = ties.map((e) => ({ ...e, relevance: { ...e.relevance, score: 0.001 } }));
    const forward = [...events, ...ties, ...repeats];
    const shuffled = [...forward];
    const rand = seeded(7);
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const a = new SpatiotemporalEngine(forward);
    const b = new SpatiotemporalEngine(shuffled);
    for (const q of [
      { t: 1500, span: 400, bbox: WORLD, zoom: 2, region: 'europe' as const },
      { t: 1450, span: 100, bbox: GLOBE, zoom: 1, region: 'east-asia' as const, cap: { lon: 100, lat: 30, radius: 90 } },
      { t: 1550, span: 200, bbox: [-10, 30, 40, 60] as Bbox, zoom: 4 },
    ]) {
      const [x, y] = [a.query(q), b.query(q)];
      expect(hereIds(y)).toEqual(hereIds(x));
      expect(awayIds(y)).toEqual(awayIds(x));
      for (const list of [x.here, x.meanwhile]) {
        expect(list.some((row) => row.event.id.endsWith('-tie'))).toBe(true);
        expect(list.every((row) => row.event.relevance.score !== 0.001)).toBe(true);
      }
    }
  });
});

describe('deep time: no area before 3400 BCE (#272)', () => {
  // An event at the very start of history, so the window of a date just before it reaches it: the empty list is the date's doing.
  const first = point({ id: 'test:first', ...CITY.europe, start: HISTORY_START, score: 0.9, region: 'europe' });
  const engine = new SpatiotemporalEngine([first, ev('late', 'east-asia', 0.5)]);
  const at = (t: number, zoom: number, region: Region | null) => engine.query({ t, span: 100, bbox: WORLD, zoom, region });

  it('gives no area and no rows just before 3400 BCE, below and from zoom 3, even with a region sent', () => {
    for (const zoom of [1, REGION_AREA_BELOW_ZOOM, 8]) {
      const r = at(HISTORY_START - 1e-6, zoom, 'europe');
      expect(r.area).toBeNull();
      expect(r.here).toEqual([]);
      expect(r.meanwhile).toEqual([]);
    }
  });

  it('gives no area at 270 Ma, in a paleo view', () => {
    const r = at(2000 - 270e6, 2, 'west-asia-north-africa');
    expect(r.area).toBeNull();
    expect(r.here).toEqual([]);
  });

  it('keeps the area and the rows from 3400 BCE on', () => {
    const r = at(HISTORY_START, 2, 'europe');
    expect(r.area).toEqual({ kind: 'region', region: 'europe' });
    expect(hereIds(r)).toEqual(['test:first']);
    expect(at(HISTORY_START + 1e-6, 5, null).area).toEqual({ kind: 'view' });
    expect(at(1500.5, 2, 'europe').area).toEqual({ kind: 'region', region: 'europe' });
  });
});
