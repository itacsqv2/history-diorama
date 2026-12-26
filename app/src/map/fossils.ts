import type { ExpressionSpecification, GeoJSONSourceSpecification, LayerSpecification, SourceSpecification } from 'maplibre-gl';
import { DATA_ROOT } from './eras';
import { ageMaAt, type Slice } from './paleo';
import { classOf, FOSSIL_CLASSES, FOSSIL_FILL_OPACITY, type FossilClass } from './fossilClasses';
import { withVisibility } from './shown';

/**
 * The fossil layer (#203, design 3.5): PBDB occurrence counts in 3 degree hexagons, drawn over the paleogeography
 * slice. `pbdb/occurrences.json` holds, for each Phanerozoic stage, one cell set for every slice the map draws while
 * the date is inside the stage, already moved to that slice's age (#203a). So the browser only looks the set up and
 * draws it: no plate model runs here. The counts are occurrences dated to the stage, not a record of when the
 * animals lived there (36.1% of the collections span more than one stage).
 */
export const FOSSILS_URL = `${DATA_ROOT}pbdb/occurrences.json`;

/** The stage table starts 538.8 Ma ago (the base of the Cambrian's first age): no request is made for an older date. */
export const FOSSIL_OLDEST_MA = 538.8;

/** The layers sit between the slices (before `reference-slot`) and the lakes: over every slice, under the events. */
export const FOSSIL_BEFORE = 'lakes';
export const FOSSIL_PREFIX = 'fossil-';
/** The lowest layer of the first-fossil points (#247, loaded lazily): every cell set goes under it, so a set added later never covers a point. */
export const FIRST_POINTS_BOTTOM = `${FOSSIL_PREFIX}first-halo`;
/** The source of those points. It is named here so the map chunk can ask for it without loading the life code. */
export const FIRST_POINTS_SOURCE = `${FOSSIL_PREFIX}first-src`;

export type Cell = readonly [q: number, r: number, n: number];

export interface FossilSet {
  ageMa: number;
  model: string;
  occurrences: number;
  /** Sorted by q, then r; ids are canonical (the centre longitude lies in [-180, 180)). */
  cells: readonly Cell[];
}

export interface FossilStage {
  id: string;
  name: string;
  /** Millions of years before the present: the stage covers dates after `tAge` up to and including `bAge`. */
  bAge: number;
  tAge: number;
  slices: readonly FossilSet[];
}

export interface FossilDoc {
  /** Circumradius of a hexagon in the plane x = longitude in radians, y = sine of latitude. */
  cellSize: number;
  /** Oldest stage first. */
  stages: readonly FossilStage[];
}

const DOC_KEYS = ['schemaVersion', 'kind', 'sourceId', 'licence', 'stageTable', 'retrieved', 'unit', 'rule', 'sliceRule', 'positions', 'grid', 'models', 'stages'];
const GRID_KEYS = ['type', 'plane', 'widthDegreesAtEquator', 'cellSize', 'roundedTo', 'cell', 'antimeridian'];
const STAGE_KEYS = ['id', 'name', 'bAge', 'tAge', 'slices'];
const SLICE_KEYS = ['ageMa', 'model', 'occurrences', 'cells'];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const hasKeys = (v: Record<string, unknown>, keys: readonly string[]): boolean => {
  const have = Object.keys(v);
  return have.length === keys.length && keys.every((k) => k in v);
};
const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isAge = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/**
 * The document if it has exactly the shape `pipeline/pbdb.py` writes (`check_document`), else null. Hand-written: there is no
 * schema in `packages/schema` yet (a later ticket covers the three deep-time files). Every key is required, with no
 * extra one; stages run oldest first, a stage's slices youngest first with distinct ages, and each cell is three integers
 * with a count of at least 1, sorted by (q, r) and unique.
 */
export function parseFossils(doc: unknown): FossilDoc | null {
  if (!isObject(doc) || !hasKeys(doc, DOC_KEYS) || doc.schemaVersion !== 1 || doc.kind !== 'FossilOccurrences') return null;
  const { grid, models, stages } = doc;
  if (!isObject(grid) || !hasKeys(grid, GRID_KEYS) || typeof grid.cellSize !== 'number' || !(grid.cellSize > 0) || !Number.isFinite(grid.cellSize)) return null;
  if (!isObject(models) || !Array.isArray(stages)) return null;
  // The row of a cell is at most the one whose centre is at a pole, and an id is canonical when its centre lies in [-180, 180).
  const width = Math.round(360 / (grid.widthDegreesAtEquator as number));
  const maxRow = Math.ceil(1 / (1.5 * grid.cellSize)) + 1;
  if (!Number.isInteger(width) || width <= 0) return null;
  const out: FossilStage[] = [];
  for (const s of stages as unknown[]) {
    if (!isObject(s) || !hasKeys(s, STAGE_KEYS) || !isText(s.id) || !isText(s.name) || !isAge(s.bAge) || !isAge(s.tAge) || !(s.bAge > s.tAge) || !Array.isArray(s.slices) || s.slices.length === 0) return null;
    const previous = out[out.length - 1];
    if (previous && !(previous.tAge >= s.bAge)) return null;
    const slices: FossilSet[] = [];
    for (const w of s.slices as unknown[]) {
      if (!isObject(w) || !hasKeys(w, SLICE_KEYS) || !isAge(w.ageMa) || !isText(w.model) || !Object.hasOwn(models, w.model) || !isInt(w.occurrences) || !Array.isArray(w.cells) || w.cells.length === 0) return null;
      if (slices.length > 0 && !(slices[slices.length - 1]!.ageMa < w.ageMa)) return null;
      const cells: Cell[] = [];
      let sum = 0;
      for (const c of w.cells as unknown[]) {
        if (!Array.isArray(c) || c.length !== 3 || !isInt(c[0]) || !isInt(c[1]) || !isInt(c[2]) || c[2] < 1) return null;
        if (Math.abs(c[1]) > maxRow || !isCanonical(c[0], c[1], width)) return null;
        const last = cells[cells.length - 1];
        if (last && !(last[0] < c[0] || (last[0] === c[0] && last[1] < c[1]))) return null;
        cells.push([c[0], c[1], c[2]]);
        sum += c[2];
      }
      if (sum !== w.occurrences) return null;
      slices.push({ ageMa: w.ageMa, model: w.model, occurrences: w.occurrences, cells });
    }
    out.push({ id: s.id, name: s.name, bAge: s.bAge, tAge: s.tAge, slices });
  }
  return { cellSize: grid.cellSize, stages: out };
}

/** Whether `(q, r)` is the one id of its cell: the centre longitude is in [-180, 180), as `wrap_cell` of the build makes it. */
function isCanonical(q: number, r: number, width: number): boolean {
  return Math.floor((2 * q + r + width) / (2 * width)) === 0;
}

export async function loadFossils(url: string = FOSSILS_URL, fetchFn: typeof fetch = fetch): Promise<FossilDoc> {
  const response = await fetchFn(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const doc = parseFossils(await response.json());
  if (!doc) throw new Error(`${url}: not a fossil occurrence file`);
  return doc;
}

/**
 * The stage that holds the date `ageMa` million years ago: after `tAge` up to and including `bAge` (the rule of
 * the build). The present (age 0 or younger) belongs to the youngest stage. Null before the first stage and after
 * the last.
 */
export function stageAt(doc: FossilDoc, ageMa: number): FossilStage | null {
  if (!(ageMa === ageMa)) return null;
  const last = doc.stages[doc.stages.length - 1];
  if (last && ageMa <= last.tAge && last.tAge === 0) return last;
  return doc.stages.find((s) => s.tAge < ageMa && ageMa <= s.bAge) ?? null;
}

/** What the map shows for a date and the slice on screen: the stage, and its set on that slice, if it has one. */
export type FossilPick =
  | { kind: 'set'; stage: FossilStage; set: FossilSet; key: string }
  | { kind: 'empty'; stage: FossilStage | null }
  | { kind: 'before' };

/**
 * The cell set for the stage holding the date `t` and the slice `slice`. `empty`: the stage has no set on that slice, or
 * the file holds no stage for the date (a stage with no placed collection is not in the file; its `stage` is null).
 * `before`: the date is older than the stage table (538.8 Ma).
 */
export function pickFossils(doc: FossilDoc, t: number, slice: Slice): FossilPick {
  if (ageMaAt(t) > FOSSIL_OLDEST_MA) return { kind: 'before' };
  const stage = stageAt(doc, ageMaAt(t));
  if (!stage) return { kind: 'empty', stage: null };
  const set = stage.slices.find((w) => w.ageMa === slice.ageMa && w.model === slice.model);
  return set ? { kind: 'set', stage, set, key: pairKey(stage, set) } : { kind: 'empty', stage };
}

/** The sets of the stages just older and just younger than the one holding the date, on `slice`: the next ones a scrub may need. */
export function neighbourSets(doc: FossilDoc, t: number, slice: Slice): { key: string; stage: FossilStage; set: FossilSet }[] {
  const stage = stageAt(doc, ageMaAt(t));
  const i = stage ? doc.stages.indexOf(stage) : -1;
  if (i < 0) return [];
  const out: { key: string; stage: FossilStage; set: FossilSet }[] = [];
  for (const s of [doc.stages[i - 1], doc.stages[i + 1]]) {
    const set = s?.slices.find((w) => w.ageMa === slice.ageMa && w.model === slice.model);
    if (s && set) out.push({ key: pairKey(s, set), stage: s, set });
  }
  return out;
}

export const pairKey = (stage: FossilStage, set: FossilSet): string => `${stage.id}@${set.ageMa}`;

// --- Classes (the values are in `fossilClasses.ts`, which the legend imports without the map code) ---------------------

export { classOf, FOSSIL_CLASSES, FOSSIL_FILL_OPACITY, type FossilClass };
export const FOSSIL_EDGE = '#fbf8f1';
/** The outline starts at this zoom: below it the cells are too small for an edge to read. */
export const FOSSIL_EDGE_ZOOM = 3;

function colorExpression(): ExpressionSpecification {
  const [first, ...rest] = FOSSIL_CLASSES;
  return ['step', ['get', 'n'], first!.color, ...rest.flatMap((c): [number, string] => [c.min, c.color])] as ExpressionSpecification;
}

// --- Geometry ----------------------------------------------------------------------------------------------------

const SQRT3 = Math.sqrt(3);
const DEG = 180 / Math.PI;
/** A vertex at 180 degrees up to rounding is not across the antimeridian. */
const EDGE_EPS = 1e-9;

/**
 * The ring of the pointy-top hexagon of cell `(q, r)`, as `[lon, lat]` in degrees, closed. The plane is the one of
 * the build: x = longitude in radians, y = sine of latitude, so the vertices are the centre plus the circumradius
 * at 30, 90, ... degrees, and the latitude is the arcsine of y (clamped at the poles). Two cells share their
 * vertices exactly, so the layer has no gaps. `shift` moves the ring by whole turns of longitude, for the copy of a
 * cell that crosses the antimeridian.
 */
export function hexRing(q: number, r: number, cellSize: number, shift = 0): [number, number][] {
  const cx = cellSize * SQRT3 * (q + r / 2);
  const cy = cellSize * 1.5 * r;
  const ring: [number, number][] = [];
  for (let k = 0; k < 6; k++) {
    const angle = ((30 + 60 * k) * Math.PI) / 180;
    const x = cx + cellSize * Math.cos(angle);
    const y = Math.max(-1, Math.min(1, cy + cellSize * Math.sin(angle)));
    ring.push([x * DEG + shift, Math.asin(y) * DEG]);
  }
  ring.push(ring[0]!);
  return ring;
}

/** The longitudes (in degrees) a cell's rings are shifted by: none, plus a copy a turn away when it crosses 180. */
export function antimeridianShifts(q: number, r: number, cellSize: number): number[] {
  const lons = hexRing(q, r, cellSize).map((p) => p[0]);
  const shifts = [0];
  if (Math.max(...lons) > 180 + EDGE_EPS) shifts.push(-360);
  if (Math.min(...lons) < -180 - EDGE_EPS) shifts.push(360);
  return shifts;
}

export interface FossilFeatureCollection {
  type: 'FeatureCollection';
  features: { type: 'Feature'; properties: { n: number }; geometry: { type: 'Polygon'; coordinates: [number, number][][] } }[];
}

/** One polygon per cell (and per antimeridian copy), with the count as the property `n`. */
export function fossilGeoJson(set: FossilSet, cellSize: number): FossilFeatureCollection {
  const features: FossilFeatureCollection['features'] = [];
  for (const [q, r, n] of set.cells) {
    for (const shift of antimeridianShifts(q, r, cellSize)) {
      features.push({ type: 'Feature', properties: { n }, geometry: { type: 'Polygon', coordinates: [hexRing(q, r, cellSize, shift)] } });
    }
  }
  return { type: 'FeatureCollection', features };
}

// --- Map layers --------------------------------------------------------------------------------------------------

export interface FossilIds {
  source: string;
  fill: string;
  line: string;
}

export function fossilIds(key: string): FossilIds {
  return { source: `${FOSSIL_PREFIX}src@${key}`, fill: `${FOSSIL_PREFIX}fill@${key}`, line: `${FOSSIL_PREFIX}line@${key}` };
}

/** The layers of a set, hidden (opacity 0) until the swap. */
export function fossilLayers(ids: FossilIds): LayerSpecification[] {
  return [
    withVisibility({ id: ids.fill, type: 'fill', source: ids.source, paint: { 'fill-color': colorExpression(), 'fill-opacity': 0 } }, 'life'),
    withVisibility({ id: ids.line, type: 'line', source: ids.source, minzoom: FOSSIL_EDGE_ZOOM, paint: { 'line-color': FOSSIL_EDGE, 'line-width': 0.5, 'line-opacity': 0 } }, 'life'),
  ];
}

type SwapEvent = 'render';

/** The part of MapLibre's `Map` the fossil swap uses. */
export interface FossilMap {
  addSource(id: string, source: SourceSpecification): unknown;
  removeSource(id: string): unknown;
  getSource(id: string): unknown;
  addLayer(layer: LayerSpecification, before?: string): unknown;
  removeLayer(id: string): unknown;
  getLayer(id: string): unknown;
  setPaintProperty(id: string, name: string, value: unknown): unknown;
  isSourceLoaded(id: string): boolean;
  on(type: SwapEvent, listener: () => void): unknown;
  off(type: SwapEvent, listener: () => void): unknown;
  triggerRepaint(): void;
}

interface Slot {
  key: string;
  ageMa: number;
  ids: FossilIds;
  shown: boolean;
}

/**
 * The fossil sets on one map. Like the slice swap (`paleo.ts`): the set to show loads hidden, the set on screen stays
 * until it is loaded, and both change opacity in one turn, on a rendered frame, so no frame shows the old set over
 * the new land or none at all. `apply` names the set the slice on screen wants (`want`) and the sets that may be wanted next
 * (`next`: the slice the date will draw, and the stages beside this one on this slice; they are small and load ahead, so a
 * step over a stage boundary finds its set loaded). Nothing
 * else keeps a slot.
 */
export class FossilSwap {
  private readonly slots = new Map<string, Slot>();
  private want: { key: string; set: FossilSet } | null = null;
  private next: { key: string; set: FossilSet }[] = [];
  private cellSize = 0;
  private readonly map: FossilMap;
  private readonly onShown: (key: string | null) => void;

  constructor(map: FossilMap, onShown: (key: string | null) => void = () => undefined) {
    this.map = map;
    this.onShown = onShown;
    map.on('render', this.onRender);
  }

  /** The key of the set on screen, or null. */
  shownKey(): string | null {
    for (const s of this.slots.values()) if (s.shown) return s.key;
    return null;
  }

  /**
   * `want` null: nothing is drawn, at once. A set that is already loaded is swapped in this turn, so the caller (the slice
   * swap's own `onShown`) changes land and fossils together.
   */
  apply(want: { key: string; set: FossilSet } | null, next: { key: string; set: FossilSet }[], cellSize: number): void {
    this.want = want;
    this.next = next;
    this.cellSize = cellSize;
    if (!want) {
      const had = this.shownKey() !== null;
      for (const s of [...this.slots.values()]) this.remove(s);
      if (had) this.onShown(null);
      return;
    }
    for (const item of [want, ...next]) if (item && !this.slots.has(item.key)) this.add(item.key, item.set);
    if (!this.swapIn()) {
      // The land changed and the new set is not loaded yet: the old set is on the wrong land, so it goes now.
      for (const old of this.slots.values()) {
        if (!old.shown || old.ageMa === want.set.ageMa) continue;
        this.hide(old);
        this.onShown(null);
      }
    }
    this.prune();
  }

  dispose(): void {
    this.map.off('render', this.onRender);
    for (const s of [...this.slots.values()]) this.remove(s);
  }

  private add(key: string, set: FossilSet): void {
    const ids = fossilIds(key);
    this.slots.set(key, { key, ageMa: set.ageMa, ids, shown: false });
    this.map.addSource(ids.source, { type: 'geojson', data: fossilGeoJson(set, this.cellSize) as GeoJSONSourceSpecification['data'] });
    const before = this.map.getLayer(FIRST_POINTS_BOTTOM) ? FIRST_POINTS_BOTTOM : this.map.getLayer(FOSSIL_BEFORE) ? FOSSIL_BEFORE : undefined;
    for (const layer of fossilLayers(ids)) this.map.addLayer(layer, before);
    this.map.triggerRepaint();
  }

  private remove(slot: Slot): void {
    for (const id of [slot.ids.line, slot.ids.fill]) if (this.map.getLayer(id)) this.map.removeLayer(id);
    if (this.map.getSource(slot.ids.source)) this.map.removeSource(slot.ids.source);
    this.slots.delete(slot.key);
  }

  private hide(slot: Slot): void {
    this.map.setPaintProperty(slot.ids.fill, 'fill-opacity', 0);
    this.map.setPaintProperty(slot.ids.line, 'line-opacity', 0);
    slot.shown = false;
  }

  private prune(): void {
    const keep = new Set([this.want?.key, ...this.next.map((n) => n.key)]);
    for (const s of [...this.slots.values()]) if (!s.shown && !keep.has(s.key)) this.remove(s);
    // A shown set the slice no longer wants goes once the wanted one is in; until then it stays.
  }

  /** If the wanted set is loaded and hidden, swap it in: both opacities change in this turn. Returns whether it did. */
  private swapIn(): boolean {
    const want = this.want && this.slots.get(this.want.key);
    if (!want || want.shown || !this.map.isSourceLoaded(want.ids.source)) return false;
    for (const old of this.slots.values()) if (old.shown) this.hide(old);
    this.map.setPaintProperty(want.ids.fill, 'fill-opacity', FOSSIL_FILL_OPACITY);
    this.map.setPaintProperty(want.ids.line, 'line-opacity', 0.6);
    want.shown = true;
    this.onShown(want.key);
    return true;
  }

  private readonly onRender = (): void => {
    if (this.swapIn()) this.prune();
  };
}
