/**
 * The spatiotemporal query core (design 3.7). Pure: no DOM, no MapLibre, no JS Date (INV-2).
 *
 * Given the needle, the timeline window, the map bbox, the map zoom, on the globe the horizon cap,
 * and the macro-region under the map centre, it returns the event markers to draw and the "here"
 * and "meanwhile" lists (#149). Each marker carries the number of events the density limit hides
 * behind it.
 * Time inputs decide only the time filter and map inputs only the spatial filter (INV-1).
 */
import Flatbush from 'flatbush';
import { DOMAINS, REGIONS, VERIFIED_STATUSES, intervalEnd, type HistoricalEvent, type Region } from '@diorama/schema';
import { HISTORY_START, type Interval, type Year } from '@diorama/time';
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

/** The "here" and "meanwhile" lists hold at most this many rows each (design 3.7, #149). */
export const LIST_ROWS = 10;

/** No region holds more than this many "meanwhile" rows: half of `LIST_ROWS`, rounded up (AC-7). */
export const LIST_REGION_CAP = Math.ceil(LIST_ROWS / 2);

/** Each list keeps at least `min(LIST_MIN_DOMAINS, available)` domains when its candidates allow (PRD-MWA-03). */
export const LIST_MIN_DOMAINS = 5;

/**
 * Below this zoom the area of interest is the macro-region under the map centre, in either projection;
 * from it, the view (design 2 "Meanwhile", AC-19). The same value as `BALANCE_BELOW_ZOOM`, another rule.
 */
export const REGION_AREA_BELOW_ZOOM = 3;

export type { Region };

const REGION_INDEX = new Map<string, number>(REGIONS.map((r, k) => [r, k]));
const DOMAIN_INDEX = new Map<string, number>(DOMAINS.map((d, k) => [d, k]));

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
  /**
   * The macro-region under the map centre, from `regionAt` (#148). Read only below
   * `REGION_AREA_BELOW_ZOOM`; there, without it, both lists are empty and `area` is null.
   * Before `HISTORY_START` it is never read: the date has no events and a modern region means nothing there (#272).
   */
  region?: Region | null;
  /**
   * "Verified only" (#156, design 3.3): keep only events whose `verification` is `reviewed` or
   * `cross-checked`. The filter is part of the test every marker and list row passes, so it applies before
   * the density grid, the marker limits, the world-view balance, the fill to 12 and both lists, and halos
   * count only events that pass it. Absent or false: every event.
   */
  verified?: boolean;
}

export { VERIFIED_STATUSES };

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

/** A row of the "here" or "meanwhile" list. */
export interface ListRow {
  readonly event: HistoricalEvent;
  readonly lon: number;
  readonly lat: number;
}

/** Where "here" is: the centre's macro-region below `REGION_AREA_BELOW_ZOOM`, else the view (bbox, and cap on the globe). */
export type AreaOfInterest = { readonly kind: 'region'; readonly region: Region } | { readonly kind: 'view' };

export interface QueryResult {
  /** The slice of time whose events are on the map. Depends only on `t` and `span`. */
  focus: Interval;
  /** The bbox split at the antimeridian. Depends only on `bbox`. */
  view: readonly Bbox[];
  /** Markers in rank order, best first. */
  markers: readonly Marker[];
  /** Null only below `REGION_AREA_BELOW_ZOOM` when the query gives no region. */
  area: AreaOfInterest | null;
  /** Events in the area of interest: at most `LIST_ROWS`, in rank order. They ignore `minZoom` and the marker limits. */
  here: readonly ListRow[];
  /** Events outside it: at most `LIST_ROWS`, at most `LIST_REGION_CAP` per region, in rank order. */
  meanwhile: readonly ListRow[];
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

/**
 * The subject of an event told country by country (#347): the English title without a leading year and without
 * `in <Place>`, so `2020 COVID-19 pandemic in Serbia` gives `covid-19 pandemic`. Null when the title has no such form,
 * and for a subject of one word: `War in Darfur` and `War in Abkhazia` are different wars.
 */
export function placeSubject(title: string | undefined): string | null {
  const subject = title && /^(?:\d{4} )?(.+?) in (?:the )?\p{Lu}/u.exec(title)?.[1].toLowerCase();
  return subject && subject.includes(' ') ? subject : null;
}

/** The subject number of each event, or -1. An event titled exactly like a subject belongs to it. */
function subjectNumbers(events: readonly HistoricalEvent[]): Int32Array {
  const numbers = new Map<string, number>();
  const subjects = events.map((e) => placeSubject(e.title.en));
  for (const s of subjects) if (s !== null && !numbers.has(s)) numbers.set(s, numbers.size);
  return Int32Array.from(events, (e, i) => numbers.get(subjects[i] ?? e.title.en?.toLowerCase() ?? '') ?? -1);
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
  /** Position of each event's region in `REGIONS` and of its domain in `DOMAINS`, for the lists. */
  private readonly regionIx: Uint8Array;
  private readonly domainIx: Uint8Array;
  /** The subject of an event told country by country, or -1 (`placeSubject`), for the world view. */
  private readonly subject: Int32Array;
  /** 1 when the event passes "verified only" (#156), else 0. */
  private readonly verified: Uint8Array;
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
    this.regionIx = new Uint8Array(n);
    this.domainIx = new Uint8Array(n);
    this.subject = subjectNumbers(this.ranked);
    this.verified = new Uint8Array(n);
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
      this.regionIx[i] = indexOf(REGION_INDEX, e.region, 'region', e.id);
      this.domainIx[i] = indexOf(DOMAIN_INDEX, e.domain, 'domain', e.id);
      this.verified[i] = VERIFIED_STATUSES.includes(e.verification) ? 1 : 0;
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
    // From zoom 3 the region plays no part, so it stays out of the key and a region change still hits the memo.
    const byRegion = q.zoom < REGION_AREA_BELOW_ZOOM;
    const region = byRegion ? (q.region ?? null) : null;
    const verified = q.verified === true;
    const key = `${q.t}|${q.span}|${q.bbox.join(',')}|${q.zoom}|${cap}|${byRegion ? (region ?? 'none') : '-'}|${verified ? 'v' : '-'}`;
    const hit = this.memo.get(key);
    if (hit) return hit;

    const focus = focusWindow(q.t, q.span);
    const view = splitBbox(q.bbox);
    // Before 3400 BCE no event exists, and the map may show a plate-model reconstruction whose centre is no modern place:
    // a region taken from the 0.5 degree grid would name the wrong land. So there is no area and the lists are empty (#272).
    const deep = q.t < HISTORY_START;
    const area: AreaOfInterest | null = deep ? null : byRegion ? (region ? { kind: 'region', region } : null) : { kind: 'view' };
    let markers: DraftMarker[] = [];
    let lists: { here: ListRow[]; meanwhile: ListRow[] } = { here: [], meanwhile: [] };
    if (this.index) {
      const stamp = this.markView(this.index, view, q.cap);
      const passes = this.passes(focus, q.span / 2, verified);
      markers = this.markers(passes, stamp, q.zoom);
      if (area) lists = this.lists(passes, stamp, area);
    }

    // A memoized result is shared by every caller that asks the same query, so no part of it can change.
    for (const m of markers) Object.freeze(m);
    for (const row of lists.here) Object.freeze(row);
    for (const row of lists.meanwhile) Object.freeze(row);
    const result: QueryResult = Object.freeze({
      focus: Object.freeze(focus),
      view: Object.freeze(view.map((b) => Object.freeze(b))),
      markers: Object.freeze(markers),
      area: area && Object.freeze(area),
      here: Object.freeze(lists.here),
      meanwhile: Object.freeze(lists.meanwhile),
    });
    if (this.memo.size >= MEMO_SIZE) this.memo.delete(this.memo.keys().next().value as string);
    this.memo.set(key, result);
    return result;
  }

  /**
   * Marks every event inside the view (the bbox and, on the globe, the cap) with a new stamp and
   * returns it: `seen[i] === stamp` then means event i is in view.
   */
  private markView(index: Flatbush, view: Bbox[], cap: Cap | undefined): number {
    const { seen, ux, uy, uz } = this;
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
    return stamp;
  }

  /**
   * The test every marker and every list row passes, wherever it is: it meets the focus window
   * (half-open), is dated at most to half the window (PRD-EVT-03) and, with "verified only" (#156), is
   * `reviewed` or `cross-checked`. The filter lives here, so it applies before the marker limits and before
   * both lists; its flag joins the memo key in `query`. Off, the test is the unfiltered one, unchanged.
   */
  private passes(focus: Interval, maxPrecision: number, verifiedOnly: boolean): (i: number) => boolean {
    const { start, end, precision, verified } = this;
    if (verifiedOnly) return (i) => verified[i] === 1 && start[i] < focus.end && focus.start < end[i] && precision[i] <= maxPrecision;
    return (i) => start[i] < focus.end && focus.start < end[i] && precision[i] <= maxPrecision;
  }

  private markers(passes: (i: number) => boolean, stamp: number, zoom: number): DraftMarker[] {
    const { seen, minZoom, lon, lat, mercY, ranked, ux, uy, uz } = this;
    /** In view (bbox and cap) and passes the time and precision test. */
    const visible = (i: number) => seen[i] === stamp && passes(i);

    const across = cellsAcross(zoom);
    if (zoom < BALANCE_BELOW_ZOOM) return this.balanced(visible, across, zoom);
    const cells = new Map<number, DraftMarker>();
    const markers: DraftMarker[] = [];
    /** `ranked` index of each marker in `markers`, for its unit vector. */
    const at: number[] = [];
    let held = false;

    // `ranked` is in rank order, so the first event placed in a cell is the best one there, and the
    // first MAX_MARKERS cells placed are the best-ranked cell winners.
    // Layer filters ("verified only", #156; a future domain filter) live in `passes`, so the limit counts only events that pass them (#115).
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
   * in rank order. With 12 or more disclosed candidates no event shows above its `minZoom`. Pass 1 keeps a candidate while its region and its domain are both
   * under their caps; pass 2 fills any slot left with the skipped candidates in the same order, so a view
   * with one region or one domain gives the rank-only result. Every disclosed cell not kept folds into
   * the nearest kept marker, as past the 14-marker limit. Held events join no halo.
   * A subject told country by country takes at most one candidate: its best in a cell that has none yet (#347). The others leave their cell to the next
   * event there. So the candidates can be fewer than the disclosed cells: held events then fill up to `MIN_MARKERS`, and
   * the view holds fewer markers when they run out. A disclosed repeat still counts as hidden.
   */
  private balanced(visible: (i: number) => boolean, across: number, zoom: number): DraftMarker[] {
    const { minZoom, lon, lat, mercY, ranked, subject, ux, uy, uz } = this;
    /** Subjects that have their candidate. */
    const told = new Set<number>();
    /** Disclosed events that repeat a subject in a cell without a candidate yet. */
    const repeats: number[] = [];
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
      if (k !== undefined) members[k]++;
      else if (told.has(subject[i])) repeats.push(i);
      else {
        if (subject[i] >= 0) told.add(subject[i]);
        cellAt.set(cell, pool.length);
        pool.push(i);
        members.push(0);
      }
    }
    const disclosed = pool.length;
    // Held events are candidates only where the fill to 12 would show them, so this scan runs only then.
    if (held && disclosed < MIN_MARKERS) {
      for (let i = 0; i < ranked.length; i++) {
        if (minZoom[i] <= zoom || !visible(i)) continue;
        const cell = cellOf(lon[i], mercY[i], across);
        if (cellAt.has(cell) || told.has(subject[i])) continue;
        if (subject[i] >= 0) told.add(subject[i]);
        cellAt.set(cell, pool.length);
        pool.push(i);
        members.push(0);
      }
    }
    // The count of the path above: the limit with 12 or more disclosed candidates, else the fill to 12. Repeated subjects (#347) are no candidates.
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
    // The tie rule is the one past the limit: kept markers are scanned in rank order and only a strictly
    // larger dot product replaces the pick.
    const fold = (i: number, events: number) => {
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
      markers[best].hidden += events;
    };
    // Only disclosed cells fold, and disclosed events that repeat a subject.
    for (let k = 0; k < disclosed; k++) if (!kept[k]) fold(pool[k], 1 + members[k]);
    for (const i of repeats) fold(i, 1);
    return markers;
  }

  /**
   * The "here" and "meanwhile" lists (design 3.7, #149). A candidate passes the time and precision test;
   * `minZoom`, the density grid and the marker limits play no part. "Here" takes the candidates in the
   * area of interest, "meanwhile" every other one, anywhere on Earth.
   * - Here: the first `LIST_ROWS` in rank order.
   * - Meanwhile: round-robin over the regions. Round k takes each region's k-th best candidate, the round in
   *   rank order, until `LIST_ROWS` rows; at most `LIST_REGION_CAP` rounds, so no region holds more rows.
   * Then each list runs the domain pass (`domainPass`), and is returned in rank order.
   * One pass over `ranked` reads typed arrays only and keeps bounded buffers: the first rows of "here",
   * the best `LIST_REGION_CAP` candidates of each region, and the best candidate of each domain ("here")
   * or of each region and domain ("meanwhile") for the swaps. The best one is enough: a swap brings in a
   * domain the list lacks, and among candidates of one region and domain the better-ranked one always wins.
   */
  private lists(passes: (i: number) => boolean, stamp: number, area: AreaOfInterest): { here: ListRow[]; meanwhile: ListRow[] } {
    const { ranked, seen, regionIx, domainIx } = this;
    const regionCount = REGIONS.length;
    const domainCount = DOMAINS.length;
    const centre = area.kind === 'region' ? (REGION_INDEX.get(area.region) as number) : -1;
    const here: number[] = [];
    const hereSwaps = new Int32Array(domainCount).fill(-1);
    let hereDomains = 0;
    const buckets: number[][] = Array.from({ length: regionCount }, () => []);
    const awaySwaps = new Int32Array(regionCount * domainCount).fill(-1);
    let awayDomains = 0;
    for (let i = 0; i < ranked.length; i++) {
      if (!passes(i)) continue;
      const r = regionIx[i];
      const d = domainIx[i];
      if (centre >= 0 ? r === centre : seen[i] === stamp) {
        if (here.length < LIST_ROWS) here.push(i);
        if (hereSwaps[d] < 0) {
          hereSwaps[d] = i;
          hereDomains |= 1 << d;
        }
      } else {
        const bucket = buckets[r];
        if (bucket.length < LIST_REGION_CAP) bucket.push(i);
        const slot = r * domainCount + d;
        if (awaySwaps[slot] < 0) {
          awaySwaps[slot] = i;
          awayDomains |= 1 << d;
        }
      }
    }

    const away: number[] = [];
    for (let k = 0; k < LIST_REGION_CAP && away.length < LIST_ROWS; k++) {
      const round: number[] = [];
      for (const bucket of buckets) if (k < bucket.length) round.push(bucket[k]);
      // `ranked` order is rank order, so sorting indices sorts by rank.
      round.sort((x, y) => x - y);
      for (const i of round) {
        if (away.length >= LIST_ROWS) break;
        away.push(i);
      }
    }

    domainPass(here, swapsOf(hereSwaps), Math.min(LIST_MIN_DOMAINS, bitCount(hereDomains)), domainIx, null);
    domainPass(away, swapsOf(awaySwaps), Math.min(LIST_MIN_DOMAINS, bitCount(awayDomains)), domainIx, regionIx);
    const row = (i: number): ListRow => ({ event: ranked[i], lon: this.lon[i], lat: this.lat[i] });
    return { here: here.sort((x, y) => x - y).map(row), meanwhile: away.sort((x, y) => x - y).map(row) };
  }
}

/** The position of an event's region or domain; an unknown slug is a data error, never a silent default. */
function indexOf(table: Map<string, number>, slug: string, what: string, id: string): number {
  const k = table.get(slug);
  if (k === undefined) throw new RangeError(`Event ${id} has an unknown ${what}: ${slug}`);
  return k;
}

/** The swap candidates that are set, best rank first. */
function swapsOf(slots: Int32Array): number[] {
  const out: number[] = [];
  for (const i of slots) if (i >= 0) out.push(i);
  return out.sort((x, y) => x - y);
}

function bitCount(mask: number): number {
  let n = 0;
  for (let m = mask; m; m &= m - 1) n++;
  return n;
}

/**
 * The domain pass of a list (design 3.7, PRD-MWA-03). While the list holds fewer than `target` domains,
 * the best-ranked swap candidate of a missing domain replaces the lowest-ranked row whose domain the list
 * holds twice or more. With `regionIx` ("meanwhile"), a swap also keeps every region at `LIST_REGION_CAP`
 * rows or fewer and never takes a region's last row. Each swap adds one domain and removes none, so the
 * pass ends; it stops early when no pair qualifies. `list` and `swaps` are `ranked` indices.
 */
function domainPass(list: number[], swaps: readonly number[], target: number, domainIx: Uint8Array, regionIx: Uint8Array | null): void {
  const perDomain = new Uint8Array(DOMAINS.length);
  const perRegion = new Uint8Array(REGIONS.length);
  let domains = 0;
  for (const i of list) {
    if (perDomain[domainIx[i]]++ === 0) domains++;
    if (regionIx) perRegion[regionIx[i]]++;
  }
  while (domains < target) {
    let swapped = false;
    for (const c of swaps) {
      if (perDomain[domainIx[c]] > 0) continue;
      let out = -1;
      for (let k = 0; k < list.length; k++) {
        const o = list[k];
        if (perDomain[domainIx[o]] < 2) continue;
        if (regionIx && regionIx[o] !== regionIx[c] && (perRegion[regionIx[o]] < 2 || perRegion[regionIx[c]] >= LIST_REGION_CAP)) continue;
        if (out < 0 || o > list[out]) out = k;
      }
      if (out < 0) continue;
      const o = list[out];
      perDomain[domainIx[o]]--;
      perDomain[domainIx[c]]++;
      if (regionIx) {
        perRegion[regionIx[o]]--;
        perRegion[regionIx[c]]++;
      }
      list[out] = c;
      domains++;
      swapped = true;
      break;
    }
    if (!swapped) break;
  }
}

/** The point on the unit sphere at a longitude and latitude in degrees. */
function unitVector(lon: number, lat: number): [number, number, number] {
  const cosLat = Math.cos(lat * RAD);
  return [cosLat * Math.cos(lon * RAD), cosLat * Math.sin(lon * RAD), Math.sin(lat * RAD)];
}

function checkQuery({ t, span, bbox, zoom, cap, region }: ViewQuery): void {
  if (!Number.isFinite(t)) throw new RangeError(`Query needle must be finite: ${t}`);
  if (!Number.isFinite(span) || span <= 0) throw new RangeError(`Query window must be finite and positive: ${span}`);
  if (!Number.isFinite(zoom) || zoom < 0) throw new RangeError(`Query zoom must be finite and not negative: ${zoom}`);
  if (bbox.length !== 4 || !bbox.every(Number.isFinite) || bbox[1] > bbox[3]) {
    throw new RangeError(`Query bbox must be four finite numbers with south <= north: ${bbox.join(',')}`);
  }
  if (cap && !(Number.isFinite(cap.lon) && Math.abs(cap.lat) <= 90 && cap.radius >= 0 && cap.radius <= 180)) {
    throw new RangeError(`Query cap must have a finite centre, latitude -90..90 and radius 0..180: ${cap.lon},${cap.lat},${cap.radius}`);
  }
  if (region != null && !REGION_INDEX.has(region)) throw new RangeError(`Query region must be a macro-region slug: ${String(region)}`);
}
