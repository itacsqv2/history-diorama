import type { ExpressionSpecification, FilterSpecification, GeoJSONSourceSpecification, LayerSpecification } from 'maplibre-gl';
import { FOCUS_FRACTION } from '@diorama/engine';
import { DATA_ROOT } from './eras';
import { withVisibility } from './shown';

/**
 * The flows layer (#270 PR 2, design 3.5 "Flows"): the voyages of `flows/flows.json` as lines on the map.
 *
 * - A flow is on the map while one of its segments meets the focus window of the timeline, the window the events use
 *   (`span / 20`, centred on `t`). A voyage with no end (`t1` null) counts as one year long.
 * - Each line is drawn three times, at -360, 0 and +360 degrees of longitude (world copies), so an arc that runs past 180
 *   (the file's longitude is continuous, `pipeline/flows.py`) shows on both sides of the antimeridian, and so does a flow near it.
 * - The style follows the certainty: `certain` solid, `estimate` long dashes, `reconstruction` short dashes. Every flow of
 *   the file is a reconstruction on the basis `endpoints`: Wikidata gives the two ends and DIORAMA draws the line, so the
 *   line is not the route (the legend and the panel say so). A hollow ring marks the start and a filled dot the destination,
 *   so the direction reads with motion off. A tick runs along each line from start to destination while the reader
 *   has not asked for reduced motion.
 * - A monastic foundation (kind `foundation`) is a line from the mother house to its daughter house. It is an event, so it is on the
 *   map for `FOUNDATION_YEARS` from its founding year and then goes. It is drawn in round dots, not dashes, in its own ink, with
 *   smaller end marks and no tick, because nothing travelled along it.
 * - A Dutch East India flow (kind `trade`) is a group of voyages between two ports. It is on the map in the decades in which its `periods` count
 *   voyages. It is drawn as a pale band, wider the more voyages the decade has, with a line of dashes and dots in it. The band
 *   keeps to the right of the line, seen from the start, so the outward and the homeward band of two ports lie side by side.
 * - The layers sit directly under the place squares and the event halo, above the polity layers (`FlowController.keepOrder`).
 */
export const FLOWS_URL = `${DATA_ROOT}flows/flows.json`;

/**
 * The box a selected voyage fits in, `[west, south, east, north]` over every segment's line. The file's longitude is continuous,
 * so a voyage over the antimeridian has an east past 180 and the camera frames it in one piece.
 */
export function flowBounds(flow: Flow): [number, number, number, number] {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const seg of flow.segments) {
    for (const [lng, lat] of seg.line) {
      if (lng! < w) w = lng!;
      if (lng! > e) e = lng!;
      if (lat! < s) s = lat!;
      if (lat! > n) n = lat!;
    }
  }
  return [w, s, e, n];
}

/** The padding (px) that keeps a fitted voyage in the clear map: under the top bar, above the sheet, and a margin all round. */
export function fitPadding(canvasTop: number, topbarBottom: number, covered: number, margin = 32): { top: number; bottom: number; left: number; right: number } {
  return { top: Math.max(0, topbarBottom - canvasTop) + margin, bottom: covered + margin, left: margin, right: margin };
}

export const FLOW_PREFIX = 'flow-';
export const FLOW_SOURCE = 'flow-lines';
export const FLOW_END_SOURCE = 'flow-ends';
export const FLOW_TICK_SOURCE = 'flow-ticks';
export const FLOW_LAYERS = {
  tradeBand: 'flow-trade-band',
  trade: 'flow-line-trade',
  casing: 'flow-casing',
  foundation: 'flow-line-foundation',
  certain: 'flow-line-certain',
  estimate: 'flow-line-estimate',
  reconstruction: 'flow-line-reconstruction',
  selected: 'flow-selected',
  ends: 'flow-ends',
  tick: 'flow-tick',
} as const;
/** The drawing order, bottom first. */
export const FLOW_LAYER_ORDER: readonly string[] = [
  FLOW_LAYERS.tradeBand,
  FLOW_LAYERS.trade,
  FLOW_LAYERS.foundation,
  FLOW_LAYERS.casing,
  FLOW_LAYERS.certain,
  FLOW_LAYERS.estimate,
  FLOW_LAYERS.reconstruction,
  FLOW_LAYERS.selected,
  FLOW_LAYERS.ends,
  FLOW_LAYERS.tick,
];
/** The layers a click can hit. */
export const FLOW_HIT_LAYERS: readonly string[] = [FLOW_LAYERS.certain, FLOW_LAYERS.estimate, FLOW_LAYERS.reconstruction, FLOW_LAYERS.foundation, FLOW_LAYERS.trade, FLOW_LAYERS.tradeBand];

export const FLOW_INK = '#8c3a1c';
export const FOUNDATION_INK = '#5a3a78';
export const TRADE_INK = '#1d4f7c';
const PAPER = '#fbf8f1';
/** The longitude offsets of the world copies. */
export const WORLD_COPIES = [-360, 0, 360] as const;
/** How long a tick takes from the start to the destination, in ms. */
export const TICK_PERIOD_MS = 5000;
/** How far (px) from a line a mouse click, or a finger, still reaches it. */
export const FLOW_REACH_PX = { mouse: 7, touch: 14 } as const;

export type Certainty = 'certain' | 'estimate' | 'reconstruction';
export type Position = readonly [lng: number, lat: number];

/** The voyages of a trade flow that left in one decade: from the first year of departure to the end of the last year of arrival. */
export type TradePeriod = readonly [t0: number, t1: number, voyages: number];

export interface FlowSegment {
  id: string;
  line: readonly Position[];
  t0: number;
  t1: number | null;
  certainty: Certainty;
  basis: 'source' | 'endpoints' | 'model';
  sourceId: string;
  ref: string;
  calendarNote?: 'julian';
  /** A trade flow only. */
  periods?: readonly TradePeriod[];
}

export interface FlowPlace {
  qid: string;
  names: { en: string; it?: string };
  point: Position;
}

export interface Flow {
  id: string;
  kind: string;
  /** The Wikidata item of a voyage or a foundation. A trade flow has none. */
  qid?: string;
  names: { en: string; it?: string };
  from: FlowPlace;
  to: FlowPlace;
  segments: readonly FlowSegment[];
}

export interface FlowDoc {
  flows: readonly Flow[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPosition = (v: unknown): v is Position => Array.isArray(v) && v.length === 2 && isNumber(v[0]) && isNumber(v[1]);
const isNames = (v: unknown): v is Flow['names'] => isObject(v) && isText(v.en) && (v.it === undefined || isText(v.it));
const isPlace = (v: unknown): v is FlowPlace => isObject(v) && isText(v.qid) && isNames(v.names) && isPosition(v.point);

const isPeriod = (v: unknown): v is TradePeriod => Array.isArray(v) && v.length === 3 && v.every(isNumber) && v[0] < v[1] && v[2] >= 1;

function isSegment(v: unknown): v is FlowSegment {
  return (
    isObject(v) &&
    isText(v.id) &&
    Array.isArray(v.line) &&
    v.line.length >= 2 &&
    v.line.every(isPosition) &&
    isNumber(v.t0) &&
    (v.t1 === null || (isNumber(v.t1) && v.t1 >= v.t0)) &&
    (v.certainty === 'certain' || v.certainty === 'estimate' || v.certainty === 'reconstruction') &&
    (v.basis === 'source' || v.basis === 'endpoints' || v.basis === 'model') &&
    isText(v.sourceId) &&
    typeof v.ref === 'string' &&
    (v.calendarNote === undefined || v.calendarNote === 'julian') &&
    (v.periods === undefined || (Array.isArray(v.periods) && v.periods.length > 0 && v.periods.every(isPeriod)))
  );
}

/**
 * The document if it has the shape of `flows/flows.json` that the map reads (`pipeline/flows.py` writes it and both
 * validators check it, so this guard only protects the map from a file that is not one), else null. A flow with a
 * malformed field makes the whole document null: a half-read file would draw a wrong map.
 */
export function parseFlows(doc: unknown): FlowDoc | null {
  if (!isObject(doc) || doc.schemaVersion !== 1 || doc.kind !== 'Flows' || !Array.isArray(doc.flows)) return null;
  for (const f of doc.flows as unknown[]) {
    if (!isObject(f) || !isText(f.id) || !isText(f.kind) || !(f.qid === undefined || isText(f.qid)) || !isNames(f.names) || !isPlace(f.from) || !isPlace(f.to)) return null;
    if (!Array.isArray(f.segments) || f.segments.length === 0 || !f.segments.every(isSegment)) return null;
  }
  return { flows: doc.flows as unknown as Flow[] };
}

export async function loadFlows(url: string = FLOWS_URL, fetchFn: typeof fetch = fetch): Promise<FlowDoc> {
  const response = await fetchFn(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const doc = parseFlows(await response.json());
  if (!doc) throw new Error(`${url} is not a flows file`);
  return doc;
}

// --- Which flows are on the map ------------------------------------------------------------------------------

/** How long a foundation stays on the map from its founding year. Our display rule, not the source's: the legend, the list and the panel say 100 years. */
export const FOUNDATION_YEARS = 100;

/** Whether a flow is a monastic foundation: nothing travels along it. */
export const isFoundation = (flow: Pick<Flow, 'kind'>): boolean => flow.kind === 'foundation';

/** Whether a flow is a group of voyages of the Dutch East India Company. */
export const isTrade = (flow: Pick<Flow, 'kind'>): boolean => flow.kind === 'trade';

/** The end of a segment. One with no end is one year long, and `FOUNDATION_YEARS` long for a foundation. */
export function segmentEnd(s: Pick<FlowSegment, 't0' | 't1'>, kind = 'voyage'): number {
  return s.t1 ?? s.t0 + (isFoundation({ kind }) ? FOUNDATION_YEARS : 1);
}

/** The focus window around `t`, as the events: `span / 20` wide. */
export function focusRange(t: number, span: number): [number, number] {
  const half = (span * FOCUS_FRACTION) / 2;
  return [t - half, t + half];
}

/** The segments of `flow` that meet `[lo, hi]`. The segment is open at its end: it ends where the next day begins. One with periods must have one there. */
export function activeSegments(flow: Flow, t: number, span: number): FlowSegment[] {
  const [lo, hi] = focusRange(t, span);
  return flow.segments.filter((s) => s.t0 <= hi && segmentEnd(s, flow.kind) > lo && (!s.periods || activePeriods(s, t, span).length > 0));
}

/** The periods of a trade segment that meet the focus window. Two can: ships that left at the end of a decade arrived in the next. */
export function activePeriods(s: Pick<FlowSegment, 'periods'>, t: number, span: number): TradePeriod[] {
  const [lo, hi] = focusRange(t, span);
  return (s.periods ?? []).filter(([t0, t1]) => t0 <= hi && t1 > lo);
}

/** The least voyages of the middle and the wide band. A legend of three widths reads; an exact scale would not. */
export const TRADE_BANDS = [10, 50] as const;

/** How wide the band of a trade segment is, 0 to 2, from the fullest decade in the window; 0 for a segment without periods. */
export function bandOf(s: Pick<FlowSegment, 'periods'>, t: number, span: number): number {
  const most = Math.max(0, ...activePeriods(s, t, span).map((p) => p[2]));
  return TRADE_BANDS.filter((least) => most >= least).length;
}

/** Whether a selected flow must be cleared: its layer is off, or the date no longer shows it (#270 PR 3 review M2). */
export function flowStale(flow: Flow, on: boolean, t: number, span: number): boolean {
  return !on || activeSegments(flow, t, span).length === 0;
}

/** The flows with at least one segment on the map at `t` and `span`, each with its segments. */
export function activeAt(doc: FlowDoc, t: number, span: number): { flow: Flow; segments: FlowSegment[]; band: number }[] {
  const out: { flow: Flow; segments: FlowSegment[]; band: number }[] = [];
  for (const flow of doc.flows) {
    const segments = activeSegments(flow, t, span);
    if (segments.length) out.push({ flow, segments, band: Math.max(...segments.map((s) => bandOf(s, t, span))) });
  }
  return out;
}

// --- GeoJSON -------------------------------------------------------------------------------------------------

type Active = ReturnType<typeof activeAt>;

export interface FlowFeatureCollection {
  type: 'FeatureCollection';
  features: { type: 'Feature'; properties: Record<string, string | number>; geometry: { type: 'LineString'; coordinates: number[][] } | { type: 'Point'; coordinates: number[] } }[];
}

/** `line` moved by `offset` degrees of longitude. */
export function shifted(line: readonly Position[], offset: number): number[][] {
  return line.map(([lng, lat]) => [lng + offset, lat]);
}

/** One LineString per segment and world copy. A feature carries its flow's id, which a click reads. */
export function lineData(active: Active): FlowFeatureCollection {
  return {
    type: 'FeatureCollection',
    features: active.flatMap(({ flow, segments, band }) =>
      segments.flatMap((s) =>
        WORLD_COPIES.map((offset) => ({
          type: 'Feature' as const,
          properties: { id: flow.id, kind: flow.kind, certainty: s.certainty, copy: offset, ...(isTrade(flow) ? { band } : {}) },
          geometry: { type: 'LineString' as const, coordinates: shifted(s.line, offset) },
        })),
      ),
    ),
  };
}

/**
 * The start and destination of each flow, in every world copy, as the line of the segment has them: the last vertex of a line
 * that crosses the antimeridian lies 360 degrees from `to.point`, so the points come from the line, not from the places.
 */
export function endData(active: Active): FlowFeatureCollection {
  const features: FlowFeatureCollection['features'] = [];
  for (const { flow, segments } of active) {
    for (const s of segments) {
      const first = s.line[0]!;
      const last = s.line[s.line.length - 1]!;
      for (const offset of WORLD_COPIES) {
        features.push({ type: 'Feature', properties: { id: flow.id, kind: flow.kind, end: 'start' }, geometry: { type: 'Point', coordinates: [first[0] + offset, first[1]] } });
        features.push({ type: 'Feature', properties: { id: flow.id, kind: flow.kind, end: 'end' }, geometry: { type: 'Point', coordinates: [last[0] + offset, last[1]] } });
      }
    }
  }
  return { type: 'FeatureCollection', features };
}

/** The point at fraction `f` (0 to 1) of the length of `line`, by planar distance in degrees. */
export function pointAlong(line: readonly Position[], f: number): Position {
  const lengths: number[] = [];
  let total = 0;
  for (let i = 1; i < line.length; i++) {
    const d = Math.hypot(line[i]![0] - line[i - 1]![0], line[i]![1] - line[i - 1]![1]);
    lengths.push(d);
    total += d;
  }
  if (total === 0) return line[0]!;
  let want = Math.min(1, Math.max(0, f)) * total;
  for (let i = 0; i < lengths.length; i++) {
    const d = lengths[i]!;
    if (want <= d || i === lengths.length - 1) {
      const k = d === 0 ? 0 : Math.min(1, want / d);
      const a = line[i]!;
      const b = line[i + 1]!;
      return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
    }
    want -= d;
  }
  return line[line.length - 1]!;
}

/** The tick of every voyage segment at `phase` (0 to 1) of its run, in every world copy. A foundation has none. */
export function tickData(active: Active, phase: number): FlowFeatureCollection {
  const features: FlowFeatureCollection['features'] = [];
  for (const { flow, segments } of active) {
    if (isFoundation(flow)) continue;
    for (const s of segments) {
      const [lng, lat] = pointAlong(s.line, phase);
      for (const offset of WORLD_COPIES) features.push({ type: 'Feature', properties: { id: flow.id, kind: flow.kind }, geometry: { type: 'Point', coordinates: [lng + offset, lat] } });
    }
  }
  return { type: 'FeatureCollection', features };
}

export const EMPTY_DATA: FlowFeatureCollection = { type: 'FeatureCollection', features: [] };

// --- Style ---------------------------------------------------------------------------------------------------

const geojson = (): GeoJSONSourceSpecification => ({ type: 'geojson', data: EMPTY_DATA as unknown as GeoJSONSourceSpecification['data'] });

export function flowSources(): Record<string, GeoJSONSourceSpecification> {
  return { [FLOW_SOURCE]: geojson(), [FLOW_END_SOURCE]: geojson(), [FLOW_TICK_SOURCE]: geojson() };
}

const FOUNDATION: ExpressionSpecification = ['==', ['get', 'kind'], 'foundation'];
const TRADE: ExpressionSpecification = ['==', ['get', 'kind'], 'trade'];
const VOYAGE: ExpressionSpecification = ['all', ['!', FOUNDATION], ['!', TRADE]];
const byCertainty = (c: Certainty): FilterSpecification => ['all', VOYAGE, ['==', ['get', 'certainty'], c]];
const WIDTH: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], 1, 1.4, 8, 2.4];
const INK: ExpressionSpecification = ['case', FOUNDATION, FOUNDATION_INK, TRADE, TRADE_INK, FLOW_INK];
/** The width of a trade band, and how far (px) it lies to the right of the line: half its width and a gap, so two directions never overlap. */
const BAND_WIDTH: ExpressionSpecification = ['match', ['get', 'band'], 2, 9, 1, 6, 3];
const BAND_OFFSET: ExpressionSpecification = ['match', ['get', 'band'], 2, 5.5, 1, 4, 2.5];
const ROUND = { 'line-cap': 'butt', 'line-join': 'round' } as const;

/** The style layers, bottom first (`FLOW_LAYER_ORDER`). `selected` is the id of the selected flow, or null. */
export function flowLayers(selected: string | null): LayerSpecification[] {
  const none: FilterSpecification = ['==', ['get', 'id'], selected ?? ''];
  return [
    // A pale band with dashes and dots in it: a group of trading voyages. The width counts them.
    { id: FLOW_LAYERS.tradeBand, type: 'line', source: FLOW_SOURCE, filter: TRADE, layout: ROUND, paint: { 'line-color': TRADE_INK, 'line-opacity': 0.28, 'line-width': BAND_WIDTH, 'line-offset': BAND_OFFSET } },
    { id: FLOW_LAYERS.trade, type: 'line', source: FLOW_SOURCE, filter: TRADE, layout: ROUND, paint: { 'line-color': TRADE_INK, 'line-width': 1.4, 'line-offset': BAND_OFFSET, 'line-dasharray': [6, 2.5, 1.2, 2.5] } },
    // Round dots: a foundation. The dots have no casing, so a hundred of them do not hide the map.
    { id: FLOW_LAYERS.foundation, type: 'line', source: FLOW_SOURCE, filter: FOUNDATION, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': FOUNDATION_INK, 'line-width': ['interpolate', ['linear'], ['zoom'], 1, 1.8, 8, 3.4], 'line-dasharray': [0, 2] } },
    { id: FLOW_LAYERS.casing, type: 'line', source: FLOW_SOURCE, filter: VOYAGE, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': PAPER, 'line-opacity': 0.85, 'line-width': ['interpolate', ['linear'], ['zoom'], 1, 3.2, 8, 4.4] } },
    // Solid: a certain route. Long dashes: an estimate. Short dashes: a reconstruction, the line DIORAMA draws between two recorded points.
    { id: FLOW_LAYERS.certain, type: 'line', source: FLOW_SOURCE, filter: byCertainty('certain'), layout: ROUND, paint: { 'line-color': FLOW_INK, 'line-width': WIDTH } },
    { id: FLOW_LAYERS.estimate, type: 'line', source: FLOW_SOURCE, filter: byCertainty('estimate'), layout: ROUND, paint: { 'line-color': FLOW_INK, 'line-width': WIDTH, 'line-dasharray': [4, 2] } },
    { id: FLOW_LAYERS.reconstruction, type: 'line', source: FLOW_SOURCE, filter: byCertainty('reconstruction'), layout: ROUND, paint: { 'line-color': FLOW_INK, 'line-width': WIDTH, 'line-dasharray': [1.5, 2] } },
    { id: FLOW_LAYERS.selected, type: 'line', source: FLOW_SOURCE, filter: none, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': INK, 'line-opacity': 0.35, 'line-width': ['case', TRADE, 13, 9], 'line-offset': ['case', TRADE, BAND_OFFSET, 0] } },
    {
      id: FLOW_LAYERS.ends,
      type: 'circle',
      source: FLOW_END_SOURCE,
      // A ring at the start, a filled dot at the destination: the direction without motion. Both ends of a trade flow are small dots,
      // because a port is the start of one flow and the destination of another.
      paint: {
        'circle-radius': ['case', TRADE, 2.6, FOUNDATION, ['case', ['==', ['get', 'end'], 'start'], 3, 2], ['==', ['get', 'end'], 'start'], 4, 3.2],
        'circle-color': ['case', ['all', ['!', TRADE], ['==', ['get', 'end'], 'start']], PAPER, INK],
        'circle-stroke-color': INK,
        'circle-stroke-width': ['case', FOUNDATION, 1, 1.6],
      },
    },
    { id: FLOW_LAYERS.tick, type: 'circle', source: FLOW_TICK_SOURCE, paint: { 'circle-radius': 3.6, 'circle-color': PAPER, 'circle-stroke-color': INK, 'circle-stroke-width': 2 } },
  ];
}

/** The part of MapLibre's `Map` the controller uses, so a test passes a fake. */
export interface FlowMap {
  addSource(id: string, source: GeoJSONSourceSpecification): unknown;
  getSource(id: string): unknown;
  removeSource(id: string): unknown;
  addLayer(layer: LayerSpecification, before?: string): unknown;
  getLayer(id: string): unknown;
  removeLayer(id: string): unknown;
  moveLayer(id: string, before?: string): unknown;
  getLayersOrder(): string[];
  setFilter(id: string, filter: FilterSpecification | null): unknown;
  on(type: 'styledata' | 'idle', listener: () => void): unknown;
  off(type: 'styledata' | 'idle', listener: () => void): unknown;
  triggerRepaint(): unknown;
}

/** The layers the flows stay under, from the top: the place squares, else the event halo. */
const TAIL_ANCHORS = ['place-square', 'event-halo'];

export interface FlowDeps {
  load?: () => Promise<FlowDoc>;
  /** Called when the status or the number of flows drawn changes. */
  onChange: (snapshot: FlowSnapshot) => void;
  /**
   * Called with the flows active at the date (the keyboard list, #270) when they change: an empty list when the date has none, null while
   * the layer is off or its file is not loaded.
   * `foundations` and `trade`: the loaded file holds a foundation, or a Dutch East India flow, at any date. The legend names each only then.
   */
  onActive?: (flows: Flow[] | null, foundations: boolean, trade: boolean) => void;
  /** Reduced motion is asked for now: no tick runs. */
  reducedMotion: () => boolean;
  /** One animation frame; defaults to `requestAnimationFrame`. */
  frame?: (fn: (now: number) => void) => number;
  cancelFrame?: (id: number) => void;
}

export interface FlowSnapshot {
  /** `idle`: the layer is off. `failed`: the file could not load. */
  status: 'idle' | 'loading' | 'ready' | 'failed';
  /** The flows on the map now. */
  drawn: number;
}

export const IDLE_FLOWS: FlowSnapshot = { status: 'idle', drawn: 0 };

/**
 * The flows layer on one map, without React. The file is requested once, when the reader first turns the layer on, so a reader
 * who never does pays nothing. Nothing is on the map while the layer is off.
 */
export class FlowController {
  private active = false;
  private t = Number.NaN;
  private span = Number.NaN;
  private selected: string | null = null;
  private doc: FlowDoc | null = null;
  private hasFoundations = false;
  private hasTrade = false;
  private loading = false;
  private failed = false;
  private onMap = false;
  private shown: Active = [];
  private ticking = false;
  private frameId: number | null = null;
  private last = '';
  private lastIds = '';
  private lastData = '';
  private readonly map: FlowMap;
  private readonly deps: FlowDeps;

  constructor(map: FlowMap, deps: FlowDeps) {
    this.map = map;
    this.deps = deps;
  }

  setActive(active: boolean): void {
    if (active === this.active) return;
    this.active = active;
    if (!active) this.remove();
    this.update();
  }

  setView(t: number, span: number): void {
    if (t === this.t && span === this.span) return;
    this.t = t;
    this.span = span;
    this.update();
  }

  setSelected(id: string | null): void {
    if (id === this.selected) return;
    this.selected = id;
    if (this.onMap) this.map.setFilter(FLOW_LAYERS.selected, ['==', ['get', 'id'], id ?? '']);
  }

  /** Tries the file again after a failure. */
  retry(): void {
    if (!this.failed) return;
    this.failed = false;
    this.update();
  }

  /** The reader asked for reduced motion, or stopped asking. */
  motionChanged(): void {
    this.syncTick();
  }

  /** The flow with `id`, if the file has it. */
  flow(id: string): Flow | null {
    return this.doc?.flows.find((f) => f.id === id) ?? null;
  }

  dispose(): void {
    this.active = false;
    this.remove();
    this.emit();
  }

  snapshot(): FlowSnapshot {
    if (!this.active) return IDLE_FLOWS;
    if (this.failed) return { status: 'failed', drawn: 0 };
    if (!this.doc) return { status: 'loading', drawn: 0 };
    return { status: 'ready', drawn: this.shown.length };
  }

  private update(): void {
    if (!this.active) {
      this.emit();
      return;
    }
    if (!this.doc && !this.loading && !this.failed) this.load();
    if (this.doc && Number.isFinite(this.t) && Number.isFinite(this.span)) this.draw(this.doc);
    this.emit();
  }

  private draw(doc: FlowDoc): void {
    this.shown = activeAt(doc, this.t, this.span);
    this.ensureLayers();
    const key = JSON.stringify(this.shown.map(({ flow, segments, band }) => [flow.id, band, segments.map((s) => s.id)]));
    if (key !== this.lastData) {
      this.lastData = key;
      this.setData(FLOW_SOURCE, lineData(this.shown));
      this.setData(FLOW_END_SOURCE, endData(this.shown));
      this.setData(FLOW_TICK_SOURCE, tickData(this.shown, 0));
    }
    this.syncTick();
  }

  private setData(id: string, data: FlowFeatureCollection): void {
    (this.map.getSource(id) as { setData(d: unknown): unknown } | undefined)?.setData(data);
  }

  private ensureLayers(): void {
    if (!this.onMap) {
      for (const [id, source] of Object.entries(flowSources())) if (!this.map.getSource(id)) this.map.addSource(id, source);
      for (const layer of flowLayers(this.selected)) if (!this.map.getLayer(layer.id)) this.map.addLayer(withVisibility(layer, 'flows'), this.anchor());
      this.onMap = true;
      this.map.on('styledata', this.keepOrder);
    }
    this.keepOrder();
  }

  /** The layer the flows go before: the first of the place squares and the event halo that is on the map. */
  private anchor(): string | undefined {
    return TAIL_ANCHORS.find((id) => this.map.getLayer(id));
  }

  /**
   * Keeps the flow layers in a block directly under the tail of the style. A later archive's layers (`crossing.ts`) and the
   * place squares, which appear at zoom 11, are added on top of them, so the order is checked at every style change.
   */
  private readonly keepOrder = (): void => {
    if (!this.onMap) return;
    const order = this.map.getLayersOrder();
    const anchor = this.anchor();
    const at = anchor ? order.indexOf(anchor) : order.length;
    const block = order.slice(Math.max(0, at - FLOW_LAYER_ORDER.length), at);
    if (FLOW_LAYER_ORDER.every((id, i) => block[i] === id) && block.length === FLOW_LAYER_ORDER.length) return;
    for (const id of FLOW_LAYER_ORDER) if (this.map.getLayer(id)) this.map.moveLayer(id, anchor);
  };

  private remove(): void {
    this.stopTick();
    this.shown = [];
    this.lastData = '';
    if (!this.onMap) return;
    this.map.off('styledata', this.keepOrder);
    for (const id of [...FLOW_LAYER_ORDER].reverse()) if (this.map.getLayer(id)) this.map.removeLayer(id);
    for (const id of [FLOW_SOURCE, FLOW_END_SOURCE, FLOW_TICK_SOURCE]) if (this.map.getSource(id)) this.map.removeSource(id);
    this.onMap = false;
  }

  // --- The tick ---

  /** Whether a voyage is on the map. Foundations alone run no tick, so the map can be idle. */
  private travels(): boolean {
    return this.shown.some(({ flow }) => !isFoundation(flow));
  }

  /*
   * One step per idle map (#368). A step gives the tick's source new data, and MapLibre fires `idle` only once every source is
   * loaded: with a step on every frame it would never fire, and the first map, the region grid, the details of a selected polity
   * and the pruning of old borders all wait for it. So the tick stands still while the map moves or loads anything else.
   */

  private syncTick(): void {
    const want = this.active && this.onMap && this.travels() && !this.deps.reducedMotion();
    if (want && !this.ticking) {
      this.ticking = true;
      this.map.on('idle', this.onIdle);
      this.map.triggerRepaint(); // a map already at rest fires `idle` only after another frame
    } else if (!want) this.stopTick();
    // With motion off the tick sits at the start, under the ring, and is not drawn apart from it.
    if (!want && this.onMap) this.setData(FLOW_TICK_SOURCE, EMPTY_DATA);
  }

  /** The step waits for the next frame, so the other listeners of this `idle` still find the map loaded. */
  private readonly onIdle = (): void => {
    this.frameId ??= (this.deps.frame ?? requestAnimationFrame)(this.step);
  };

  private readonly step = (now: number): void => {
    this.frameId = null;
    if (!this.active || !this.onMap || !this.travels() || this.deps.reducedMotion()) return;
    this.setData(FLOW_TICK_SOURCE, tickData(this.shown, (now % TICK_PERIOD_MS) / TICK_PERIOD_MS));
  };

  private stopTick(): void {
    if (this.ticking) this.map.off('idle', this.onIdle);
    this.ticking = false;
    if (this.frameId !== null) (this.deps.cancelFrame ?? cancelAnimationFrame)(this.frameId);
    this.frameId = null;
  }

  // --- The file ---

  private load(): void {
    this.loading = true;
    (this.deps.load ?? loadFlows)().then(
      (doc) => {
        this.loading = false;
        this.doc = doc;
        this.hasFoundations = doc.flows.some(isFoundation);
        this.hasTrade = doc.flows.some(isTrade);
        this.update();
      },
      (error: unknown) => {
        this.loading = false;
        console.error('DIORAMA: the flows file could not load; the layer draws nothing.', error);
        this.failed = true;
        this.emit();
      },
    );
  }

  private emit(): void {
    const s = this.snapshot();
    const flows = s.status === 'ready' ? this.shown.map((a) => a.flow) : null;
    const foundations = s.status === 'ready' && this.hasFoundations;
    const trade = s.status === 'ready' && this.hasTrade;
    const ids = flows ? `${foundations}|${trade}|${flows.map((f) => f.id).join(',')}` : '';
    if (ids !== this.lastIds) {
      this.lastIds = ids;
      this.deps.onActive?.(flows, foundations, trade);
    }
    const key = `${s.status}|${s.drawn}`;
    if (key === this.last) return;
    this.last = key;
    this.deps.onChange(s);
  }
}

// --- Clicks --------------------------------------------------------------------------------------------------

/** The part of MapLibre's `Map` the hit test uses. */
export interface FlowHitMap {
  getLayer(id: string): unknown;
  queryRenderedFeatures(geometry: [[number, number], [number, number]], options: { layers: string[] }): { properties?: Record<string, unknown> | null }[];
}

/**
 * The id of the flow under `point` (canvas pixels), or null. An event dot or a place square within reach of the point wins over a
 * line (`above`): the reader who aims at a dot never gets the line behind it.
 */
export function flowAt(map: FlowHitMap, point: readonly [number, number], touch: boolean, above: readonly string[]): string | null {
  const r = touch ? FLOW_REACH_PX.touch : FLOW_REACH_PX.mouse;
  const box: [[number, number], [number, number]] = [
    [point[0] - r, point[1] - r],
    [point[0] + r, point[1] + r],
  ];
  const over = above.filter((id) => map.getLayer(id));
  if (over.length && map.queryRenderedFeatures(box, { layers: over }).length) return null;
  const lines = FLOW_HIT_LAYERS.filter((id) => map.getLayer(id));
  if (!lines.length) return null;
  const id = map.queryRenderedFeatures(box, { layers: lines })[0]?.properties?.id;
  return typeof id === 'string' ? id : null;
}

/**
 * The selection code asks this before it handles a click: a click on a flow line is the flow's, not the polity's under it.
 * Set by `useFlows` while the layer is on the map, for each map on its own: compare mode has two (#158).
 */
type FlowClaim = (point: readonly [number, number], touch: boolean) => boolean;
const claims = new WeakMap<object, FlowClaim>();

export function claimFlowClicks(map: object, fn: FlowClaim | null): void {
  if (fn) claims.set(map, fn);
  else claims.delete(map);
}

export function flowClaims(map: object, point: readonly [number, number], touch: boolean): boolean {
  return claims.get(map)?.(point, touch) ?? false;
}
