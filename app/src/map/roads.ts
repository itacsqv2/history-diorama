import type { ExpressionSpecification, FilterSpecification, GeoJSONSourceSpecification, LayerSpecification } from 'maplibre-gl';
import { DATA_ROOT } from './eras';
import { FLOW_HIT_LAYERS, FLOW_LAYER_ORDER, FLOW_REACH_PX, focusRange, type Certainty, type Position } from './flows';
import { withVisibility } from './shown';

/**
 * The Roman roads layer (#270 PR 3, design 3.5 "Roads"): the road network of `roads/roads.json` (Itiner-e, CC BY 4.0) as lines.
 *
 * - Roads are not voyages. They have their own file, their own layer toggle (`roads`) and their own legend line.
 * - The file is read once, when the reader first turns the layer on. All the roads go into one GeoJSON source and the date is a
 *   filter on each line layer (`t0 <= end of the focus window` and `t1 > its start`), so a change of date moves no data.
 * - The style follows the certainty, as the voyages' does: `certain` solid, `estimate` long dashes, `reconstruction` short dashes.
 *   A main road is wider than a secondary one. The ink is blue-green and the lines are thinner than a voyage's.
 * - Most roads have no usable date of their own (`dating: 'span'`): they are drawn over the whole span of the dataset, and the legend
 *   and the panel say so.
 * - The roads do not cross the antimeridian; MapLibre draws the world copies of a GeoJSON source by itself.
 * - The block sits directly under the voyages, or under the place squares when no voyage is on the map.
 */
/** The dataset's DOI, which the panel links to. */
export const ITINERE_NAME = 'Itiner-e';
export const ITINERE_URL = 'https://doi.org/10.5281/zenodo.17122148';
export const ROADS_URL = `${DATA_ROOT}roads/roads.json`;

export const ROAD_PREFIX = 'roman-road-';
export const ROAD_SOURCE = 'roman-road-lines';
export const ROAD_LAYERS = {
  certain: 'roman-road-line-certain',
  estimate: 'roman-road-line-estimate',
  reconstruction: 'roman-road-line-reconstruction',
  selected: 'roman-road-selected',
} as const;
/** The drawing order, bottom first. */
export const ROAD_LAYER_ORDER: readonly string[] = [ROAD_LAYERS.selected, ROAD_LAYERS.certain, ROAD_LAYERS.estimate, ROAD_LAYERS.reconstruction];
/** The layers a click can hit. */
export const ROAD_HIT_LAYERS: readonly string[] = [ROAD_LAYERS.certain, ROAD_LAYERS.estimate, ROAD_LAYERS.reconstruction];
export const ROAD_INK = '#1f6671';
/** How many roads the keyboard list names. */
export const LIST_LENGTH = 8;

export type RoadClass = 'main' | 'secondary';
export type RoadDating = 'span' | 'start' | 'end' | 'both' | 'construction';
const DATINGS: readonly unknown[] = ['span', 'start', 'end', 'both', 'construction'];

export interface Road {
  id: string;
  name: string;
  kind: RoadClass;
  certainty: Certainty;
  /**
   * Where `t0` and `t1` come from: `both`, `start` or `end` of the source's own dates, `construction` (the year in `period`), or `span`:
   * nothing usable, and the road carries the dataset's whole span.
   */
  dating: RoadDating;
  /** The construction period the source names, as it writes it ("Claudius (46 CE)"), or null. */
  period: string | null;
  t0: number;
  t1: number;
  lines: readonly (readonly Position[])[];
  /** `[west, south, east, north]` of every line. */
  bbox: readonly [number, number, number, number];
  /** The length of the lines, in km, by great-circle distance between vertices. */
  km: number;
}

export interface RoadDoc {
  span: { t0: number; t1: number };
  roads: readonly Road[];
  source: { id: string; url: string };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPosition = (v: unknown): v is Position => Array.isArray(v) && v.length === 2 && isNumber(v[0]) && isNumber(v[1]);

const EARTH_KM = 6371.0088;
const rad = Math.PI / 180;

/** The great-circle distance between two positions, in km. */
export function distanceKm(a: Position, b: Position): number {
  const dLat = (b[1] - a[1]) * rad;
  const dLng = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The id of the road numbered `n` in the file: `road:itinere:` and five digits, as `pipeline/roads.py` writes it. */
export const roadId = (n: number): string => `road:itinere:${String(n).padStart(5, '0')}`;

function parseRow(row: unknown): Road | null {
  if (!Array.isArray(row) || row.length !== 9) return null;
  const [n, name, kind, certainty, dating, t0, t1, lines, period] = row as unknown[];
  if (!Number.isInteger(n) || typeof name !== 'string' || name === '') return null;
  if (kind !== 'main' && kind !== 'secondary') return null;
  if (certainty !== 'certain' && certainty !== 'estimate' && certainty !== 'reconstruction') return null;
  if (!DATINGS.includes(dating)) return null;
  if (period !== null && (typeof period !== 'string' || period === '')) return null;
  if (!isNumber(t0) || !isNumber(t1) || !(t0 < t1)) return null;
  if (!Array.isArray(lines) || lines.length === 0 || !lines.every((l) => Array.isArray(l) && l.length >= 2 && l.every(isPosition))) return null;
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let no = -Infinity;
  let km = 0;
  for (const line of lines as Position[][]) {
    for (let i = 0; i < line.length; i++) {
      const p = line[i]!;
      if (p[0] < w) w = p[0];
      if (p[0] > e) e = p[0];
      if (p[1] < s) s = p[1];
      if (p[1] > no) no = p[1];
      if (i > 0) km += distanceKm(line[i - 1]!, p);
    }
  }
  return { id: roadId(n as number), name, kind, certainty, dating: dating as RoadDating, period, t0, t1, lines: lines as Position[][], bbox: [w, s, e, no], km };
}

/**
 * The document if it has the shape of `roads/roads.json` that the map reads (`pipeline/roads.py` writes it and both validators check
 * it, so this guard only protects the map from a file that is not one), else null. One malformed road makes the whole document null:
 * a half-read file would draw a wrong map.
 */
export function parseRoads(doc: unknown): RoadDoc | null {
  if (!isObject(doc) || doc.schemaVersion !== 1 || doc.kind !== 'Roads' || !Array.isArray(doc.roads) || !Array.isArray(doc.sources)) return null;
  const span = doc.span;
  if (!isObject(span) || !isNumber(span.t0) || !isNumber(span.t1)) return null;
  const first = doc.sources[0];
  if (!isObject(first) || typeof first.id !== 'string' || typeof first.url !== 'string') return null;
  const roads: Road[] = [];
  for (const row of doc.roads) {
    const road = parseRow(row);
    if (!road) return null;
    roads.push(road);
  }
  return { span: { t0: span.t0, t1: span.t1 }, roads, source: { id: first.id, url: first.url } };
}

export async function loadRoads(url: string = ROADS_URL, fetchFn: typeof fetch = fetch): Promise<RoadDoc> {
  const response = await fetchFn(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const doc = parseRoads(await response.json());
  if (!doc) throw new Error(`${url} is not a roads file`);
  return doc;
}

// --- Which roads are on the map ------------------------------------------------------------------------------

/** Whether `road` meets the focus window of `t` and `span` (the events' window, `span / 20`). The end is open. */
export function roadActive(road: Pick<Road, 't0' | 't1'>, t: number, span: number): boolean {
  const [lo, hi] = focusRange(t, span);
  return road.t0 <= hi && road.t1 > lo;
}

/**
 * Whether a selected road must be cleared: its layer is off, or the date has left its window. The panel never shows a road
 * the map does not draw (#270 PR 3 review M2).
 */
export function roadStale(road: Pick<Road, 't0' | 't1'>, on: boolean, t: number, span: number): boolean {
  return !on || !roadActive(road, t, span);
}

/** The count of roads on the map at `t` and `span`. */
export function countActive(doc: RoadDoc, t: number, span: number): number {
  let n = 0;
  for (const r of doc.roads) if (roadActive(r, t, span)) n++;
  return n;
}

/** Whether the box `bbox` meets the view `[west, south, east, north]`, in any of the world copies. A view 360 degrees wide meets every road. */
export function inView(bbox: Road['bbox'], view: readonly [number, number, number, number]): boolean {
  if (bbox[3] < view[1] || bbox[1] > view[3]) return false;
  if (view[2] - view[0] >= 360) return true;
  for (const shift of [-360, 0, 360]) {
    if (bbox[0] + shift <= view[2] && bbox[2] + shift >= view[0]) return true;
  }
  return false;
}

/**
 * The longest roads on the map at `t` and `span` that meet `view`, longest first: the keyboard list (14,000 roads cannot all be
 * buttons). Ties go by id, so the list is the same each time.
 */
export function longestInView(doc: RoadDoc, t: number, span: number, view: readonly [number, number, number, number] | null, n = LIST_LENGTH): Road[] {
  const found: Road[] = [];
  for (const r of doc.roads) if (roadActive(r, t, span) && (!view || inView(r.bbox, view))) found.push(r);
  found.sort((a, b) => b.km - a.km || (a.id < b.id ? -1 : 1));
  return found.slice(0, n);
}

/** The box a selected road fits in, `[west, south, east, north]`. */
export function roadBounds(road: Road): [number, number, number, number] {
  return [road.bbox[0], road.bbox[1], road.bbox[2], road.bbox[3]];
}

// --- GeoJSON -------------------------------------------------------------------------------------------------

export interface RoadFeatureCollection {
  type: 'FeatureCollection';
  features: { type: 'Feature'; properties: Record<string, string | number>; geometry: { type: 'MultiLineString'; coordinates: number[][][] } }[];
}

/** One MultiLineString per road, carrying its id, certainty, class and years. A click reads the id; the filters read the rest. */
export function roadData(doc: RoadDoc): RoadFeatureCollection {
  return {
    type: 'FeatureCollection',
    features: doc.roads.map((r) => ({
      type: 'Feature' as const,
      properties: { id: r.id, certainty: r.certainty, kind: r.kind, t0: r.t0, t1: r.t1 },
      geometry: { type: 'MultiLineString' as const, coordinates: r.lines.map((l) => l.map((p) => [p[0], p[1]])) },
    })),
  };
}

export const EMPTY_ROADS: RoadFeatureCollection = { type: 'FeatureCollection', features: [] };

// --- Style ---------------------------------------------------------------------------------------------------

/** The filter that keeps the roads in the focus window of `t` and `span`. */
export function timeFilter(t: number, span: number): ExpressionSpecification {
  const [lo, hi] = focusRange(t, span);
  return ['all', ['<=', ['get', 't0'], hi], ['>', ['get', 't1'], lo]];
}

const layerFilter = (certainty: Certainty, window: ExpressionSpecification): ExpressionSpecification => ['all', ['==', ['get', 'certainty'], certainty], window];
/** A main road is wider than a secondary one, and both are thinner than a voyage (1.4 to 2.4). */
const width = (main: number, secondary: number): ExpressionSpecification => ['case', ['==', ['get', 'kind'], 'main'], main, secondary];
const WIDTH: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], 1, width(0.8, 0.5), 8, width(2, 1.3), 12, width(3, 2)];
const ROUND = { 'line-cap': 'butt', 'line-join': 'round' } as const;

/** The style layers, bottom first (`ROAD_LAYER_ORDER`), for the date `t` and `span` and the selected road (or null). */
export function roadLayers(t: number, span: number, selected: string | null): LayerSpecification[] {
  const window = timeFilter(t, span);
  const chosen: ExpressionSpecification = ['all', ['==', ['get', 'id'], selected ?? ''], window];
  return [
    { id: ROAD_LAYERS.selected, type: 'line', source: ROAD_SOURCE, filter: chosen, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ROAD_INK, 'line-opacity': 0.3, 'line-width': 9 } },
    { id: ROAD_LAYERS.certain, type: 'line', source: ROAD_SOURCE, filter: layerFilter('certain', window), layout: ROUND, paint: { 'line-color': ROAD_INK, 'line-width': WIDTH } },
    { id: ROAD_LAYERS.estimate, type: 'line', source: ROAD_SOURCE, filter: layerFilter('estimate', window), layout: ROUND, paint: { 'line-color': ROAD_INK, 'line-width': WIDTH, 'line-dasharray': [4, 2] } },
    { id: ROAD_LAYERS.reconstruction, type: 'line', source: ROAD_SOURCE, filter: layerFilter('reconstruction', window), layout: ROUND, paint: { 'line-color': ROAD_INK, 'line-width': WIDTH, 'line-dasharray': [1.5, 2] } },
  ];
}

/** The part of MapLibre's `Map` the controller uses, so a test passes a fake. */
export interface RoadMap {
  addSource(id: string, source: GeoJSONSourceSpecification): unknown;
  getSource(id: string): unknown;
  removeSource(id: string): unknown;
  addLayer(layer: LayerSpecification, before?: string): unknown;
  getLayer(id: string): unknown;
  removeLayer(id: string): unknown;
  moveLayer(id: string, before?: string): unknown;
  getLayersOrder(): string[];
  setFilter(id: string, filter: FilterSpecification | null): unknown;
  getBounds(): { getWest(): number; getSouth(): number; getEast(): number; getNorth(): number };
  on(type: 'styledata' | 'moveend', listener: () => void): unknown;
  off(type: 'styledata' | 'moveend', listener: () => void): unknown;
}

/** The layers the roads stay under, from the top: the voyages, then the place squares, else the event halo. */
const TAIL_ANCHORS = [FLOW_LAYER_ORDER[0]!, 'place-square', 'event-halo'];

export interface RoadDeps {
  load?: () => Promise<RoadDoc>;
  /** Called when the status or the number of roads drawn changes. */
  onChange: (snapshot: RoadSnapshot) => void;
  /** Called with the longest roads in view at the date (the keyboard list) when they change; an empty list when the layer is off. */
  onActive?: (roads: Road[]) => void;
}

export interface RoadSnapshot {
  /** `idle`: the layer is off. `failed`: the file could not load. */
  status: 'idle' | 'loading' | 'ready' | 'failed';
  /** The roads on the map at the date, in the whole world. */
  drawn: number;
}

export const IDLE_ROADS: RoadSnapshot = { status: 'idle', drawn: 0 };

/**
 * The roads layer on one map, without React. The file is requested once, when the reader first turns the layer on, so a reader who
 * never does pays nothing. Nothing is on the map while the layer is off.
 */
export class RoadController {
  private active = false;
  private t = Number.NaN;
  private span = Number.NaN;
  private selected: string | null = null;
  private doc: RoadDoc | null = null;
  private byId = new Map<string, Road>();
  private loading = false;
  private failed = false;
  private onMap = false;
  private drawn = 0;
  private last = '';
  private lastIds = '';
  private readonly map: RoadMap;
  private readonly deps: RoadDeps;

  constructor(map: RoadMap, deps: RoadDeps) {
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
    if (this.onMap) this.applyFilters();
  }

  /** Tries the file again after a failure. */
  retry(): void {
    if (!this.failed) return;
    this.failed = false;
    this.update();
  }

  /** The road with `id`, if the file has it. */
  road(id: string): Road | null {
    return this.byId.get(id) ?? null;
  }

  dispose(): void {
    this.active = false;
    this.remove();
    this.emit();
  }

  snapshot(): RoadSnapshot {
    if (!this.active) return IDLE_ROADS;
    if (this.failed) return { status: 'failed', drawn: 0 };
    if (!this.doc) return { status: 'loading', drawn: 0 };
    return { status: 'ready', drawn: this.drawn };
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

  private draw(doc: RoadDoc): void {
    this.ensureLayers(doc);
    this.applyFilters();
    this.drawn = countActive(doc, this.t, this.span);
  }

  private applyFilters(): void {
    const window = timeFilter(this.t, this.span);
    for (const c of ['certain', 'estimate', 'reconstruction'] as const) this.map.setFilter(ROAD_LAYERS[c], layerFilter(c, window));
    this.map.setFilter(ROAD_LAYERS.selected, ['all', ['==', ['get', 'id'], this.selected ?? ''], window]);
  }

  private ensureLayers(doc: RoadDoc): void {
    if (!this.onMap) {
      if (!this.map.getSource(ROAD_SOURCE)) this.map.addSource(ROAD_SOURCE, { type: 'geojson', data: roadData(doc) as unknown as GeoJSONSourceSpecification['data'] });
      for (const layer of roadLayers(this.t, this.span, this.selected)) if (!this.map.getLayer(layer.id)) this.map.addLayer(withVisibility(layer, 'roads'), this.anchor());
      this.onMap = true;
      this.map.on('styledata', this.keepOrder);
      this.map.on('moveend', this.moved);
    }
    this.keepOrder();
  }

  /** The layer the roads go before: the first of the voyages, the place squares and the event halo that is on the map. */
  private anchor(): string | undefined {
    return TAIL_ANCHORS.find((id) => this.map.getLayer(id));
  }

  /** Keeps the road layers in a block directly under the voyages, or under the tail of the style. */
  private readonly keepOrder = (): void => {
    if (!this.onMap) return;
    const order = this.map.getLayersOrder();
    const anchor = this.anchor();
    const at = anchor ? order.indexOf(anchor) : order.length;
    const block = order.slice(Math.max(0, at - ROAD_LAYER_ORDER.length), at);
    if (block.length === ROAD_LAYER_ORDER.length && ROAD_LAYER_ORDER.every((id, i) => block[i] === id)) return;
    for (const id of ROAD_LAYER_ORDER) if (this.map.getLayer(id)) this.map.moveLayer(id, anchor);
  };

  private readonly moved = (): void => {
    this.emit();
  };

  private remove(): void {
    this.drawn = 0;
    if (!this.onMap) return;
    this.map.off('styledata', this.keepOrder);
    this.map.off('moveend', this.moved);
    for (const id of [...ROAD_LAYER_ORDER].reverse()) if (this.map.getLayer(id)) this.map.removeLayer(id);
    if (this.map.getSource(ROAD_SOURCE)) this.map.removeSource(ROAD_SOURCE);
    this.onMap = false;
  }

  // --- The file ---

  private load(): void {
    this.loading = true;
    (this.deps.load ?? loadRoads)().then(
      (doc) => {
        this.loading = false;
        this.doc = doc;
        this.byId = new Map(doc.roads.map((r) => [r.id, r]));
        this.update();
      },
      (error: unknown) => {
        this.loading = false;
        console.error('DIORAMA: the roads file could not load; the layer draws nothing.', error);
        this.failed = true;
        this.emit();
      },
    );
  }

  private view(): [number, number, number, number] | null {
    try {
      const b = this.map.getBounds();
      return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
    } catch {
      return null;
    }
  }

  private emit(): void {
    const s = this.snapshot();
    const roads = s.status === 'ready' && this.doc && this.onMap ? longestInView(this.doc, this.t, this.span, this.view()) : [];
    const ids = roads.map((r) => r.id).join(',');
    if (ids !== this.lastIds) {
      this.lastIds = ids;
      this.deps.onActive?.(roads);
    }
    const key = `${s.status}|${s.drawn}`;
    if (key === this.last) return;
    this.last = key;
    this.deps.onChange(s);
  }
}

// --- Clicks --------------------------------------------------------------------------------------------------

/** The part of MapLibre's `Map` the hit test uses. */
export interface RoadHitMap {
  getLayer(id: string): unknown;
  queryRenderedFeatures(geometry: [[number, number], [number, number]], options: { layers: string[] }): { properties?: Record<string, unknown> | null }[];
}

/**
 * The id of the road under `point` (canvas pixels), or null. An event dot, a place square or a voyage line within reach of the point
 * wins over a road (`above`): the reader who aims at one of them never gets the road behind it. Several roads under the point give
 * the first the map draws on top (`queryRenderedFeatures` order).
 */
export function roadAt(map: RoadHitMap, point: readonly [number, number], touch: boolean, above: readonly string[]): string | null {
  const r = touch ? FLOW_REACH_PX.touch : FLOW_REACH_PX.mouse;
  const box: [[number, number], [number, number]] = [
    [point[0] - r, point[1] - r],
    [point[0] + r, point[1] + r],
  ];
  const over = [...above, ...FLOW_HIT_LAYERS].filter((id) => map.getLayer(id));
  if (over.length && map.queryRenderedFeatures(box, { layers: over }).length) return null;
  const lines = ROAD_HIT_LAYERS.filter((id) => map.getLayer(id));
  if (!lines.length) return null;
  const id = map.queryRenderedFeatures(box, { layers: lines })[0]?.properties?.id;
  return typeof id === 'string' ? id : null;
}
