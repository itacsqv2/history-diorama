import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { useI18n } from '../i18n/I18n';
import type { ExpressionSpecification, FilterSpecification, LngLat, Map as MapLibreMap, PointLike } from 'maplibre-gl';
import { isId, resolveId } from '@diorama/schema';
import type { RowFields } from './eras';
import type { ArchiveYear } from './usePolities';
import { usePolityStore, type PendingSelection, type PolityDetail, type PolityName, type Reopen, type Selected, type Via } from '../panels/polity/store';
import { useItemStore, type ItemState, type ItemVia } from '../panels/event/store';
import { useCited } from '../data/cited';
import { loadRedirects, type RedirectMap } from '../data/redirects';
import { providePolityProbe, withdrawPolityProbe, type PolityHere, type PolityProbe } from '../data/polityAt';
import { provideReveal, revealAt, withdrawReveal, type Reveal } from '../data/reveal';
import { EVENT_LAYERS } from './events';
import type { PaneRole } from './panes';
import { flowClaims } from './flows';
import { roadClaims } from './roadClaims';
import { hitAt, ItemRing, ringPoint, type DotHit, type PixelBox, type RingMap, type SquareHit } from './items';
import { PLACE_LAYERS } from './places';
import { AGG_MAX_ZOOM, AGG_OPACITY, BASE_IDS, LABEL_SOURCE, POLITY_LAYERS, POLITY_SOURCE, polityLayers, timeFilterYear } from './style';

/**
 * Selecting a polity (issue #13, design 2 "Selecting", 3.6 "Selection").
 *
 * - A click or tap on the shown archive selects the polity under it. With the map focused, Enter
 *   selects the polity at the centre of the map the panel leaves clear, and Escape clears the selection.
 * - The selected point (where the reader clicked, or that centre) stays in view: when the panel opens
 *   over it, as the phone's bottom sheet does, the map eases it clear without changing zoom or date.
 *   An Enter pressed before that ease ends waits for it, so it selects at the clear centre the reader sees.
 * - The selection is an entity plus its aggregate flag. Every polity border layer outlines the rows of
 *   that pair, and those layers already show only the rows of the date, so the outline follows the
 *   entity to its shape at each year without any filter of its own.
 * - A click on a fill selects that polity. An aggregate (D1) has no fill: a click near its dashed
 *   outline selects it where no fill is under the pointer, or when the polity under it is already
 *   selected (a second click on the outline).
 * - An era swap re-applies the outline in its own turn, so the swap frame already draws it (#65).
 * - When the drawn year changes, the panel follows the entity to its row at that year, read from the
 *   era's label points, which hold every row of the era wherever the map looks. When the entity has no
 *   row at that year, the selection is cleared and the reader is told.
 * - The panel shows only what the data carries: names and the source row's years from the label point
 *   the tile row's `i` names, status, dataset and version from the era index, and the source record from
 *   `sources.json` (#107). A tile row whose label point is missing or is another row opens nothing.
 * - An event dot in reach wins over the polity under it (#57, `items.ts`). Selecting an event replaces
 *   the polity through the item store, and the reveal waits until the event's detail has loaded, so the
 *   panel it opens is laid out. An event selection does not follow the date.
 */

// --- Years ------------------------------------------------------------------------------------------

/** A Cliopatria year as an astronomical year (`pipeline/polities/years.py`): -100 is -99, 1500 stays. */
export function astronomical(year: number): number {
  return year < 0 ? year + 1 : year;
}

/**
 * The source row's `FromYear` and `ToYear` (inclusive, Cliopatria's signed years) from the tile's row
 * key `Name|FromYear|ToYear`. Names may contain `|`, so the years are the last two fields. Null when
 * the key does not end in two such years.
 */
export function parseRowKey(rk: unknown): { from: number; to: number } | null {
  if (typeof rk !== 'string') return null;
  const parts = rk.split('|');
  if (parts.length < 3) return null;
  const [from, to] = parts.slice(-2);
  if (!/^-?\d+$/.test(from) || !/^-?\d+$/.test(to)) return null;
  const f = Number(from);
  const t = Number(to);
  // Cliopatria has no year 0 as a start (design 3.6): such a key is not one of its rows.
  if (f === 0 || t < f) return null;
  return { from: f, to: t };
}

/**
 * True when Back to a polity (#58 PR 3), which sets `reopen`, selected a saved row that the date `t` has
 * left: the map must then follow the selection to the row at the drawn year. Any other selection, or a
 * row whose years still hold `t`, is left alone.
 */
export function backLeftRow(selected: Selected | null, reopen: Reopen | null, t: number): boolean {
  return reopen !== null && rowLeft(selected, t);
}

/**
 * True when the date `t` is outside the years of the selected row. In compare mode (#158) the right map can pick a row of
 * the date it still shows, a moment after the page's date has moved on: the selection then follows the page's date.
 */
export function rowLeft(selected: Selected | null, t: number): boolean {
  if (!selected?.detail) return false;
  const year = Math.floor(t);
  return year < selected.detail.years.start || year > selected.detail.years.last;
}

/**
 * The years a shape is valid, astronomical and inclusive. A tile's `f`/`t` are cut at its era's
 * bounds (design 3.6), so the Duchy of Milan's 1497–1501 row reads 1500–1501 in the 1500 archive. The
 * row key keeps the source years, so they come from there. If the key cannot be read, or does not
 * contain the tile's years, the tile's own `[f, t)` is used.
 */
export function shapeYears(f: number, t: number, rk: unknown): { start: number; last: number } {
  const key = parseRowKey(rk);
  if (key) {
    const start = astronomical(key.from);
    const last = astronomical(key.to);
    if (start <= f && t <= last + 1) return { start, last };
  }
  return { start: f, last: t - 1 };
}

// --- Data ---------------------------------------------------------------------------------------------

/** A label point's properties (`era.label_feature` in the pipeline). */
export interface LabelRow {
  /** The point's position in its label points document: a tile row's `i` (#107). */
  i: number;
  id: string;
  e: string;
  n: string;
  nIt?: string;
  f: number;
  t: number;
  agg: boolean;
  a: number;
  /** The source row key `Name|FromYear|ToYear` (`parseRowKey`). */
  rk?: string;
  /** The label point `[lon, lat]`, where a search pick reveals the row (#155, D5). */
  x?: readonly [number, number];
}

const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/**
 * The rows of a label points document, in its order. Features without the fields a row needs are
 * skipped, and every row keeps its position in the document as `i`, so a skipped feature does not move
 * the rows after it (#107).
 */
export function parseLabelRows(doc: unknown): LabelRow[] {
  const features = (doc as { features?: unknown } | null)?.features;
  if (!Array.isArray(features)) return [];
  const rows: LabelRow[] = [];
  for (const [i, feature] of (features as ({ properties?: Record<string, unknown>; geometry?: { type?: unknown; coordinates?: unknown } } | null)[]).entries()) {
    const p = feature?.properties;
    const g = feature?.geometry;
    if (!p || !isText(p.id) || !isText(p.e) || !isText(p.n) || !isInt(p.f) || !isInt(p.t)) continue;
    rows.push({
      i,
      id: p.id,
      e: p.e,
      n: p.n,
      nIt: isText(p.n_it) ? p.n_it : undefined,
      f: p.f,
      t: p.t,
      agg: p.agg === 1,
      a: typeof p.a === 'number' ? p.a : 0,
      rk: isText(p.rk) ? p.rk : undefined,
      x: g?.type === 'Point' && Array.isArray(g.coordinates) && g.coordinates.length >= 2 && g.coordinates.slice(0, 2).every((v) => typeof v === 'number' && Number.isFinite(v))
        ? [g.coordinates[0] as number, g.coordinates[1] as number]
        : undefined,
    });
  }
  return rows;
}

/** The row at position `i` of its document, or null when that feature was skipped or is not there. */
export function labelRowAt(rows: readonly LabelRow[], i: number): LabelRow | null {
  if (!Number.isInteger(i) || i < 0) return null;
  // Rows are in document order and every skipped feature only moves a row earlier, so the row at
  // position `i` is at index `i` or before it.
  if (rows[i]?.i === i) return rows[i];
  let lo = 0;
  let hi = Math.min(i, rows.length - 1);
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].i === i) return rows[mid];
    if (rows[mid].i < i) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

/**
 * The row of entity `e` (aggregate or not) valid in `year`. If several are, `prefer` wins when it is
 * one of them, so the panel does not jump between rows; otherwise the largest.
 */
export function rowAt(rows: readonly LabelRow[], e: string, agg: boolean, year: number, prefer?: string): LabelRow | null {
  let best: LabelRow | null = null;
  for (const r of rows) {
    if (r.e !== e || r.agg !== agg || r.f > year || r.t <= year) continue;
    if (r.id === prefer) return r;
    if (!best || r.a > best.a) best = r;
  }
  return best;
}

// --- A link's selection (#15) ---------------------------------------------------------------------------

export type Restored =
  | { kind: 'found'; e: string; row: LabelRow }
  /** The entity is in the era's data, with no row at the year. */
  | { kind: 'absent'; name: PolityName }
  /** Neither the entity nor its redirect target is in the era's data. */
  | { kind: 'unresolved' };

/**
 * Finds a link's selection in the shown era's label rows at `year`, following the redirect map
 * (`data/redirects.ts`, #69) from a merged ID to its target. A cycle, a chain too long, or a target with
 * no row in the era leaves it unresolved. The date the map draws wins over the year in the link, as it
 * does for a live selection, which follows the date.
 */
export function restoreSelection(key: PendingSelection, rows: readonly LabelRow[], year: number, redirects: RedirectMap): Restored {
  if (!isId(key.e)) return { kind: 'unresolved' };
  const known = (id: string) => rows.some((r) => r.e === id && r.agg === key.agg);
  const e = resolveId(key.e, redirects, known);
  if (e === null) return { kind: 'unresolved' };
  const row = rowAt(rows, e, key.agg, year);
  if (row) return { kind: 'found', e, row };
  const any = rows.find((r) => r.e === e && r.agg === key.agg)!;
  return { kind: 'absent', name: { n: any.n, nIt: any.nIt } };
}

/** The era start in a shown archive's suffix, `@1500` or `@1500~2` after a Retry (`polityIds`). */
export function eraStartOf(suffix: string): number | null {
  const m = /^@(-?\d+)(~\d+)?$/.exec(suffix);
  return m ? Number(m[1]) : null;
}

/**
 * True when the archive on screen is the one the date asks for: same era, filtered to the same year.
 * A link's selection is looked up only then. During an era crossing, or before the throttled filter
 * catches up with a new date, the archive on screen is still the old one, and its label points would
 * wrongly say the polity is not there (review on #68).
 */
export function showsTarget(shown: Shown | null, target: ArchiveYear | null): boolean {
  return !!shown && !!target && eraStartOf(shown.suffix) === target.start && shown.year === target.year;
}

/**
 * A tile feature's detail (#107). The tile row carries `i`, `e`, `f`, `t`, `agg` and `c`; its label row
 * (`rows`, at position `i`) carries the ID, names and row key, and the era index the fields every row
 * shares. Null when a field is missing, when there is no label row at `i`, or when that row's `e`, `f`,
 * `t` or `agg` differ from the tile's: a broken join opens nothing rather than another row's data.
 */
export function detailFrom(p: Record<string, unknown>, rows: readonly LabelRow[], shared: RowFields | null): PolityDetail | null {
  const { i, e, f, t, agg } = p;
  if (!shared || !isInt(i) || !isText(e) || !isInt(f) || !isInt(t)) return null;
  const row = labelRowAt(rows, i);
  if (!row || row.e !== e || row.f !== f || row.t !== t || row.agg !== (agg === 1)) return null;
  const { status, ds, v } = shared;
  return { id: row.id, e, agg: row.agg, name: { n: row.n, nIt: row.nIt }, years: shapeYears(f, t, row.rk), status, ds, v };
}

// --- The shown archive -----------------------------------------------------------------------------------

/** The part of MapLibre's `Map` used to find the shown archive. */
export interface ShownMap {
  getLayersOrder(): string[];
  getPaintProperty(layer: string, name: string): unknown;
  getFilter(layer: string): unknown;
}

export interface Shown {
  /** The `@…` suffix of the archive's IDs (`polityIds`): its era start and Retry generation. */
  suffix: string;
  /** The year its layers are filtered to. */
  year: number;
  source: string;
  labels: string;
  fill: string;
  line: string;
  agg: string;
}

/**
 * The archive the reader sees. Hidden archives have opacity 0 (`crossing.ts`) and still answer
 * queries, so a click must only read the one whose fill is at opacity 1.
 */
export function shownArchive(map: ShownMap): Shown | null {
  const prefix = `${POLITY_LAYERS.fill}@`;
  for (const id of map.getLayersOrder()) {
    if (!id.startsWith(prefix) || map.getPaintProperty(id, 'fill-opacity') !== 1) continue;
    const year = timeFilterYear(map.getFilter(id));
    if (year === null) return null;
    const suffix = id.slice(POLITY_LAYERS.fill.length);
    return {
      suffix,
      year,
      source: POLITY_SOURCE + suffix,
      labels: LABEL_SOURCE + suffix,
      fill: id,
      line: POLITY_LAYERS.line + suffix,
      agg: POLITY_LAYERS.agg + suffix,
    };
  }
  return null;
}

type Hit = { properties: Record<string, unknown> };

/**
 * The properties of the polity a click hit. The fill under the pointer wins, so members stay easy to
 * pick. An aggregate outline near the pointer wins only where no fill is under it, or when the fill's
 * polity is already selected: clicking the outline again selects the grouping.
 *
 * A hit without an entity ID `e` is not a polity: Cliopatria's RELATION rows, such as "(Alliance between
 * Han Dynasty and Xiongnu)", draw as outlines but carry none (#108). The click goes on as if they were
 * not there: the fill under them wins, or nothing is picked.
 */
export function pickPolity(aggHits: readonly Hit[], fillHits: readonly Hit[], current: { e: string; agg: boolean } | null): Record<string, unknown> | null {
  const fill = fillHits.find((h) => isText(h.properties.e))?.properties ?? null;
  const agg = aggHits.find((h) => isText(h.properties.e))?.properties ?? null;
  if (fill && agg && current && !current.agg && fill.e === current.e) return agg;
  return fill ?? agg;
}

/** How near (px) a click must be to an aggregate's dashed outline to reach it: a finger needs more room. */
export const AGG_HIT_PX = { mouse: 4, touch: 12 } as const;

// --- The outline ----------------------------------------------------------------------------------------

export const SELECTED_COLOUR = '#2b2621';

/** True for the rows of the selected entity and kind. */
export function isSelected(e: string, agg: boolean): ExpressionSpecification {
  return ['all', ['==', ['get', 'e'], e], ['==', ['get', 'agg'], agg ? 1 : 0]];
}

type PaintValue = number | string | ExpressionSpecification;

/**
 * `base` for other rows, `pick(base)` for the selected ones. A zoom curve keeps its stops and wraps
 * each output, because MapLibre allows `zoom` only at the top of an expression.
 */
export function emphasise(base: PaintValue, selected: ExpressionSpecification, pick: (v: PaintValue) => PaintValue): ExpressionSpecification {
  if (Array.isArray(base) && base[0] === 'interpolate' && JSON.stringify(base[2]) === '["zoom"]') {
    const [, kind, input, ...stops] = base as unknown[];
    const wrapped = stops.map((s, i) => (i % 2 === 0 ? s : ['case', selected, pick(s as PaintValue), s]));
    return ['interpolate', kind, input, ...wrapped] as unknown as ExpressionSpecification;
  }
  return ['case', selected, pick(base), base] as unknown as ExpressionSpecification;
}

export type BorderKind = 'line' | 'agg';

/** The style's own border paint, which the outline restores when nothing is selected. */
function basePaint(kind: BorderKind): { colour: PaintValue; width: PaintValue } {
  const layer = polityLayers({ tiles: '', labels: '', layer: '' }, 0, 'en').above.find((l) => l.id === BASE_IDS[kind]);
  const paint = (layer as { paint?: Record<string, PaintValue> } | undefined)?.paint ?? {};
  return { colour: paint['line-color'], width: paint['line-width'] };
}
const BASE = { line: basePaint('line'), agg: basePaint('agg') } as const;

/** The selected width: thick enough to read over any fill. */
const widen = (v: PaintValue): PaintValue => (typeof v === 'number' ? v * 2 + 1.5 : v);

/** A layer's zoom range has no upper bound when it is this (MapLibre's default). */
export const NO_MAX_ZOOM = 24;

/** What a border layer draws for a selection; `opacity` and `maxzoom` only on the aggregate layer. */
export interface Outline {
  color: PaintValue;
  width: PaintValue;
  /** The opacity of the shown aggregate layer. The crossing hides a layer at 0, which stays as it is. */
  opacity?: PaintValue;
  maxzoom?: number;
}

/**
 * The paint that outlines `key` on one border layer, or restores the style when `key` is null.
 * A selected aggregate is drawn at full opacity and at every zoom; other aggregates keep their faint
 * outline below `AGG_MAX_ZOOM` and are hidden above it, as without a selection.
 */
export function outline(kind: BorderKind, key: { e: string; agg: boolean } | null, cited: readonly string[] = []): Outline {
  const base = BASE[kind];
  // A guided journey cites up to 3 polities (#271): each is outlined like the selected one, whichever of its rows (shape or grouping).
  const parts: ExpressionSpecification[] = [...(key ? [isSelected(key.e, key.agg)] : []), ...cited.map((e): ExpressionSpecification => ['==', ['get', 'e'], e])];
  const sel: ExpressionSpecification | null = parts.length === 0 ? null : parts.length === 1 ? parts[0]! : (['any', ...parts] as unknown as ExpressionSpecification);
  const color = sel ? emphasise(base.colour, sel, () => SELECTED_COLOUR) : base.colour;
  const width = sel ? emphasise(base.width, sel, widen) : base.width;
  if (kind === 'line') return { color, width };
  if (!sel || !(key?.agg || cited.length > 0)) return { color, width, opacity: AGG_OPACITY, maxzoom: AGG_MAX_ZOOM };
  const opacity = ['step', ['zoom'], ['case', sel, 1, AGG_OPACITY], AGG_MAX_ZOOM, ['case', sel, 1, 0]] as unknown as ExpressionSpecification;
  return { color, width, opacity, maxzoom: NO_MAX_ZOOM };
}

/** The border layer kind of a layer ID on the map, or null. */
export function borderKind(id: string): BorderKind | null {
  if (id.startsWith(`${POLITY_LAYERS.line}@`)) return 'line';
  if (id.startsWith(`${POLITY_LAYERS.agg}@`)) return 'agg';
  return null;
}

/** The part of MapLibre's `Map` the outline writes to. */
export interface OutlineMap {
  getLayersOrder(): string[];
  getLayer(id: string): unknown;
  getPaintProperty(layer: string, name: string): unknown;
  setPaintProperty(layer: string, name: string, value: unknown): unknown;
  setLayerZoomRange(layer: string, minzoom: number, maxzoom: number): unknown;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Brings every border layer on the map to the outline of `key`. It compares each layer's current
 * paint, not a list of layers done: the crossing removes an archive and later adds it again under the
 * same IDs, and the new layers start with the style's paint. A layer already right is left alone, so
 * this costs nothing when called on every style change.
 */
export function applyOutline(map: OutlineMap, key: { e: string; agg: boolean } | null, cited: readonly string[] = []): void {
  for (const id of map.getLayersOrder()) {
    const kind = borderKind(id);
    if (!kind) continue;
    const o = outline(kind, key, cited);
    if (!same(map.getPaintProperty(id, 'line-color'), o.color)) map.setPaintProperty(id, 'line-color', o.color);
    if (!same(map.getPaintProperty(id, 'line-width'), o.width)) map.setPaintProperty(id, 'line-width', o.width);
    if (o.opacity === undefined || o.maxzoom === undefined) continue;
    // The crossing shows and hides archives through opacity: 0 is hidden and stays so.
    const opacity = map.getPaintProperty(id, 'line-opacity');
    if (opacity !== 0 && !same(opacity, o.opacity)) map.setPaintProperty(id, 'line-opacity', o.opacity);
    const layer = map.getLayer(id) as { minzoom?: number; maxzoom?: number } | undefined;
    if (layer && (layer.maxzoom ?? NO_MAX_ZOOM) !== o.maxzoom) map.setLayerZoomRange(id, layer.minzoom ?? 0, o.maxzoom);
  }
}

// --- Keeping the selection in view (#65) ------------------------------------------------------------------

/** A box in page pixels, as `getBoundingClientRect` gives it. */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * How many pixels at the bottom of the map canvas the panel covers. On a phone the bottom sheet
 * spans the map and covers its lower part. On a wide screen the open panel sits beside the map, which
 * narrows, and the collapsed one is a handle in a corner: neither spans half the map, so neither counts.
 */
export function coveredBelow(canvas: Box, panel: Box | null): number {
  if (!panel) return 0;
  const across = Math.min(canvas.right, panel.right) - Math.max(canvas.left, panel.left);
  if (across < (canvas.right - canvas.left) / 2 || panel.top >= canvas.bottom || panel.bottom <= canvas.top) return 0;
  return canvas.bottom - Math.max(panel.top, canvas.top);
}

/** How far inside the clear map (px) the selected point must lie to count as in view. */
export const REVEAL_MARGIN_PX = 24;

/**
 * Where the camera puts the selected point `p` (canvas pixels) so the reader sees it, as an `easeTo`
 * offset from the canvas centre; null when `p` is in view already, so the camera does not move. A point
 * out of view goes to the centre of the part of the map the panel leaves clear: the same place as
 * MapLibre's `padding.bottom` equal to `covered`, without leaving that padding on the camera.
 */
export function revealOffset(p: { x: number; y: number }, width: number, height: number, covered: number): [number, number] | null {
  const m = REVEAL_MARGIN_PX;
  if (p.x >= m && p.x <= width - m && p.y >= m && p.y <= height - covered - m) return null;
  return clearOffset(covered);
}

/** The `easeTo` offset that puts a point at the centre of the clear map. */
export function clearOffset(covered: number): [number, number] {
  return [0, covered > 0 ? -covered / 2 : 0];
}

/**
 * True when the point `at` comes back from the pixel it projects to (#154): false on the far side of the
 * globe, whose points project inside the canvas too. `back` is that pixel unprojected. As `polityAt`
 * checks, to 0.01°.
 */
export function facesCamera(at: { lng: number; lat: number }, back: { lng: number; lat: number }): boolean {
  return Math.abs(back.lat - at.lat) <= 0.01 && Math.abs(((back.lng - at.lng + 540) % 360) - 180) <= 0.01;
}

/** The centre of the part of the map the panel leaves clear, in canvas pixels. */
export function clearCentre(width: number, height: number, covered: number): [number, number] {
  return [width / 2, Math.max(0, height - covered) / 2];
}

/** The camera calls the reveal makes. `P` is a map position (a MapLibre `LngLat`). */
export interface RevealMap<P> {
  project(at: P): { x: number; y: number };
  getZoom(): number;
  easeTo(options: { center: P; zoom: number; offset: [number, number]; animate: boolean }): unknown;
  isMoving(): boolean;
  once(type: 'moveend', listener: () => void): unknown;
}

/** The map canvas size and the pixels the panel covers at its bottom, measured when asked. */
export type RevealMeasure = () => { width: number; height: number; covered: number };

/** Frame and timer scheduling: `requestAnimationFrame` and `setTimeout` in the page. */
export interface Frames {
  request(run: () => void): number;
  cancel(id: number): void;
  after(ms: number, run: () => void): number;
  clear(id: number): void;
}

const animationFrames: Frames = {
  request: (run) => requestAnimationFrame(run),
  cancel: (id) => cancelAnimationFrame(id),
  after: (ms, run) => window.setTimeout(run, ms),
  clear: (id) => window.clearTimeout(id),
};

/**
 * How long a selection holds Enter without its reveal starting (ms). The reveal starts at the next
 * commit; a selection that never commits, because something cleared it first, must not hold Enter for
 * good. The Enter waiting then is dropped, and a commit that still comes later still reveals the point.
 */
export const REVEAL_HOLD_MS = 1000;

export interface RevealOptions<P> {
  frames?: Frames;
  /**
   * False when the point lies on the far side of the globe (#154): it projects inside the canvas, but the
   * reader cannot see it, so the camera moves. Defaults to true, as on the flat map.
   */
  facing?: (at: P) => boolean;
  /** False when the reader has moved the focus away from the map: an Enter that waited is then dropped. */
  focused?: () => boolean;
}

/**
 * The reveal (#65) and the Enter key that waits for it (#78).
 *
 * A selection holds the reveal from the moment it is made (`hold`). After the next commit (`committed`)
 * and two more frames, the panel the selection opened is laid out, and the camera eases the selected
 * point to the clear centre if it is out of view. The reveal ends when that ease ends (a drag that
 * interrupts it ends it too), or at once when the camera does not move or jumps. An Enter pressed
 * meanwhile (`afterReveal`) is applied when the reveal ends, so it selects at the clear centre the reader
 * then sees, not at one the camera is about to move. It is dropped if the reader moved the focus away.
 * Only a newer selection replaces a reveal; clearing the selection does not stop it. However fast the
 * keys come, the map ends in the same place. A link's selection cancels it (`cancel`): the link's camera
 * wins (AC-12).
 */
export function revealCamera<P>(map: RevealMap<P>, measure: RevealMeasure, reducedMotion: () => boolean, options: RevealOptions<P> = {}) {
  const frames = options.frames ?? animationFrames;
  const focused = options.focused ?? (() => true);
  const facing = options.facing ?? (() => true);
  let frame = 0;
  let timer = 0;
  let count = 0;
  /** The reveal in progress, 0 when none. */
  let current = 0;
  /** The point of a selection made but not yet committed. */
  let held: P | null = null;
  let waiting: (() => void) | null = null;
  const stop = () => {
    frames.cancel(frame);
    frames.clear(timer);
    frame = 0;
    timer = 0;
  };
  const end = (id: number) => {
    if (id !== current) return;
    current = 0;
    const run = waiting;
    waiting = null;
    if (run && focused()) run();
  };
  const reveal = (at: P) => {
    stop();
    const id = (current = ++count);
    frame = frames.request(() => {
      frame = frames.request(() => {
        frame = 0;
        const { width, height, covered } = measure();
        const offset = facing(at) ? revealOffset(map.project(at), width, height, covered) : clearOffset(covered);
        if (offset) {
          // The zoom is given: on the globe, easeTo otherwise rescales it with the latitude.
          map.easeTo({ center: at, zoom: map.getZoom(), offset, animate: !reducedMotion() });
          // An ease the reader interrupts ends here too.
          if (map.isMoving()) {
            map.once('moveend', () => end(id));
            return;
          }
        }
        end(id);
      });
    });
  };
  return {
    /** A selection at `at` was made: Enter waits until its reveal ends. A reveal not yet done is dropped. */
    hold(at: P): void {
      stop();
      held = at;
      const id = (current = ++count);
      timer = frames.after(REVEAL_HOLD_MS, () => {
        timer = 0;
        if (id !== current) return;
        current = 0;
        waiting = null; // the clear centre it would aim at is not known to be final
      });
    },
    /** React committed: the panel a held selection opened is on the page, so reveal its point. */
    committed(): void {
      const at = held;
      held = null;
      if (at !== null) reveal(at);
    },
    /** Runs `run` now, or when the reveal in progress ends. A later call replaces a waiting one. */
    afterReveal(run: () => void): void {
      if (current) waiting = run;
      else run();
    },
    /** Takes back a waiting Enter: the reader pressed Escape or clicked since. */
    drop(): void {
      waiting = null;
    },
    /** A link's selection: no reveal moves the camera, and a waiting Enter is dropped. */
    cancel(): void {
      stop();
      held = null;
      current = 0;
      waiting = null;
    },
  };
}

/** The item store's load in flight (#57), as the reveal reads it. */
export type ItemPending = { via: ItemVia } | null;

/**
 * The reveal's rule for events and places (#57): after each React commit, the reveal starts only when
 * no item is loading, and a link's load cancels it.
 *
 * - A click, a tap or Enter on a marker holds the reveal (`hold`) before the event's detail is fetched.
 *   The panel, and the phone's sheet, open only once it has loaded, so the reveal starts at the first
 *   commit after the load ends: loaded, failed, unknown, or overtaken by a polity, a clear or a replace.
 *   The hold therefore spans the detail fetch: on a slow load, an Enter pressed in the first second
 *   (`REVEAL_HOLD_MS`) is dropped, and the late reveal still pulls the camera back to the marker.
 * - A link's load cancels the reveal and any Enter waiting for it: the link's camera wins (AC-12, #78).
 *   It cancels once per load, on the commit that first shows it.
 */
export function itemReveal(camera: { committed(): void; cancel(): void }) {
  let last: ItemPending = null;
  return {
    committed(pending: ItemPending): void {
      if (pending !== last && pending?.via === 'link') camera.cancel();
      last = pending;
      if (!pending) camera.committed();
    },
  };
}

// --- The hook ---------------------------------------------------------------------------------------------

/**
 * The label rows of a label points source, read from the map's own copy. Keyed by the source object,
 * so a source the crossing adds again (a Retry, or an era coming back) is read afresh.
 */
const labelCache = new WeakMap<object, Promise<LabelRow[]>>();
function labelRows(map: MapLibreMap, sourceId: string): Promise<LabelRow[]> {
  const source = map.getSource(sourceId) as { getData?(): Promise<unknown> } | undefined;
  if (!source || typeof source.getData !== 'function') return Promise.reject(new Error(`${sourceId}: no label points`));
  let rows = labelCache.get(source);
  if (!rows) {
    rows = source.getData().then(parseLabelRows);
    labelCache.set(source, rows);
    rows.catch(() => labelCache.delete(source));
  }
  return rows;
}

/** The detail of label row `row` from a tile feature of the shown archive, if a loaded tile holds it (#107). */
function tileDetail(map: MapLibreMap, shown: Shown, row: LabelRow, rows: readonly LabelRow[], shared: RowFields | null): PolityDetail | null {
  const sourceLayer = (map.getLayer(shown.fill) as { sourceLayer?: string } | undefined)?.sourceLayer;
  if (!sourceLayer) return null;
  const filter: FilterSpecification = ['==', ['get', 'i'], row.i];
  for (const f of map.querySourceFeatures(shown.source, { sourceLayer, filter })) {
    const d = detailFrom(f.properties, rows, shared);
    if (d?.id === row.id) return d;
  }
  return null;
}

/** The event dots drawn in a box of canvas pixels, with their positions and ranks. None before the engine draws. */
function dotsIn(map: MapLibreMap, box: PixelBox): DotHit[] {
  if (!map.getLayer(EVENT_LAYERS.dot)) return [];
  const dots: DotHit[] = [];
  for (const f of map.queryRenderedFeatures(box, { layers: [EVENT_LAYERS.dot] })) {
    const id = f.properties.id;
    if (typeof id !== 'string' || f.geometry.type !== 'Point') continue;
    const { x, y } = map.project(f.geometry.coordinates as [number, number]);
    const rank = f.properties.rank;
    const placeId = f.properties.placeId;
    const dot: DotHit = { id, x, y, rank: typeof rank === 'number' ? rank : Number.MAX_SAFE_INTEGER };
    if (typeof placeId === 'string') dot.placeId = placeId;
    dots.push(dot);
  }
  return dots;
}

/** The place squares drawn in a box of canvas pixels, with their centres. None below zoom 11. */
function squaresIn(map: MapLibreMap, box: PixelBox): SquareHit[] {
  if (!map.getLayer(PLACE_LAYERS.square)) return [];
  const squares: SquareHit[] = [];
  for (const f of map.queryRenderedFeatures(box, { layers: [PLACE_LAYERS.square] })) {
    const id = f.properties.id;
    if (typeof id !== 'string' || f.geometry.type !== 'Point') continue;
    const { x, y } = map.project(f.geometry.coordinates as [number, number]);
    const square: SquareHit = { id, x, y };
    if (typeof f.properties.f === 'number') square.f = f.properties.f;
    if (typeof f.properties.t === 'number') square.t = f.properties.t;
    squares.push(square);
  }
  return squares;
}

/**
 * The item a click, a tap or Enter on a shared point moves on from (#123): the one loading, so two fast
 * clicks still advance; else the one shown; else the one whose load failed, so the next click passes it.
 */
export function cycleFrom(s: ItemState): string | null {
  return s.pending?.id ?? s.selected?.id ?? s.failed?.id ?? null;
}

/** True when the item store shows something Escape clears: a selection, a load, a failure or a note. */
export function hasItem(s: ItemState): boolean {
  return !!s.selected || !!s.pending || !!s.failed || s.unresolved !== null;
}

/** True when a click came from a finger, or the device's main pointer is coarse. */
export function isTouch(event: unknown): boolean {
  const type = (event as { pointerType?: unknown } | undefined)?.pointerType;
  if (type === 'touch' || type === 'pen') return true;
  if (type === 'mouse') return false;
  return window.matchMedia('(pointer: coarse)').matches;
}

/** True when the reader asked for less motion: the camera then jumps instead of easing. */
function reducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Selection on the map: click, tap and keyboard, the outline, and following the date. `t` is the
 * timeline date, named when the selection is cleared because the polity has no shape then.
 * `shared` are the era index's fields that every row shares, for the panel (#107).
 * `afterSwapRef` is set to a function that re-applies the outline; the crossing calls it in the turn of
 * an era swap (`usePolities`).
 */
export function usePolitySelection(
  map: MapLibreMap | null,
  t: number,
  target: ArchiveYear | null,
  shared: RowFields | null,
  role: PaneRole,
  afterSwapRef?: RefObject<(() => void) | null>,
): void {
  const { lead, active, split, seq } = role;
  const store = usePolityStore();
  const items = useItemStore();
  const { t: tr } = useI18n();
  const hint = split && active ? `${tr('compare.active')} ${tr('polity.keys')}` : tr('polity.keys');
  const latest = useRef({ store, items, t, target, shared });
  useLayoutEffect(() => {
    latest.current = { store, items, t, target, shared };
  });
  const itemPending = items.state.pending;
  const sel = store.state.selected;
  const keyE = sel?.e ?? null;
  const keyAgg = sel?.agg ?? false;
  const pending = store.state.pending;
  /** Looks up a link's selection in the shown archive; set while the map is live. */
  const restoreNow = useRef<((pending: PendingSelection) => void) | null>(null);
  /** Tells the reveal that React committed, with the item store's load; set while the map is live. */
  const committedNow = useRef<((pending: ItemPending) => void) | null>(null);
  /** Follows the selection to its row at the drawn year now; set while the map is live. */
  const followNow = useRef<(() => void) | null>(null);
  const selRow = sel?.rowId ?? null;
  /** What this map gives the panel while it is the active one: set while the map is live. */
  const offered = useRef<{ reveal: Reveal; probe: PolityProbe; focus: () => void } | null>(null);

  // Keyboard selection is discoverable: the canvas names its keys (WAI-ARIA `aria-keyshortcuts`).
  useEffect(() => {
    if (!map) return;
    const canvas = map.getCanvas();
    canvas.setAttribute('aria-keyshortcuts', 'Enter Escape');
    canvas.setAttribute('aria-description', hint);
  }, [map, hint]);

  useEffect(() => {
    if (!map) return;
    const canvas = map.getCanvas();
    let stopped = false; // an answer still on its way when this map goes is dropped
    let lastShown = '';
    const sigOf = (s: Shown | null) => (s ? `${s.suffix}:${s.year}` : '-');

    /** The canvas pixels the panel covers at the bottom of the map now. */
    const covered = () => {
      const panel = latest.current.store.panel.current;
      return coveredBelow(canvas.getBoundingClientRect(), panel ? panel.getBoundingClientRect() : null);
    };

    /**
     * The reveal starts after React has committed the selection. Two frames later the panel it opened
     * is laid out and the map has resized to it (MapLibre's resize observer runs after the first frame's
     * layout). The camera then brings the point into the clear map if it is not there. Zoom and date
     * stay (INV-1).
     */
    const camera = revealCamera<LngLat>(
      map as unknown as RevealMap<LngLat>,
      () => ({ width: canvas.clientWidth, height: canvas.clientHeight, covered: covered() }),
      reducedMotion,
      // A waiting Enter must not take the focus back from where the reader moved it. A keyboard
      // selection focuses the panel's name, and clearing it leaves the focus on the page: neither counts.
      {
        focused: () => {
          const active = document.activeElement;
          const panel = latest.current.store.panel.current;
          return !active || active === document.body || active === canvas || !!panel?.contains(active);
        },
        facing: (at) => {
          const { x, y } = map.project(at);
          return facesCamera(at, map.unproject([x, y]));
        },
      },
    );

    /**
     * A "here" or "meanwhile" row (#154) opens its event as a panel selection and moves the map to it: the
     * same reveal as a click on a marker, after the detail has loaded, with the zoom and the date kept. The
     * event already shown with nothing loading opens nothing new, so its reveal runs at once.
     */
    const revealRow: Reveal = ([lon, lat], id) => {
      // MapLibre's `project` and `easeTo` take any `{ lng, lat }` (LngLatLike), so no LngLat is built.
      camera.hold({ lng: lon, lat } as LngLat);
      const { items: it } = latest.current;
      if (it.state.selected?.id === id && !it.state.pending) camera.committed();
    };

    const selectAt = (point: [number, number], via: Via, touch: boolean) => {
      const { items: it } = latest.current;
      const hit = hitAt(point, touch, (box) => dotsIn(map, box), (box) => squaresIn(map, box), cycleFrom(it.state));
      if (hit.kind === 'event' || hit.kind === 'place') {
        const marker = hit.kind === 'event' ? hit.dot : hit.square;
        seq.current++; // a polity answer still on its way is dropped
        // Already selected with nothing else loading: nothing to do. Picked again while another item
        // loads: the store keeps it and drops that load. A place sharing its point is never picked
        // again here: the stack moves on to the next one (#123).
        if (it.state.selected?.id === marker.id && !it.state.pending) return;
        // The reveal waits for the detail: the panel opens only once it has loaded.
        camera.hold(map.unproject([marker.x, marker.y]));
        it.link(marker.id, via, hit.kind === 'place' ? { stack: hit.stack } : {});
        return;
      }
      const shown = shownArchive(map);
      if (!shown) return;
      const [x, y] = point;
      const r = touch ? AGG_HIT_PX.touch : AGG_HIT_PX.mouse;
      const box: [PointLike, PointLike] = [[x - r, y - r], [x + r, y + r]];
      const { store: s } = latest.current;
      const current = s.state.selected;
      let aggHits = map.queryRenderedFeatures(box, { layers: [shown.agg] });
      // Above AGG_MAX_ZOOM only a selected aggregate is drawn; the others are there at opacity 0.
      if (map.getZoom() >= AGG_MAX_ZOOM) aggHits = aggHits.filter((f) => current?.agg && f.properties.e === current.e);
      const props = pickPolity(aggHits, map.queryRenderedFeatures(point, { layers: [shown.fill] }), current);
      if (!props) {
        seq.current++;
        s.clear();
        return;
      }
      const id = ++seq.current;
      const at = map.unproject(point);
      const finish = (rows: LabelRow[]) => {
        if (id !== seq.current || stopped) return;
        const detail = detailFrom(props, rows, latest.current.shared);
        if (!detail) return;
        lastShown = sigOf(shown);
        camera.hold(at);
        latest.current.store.select({ e: detail.e, agg: detail.agg, rowId: detail.id, name: detail.name, detail }, via);
      };
      // Without the label points the tile row cannot be joined to its row: the click opens nothing (#107).
      labelRows(map, shown.labels).then(finish, () => finish([]));
    };

    /**
     * The first archive is shown: select a link's polity, or drop it and say why. The redirect map loads
     * here only, for a link's selection (#69). If it fails, the ID is tried as written: a merged ID is
     * then dropped with the usual note, with no Retry (#69 Q5).
     */
    const restore = (shown: Shown, pending: PendingSelection) => {
      // The link's camera wins (AC-12); a search pick (#155) asks for the reveal instead.
      if (!pending.reveal) camera.cancel();
      const id = ++seq.current;
      const redirects = loadRedirects().catch((error: unknown): RedirectMap => {
        console.warn('DIORAMA: the redirect map could not be loaded; the polity is tried as written.', error);
        return {};
      });
      Promise.all([labelRows(map, shown.labels), redirects]).then(
        ([rows, redirectMap]) => {
          if (id !== seq.current || stopped) return;
          const { store: now, t: date, target } = latest.current;
          if (now.state.pending !== pending) return;
          // The date moved on while the label points loaded: wait for its archive (`follow`).
          if (!showsTarget(shownArchive(map), target)) return;
          const found = restoreSelection(pending, rows, shown.year, redirectMap);
          if (found.kind === 'unresolved') return now.drop(null);
          if (found.kind === 'absent') return now.drop({ name: found.name, year: Math.floor(date) });
          const { row } = found;
          const detail = tileDetail(map, shown, row, rows, latest.current.shared);
          // A search pick (#155, D5): reveal the selected row at its label point (else the index's point)
          // once the panel has opened, and focus the name, as a panel selection does (D9).
          const at = pending.reveal ? (row.x ?? pending.reveal.x ?? null) : null;
          // The active map reveals it: in compare mode (#158) that can be the right one. No event has the empty ID.
          if (at) revealAt(at, '');
          // A search pick with no point to reveal: no older reveal may move the camera either.
          else if (pending.reveal) camera.cancel();
          now.select({ e: found.e, agg: pending.agg, rowId: row.id, name: { n: row.n, nIt: row.nIt }, detail }, pending.reveal ? 'keyboard' : 'pointer');
        },
        // Without the label points the link's selection cannot be checked: it waits for the next archive.
        (error: unknown) => console.error('DIORAMA: the label points could not be read for the selection', error),
      );
    };

    /** The drawn year changed: follow the entity to its row then, or clear it. */
    const follow = (shown: Shown | null) => {
      const { store: s } = latest.current;
      const pending = s.state.pending;
      if (pending) {
        if (shown && showsTarget(shown, latest.current.target)) restore(shown, pending);
        return;
      }
      const current = s.state.selected;
      if (!current) return;
      const id = ++seq.current;
      if (!shown) {
        s.gone(Math.floor(latest.current.t));
        return;
      }
      labelRows(map, shown.labels).then(
        (rows) => {
          if (id !== seq.current || stopped) return;
          const { store: now, t: date } = latest.current;
          const row = rowAt(rows, current.e, current.agg, shown.year, current.rowId);
          if (!row) {
            now.gone(Math.floor(date));
            return;
          }
          if (row.id === current.rowId && current.detail) return;
          const name = { n: row.n, nIt: row.nIt };
          now.update({ e: current.e, agg: current.agg, rowId: row.id, name, detail: tileDetail(map, shown, row, rows, latest.current.shared) });
        },
        // The label points failed: the selection stays as it is rather than be cleared on a guess.
        (error: unknown) => console.error('DIORAMA: the label points could not be read for the selection', error),
      );
    };

    const onRender = () => {
      const shown = shownArchive(map);
      const sig = sigOf(shown);
      if (sig === lastShown) return;
      lastShown = sig;
      follow(shown);
    };

    /** A row whose tile was off screen gets its details once a loaded tile holds it. */
    const onIdle = () => {
      const current = latest.current.store.state.selected;
      const shown = current && !current.detail ? shownArchive(map) : null;
      if (!current || !shown) return;
      // The label rows are cached once read, so this waits only for the first read of an archive's rows.
      labelRows(map, shown.labels).then(
        (rows) => {
          const { store: now, shared } = latest.current;
          if (stopped || now.state.selected !== current || sigOf(shownArchive(map)) !== sigOf(shown)) return;
          const row = rows.find((r) => r.id === current.rowId);
          const detail = row ? tileDetail(map, shown, row, rows, shared) : null;
          if (detail) now.update({ ...current, detail });
        },
        () => {}, // the details stay missing; `follow` reports a failed read
      );
    };

    const onClick = (e: { point: { x: number; y: number }; originalEvent?: unknown }) => {
      camera.drop();
      // A click on a voyage line is the flow's (`useFlows`), unless an event dot or a place square is in reach.
      if (flowClaims(map, [e.point.x, e.point.y], isTouch(e.originalEvent))) return;
      // The same for a Roman road line (`useRoads`): a voyage, an event dot or a place square in reach wins over it.
      if (roadClaims(map, [e.point.x, e.point.y], isTouch(e.originalEvent))) return;
      selectAt([e.point.x, e.point.y], 'pointer', isTouch(e.originalEvent));
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        // During a reveal the clear centre is about to move: select there once the camera is at rest (#78).
        camera.afterReveal(() => selectAt(clearCentre(canvas.clientWidth, canvas.clientHeight, covered()), 'keyboard', false));
      } else if (e.key === 'Escape') {
        camera.drop();
        const { store: s, items: it } = latest.current;
        const item = hasItem(it.state);
        if (!s.state.selected && !item) return;
        e.preventDefault();
        seq.current++;
        if (s.state.selected) s.clear();
        if (item) it.clear();
      }
    };

    /**
     * The place view's "In {polity}" (#58, Q4): the polity whose shown fill is under a point on screen.
     * Off screen, or with no archive shown, nothing is said.
     */
    const probe: PolityProbe = {
      async polityAt([lon, lat]): Promise<PolityHere> {
        const shown = shownArchive(map);
        if (!shown) return { kind: 'off' };
        const { x, y } = map.project([lon, lat]);
        if (!(x >= 0 && y >= 0 && x <= canvas.clientWidth && y <= canvas.clientHeight)) return { kind: 'off' };
        // On the globe a point on the far side projects inside the canvas too: the pixel then shows
        // another place, so the point must come back from its own pixel.
        const back = map.unproject([x, y]);
        if (Math.abs(back.lat - lat) > 0.01 || Math.abs(((back.lng - lon + 540) % 360) - 180) > 0.01) return { kind: 'off' };
        const props = map.queryRenderedFeatures([x, y], { layers: [shown.fill] })[0]?.properties;
        if (!props) return { kind: 'none' };
        const rows = await labelRows(map, shown.labels).catch((): LabelRow[] => []);
        const detail = detailFrom(props, rows, latest.current.shared);
        if (!detail) return { kind: 'none' };
        return { kind: 'polity', selected: { e: detail.e, agg: detail.agg, rowId: detail.id, name: detail.name, detail } };
      },
      onChange(listener) {
        map.on('idle', listener);
        return () => map.off('idle', listener);
      },
    };
    offered.current = { reveal: revealRow, probe, focus: () => canvas.focus() };

    const reveal = itemReveal(camera);
    committedNow.current = reveal.committed;
    restoreNow.current = (p) => {
      // A link names the selection now: the link's camera wins (AC-12). A search pick reveals it (#155).
      if (!p.reveal) camera.cancel();
      if (!lead) return; // the left map resolves it (#158)
      const shown = shownArchive(map);
      // Until the archive the date asks for is on screen, `follow` restores it when that one appears.
      if (shown && showsTarget(shown, latest.current.target)) restore(shown, p);
    };
    followNow.current = lead ? () => follow(shownArchive(map)) : null;
    map.on('click', onClick);
    // One map follows the date, the left one (#158): two would clear and update the one selection twice.
    if (lead) map.on('render', onRender);
    map.on('idle', onIdle);
    canvas.addEventListener('keydown', onKey);
    return () => {
      stopped = true;
      camera.cancel();
      map.off('click', onClick);
      map.off('render', onRender);
      map.off('idle', onIdle);
      canvas.removeEventListener('keydown', onKey);
      offered.current = null;
      restoreNow.current = null;
      committedNow.current = null;
      followNow.current = null;
    };
  }, [map, lead, seq]);

  // The panel's rows, its place view and its way back to the map use the map the reader last used (#158).
  useEffect(() => {
    const offer = offered.current;
    if (!map || !active || !offer) return;
    const focusMap = latest.current.store.focusMap;
    provideReveal(offer.reveal);
    providePolityProbe(offer.probe);
    focusMap.current = offer.focus;
    return () => {
      withdrawPolityProbe(offer.probe);
      withdrawReveal(offer.reveal);
      if (focusMap.current === offer.focus) focusMap.current = null;
    };
  }, [map, active]);

  // Back to a polity (#58 PR 3) selects the row saved when its related list opened an item. If the date
  // has left that row, the map follows it to the row at the drawn year, or clears it with the "no
  // recorded shape" note, as it does when the date moves. Only a Back selection, which carries `reopen`:
  // every other selection is the row the map drew, and keeps its behaviour. With two maps (#158) the right one can pick a
  // row the page's date has left (`rowLeft`), which is followed the same way.
  useEffect(() => {
    const { store: s, t: now } = latest.current;
    if (map && (backLeftRow(s.state.selected, s.state.reopen, now) || (split && rowLeft(s.state.selected, now)))) followNow.current?.();
  }, [map, split, keyE, keyAgg, selRow]);

  // A click, tap or Enter selected a polity: keep it in view once the panel has opened (#65). After
  // every commit, not only one that changes the selection: a selection cleared before React rendered
  // it must still let its reveal start and end, or Enter would wait for it (#78). A link's selection
  // is not revealed: the link's camera wins. While an event or a place loads, `itemReveal` holds the
  // reveal, and a link's load cancels it.
  useEffect(() => {
    committedNow.current?.(itemPending);
  });

  // A link pasted into the open page names a polity: look it up now if the archive on screen is the
  // one its date asks for, and again when the date's archive changes.
  useEffect(() => {
    if (map && pending) restoreNow.current?.(pending);
  }, [map, pending, target]);

  const cited = useCited();
  // The outline, on every border layer, shown or hidden, so a swap shows it at once. The crossing adds
  // and removes layers as the date moves, so it is brought up to date on every style change.
  useEffect(() => {
    if (!map) return;
    const key = keyE === null ? null : { e: keyE, agg: keyAgg };
    const apply = () => applyOutline(map as unknown as OutlineMap, key, cited);
    apply();
    // `styledata` fires after MapLibre has computed the frame's paint, so a swap would draw one frame
    // with the new archive's own aggregate paint, every aggregate at every zoom. The crossing calls
    // this in the swap's turn instead.
    map.on('styledata', apply);
    if (afterSwapRef) afterSwapRef.current = apply;
    return () => {
      map.off('styledata', apply);
      if (afterSwapRef?.current === apply) afterSwapRef.current = null;
    };
  }, [map, keyE, keyAgg, cited, afterSwapRef]);
}

/**
 * The ring at the selected event's or place's point (#57, #58, `items.ts`). It reads the detail record,
 * so it shows at any date and wherever the map has not drawn the marker. It does not follow the date: a
 * place whose square the date hides keeps its ring.
 */
export function useItemRing(map: MapLibreMap | null): void {
  const detail = useItemStore().state.selected?.detail ?? null;
  const ring = useRef<ItemRing | null>(null);
  useEffect(() => {
    if (!map) return;
    const r = new ItemRing(map as unknown as RingMap);
    ring.current = r;
    return () => {
      r.dispose();
      ring.current = null;
    };
  }, [map]);
  const point = ringPoint(detail);
  const lon = point?.[0];
  const lat = point?.[1];
  const place = detail?.kind === 'place';
  useEffect(() => {
    ring.current?.set(lon === undefined || lat === undefined ? null : [lon, lat], place);
  }, [map, lon, lat, place]);
}
