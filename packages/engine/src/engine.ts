/**
 * The spatiotemporal query core (design 3.7). Pure: no DOM, no MapLibre, no JS Date (INV-2).
 *
 * Given the needle, the timeline window, the map bbox and the map zoom, it returns the event
 * markers to draw. Each marker carries the number of events the density limit hides behind it.
 * Time inputs decide only the time filter and map inputs only the spatial filter (INV-1).
 */
import Flatbush from 'flatbush';
import { intervalEnd, type HistoricalEvent } from '@diorama/schema';
import type { Interval, Year } from '@diorama/time';
import { cellOf, cellsAcross, mercatorY, splitBbox, type Bbox } from './view';

/** The focus window is 1/20 of the timeline window, as the timeline draws it (design 2). */
export const FOCUS_FRACTION = 1 / 20;

/** The best-ranked events in view fill at least this many markers, whatever their `minZoom` (design 3.7). */
export const MIN_MARKERS = 12;

/** Identical queries return the identical result while they are among the last this many distinct queries. */
const MEMO_SIZE = 64;

export interface ViewQuery {
  /** The needle, an astronomical decimal year. */
  t: Year;
  /** The timeline window width in years (the temporal zoom). */
  span: number;
  /** The visible map area. West may be greater than east across the antimeridian. */
  bbox: Bbox;
  /** The map zoom. */
  zoom: number;
}

export interface Marker {
  readonly event: HistoricalEvent;
  readonly lon: number;
  readonly lat: number;
  /** Events in the same density cell that this marker hides (PRD-EVT-04). */
  readonly hidden: number;
}

/** A marker while the query still counts what it hides. */
type DraftMarker = { -readonly [K in keyof Marker]: Marker[K] };

/** An event placed by its own coordinates. */
type PointEvent = HistoricalEvent & { geometry: Extract<HistoricalEvent['geometry'], { type: 'Point' }> };

const isPoint = (e: HistoricalEvent): e is PointEvent => e.geometry.type === 'Point';

export interface QueryResult {
  /** The slice of time whose events are on the map. Depends only on `t` and `span`. */
  focus: Interval;
  /** The bbox split at the antimeridian. Depends only on `bbox`. */
  view: readonly Bbox[];
  /** Markers in rank order, best first. */
  markers: readonly Marker[];
}

/** The focus window around the needle: `span / 20` wide, centred on `t`. */
export function focusWindow(t: Year, span: number): Interval {
  const half = (span * FOCUS_FRACTION) / 2;
  return { start: t - half, end: t + half };
}

/** Highest relevance first; ties go to the finer date precision, then to the smaller ID (code-unit order). */
export function byRank(a: HistoricalEvent, b: HistoricalEvent): number {
  return (
    b.relevance.score - a.relevance.score ||
    a.precisionYears - b.precisionYears ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/** One event per ID: the best-ranked copy. Chunks repeat an event in every chunk its interval overlaps (design 3.7). */
export function dedupe(events: Iterable<HistoricalEvent>): HistoricalEvent[] {
  const best = new Map<string, HistoricalEvent>();
  for (const e of events) {
    const cur = best.get(e.id);
    if (!cur || byRank(e, cur) < 0) best.set(e.id, e);
  }
  return [...best.values()];
}

export class SpatiotemporalEngine {
  /** Point events, deduplicated, best rank first. Every typed array below is indexed the same way. */
  private readonly ranked: PointEvent[];
  private readonly start: Float64Array;
  private readonly end: Float64Array;
  private readonly precision: Float64Array;
  private readonly minZoom: Float64Array;
  private readonly lon: Float64Array;
  private readonly lat: Float64Array;
  private readonly mercY: Float64Array;
  private readonly index: Flatbush | null;
  /** `seen[i] === stamp` marks event i as inside the current query's view. */
  private readonly seen: Uint32Array;
  private stamp = 0;
  private readonly memo = new Map<string, QueryResult>();

  /**
   * Events whose geometry is an `Area` reference have no coordinates yet, so they are not placed
   * on the map and never become markers.
   */
  constructor(events: Iterable<HistoricalEvent>) {
    this.ranked = dedupe(events)
      .filter(isPoint)
      .sort(byRank);
    const n = this.ranked.length;
    this.start = new Float64Array(n);
    this.end = new Float64Array(n);
    this.precision = new Float64Array(n);
    this.minZoom = new Float64Array(n);
    this.lon = new Float64Array(n);
    this.lat = new Float64Array(n);
    this.mercY = new Float64Array(n);
    this.seen = new Uint32Array(n);
    this.index = n > 0 ? new Flatbush(n) : null;
    for (let i = 0; i < n; i++) {
      const e = this.ranked[i];
      // The schema fixes a point to two numbers; json-schema-to-ts cannot type `prefixItems`.
      const [lon, lat] = e.geometry.coordinates as [number, number];
      this.start[i] = e.interval.start;
      this.end[i] = intervalEnd(e.interval);
      this.precision[i] = e.precisionYears;
      this.minZoom[i] = e.minZoom;
      this.lon[i] = lon;
      this.lat[i] = lat;
      this.mercY[i] = mercatorY(lat);
      this.index?.add(lon, lat, lon, lat);
    }
    this.index?.finish();
  }

  /** Number of events the engine can place: deduplicated, with point geometry. */
  get size(): number {
    return this.ranked.length;
  }

  query(q: ViewQuery): QueryResult {
    checkQuery(q);
    const key = `${q.t}|${q.span}|${q.bbox.join(',')}|${q.zoom}`;
    const hit = this.memo.get(key);
    if (hit) return hit;

    const focus = focusWindow(q.t, q.span);
    const view = splitBbox(q.bbox);
    const markers = this.markers(focus, q.span / 2, view, q.zoom);

    // A memoized result is shared by every caller that asks the same query, so no part of it can change.
    for (const m of markers) Object.freeze(m);
    const result: QueryResult = Object.freeze({
      focus: Object.freeze(focus),
      view: Object.freeze(view.map((b) => Object.freeze(b))),
      markers: Object.freeze(markers),
    });
    if (this.memo.size >= MEMO_SIZE) this.memo.delete(this.memo.keys().next().value as string);
    this.memo.set(key, result);
    return result;
  }

  private markers(focus: Interval, maxPrecision: number, view: Bbox[], zoom: number): Marker[] {
    const index = this.index;
    if (!index) return [];
    const { seen, start, end, precision, minZoom, lon, lat, mercY, ranked } = this;
    const stamp = ++this.stamp;
    // The filter marks each hit and rejects it, so a world view does not build a 50,000-item result array.
    const mark = (i: number) => {
      seen[i] = stamp;
      return false;
    };
    for (const [w, s, e, n] of view) index.search(w, s, e, n, mark);

    /** In view, meets the focus window (half-open), and dated at most to half the window (PRD-EVT-03). */
    const visible = (i: number) =>
      seen[i] === stamp && start[i] < focus.end && focus.start < end[i] && precision[i] <= maxPrecision;

    const across = cellsAcross(zoom);
    const cells = new Map<number, DraftMarker>();
    const markers: DraftMarker[] = [];
    let held = false;

    // `ranked` is in rank order, so the first event placed in a cell is the best one there.
    for (let i = 0; i < ranked.length; i++) {
      if (!visible(i)) continue;
      if (minZoom[i] > zoom) {
        held = true;
        continue;
      }
      const cell = cellOf(lon[i], mercY[i], across);
      const m = cells.get(cell);
      if (m) m.hidden++;
      else {
        const marker = { event: ranked[i], lon: lon[i], lat: lat[i], hidden: 0 };
        cells.set(cell, marker);
        markers.push(marker);
      }
    }

    // A sparse view would leave the map nearly empty, so the best-ranked held events fill free cells.
    if (markers.length >= MIN_MARKERS || !held) return markers;
    const placed = markers.length;
    for (let i = 0; i < ranked.length && markers.length < MIN_MARKERS; i++) {
      if (minZoom[i] <= zoom || !visible(i)) continue;
      const cell = cellOf(lon[i], mercY[i], across);
      if (cells.has(cell)) continue;
      const marker = { event: ranked[i], lon: lon[i], lat: lat[i], hidden: 0 };
      cells.set(cell, marker);
      markers.push(marker);
    }
    // A filler can outrank a placed marker, so restore rank order.
    return markers.length === placed ? markers : markers.sort((x, y) => byRank(x.event, y.event));
  }
}

function checkQuery({ t, span, bbox, zoom }: ViewQuery): void {
  if (!Number.isFinite(t)) throw new RangeError(`Query needle must be finite: ${t}`);
  if (!Number.isFinite(span) || span <= 0) throw new RangeError(`Query window must be finite and positive: ${span}`);
  if (!Number.isFinite(zoom) || zoom < 0) throw new RangeError(`Query zoom must be finite and not negative: ${zoom}`);
  if (bbox.length !== 4 || !bbox.every(Number.isFinite) || bbox[1] > bbox[3]) {
    throw new RangeError(`Query bbox must be four finite numbers with south <= north: ${bbox.join(',')}`);
  }
}
