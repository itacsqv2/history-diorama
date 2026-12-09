/**
 * Spatiotemporal query engine (spike). UI-independent: no DOM, no MapLibre.
 *
 * Given the current instant, the visible time span, the map bbox and zoom, it returns:
 *   - markers: events to draw, at most one per density cell, each carrying a cluster count;
 *   - here: ranked events inside the view;
 *   - meanwhile: ranked events outside the view, balanced across world regions.
 * Geographic and temporal inputs are independent: nothing here moves the map or the clock.
 */
import Flatbush from 'flatbush';
import { type Interval, type Precision, type Resolution, intersects, precisionSpan, resolutionForSpan } from './time';

export type Domain =
  | 'politics'
  | 'conflict'
  | 'science'
  | 'religion'
  | 'art'
  | 'architecture'
  | 'economy'
  | 'exploration'
  | 'environment'
  | 'society';

export type Region =
  | 'Europe'
  | 'Africa'
  | 'West Asia'
  | 'South Asia'
  | 'East Asia'
  | 'Southeast Asia'
  | 'Central Asia'
  | 'Americas'
  | 'Oceania';

export interface EventSource {
  label: string;
  url: string;
}

export interface HistoricalEvent {
  id: string; // stable ID, e.g. "wd:Q12345" or "noaa-eq:1234"
  title: string;
  description?: string;
  interval: Interval;
  precision: Precision;
  lon: number;
  lat: number;
  domain: Domain;
  region: Region;
  /** 0..1, higher is more relevant at world scale. Computed at build time. */
  relevance: number;
  sources: EventSource[];
}

export interface ViewQuery {
  t: number; // current instant (astronomical decimal year)
  span: number; // visible timeline span in years (temporal zoom)
  bbox: [number, number, number, number]; // west, south, east, north (west may be > east across the antimeridian)
  zoom: number; // map zoom
  domains?: ReadonlySet<Domain>;
  /** Density: number of cells across one 512px tile. 4 means ~128px between markers. */
  cellsPerTile?: number;
  hereLimit?: number;
  meanwhileLimit?: number;
  /** Fewest markers to show when events exist, even if none pass the zoom threshold. Default 12. */
  minMarkers?: number;
  /**
   * On a globe the bbox can cover the whole planet while only one hemisphere faces the reader.
   * When set, only events within radiusDeg of center (great-circle) count as in view.
   */
  horizon?: { center: [number, number]; radiusDeg: number };
}

export interface Marker {
  event: HistoricalEvent;
  /** Events hidden behind this marker by the density limit (same cell, lower rank). */
  clustered: number;
}

export interface QueryResult {
  resolution: Resolution;
  focus: Interval;
  markers: Marker[];
  here: HistoricalEvent[];
  meanwhile: HistoricalEvent[];
}

/** Minimum map zoom at which an event of a given relevance may appear (progressive disclosure). */
export function minZoomFor(relevance: number): number {
  // relevance 1 -> zoom 0 (always), 0 -> zoom 11 (city scale).
  return Math.max(0, Math.round((1 - relevance) * 11));
}

/** Focus window: the slice of time around the needle whose events are shown on the map. */
export function focusWindow(t: number, span: number): Interval {
  const half = Math.max(span / 40, 0.5 / 365.25);
  return { start: t - half, end: t + half };
}

export class SpatiotemporalEngine {
  private readonly events: HistoricalEvent[];
  private readonly index: Flatbush;
  private readonly cache = new Map<string, QueryResult>();

  constructor(events: HistoricalEvent[]) {
    this.events = dedupe(events);
    this.index = new Flatbush(Math.max(1, this.events.length));
    for (const e of this.events) this.index.add(e.lon, e.lat, e.lon, e.lat);
    if (this.events.length === 0) this.index.add(0, 0, 0, 0);
    this.index.finish();
  }

  get size(): number {
    return this.events.length;
  }

  /** All deduplicated events, for timeline density and search. */
  get all(): readonly HistoricalEvent[] {
    return this.events;
  }

  query(q: ViewQuery): QueryResult {
    const key = cacheKey(q);
    const hit = this.cache.get(key);
    if (hit) return hit;

    const resolution = resolutionForSpan(q.span);
    const focus = focusWindow(q.t, q.span);
    // An item is shown only if its date precision is at most half the visible span:
    // a "15th century" date is meaningful on a 500-year timeline, noise on a 10-year one.
    const maxPrec = q.span / 2;
    const inTime = (e: HistoricalEvent) =>
      intersects(e.interval, focus) && precisionSpan(e.precision) <= maxPrec && (!q.domains || q.domains.has(e.domain));

    const inView = new Set<number>();
    for (const [w, s, e, n] of splitBbox(q.bbox)) {
      for (const i of this.index.search(w, s, e, n)) {
        const ev = this.events[i];
        if (ev && (!q.horizon || angularDistance(q.horizon.center, [ev.lon, ev.lat]) <= q.horizon.radiusDeg)) inView.add(i);
      }
    }

    const visible: HistoricalEvent[] = [];
    for (const i of inView) {
      const e = this.events[i];
      if (e && inTime(e)) visible.push(e);
    }
    visible.sort(byRank);

    // Progressive disclosure: an event appears once the map is zoomed past its minimum zoom.
    // A sparse window would leave the map empty, so the best-ranked events fill up to minMarkers.
    const minMarkers = q.minMarkers ?? 12;
    let shown = 0;
    const eligible = visible.filter((e) => {
      const ok = shown < minMarkers || minZoomFor(e.relevance) <= q.zoom;
      if (ok) shown++;
      return ok;
    });
    const markers = densityLimit(eligible, q.zoom, q.cellsPerTile ?? 4);
    const here = visible.slice(0, q.hereLimit ?? 12);

    const outside: HistoricalEvent[] = [];
    for (let i = 0; i < this.events.length; i++) {
      const e = this.events[i];
      if (!inView.has(i) && inTime(e)) outside.push(e);
    }
    const meanwhile = balanceByRegion(outside, q.meanwhileLimit ?? 9);

    const result: QueryResult = { resolution, focus, markers, here, meanwhile };
    if (this.cache.size > 200) this.cache.clear();
    this.cache.set(key, result);
    return result;
  }
}

/** Highest relevance first; ties broken by finer date precision, then by stable ID. */
export function byRank(a: HistoricalEvent, b: HistoricalEvent): number {
  return (
    b.relevance - a.relevance ||
    precisionSpan(a.precision) - precisionSpan(b.precision) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/** Keep the best-ranked event per screen cell; the rest become its cluster count. Input must be ranked. */
export function densityLimit(ranked: HistoricalEvent[], zoom: number, cellsPerTile: number): Marker[] {
  const cellDeg = 360 / (Math.pow(2, Math.max(0, zoom)) * cellsPerTile);
  const cells = new Map<string, Marker>();
  const out: Marker[] = [];
  for (const e of ranked) {
    const cx = Math.floor((e.lon + 180) / cellDeg);
    const cy = Math.floor((mercY(e.lat) + 180) / cellDeg);
    const k = `${cx}:${cy}`;
    const m = cells.get(k);
    if (m) m.clustered++;
    else {
      const nm = { event: e, clustered: 0 };
      cells.set(k, nm);
      out.push(nm);
    }
  }
  return out;
}

/** Round-robin across regions by rank, so no region dominates the global panel. */
export function balanceByRegion(events: HistoricalEvent[], limit: number): HistoricalEvent[] {
  const byRegion = new Map<Region, HistoricalEvent[]>();
  for (const e of [...events].sort(byRank)) {
    const list = byRegion.get(e.region) ?? [];
    list.push(e);
    byRegion.set(e.region, list);
  }
  const queues = [...byRegion.values()].sort((a, b) => byRank(a[0], b[0]));
  const out: HistoricalEvent[] = [];
  for (let round = 0; out.length < limit; round++) {
    let added = false;
    for (const q of queues) {
      if (round < q.length && out.length < limit) {
        out.push(q[round]);
        added = true;
      }
    }
    if (!added) break;
  }
  return out;
}

/** Same stable ID twice keeps the most precise, most relevant copy. */
export function dedupe(events: HistoricalEvent[]): HistoricalEvent[] {
  const best = new Map<string, HistoricalEvent>();
  for (const e of events) {
    const cur = best.get(e.id);
    if (!cur || byRank(e, cur) < 0) best.set(e.id, e);
  }
  return [...best.values()];
}

/** Split a bbox crossing the antimeridian (west > east) into two. */
export function splitBbox([w, s, e, n]: [number, number, number, number]): [number, number, number, number][] {
  if (e - w >= 360) return [[-180, s, 180, n]];
  const W = wrap(w);
  const E = wrap(e);
  if (W <= E) return [[W, s, E, n]];
  return [
    [W, s, 180, n],
    [-180, s, E, n],
  ];
}

/** Great-circle distance in degrees. */
export function angularDistance([lon1, lat1]: [number, number], [lon2, lat2]: [number, number]): number {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return (2 * Math.asin(Math.min(1, Math.sqrt(a)))) / r;
}

function wrap(lon: number): number {
  const x = ((((lon + 180) % 360) + 360) % 360) - 180;
  return x === -180 && lon > 0 ? 180 : x;
}

function mercY(lat: number): number {
  const c = Math.max(-85, Math.min(85, lat));
  return (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (c * Math.PI) / 360));
}

function cacheKey(q: ViewQuery): string {
  const r = (x: number) => x.toFixed(3);
  return [
    q.t.toFixed(4),
    q.span.toPrecision(4),
    q.bbox.map(r).join(','),
    q.zoom.toFixed(1),
    q.domains ? [...q.domains].sort().join('|') : '*',
    q.cellsPerTile ?? 4,
    q.hereLimit ?? 12,
    q.meanwhileLimit ?? 9,
    q.minMarkers ?? 12,
    q.horizon ? `${q.horizon.center.map((x) => x.toFixed(2)).join(',')}@${q.horizon.radiusDeg}` : '',
  ].join(';');
}
