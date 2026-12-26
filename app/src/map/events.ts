/**
 * Event markers on the map (#56, design 2 "Opening" and "Zooming in", 3.7, 3.10).
 *
 * The engine worker answers numbered queries (`app/src/data/`); this file turns the camera, the date and
 * the language into those queries and draws the newest reply:
 * - one GeoJSON source, `events`, with no MapLibre clustering: the engine's 128 px density grid already
 *   leaves one marker per cell, and a second clustering would fight its relevance order;
 * - three layers: a halo sized by the hidden count and the dot, the last two layers of the style, and an
 *   italic title. The title layer sits directly under the shown polity names, so polity names win label
 *   collisions and an event title that collides is left out while its dot stays (the #56 review
 *   condition: event titles must not push polity names off at low zoom). Without polity names on the
 *   map it sits under the halo;
 * - `setData` runs only when the drawn list changes, so most scrub steps leave MapLibre alone;
 * - `setData` waits while the source still reloads tiles for the previous draw, and the newest reply wins
 *   (`EventLayer.apply`).
 *
 * Titles are raw text (`'` stays `'`, AC-25). A title in another language than the reader's gets the
 * design 3.10 marker (" EN", " MUL"). An event with no label, or with a character the shipped label
 * fonts do not cover, is a dot with no title; the map never shows a QID.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { ExpressionSpecification, GeoJSONSourceSpecification, LayerSpecification } from 'maplibre-gl';
import { REGION_AREA_BELOW_ZOOM } from '@diorama/engine';
import { regionAt, type RegionLookup } from '@diorama/schema';
import type { Interval } from '@diorama/time';
import type { Lang } from '../state/lang';
import { startEngine, type EngineClient } from '../data/client';
import type { PaneEngine } from './panes';
import { reportCentreRegion } from '../data/dress';
import { provideRegionRetry } from '../data/eventLoad';
import { reportRegionGrid } from '../data/lists';
import { provideLookup, withdrawLookup } from '../data/lookup';
import { loadRegionGrid } from '../data/regionGrid';
import type { EventQuery, LoadOut, MarkerOut, Reply } from '../data/protocol';
import { DATA_ROOT } from './eras';
import { coveredByLabelFont } from './fonts';
import { PLACE_LAYER_ORDER } from './places';
import { EVENT_LABEL_FONT, EVENT_LABEL_LAYER, FALLBACK_MARKER_COLOUR, POLITY_LAYERS } from './style';
import { withVisibility } from './shown';
import { throttleLatest, type Throttled } from './timing';

export const EVENT_SOURCE = 'events';
export const EVENT_LAYERS = { halo: 'event-halo', dot: 'event-dot', label: EVENT_LABEL_LAYER } as const;
/** The event layers in the order `eventLayers` gives them. */
export const EVENT_LAYER_ORDER: readonly string[] = [EVENT_LAYERS.halo, EVENT_LAYERS.dot, EVENT_LAYERS.label];
/**
 * The ring around the selected event (#57, `items.ts`): its own source and layer, kept above the dots by
 * `EventLayer.keepOnTop`, which owns the order of the layers at the top of the style.
 */
export const ITEM_SOURCE = 'selected-item';
export const ITEM_LAYER = 'selected-item';
/** The dot's radius in px; a click reaches it a little beyond (`items.ts`). */
export const DOT_RADIUS = 4.2;

/** The hemisphere facing the camera, in degrees of arc from the centre (the globe `cap`). */
export const HORIZON_DEG = 90;

const DOT_INK = '#2b2621';
const PAPER = '#fbf8f1';

/** Halo radius in px: `7 + min(8, 1.5 · ln(1 + hidden))`, the spike's rule (PRD-EVT-04). */
export function haloRadius(): ExpressionSpecification {
  return ['+', 7, ['min', 8, ['*', 1.5, ['ln', ['+', 1, ['get', 'hidden']]]]]];
}

/** The title, followed by the smaller, lighter language marker when it is a fallback (design 3.10). */
export function eventLabelText(): ExpressionSpecification {
  return ['case', ['has', 'marker'],
    ['format', ['get', 'title'], {}, ['get', 'marker'], { 'font-scale': 0.75, 'text-color': FALLBACK_MARKER_COLOUR }],
    ['get', 'title']];
}

export function eventSource(): GeoJSONSourceSpecification {
  return { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, cluster: false };
}

export function eventLayers(): LayerSpecification[] {
  return [
    {
      id: EVENT_LAYERS.halo,
      type: 'circle',
      source: EVENT_SOURCE,
      filter: ['>', ['get', 'hidden'], 0],
      paint: { 'circle-radius': haloRadius(), 'circle-color': 'rgba(180, 71, 47, 0.16)' },
    },
    {
      id: EVENT_LAYERS.dot,
      type: 'circle',
      source: EVENT_SOURCE,
      // Circles face the viewer (the default `viewport` alignment): flat on the globe, a dot near the limb
      // would shrink to a sliver while its title still shows.
      paint: { 'circle-radius': DOT_RADIUS, 'circle-color': DOT_INK, 'circle-stroke-color': PAPER, 'circle-stroke-width': 1.5 },
    },
    {
      id: EVENT_LAYERS.label,
      type: 'symbol',
      source: EVENT_SOURCE,
      filter: ['has', 'title'],
      layout: {
        'text-field': eventLabelText(),
        'text-font': [EVENT_LABEL_FONT],
        'text-size': 11.5,
        // Right of the dot when there is room, else left of it.
        'text-variable-anchor': ['left', 'right'],
        'text-radial-offset': 0.9,
        'text-justify': 'auto',
        'text-max-width': 14,
        // Better-ranked titles are placed first and win label collisions.
        'symbol-sort-key': ['get', 'rank'],
      },
      paint: { 'text-color': DOT_INK, 'text-halo-color': 'rgba(251, 248, 241, 0.9)', 'text-halo-width': 1.4 },
    },
  ];
}

export interface EventFeatureProps {
  id: string;
  hidden: number;
  /** Position in the reply, which is rank order: 0 is the best-ranked marker. */
  rank: number;
  /** The raw title; absent when the event has no label or the label fonts do not cover it. */
  title?: string;
  /** " EN", " MUL", ... after a title in another language than the reader's. */
  marker?: string;
  /** The event's place, when it has one (#58 M1). */
  placeId?: string;
}

export interface EventFeatureCollection {
  type: 'FeatureCollection';
  features: { type: 'Feature'; id: number; geometry: { type: 'Point'; coordinates: [number, number] }; properties: EventFeatureProps }[];
}

/** The language marker after a fallback title: " EN", " MUL", " ZH" (design 3.10). */
export function fallbackMarker(titleLang: string): string {
  return ` ${titleLang.toUpperCase()}`;
}

/** The reply's markers as map features. */
export function markerFeatures(markers: readonly MarkerOut[]): EventFeatureCollection {
  return {
    type: 'FeatureCollection',
    features: markers.map((m, rank) => {
      const properties: EventFeatureProps = { id: m.id, hidden: m.hidden, rank };
      if (m.placeId !== null) properties.placeId = m.placeId;
      if (m.title !== null) {
        const marker = m.fallback && m.titleLang ? fallbackMarker(m.titleLang) : undefined;
        if (coveredByLabelFont(m.title + (marker ?? ''))) {
          properties.title = m.title;
          if (marker) properties.marker = marker;
        }
      }
      return { type: 'Feature', id: rank, geometry: { type: 'Point', coordinates: [m.lon, m.lat] }, properties };
    }),
  };
}

/** What the map draws from a reply. Two replies with the same key draw the same thing. */
export function drawnKey(markers: readonly MarkerOut[]): string {
  return JSON.stringify(markers.map((m) => [m.id, m.lon, m.lat, m.hidden, m.title, m.fallback ? m.titleLang : null, m.placeId]));
}

/** What the page reads from the camera. */
export interface CameraView {
  projection: 'globe' | 'mercator';
  /** `[west, south, east, north]` from `map.getBounds()`. */
  bounds: readonly [number, number, number, number];
  center: { lng: number; lat: number };
  zoom: number;
  /** On the globe, the angular radius of the visible disc in degrees: at most 90, less for a camera close to the globe. */
  horizon?: number;
  /** On the globe, the poles on the visible side and on screen. */
  poles?: { north: boolean; south: boolean };
}

const clampLat = (lat: number) => Math.max(-90, Math.min(90, lat));

/**
 * The engine query for a camera, a date and a language.
 * - The region (#154, design 3.7): below `REGION_AREA_BELOW_ZOOM`, the macro-region under the centre from
 *   `grid` (#148); null from that zoom, where the engine ignores it, and null without a grid. Never a guess.
 * - Flat: the bounds, and no cap.
 * - Globe: the visible disc as the cap (`horizon`, else the hemisphere facing the camera), so the far
 *   side never takes a cell or a filler slot, and no title is drawn past the limb. A pole on screen
 *   widens the bbox to every longitude and to ±90°, so events above 85.05°, which the engine indexes in
 *   plain longitude and latitude, are found.
 */
export function cameraQuery(view: CameraView, t: number, span: number, lang: Lang, grid: RegionLookup | null = null, verified = false): EventQuery {
  let [w, s, e, n] = view.bounds;
  s = clampLat(s);
  n = clampLat(n);
  const zoom = Math.max(0, view.zoom);
  const region = grid && zoom < REGION_AREA_BELOW_ZOOM ? regionAt(grid, view.center.lng, clampLat(view.center.lat)) : null;
  // "Verified only" (#156) is sent only when on, so the default query is the one sent before it existed.
  const filter = verified ? { verified: true } : {};
  if (view.projection !== 'globe') return { t, span, bbox: [w, s, e, n], zoom, cap: null, lang, region, ...filter };
  if (view.poles?.north) [w, e, n] = [-180, 180, 90];
  if (view.poles?.south) [w, e, s] = [-180, 180, -90];
  return { t, span, bbox: [w, s, e, n], zoom, cap: { lon: view.center.lng, lat: clampLat(view.center.lat), radius: view.horizon ?? HORIZON_DEG }, lang, region, ...filter };
}

/** The part of the MapLibre map the event layer uses, so tests can pass a fake. */
export interface EventMap {
  addSource(id: string, source: GeoJSONSourceSpecification): unknown;
  getSource(id: string): unknown;
  removeSource(id: string): unknown;
  addLayer(layer: LayerSpecification): unknown;
  getLayer(id: string): unknown;
  removeLayer(id: string): unknown;
  moveLayer(id: string, before?: string): unknown;
  getLayersOrder(): string[];
  on(type: string, listener: (event?: SourceEvent) => void): unknown;
  off(type: string, listener: (event?: SourceEvent) => void): unknown;
  /**
   * True when the source has no worker data update in flight and every tile in view is loaded or
   * errored. It is also true for a moment between a data update's `metadata` event and its `content`
   * event, before the tiles start to reload: `EventLayer` never reads it on `metadata`.
   */
  isSourceLoaded(id: string): boolean;
  once(type: string, listener: () => void): unknown;
  getBounds(): { getWest(): number; getSouth(): number; getEast(): number; getNorth(): number };
  getCenter(): { lng: number; lat: number };
  getZoom(): number;
  getProjection(): { type?: unknown } | undefined;
  project(lnglat: [number, number]): { x: number; y: number };
  unproject(point: [number, number]): { lng: number; lat: number };
  getPaintProperty(layer: string, name: string): unknown;
  getCanvas(): { clientWidth: number; clientHeight: number };
}

/** The fields of a MapLibre source event that the event layer reads. */
export interface SourceEvent {
  sourceId?: string;
  /** `metadata`, `content`, `idle`, or absent on a tile event. */
  sourceDataType?: string;
}

/** The camera as `cameraQuery` reads it. */
export function readCamera(map: EventMap): CameraView {
  const b = map.getBounds();
  const center = map.getCenter();
  const projection = map.getProjection()?.type === 'globe' ? 'globe' : 'mercator';
  const view: CameraView = { projection, bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], center, zoom: map.getZoom() };
  if (projection === 'globe') {
    const { clientWidth: width, clientHeight: height } = map.getCanvas();
    // MapLibre snaps a screen point off the globe to the nearest point of the horizon, so a point far
    // above the screen gives the edge of the visible disc. A camera at a finite distance sees less than a
    // hemisphere: a 90° cap would keep markers past the limb, whose titles MapLibre draws in space.
    const edge = map.unproject([width / 2, -10 * Math.max(1, height)]);
    const radius = arcDegrees(center, edge);
    const horizon = Number.isFinite(radius) && radius > 0 ? Math.min(HORIZON_DEG, radius) : HORIZON_DEG;
    const onScreen = (lat: number) => {
      const p = map.project([0, lat]);
      return p.x >= 0 && p.x <= width && p.y >= 0 && p.y <= height;
    };
    view.horizon = horizon;
    view.poles = { north: 90 - center.lat <= horizon && onScreen(90), south: 90 + center.lat <= horizon && onScreen(-90) };
  }
  return view;
}

/** The great-circle distance between two points, in degrees of arc. */
export function arcDegrees(a: { lng: number; lat: number }, b: { lng: number; lat: number }): number {
  const r = Math.PI / 180;
  const cos = Math.sin(a.lat * r) * Math.sin(b.lat * r) + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lng - a.lng) * r);
  return Math.acos(Math.max(-1, Math.min(1, cos))) / r;
}

/** Perf samples in ms, for the information-only `budget.spec` line (design 3.9 sets no marker budget). */
const queryToDrawn: number[] = []; // query sent -> its markers handed to MapLibre
const drawnToIdle: number[] = []; // setData -> the next idle frame
const drawWait: number[] = []; // reply accepted -> its setData; 0 when no tile reload was in flight

function record(samples: number[], ms: number): void {
  samples.push(ms);
  if (samples.length > 500) samples.shift();
}

declare global {
  interface Window {
    /** Read-only perf samples for browser tests. */
    readonly __eventsPerf?: { readonly queryToDrawn: readonly number[]; readonly drawnToIdle: readonly number[]; readonly drawWait: readonly number[] };
    /**
     * Read-only state for browser tests (TESTING.md): the last reply accepted (it may still be waiting to
     * be drawn), and `sent`, the
     * `seq` of the newest query.
     */
    readonly __events?: {
      readonly seq: number;
      readonly sent: number;
      readonly query: EventQuery | null;
      readonly focus: Interval | null;
      readonly markers: readonly MarkerOut[];
      readonly load: LoadOut | null;
      /** How many times the map handed new markers to MapLibre. */
      readonly draws: number;
    };
    /**
     * Handle for browser tests (TESTING.md): sends a query to the engine worker, as the map does, and
     * reads the last reply the page accepted. The map draws it once the event source has no load in flight.
     */
    /** The same state for the right map of compare mode (#158), without the engine's own counters. */
    readonly __eventsB?: { readonly query: EventQuery | null; readonly markers: readonly MarkerOut[]; readonly draws: number };
    readonly __engine?: {
      query(query: EventQuery): number;
      readonly sent: number;
      readonly reply: Reply | null;
      readonly workerFailed: boolean;
    };
  }
}

/** The part of `EngineClient` the event layer uses. */
export type QueryClient = Pick<EngineClient, 'query' | 'workerFailed'>;

export interface EventInputs {
  t: number;
  span: number;
  lang: Lang;
  /** "Verified only" (#156). Absent is off. */
  verified?: boolean;
}

export interface EventLayerOptions {
  /** Throttles date and window changes. Defaults to `throttleLatest` (120 ms). */
  throttle?: (apply: () => void) => Throttled<void>;
  /** Runs `fn` before the next frame; returns a cancel function. Defaults to `requestAnimationFrame`. */
  frame?: (fn: () => void) => () => void;
  /** Runs `fn` after `ms`; returns a cancel function. Defaults to `setTimeout`. */
  wait?: (fn: () => void, ms: number) => () => void;
  /** False when the layer starts with events turned off (#62): it then sends no first query. */
  enabled?: boolean;
  /** The region grid when it has already loaded, so the first query carries the centre's region. */
  grid?: RegionLookup | null;
  /** False for the right map of compare mode (#158): `__eventsPerf` holds the left map's samples only. */
  sampled?: boolean;
}

/**
 * The longest a reply waits for the event source to finish loading before it is drawn anyway. The
 * source can stay unloaded (a tile that keeps failing), and the markers must never freeze.
 */
export const DRAW_WAIT_MS = 1500;

function afterMs(fn: () => void, ms: number): () => void {
  const id = setTimeout(fn, ms);
  return () => clearTimeout(id);
}

function nextFrame(fn: () => void): () => void {
  const id = requestAnimationFrame(fn);
  return () => cancelAnimationFrame(id);
}

/**
 * The event source and layers on one map. It sends a query when the camera moves (once per animation
 * frame), when the date or window moves (at most every 120 ms, the last value always applies, as the
 * polities), and at once when the language changes. `apply` draws a reply the client accepted.
 */
export class EventLayer {
  private readonly map: EventMap;
  private readonly client: QueryClient;
  private readonly inputs: () => EventInputs;
  private readonly throttled: Throttled<void>;
  private readonly sentAt = new Map<number, number>();
  private readonly frame: (fn: () => void) => () => void;
  private readonly wait: (fn: () => void, ms: number) => () => void;
  private cancelFrame: (() => void) | null = null;
  /** The newest reply not yet handed to MapLibre, and since when it waits. */
  private pending: { reply: Reply; since: number } | null = null;
  private cancelWait: (() => void) | null = null;
  private key = drawnKey([]);
  private disposed = false;
  /** False while the reader has turned events off (#62): no query goes out and no reply is drawn. */
  private enabled = true;
  private readonly sampled: boolean;
  /** The macro-region grid (#148), once loaded: below zoom 3 each query carries the centre's region. */
  private grid: RegionLookup | null = null;
  last: Reply | null = null;
  draws = 0;

  constructor(map: EventMap, client: QueryClient, inputs: () => EventInputs, options: EventLayerOptions = {}) {
    this.map = map;
    this.client = client;
    this.inputs = inputs;
    this.frame = options.frame ?? nextFrame;
    this.wait = options.wait ?? afterMs;
    this.enabled = options.enabled ?? true;
    this.grid = options.grid ?? null;
    this.sampled = options.sampled ?? true;
    const throttle = options.throttle ?? ((apply: () => void) => throttleLatest<void>(apply));
    map.addSource(EVENT_SOURCE, eventSource());
    for (const layer of eventLayers()) map.addLayer(withVisibility(layer, 'events'));
    this.keepOnTop();
    map.on('move', this.onMove);
    // A switch between globe and flat moves no camera, but changes the query (cap or none).
    map.on('projectiontransition', this.onMove);
    map.on('styledata', this.keepOnTop);
    map.on('sourcedata', this.onSourceData);
    map.on('sourcedataabort', this.onSourceData);
    // Any `error` listener stops MapLibre's own console report; `crossing.ts` logs every error.
    map.on('error', this.onError);
    this.throttled = throttle(() => this.send());
    this.send();
  }

  /** The date or the window changed. */
  timeChanged(): void {
    if (this.enabled) this.throttled.push();
  }

  /**
   * Turns the markers on or off (#62). Off empties the source and stops every query: camera moves, date
   * changes and language changes send nothing, and a reply still on its way is not drawn. On sends one
   * query for the camera and date as they are now, so the markers come back without anything moving
   * (INV-1). The layers' own visibility is `visibility.ts`'s.
   */
  setEnabled(on: boolean): void {
    if (on === this.enabled || this.disposed) return;
    this.enabled = on;
    if (on) {
      this.send();
      return;
    }
    this.throttled.cancel();
    this.cancelFrame?.();
    this.cancelFrame = null;
    this.clearPending();
    this.last = null;
    const source = this.map.getSource(EVENT_SOURCE) as { setData(data: unknown): unknown } | undefined;
    source?.setData(markerFeatures([]));
    this.key = drawnKey([]);
  }

  /** Sends a query for the camera and inputs as they are now, or none while events are off (-1). */
  send(): number {
    if (!this.enabled) return -1;
    const { t, span, lang, verified = false } = this.inputs();
    const seq = this.client.query(cameraQuery(readCamera(this.map), t, span, lang, this.grid, verified));
    // A failed worker never replies, so its queries would never leave the map.
    if (!this.client.workerFailed) this.sentAt.set(seq, performance.now());
    return seq;
  }

  /** The region grid loaded (#154): the lists get the centre's region from the next query, sent now. */
  setRegionGrid(grid: RegionLookup): void {
    if (this.disposed || grid === this.grid) return;
    this.grid = grid;
    this.send();
  }

  /** True while a reply waits for the event source to finish loading. */
  get waiting(): boolean {
    return this.pending !== null;
  }

  /**
   * Draws a reply the client accepted (its `seq` is at least the last one applied).
   *
   * MapLibre 6.21 (upstream behaviour, revisit on upgrade): `GeoJSONSource.loadTile` starts a second load
   * of a tile without aborting the first, and keeps whichever worker result arrives last. Two `setData`
   * calls a few milliseconds apart, as a partial reply followed by the settled one, can leave a tile with
   * the older markers until something reloads it. So a reply goes to MapLibre only when the event source
   * has no load in flight: at once when it is loaded, else on the event source's tile, `content`, `idle`,
   * abort or error event that finds it loaded (in the same event dispatch), or after `DRAW_WAIT_MS` at the
   * latest. Only the newest waiting reply is drawn. The forced draw after `DRAW_WAIT_MS` may reload tiles
   * that are still loading, and so can bring back stale markers until the next change; it trades that for
   * markers that never freeze.
   */
  apply(reply: Reply): void {
    if (this.disposed || !this.enabled) return;
    this.last = reply;
    for (const seq of this.sentAt.keys()) if (seq < reply.seq) this.sentAt.delete(seq);
    if (drawnKey(reply.markers) === this.key) {
      // The map already shows these markers: an older waiting reply must not replace them.
      this.clearPending();
      return;
    }
    this.pending = { reply, since: this.pending?.since ?? performance.now() };
    this.drawPending(false);
  }

  /** Hands the waiting reply to MapLibre when the source is loaded, or when `force` is set. */
  private drawPending(force: boolean): void {
    const pending = this.pending;
    if (!pending || this.disposed) return;
    const source = this.map.getSource(EVENT_SOURCE) as { setData(data: unknown): unknown } | undefined;
    if (!source) {
      // The source was removed (a style change): nothing to draw into.
      this.clearPending();
      return;
    }
    if (!force && !this.map.isSourceLoaded(EVENT_SOURCE)) {
      this.cancelWait ??= this.wait(() => {
        this.cancelWait = null;
        this.drawPending(true);
      }, DRAW_WAIT_MS);
      return;
    }
    this.clearPending();
    const { reply } = pending;
    source.setData(markerFeatures(reply.markers));
    this.key = drawnKey(reply.markers);
    this.draws += 1;
    const now = performance.now();
    if (!this.sampled) {
      this.sentAt.delete(reply.seq);
      return;
    }
    record(drawWait, now - pending.since);
    // The first draw of a query only: a load that settles later draws again under the same seq.
    const sent = this.sentAt.get(reply.seq);
    if (sent !== undefined) record(queryToDrawn, now - sent);
    this.sentAt.delete(reply.seq);
    this.map.once('idle', () => record(drawnToIdle, performance.now() - now));
  }

  private clearPending(): void {
    this.pending = null;
    this.cancelWait?.();
    this.cancelWait = null;
  }

  /**
   * An event of the event source may end its load. A `metadata` event never does: it fires before the
   * `content` event that starts the tile reloads, while `isSourceLoaded` still reads true.
   */
  private readonly onSourceData = (event?: SourceEvent): void => {
    if (event?.sourceId !== EVENT_SOURCE || event.sourceDataType === 'metadata') return;
    this.drawPending(false);
  };

  /** An errored tile counts as done in `isSourceLoaded`, so an error of the event source may end the wait. */
  private readonly onError = (event?: SourceEvent): void => {
    if (event?.sourceId === EVENT_SOURCE) this.drawPending(false);
  };

  dispose(): void {
    this.disposed = true;
    this.throttled.cancel();
    this.cancelFrame?.();
    this.clearPending();
    this.map.off('sourcedata', this.onSourceData);
    this.map.off('sourcedataabort', this.onSourceData);
    this.map.off('error', this.onError);
    this.map.off('move', this.onMove);
    this.map.off('projectiontransition', this.onMove);
    this.map.off('styledata', this.keepOnTop);
    for (const id of [...EVENT_LAYER_ORDER].reverse()) if (this.map.getLayer(id)) this.map.removeLayer(id);
    if (this.map.getSource(EVENT_SOURCE)) this.map.removeSource(EVENT_SOURCE);
  }

  private readonly onMove = (): void => {
    if (this.cancelFrame !== null || !this.enabled) return;
    this.cancelFrame = this.frame(() => {
      this.cancelFrame = null;
      if (!this.disposed) this.send();
    });
  };

  /**
   * Keeps the layer order the file comment gives after any style change: the crossing adds the layers of a
   * later archive on top (`crossing.ts`) and moves its labels when it swaps. The place squares and names
   * (#58, `places.ts`), once on the map, sit directly under the halo. The selected item's ring, when its
   * layer is on the map, stays last, above the dots. Nothing moves when the order already holds.
   */
  private readonly keepOnTop = (): void => {
    const map = this.map;
    const order = map.getLayersOrder();
    const shown = order.find((id) => id.startsWith(`${POLITY_LAYERS.label}@`) && map.getPaintProperty(id, 'text-opacity') === 1);
    const { halo, dot, label } = EVENT_LAYERS;
    const places = PLACE_LAYER_ORDER.filter((id) => map.getLayer(id));
    const tail = [...places, halo, dot, ...(map.getLayer(ITEM_LAYER) ? [ITEM_LAYER] : [])];
    const tailOk = tail.every((id, i) => order.at(i - tail.length) === id);
    if (!tailOk) for (const id of tail) map.moveLayer(id);
    const anchor = shown ?? tail[0];
    const now = tailOk ? order : map.getLayersOrder();
    if (now[now.indexOf(anchor) - 1] !== label) map.moveLayer(label, anchor);
  };
}

/**
 * Starts the engine worker once the map has loaded, so its index request never competes with the first
 * map, and draws its markers (#56). With `on` false (#62) the worker still starts, since the panel's
 * related events use it, but the map sends it no marker query. Only the lazy map chunk imports this, so the worker adds nothing to
 * the initial JS.
 */
/**
 * `firstMapDone` turns true once the first map is done (`useFirstMapDone`): the worker then loads the neighbour chunks,
 * which it held back until now so they never count as critical data (design 3.9, #240).
 *
 * In compare mode (#158) the left map owns the worker and hands it over with `onEngine`; the right map gets it as `right` and
 * asks its own pane's queries of it. The left map passes no `right`.
 */
export function useEvents(map: EventMap | null, t: number, span: number, lang: Lang, on = true, verified = false, firstMapDone = true, right: PaneEngine | null = null, onEngine?: (engine: PaneEngine | null) => void): void {
  const inputs = useRef<EventInputs>({ t, span, lang, verified });
  const enabled = useRef(on);
  const released = useRef(firstMapDone);
  const neighbours = useRef<{ releaseNeighbours(): void } | null>(null);
  useLayoutEffect(() => {
    inputs.current = { t, span, lang, verified };
    enabled.current = on;
    released.current = firstMapDone;
  });
  useEffect(() => {
    if (firstMapDone) neighbours.current?.releaseNeighbours();
  }, [firstMapDone]);
  const layer = useRef<EventLayer | null>(null);
  const tell = useRef(onEngine);
  const rightClient = right?.client ?? null;
  const rightGrid = right?.grid ?? null;
  const firstGrid = useRef(rightGrid);
  useLayoutEffect(() => {
    tell.current = onEngine;
    firstGrid.current = rightGrid;
  });

  useEffect(() => {
    if (!map || rightClient) return;
    if (!window.__eventsPerf) Object.defineProperty(window, '__eventsPerf', { value: { queryToDrawn, drawnToIdle, drawWait }, configurable: true, writable: false });
    let events: EventLayer | null = null;
    // The neighbour chunks wait for the first map, so they never count as critical data (design 3.9, #240).
    const client = startEngine(DATA_ROOT, (reply) => events?.apply(reply), !released.current);
    neighbours.current = client;
    provideLookup(client); // the event panel's related events (#57)
    // The first query goes out here, before the test handles exist, so a test query always comes after it.
    events = new EventLayer(map, client, () => inputs.current, { enabled: enabled.current });
    layer.current = events;
    const ev = events;
    const state = {
      get seq() {
        return client.lastApplied;
      },
      get sent() {
        return client.sent;
      },
      get query() {
        return ev.last?.query ?? null;
      },
      get focus() {
        return ev.last?.focus ?? null;
      },
      get markers() {
        return ev.last?.markers ?? [];
      },
      get load() {
        return ev.last?.load ?? null;
      },
      get draws() {
        return ev.draws;
      },
    };
    const engine = {
      query: (q: EventQuery) => client.query(q),
      get sent() {
        return client.sent;
      },
      get reply() {
        return ev.last;
      },
      get workerFailed() {
        return client.workerFailed;
      },
    };
    Object.defineProperty(window, '__events', { value: state, configurable: true, writable: false });
    Object.defineProperty(window, '__engine', { value: engine, configurable: true, writable: false });
    // The region grid (#148, #154) loads after the first idle, so it is never critical data. A failed load
    // is reported; Retry on the panel loads it again (`provideRegionRetry`).
    let stopped = false;
    tell.current?.({ client, grid: null });
    const loadGrid = () => {
      reportRegionGrid('loading');
      loadRegionGrid().then(
        (loaded) => {
          if (stopped) return;
          reportRegionGrid('loaded');
          tell.current?.({ client, grid: loaded });
          ev.setRegionGrid(loaded);
        },
        (error: unknown) => {
          if (stopped) return;
          console.warn('DIORAMA: the region grid could not load; below zoom 3 the lists have no region.', error);
          reportRegionGrid('failed');
        },
      );
    };
    map.once('idle', loadGrid);
    provideRegionRetry(loadGrid);
    return () => {
      stopped = true;
      tell.current?.(null);
      neighbours.current = null;
      map.off('idle', loadGrid);
      provideRegionRetry(null);
      if (window.__events === state) Reflect.deleteProperty(window, '__events');
      if (window.__engine === engine) Reflect.deleteProperty(window, '__engine');
      ev.dispose();
      withdrawLookup(client);
      client.dispose();
      layer.current = null;
    };
  }, [map, rightClient]);

  // The right map of compare mode: the same markers for its own camera, from the left map's engine.
  useEffect(() => {
    if (!map || !rightClient) return;
    let events: EventLayer | null = null;
    rightClient.openRight((reply) => events?.apply(reply));
    const client: QueryClient = {
      query: (q) => rightClient.query(q, 'b'),
      get workerFailed() {
        return rightClient.workerFailed;
      },
    };
    const ev = new EventLayer(map, client, () => inputs.current, { enabled: enabled.current, grid: firstGrid.current, sampled: false });
    events = ev;
    layer.current = ev;
    const state = {
      get query() {
        return ev.last?.query ?? null;
      },
      get markers() {
        return ev.last?.markers ?? [];
      },
      get draws() {
        return ev.draws;
      },
    };
    Object.defineProperty(window, '__eventsB', { value: state, configurable: true, writable: false });
    return () => {
      if (window.__eventsB === state) Reflect.deleteProperty(window, '__eventsB');
      ev.dispose();
      rightClient.release('b');
      layer.current = null;
    };
  }, [map, rightClient]);
  useEffect(() => {
    if (rightGrid) layer.current?.setRegionGrid(rightGrid);
  }, [rightGrid]);

  useEffect(() => {
    layer.current?.timeChanged();
  }, [t, span]);

  useEffect(() => {
    layer.current?.send();
  }, [lang]);

  // "Verified only" (#156): one query for the unchanged camera and date, as a language change sends (INV-1).
  useEffect(() => {
    layer.current?.send();
  }, [verified]);

  useEffect(() => {
    layer.current?.setEnabled(on);
  }, [on]);
}

/**
 * The region under the centre of the active map, for the clothing section (#280). It is its own reporter, not part of the
 * query path, so it runs whether events are on or off, and it reports where a move ends, never along a fly-over.
 */
export function useCentreRegion(map: EventMap | null, grid: RegionLookup | null, active: boolean): void {
  useEffect(() => {
    if (!map || !active) return;
    const report = () => {
      const { center } = readCamera(map);
      reportCentreRegion(grid ? regionAt(grid, center.lng, clampLat(center.lat)) : null);
    };
    report();
    map.on('moveend', report);
    return () => {
      map.off('moveend', report);
      reportCentreRegion(null);
    };
  }, [map, grid, active]);
}
