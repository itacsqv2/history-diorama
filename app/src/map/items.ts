/**
 * Selecting an event or a place on the map (#57 PR 3, #58 PR 2, design 2 "Selecting", 3.6).
 *
 * - A click, a tap or Enter finds the nearest place square within its half-size plus 4 px, or 12 px for
 *   a finger, and the dot #105 picks within its radius plus 4 px, or 12 px for a finger. That dot wins,
 *   unless it is the square's own event: then the place wins (Q1: its history lists it). Places whose
 *   squares share a point take turns: a repeat on that point opens the next by ID (#123). With no dot in
 *   reach the square wins; else the polity test runs (`selection.ts`), exactly as before. So an event
 *   drawn on another place stays clickable as its own dot (#58 M1, D1), and where no square is in reach
 *   the result is the #57 one.
 * - A ring marks the selected event or place at the point of its detail record, not of its marker, so it
 *   shows even where the map has not drawn the marker, at any date. A place's ring is wider, around its
 *   square. An event placed by an `Area` gets no ring. The ring has its own source and layer;
 *   `EventLayer.keepOnTop` keeps that layer above the dots, also across an era swap, which never removes it.
 *
 * Everything here works on small map interfaces, so tests pass a fake.
 */
import type { GeoJSONSourceSpecification, LayerSpecification } from 'maplibre-gl';
import type { DetailShard } from '@diorama/schema';
import type { PlaceStack } from '../panels/event/store';
import { DOT_RADIUS, ITEM_LAYER, ITEM_SOURCE } from './events';
import { SQUARE_HALF_PX } from './places';

// --- Hit test -------------------------------------------------------------------------------------------

/** How far beyond the dot's radius (px) a click still reaches it: a finger needs more room. */
export const DOT_SLOP_PX = { mouse: 4, touch: 12 } as const;

/** The distance (px) from a dot's centre within which a click or a tap selects it. */
export function dotReach(touch: boolean): number {
  return DOT_RADIUS + (touch ? DOT_SLOP_PX.touch : DOT_SLOP_PX.mouse);
}

/** A drawn dot: its event, its position in canvas pixels, and its `rank` (0 is the best-ranked marker). */
export interface DotHit {
  id: string;
  x: number;
  y: number;
  rank: number;
  /** The event's place, if any: that place's square wins over this dot (#58 M1). */
  placeId?: string;
}

/**
 * The nearest dot within `reach` of `point`, or null. At the same distance the better-ranked dot wins
 * (lower `rank`), whatever order the map lists them in: MapLibre lists the topmost drawn first.
 */
export function nearestDot(point: readonly [number, number], dots: readonly DotHit[], reach: number): DotHit | null {
  let best: DotHit | null = null;
  let bestD = Infinity;
  for (const d of dots) {
    const dist = Math.hypot(d.x - point[0], d.y - point[1]);
    if (dist > reach) continue;
    if (dist < bestD || (dist === bestD && best !== null && d.rank < best.rank)) {
      best = d;
      bestD = dist;
    }
  }
  return best;
}

/** The square of canvas pixels around `point` that holds every dot within `reach`. */
export type PixelBox = [[number, number], [number, number]];

/** A drawn place square: its place and its centre in canvas pixels. */
export interface SquareHit {
  id: string;
  x: number;
  y: number;
  /** The place's interval bounds as its square has them (`f`, `t`); a missing one is open (#123). */
  f?: number;
  t?: number;
}

/** How far beyond the square's half-size (px) a click still reaches it: the same slop as a dot (#58 Q1). */
export const SQUARE_SLOP_PX = DOT_SLOP_PX;

/** The half-side (px) of the box around a square's centre within which a click or a tap selects it. */
export function squareReach(touch: boolean): number {
  return SQUARE_HALF_PX + (touch ? SQUARE_SLOP_PX.touch : SQUARE_SLOP_PX.mouse);
}

/**
 * The square whose box of half-side `reach` holds `point`, nearest centre first, or null. At the same
 * distance the lower ID wins, so the answer never depends on the order the map lists the squares in.
 */
export function nearestSquare(point: readonly [number, number], squares: readonly SquareHit[], reach: number): SquareHit | null {
  let best: SquareHit | null = null;
  let bestD = Infinity;
  for (const s of squares) {
    const dx = Math.abs(s.x - point[0]);
    const dy = Math.abs(s.y - point[1]);
    if (dx > reach || dy > reach) continue;
    const dist = Math.hypot(dx, dy);
    if (dist < bestD || (dist === bestD && best !== null && s.id < best.id)) {
      best = s;
      bestD = dist;
    }
  }
  return best;
}

/**
 * The squares drawn at one point (#123): the nearest square's centre and every square with exactly that
 * centre, each place once, sorted by ID, so the first is `nearestSquare`'s answer. Empty with none in
 * reach. Squares 1 px apart are not a stack: they separate as the reader zooms in.
 */
export function nearestStack(point: readonly [number, number], squares: readonly SquareHit[], reach: number): SquareHit[] {
  const best = nearestSquare(point, squares, reach);
  if (!best) return [];
  const seen = new Set<string>();
  const stack: SquareHit[] = [];
  for (const s of squares) {
    if (s.x !== best.x || s.y !== best.y || seen.has(s.id)) continue;
    seen.add(s.id);
    stack.push(s);
  }
  return stack.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * The pick in a stack of IDs: the one after `current`, wrapping at the end, when `current` is in the
 * stack; else the first. A stack of one always picks its only place.
 */
export function stackPick(ids: readonly string[], current?: string | null): number {
  const at = current == null ? -1 : ids.indexOf(current);
  return at < 0 ? 0 : (at + 1) % ids.length;
}

export type MapHit = { kind: 'place'; square: SquareHit; stack: PlaceStack } | { kind: 'event'; dot: DotHit } | { kind: 'polity' };

const NO_SQUARES = (): readonly SquareHit[] => [];

/**
 * What a click, a tap or Enter at `point` selects. The squares at the nearest point form a stack (#123):
 * with `current`, the item selected or loading, in the stack, the next place by ID wins, wrapping;
 * otherwise the first. The dot #105 would pick (`nearestDot` over every dot in reach) wins, unless it is
 * the own event of any place in the stack (`placeId`): then the stack's pick wins. An exact distance tie
 * between an own dot and a foreign one goes to the foreign dot, so an event drawn on a place's own point
 * stays clickable. With no dot in reach the square wins; with neither, whatever the polity test finds.
 * `squaresIn` and `dotsIn` list the squares and dots drawn in a box of canvas pixels. With no square in
 * reach the answer is the dot-then-polity one of #57.
 */
export function hitAt(
  point: readonly [number, number],
  touch: boolean,
  dotsIn: (box: PixelBox) => readonly DotHit[],
  squaresIn: (box: PixelBox) => readonly SquareHit[] = NO_SQUARES,
  current?: string | null,
): MapHit {
  const [x, y] = point;
  const side = squareReach(touch);
  const squares = nearestStack(point, squaresIn([[x - side, y - side], [x + side, y + side]]), side);
  const ids = squares.map((s) => s.id);
  const index = squares.length > 0 ? stackPick(ids, current) : -1;
  const spans = squares.map((s): [number, number] => [s.f ?? -Infinity, s.t ?? Infinity]);
  const place = (): MapHit => ({ kind: 'place', square: squares[index], stack: { ids, index, spans } });
  const reach = dotReach(touch);
  const dots = dotsIn([[x - reach, y - reach], [x + reach, y + reach]]);
  const dot = nearestDot(point, dots, reach);
  if (!dot) return squares.length > 0 ? place() : { kind: 'polity' };
  const own = (d: DotHit) => d.placeId !== undefined && ids.includes(d.placeId);
  if (squares.length === 0 || !own(dot)) return { kind: 'event', dot };
  const foreign = nearestDot(point, dots.filter((d) => !own(d)), reach);
  const at = (d: DotHit) => Math.hypot(d.x - x, d.y - y);
  return foreign && at(foreign) === at(dot) ? { kind: 'event', dot: foreign } : place();
}

// --- The ring -------------------------------------------------------------------------------------------

/** The ring's colour: the halo's rust, opaque, so it reads over the ink dot and any fill. */
export const RING_COLOUR = '#b4472f';

/** The ring's radius around an event dot, and around a place square (it clears the square's corners). */
export const RING_RADIUS = { event: 9, place: 12 } as const;

/**
 * The point the ring marks: an event's own `Point` geometry, or a place's `point`. Null for no
 * selection, an `Area` event, a person or an entity.
 */
export function ringPoint(detail: DetailShard | null | undefined): [number, number] | null {
  if (!detail) return null;
  let g: unknown;
  if (detail.kind === 'event') g = detail.record.geometry;
  else if (detail.kind === 'place') g = (detail.record as { point?: unknown }).point;
  else return null;
  const { type, coordinates } = (g ?? {}) as { type?: unknown; coordinates?: unknown };
  if (type !== 'Point' || !Array.isArray(coordinates)) return null;
  const [lon, lat] = coordinates as unknown[];
  return typeof lon === 'number' && typeof lat === 'number' && Number.isFinite(lon) && Number.isFinite(lat) ? [lon, lat] : null;
}

export interface RingData {
  type: 'FeatureCollection';
  features: { type: 'Feature'; properties: { place?: true }; geometry: { type: 'Point'; coordinates: [number, number] } }[];
}

/** The ring's one feature at `point`; `place` marks it to draw the wider ring. */
export function ringData(point: [number, number] | null, place = false): RingData {
  return {
    type: 'FeatureCollection',
    features: point ? [{ type: 'Feature', properties: place ? { place: true } : {}, geometry: { type: 'Point', coordinates: point } }] : [],
  };
}

export function ringSource(): GeoJSONSourceSpecification {
  return { type: 'geojson', data: ringData(null) };
}

export function ringLayer(): LayerSpecification {
  return {
    id: ITEM_LAYER,
    type: 'circle',
    source: ITEM_SOURCE,
    // An open ring around the dot (radius 4.2 plus its 1.5 px stroke), leaving the dot itself visible;
    // around a place, wider than the square's corners (half-size 5.5, so 7.8 px from the centre).
    paint: { 'circle-radius': ['case', ['has', 'place'], RING_RADIUS.place, RING_RADIUS.event], 'circle-color': 'rgba(0, 0, 0, 0)', 'circle-stroke-color': RING_COLOUR, 'circle-stroke-width': 2.5 },
  };
}

/** The part of MapLibre's `Map` the ring uses. */
export interface RingMap {
  addSource(id: string, source: GeoJSONSourceSpecification): unknown;
  getSource(id: string): unknown;
  removeSource(id: string): unknown;
  addLayer(layer: LayerSpecification): unknown;
  getLayer(id: string): unknown;
  removeLayer(id: string): unknown;
}

/**
 * The ring's source and layer on one map. The layer is added on top; `EventLayer` keeps it there. `set`
 * draws the ring at a point, wider for a place, or removes it for null, and does nothing when neither
 * the point nor its kind has changed.
 */
export class ItemRing {
  private readonly map: RingMap;
  private key = JSON.stringify([null, false]);

  constructor(map: RingMap) {
    this.map = map;
    if (!map.getSource(ITEM_SOURCE)) map.addSource(ITEM_SOURCE, ringSource());
    if (!map.getLayer(ITEM_LAYER)) map.addLayer(ringLayer());
  }

  set(point: [number, number] | null, place = false): void {
    const key = JSON.stringify([point, point !== null && place]);
    if (key === this.key) return;
    const source = this.map.getSource(ITEM_SOURCE) as { setData(data: unknown): unknown } | undefined;
    if (!source) return;
    source.setData(ringData(point, place));
    this.key = key;
  }

  dispose(): void {
    if (this.map.getLayer(ITEM_LAYER)) this.map.removeLayer(ITEM_LAYER);
    if (this.map.getSource(ITEM_SOURCE)) this.map.removeSource(ITEM_SOURCE);
  }
}
