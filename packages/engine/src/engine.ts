/**
 * The spatiotemporal query core (design 3.7). Pure: no DOM, no MapLibre, no JS Date (INV-2).
 *
 * Given the needle, the timeline window, the map bbox, the map zoom and, on the globe, the
 * horizon cap, it returns the event markers to draw. Each marker carries the number of events
 * the density limit hides behind it.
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

/**
 * No view returns more than this many markers, at any zoom and on any screen (design 3.7, AC-5, #115).
 * The best-ranked 14 cells keep a marker; every later event folds into the nearest kept marker's
 * hidden count. Never below `MIN_MARKERS`, so the fill cannot exceed it.
 */
export const MAX_MARKERS = 14;

/**
 * Below this zoom the world view balances its markers (design 3.7, AC-27, #126): no region holds more
 * than `REGION_SHARE_PERCENT` of them and no domain more than `DOMAIN_SHARE_PERCENT`, rounded down and
 * never below 1, when other regions or domains have candidates. Balance changes which events show,
 * never how many.
 */
export const BALANCE_BELOW_ZOOM = 3;
export const REGION_SHARE_PERCENT = 40;
export const DOMAIN_SHARE_PERCENT = 30;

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
  /**
   * On the globe, the part of the sphere facing the camera. Events outside it are dropped before
   * the density grid and the fill to 12, so they never take a cell or a filler slot. Omit it on the
   * flat map: the result is then the bbox-only result.
   */
  cap?: Cap;
}

/** A spherical cap: every point within `radius` degrees of arc of the centre, the boundary included. */
export interface Cap {
  /** Centre longitude in degrees. Any finite value; it is used only through its sine and cosine. */
  lon: number;
  /** Centre latitude in degrees, -90 to 90. */
  lat: number;
  /** Angular radius in degrees, 0 to 180. 90 is the hemisphere facing the camera; 180 is the whole sphere. */
  radius: number;
}

/**
 * Slack on the cap test, as a cosine. A point exactly on the boundary (for example 90° from the
 * centre) must count as inside whatever the float rounding of the trigonometry. On the Earth,
 * 1e-12 widens a 90° cap by about 6 µm and a cap of radius near 0 by at most about 9 m.
 */
const CAP_EPSILON = 1e-12;

const RAD = Math.PI / 180;

export interface Marker {
  readonly event: HistoricalEvent;
  readonly lon: number;
  readonly lat: number;
  /** Events this marker hides (PRD-EVT-04): the rest of its density cell, and every cell past `MAX_MARKERS` or skipped by the world-view balance that folds into it. */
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
  /** Unit vector of each event on the sphere, for the cap test. */
  private readonly ux: Float64Array;
  private readonly uy: Float64Array;
  private readonly uz: Float64Array;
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
    this.ux = new Float64Array(n);
    this.uy = new Float64Array(n);
    this.uz = new Float64Array(n);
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
      [this.ux[i], this.uy[i], this.uz[i]] = unitVector(lon, lat);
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
    const cap = q.cap ? `${q.cap.lon},${q.cap.lat},${q.cap.radius}` : '-';
    const key = `${q.t}|${q.span}|${q.bbox.join(',')}|${q.zoom}|${cap}`;
    const hit = this.memo.get(key);
    if (hit) return hit;

    const focus = focusWindow(q.t, q.span);
    const view = splitBbox(q.bbox);
    const markers = this.markers(focus, q.span / 2, view, q.zoom, q.cap);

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

  private markers(focus: Interval, maxPrecision: number, view: Bbox[], zoom: number, cap: Cap | undefined): Marker[] {
    const index = this.index;
    if (!index) return [];
    const { seen, start, end, precision, minZoom, lon, lat, mercY, ranked, ux, uy, uz } = this;
    const stamp = ++this.stamp;
    // The filter marks each hit and rejects it, so a world view does not build a 50,000-item result array.
    // With a cap, only hits inside it are marked, so `visible` below never sees the far side of the globe.
    let mark = (i: number) => {
      seen[i] = stamp;
      return false;
    };
    if (cap) {
      const [cx, cy, cz] = unitVector(cap.lon, cap.lat);
      const minDot = Math.cos(cap.radius * RAD) - CAP_EPSILON;
      mark = (i: number) => {
        if (ux[i] * cx + uy[i] * cy + uz[i] * cz >= minDot) seen[i] = stamp;
        return false;
      };
    }
    for (const [w, s, e, n] of view) index.search(w, s, e, n, mark);

    /** In view (bbox and cap), meets the focus window (half-open), and dated at most to half the window (PRD-EVT-03). */
    const visible = (i: number) =>
      seen[i] === stamp && start[i] < focus.end && focus.start < end[i] && precision[i] <= maxPrecision;

    const across = cellsAcross(zoom);
    if (zoom < BALANCE_BELOW_ZOOM) return this.balanced(visible, across, zoom);
    const cells = new Map<number, DraftMarker>();
    const markers: DraftMarker[] = [];
    /** `ranked` index of each marker in `markers`, for its unit vector. */
    const at: number[] = [];
    let held = false;

    // `ranked` is in rank order, so the first event placed in a cell is the best one there, and the
    // first MAX_MARKERS cells placed are the best-ranked cell winners.
    // A future domain filter belongs in `visible`, so the limit counts only events that pass it (#115).
    for (let i = 0; i < ranked.length; i++) {
      if (!visible(i)) continue;
      if (minZoom[i] > zoom) {
        held = true;
        continue;
      }
      const cell = cellOf(lon[i], mercY[i], across);
      const m = cells.get(cell);
      if (m) m.hidden++;
      else if (markers.length < MAX_MARKERS) {
        const marker = { event: ranked[i], lon: lon[i], lat: lat[i], hidden: 0 };
        cells.set(cell, marker);
        markers.push(marker);
        at.push(i);
      } else {
        // Past the limit, the cell folds into the nearest kept marker on the sphere: the largest dot
        // product of unit vectors. Kept markers are scanned in rank order and only a strictly larger dot
        // replaces the pick, so a tie goes to the better-ranked marker. Later events in the cell follow it.
        let best = 0;
        let bestDot = -Infinity;
        for (let k = 0; k < markers.length; k++) {
          const j = at[k];
          const dot = ux[i] * ux[j] + uy[i] * uy[j] + uz[i] * uz[j];
          if (dot > bestDot) {
            bestDot = dot;
            best = k;
          }
        }
        const nearest = markers[best];
        nearest.hidden++;
        cells.set(cell, nearest);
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

  /**
   * The world view below `BALANCE_BELOW_ZOOM` (#126). It returns as many markers as the path above,
   * from the same candidates: every disclosed cell's best event in rank order and, only when fewer than
   * `MIN_MARKERS` cells are disclosed (when the fill to 12 runs), the best held event of every free cell
   * in rank order. With 12 or more disclosed cells no event shows above its `minZoom`. Pass 1 keeps a candidate while its region and its domain are both
   * under their caps; pass 2 fills any slot left with the skipped candidates in the same order, so a view
   * with one region or one domain gives the rank-only result. Every disclosed cell not kept folds into
   * the nearest kept marker, as past the 14-marker limit. Held events join no halo.
   */
  private balanced(visible: (i: number) => boolean, across: number, zoom: number): DraftMarker[] {
    const { minZoom, lon, lat, mercY, ranked, ux, uy, uz } = this;
    /** Pool position of each cell that has a candidate. */
    const cellAt = new Map<number, number>();
    /** Candidates as `ranked` indices, in pool order. */
    const pool: number[] = [];
    /** Disclosed events in each candidate's cell besides the candidate. */
    const members: number[] = [];
    let held = false;
    for (let i = 0; i < ranked.length; i++) {
      if (!visible(i)) continue;
      if (minZoom[i] > zoom) {
        held = true;
        continue;
      }
      const cell = cellOf(lon[i], mercY[i], across);
      const k = cellAt.get(cell);
      if (k === undefined) {
        cellAt.set(cell, pool.length);
        pool.push(i);
        members.push(0);
      } else members[k]++;
    }
    const disclosed = pool.length;
    // Held events are candidates only where the fill to 12 would show them, so this scan runs only then.
    if (held && disclosed < MIN_MARKERS) {
      for (let i = 0; i < ranked.length; i++) {
        if (minZoom[i] <= zoom || !visible(i)) continue;
        const cell = cellOf(lon[i], mercY[i], across);
        if (cellAt.has(cell)) continue;
        cellAt.set(cell, pool.length);
        pool.push(i);
        members.push(0);
      }
    }
    // The count of the path above: the limit when 12 or more cells are disclosed, else the fill to 12.
    const n = disclosed >= MIN_MARKERS ? Math.min(MAX_MARKERS, disclosed) : Math.min(MIN_MARKERS, pool.length);
    if (n === 0) return [];
    // Integer arithmetic, so 30% of 10 is exactly 3.
    const regionCap = Math.max(1, Math.floor((n * REGION_SHARE_PERCENT) / 100));
    const domainCap = Math.max(1, Math.floor((n * DOMAIN_SHARE_PERCENT) / 100));
    const regions = new Map<string, number>();
    const domains = new Map<string, number>();
    const kept = new Uint8Array(pool.length);
    let count = 0;
    for (let k = 0; k < pool.length && count < n; k++) {
      const { region, domain } = ranked[pool[k]];
      const r = regions.get(region) ?? 0;
      const d = domains.get(domain) ?? 0;
      if (r >= regionCap || d >= domainCap) continue;
      regions.set(region, r + 1);
      domains.set(domain, d + 1);
      kept[k] = 1;
      count++;
    }
    for (let k = 0; k < pool.length && count < n; k++) {
      if (kept[k]) continue;
      kept[k] = 1;
      count++;
    }

    // `ranked` order is rank order, so sorting the kept indices puts the markers in rank order.
    const keep: number[] = [];
    for (let k = 0; k < pool.length; k++) if (kept[k]) keep.push(k);
    keep.sort((x, y) => pool[x] - pool[y]);
    const markers: DraftMarker[] = keep.map((k) => {
      const i = pool[k];
      return { event: ranked[i], lon: lon[i], lat: lat[i], hidden: members[k] };
    });
    // Only disclosed cells fold. The tie rule is the one past the limit: kept markers are scanned in
    // rank order and only a strictly larger dot product replaces the pick.
    for (let k = 0; k < disclosed; k++) {
      if (kept[k]) continue;
      const i = pool[k];
      let best = 0;
      let bestDot = -Infinity;
      for (let m = 0; m < keep.length; m++) {
        const j = pool[keep[m]];
        const dot = ux[i] * ux[j] + uy[i] * uy[j] + uz[i] * uz[j];
        if (dot > bestDot) {
          bestDot = dot;
          best = m;
        }
      }
      markers[best].hidden += 1 + members[k];
    }
    return markers;
  }
}

/** The point on the unit sphere at a longitude and latitude in degrees. */
function unitVector(lon: number, lat: number): [number, number, number] {
  const cosLat = Math.cos(lat * RAD);
  return [cosLat * Math.cos(lon * RAD), cosLat * Math.sin(lon * RAD), Math.sin(lat * RAD)];
}

function checkQuery({ t, span, bbox, zoom, cap }: ViewQuery): void {
  if (!Number.isFinite(t)) throw new RangeError(`Query needle must be finite: ${t}`);
  if (!Number.isFinite(span) || span <= 0) throw new RangeError(`Query window must be finite and positive: ${span}`);
  if (!Number.isFinite(zoom) || zoom < 0) throw new RangeError(`Query zoom must be finite and not negative: ${zoom}`);
  if (bbox.length !== 4 || !bbox.every(Number.isFinite) || bbox[1] > bbox[3]) {
    throw new RangeError(`Query bbox must be four finite numbers with south <= north: ${bbox.join(',')}`);
  }
  if (cap && !(Number.isFinite(cap.lon) && Math.abs(cap.lat) <= 90 && cap.radius >= 0 && cap.radius <= 180)) {
    throw new RangeError(`Query cap must have a finite centre, latitude -90..90 and radius 0..180: ${cap.lon},${cap.lat},${cap.radius}`);
  }
}
