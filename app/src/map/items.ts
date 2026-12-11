/**
 * Selecting an event on the map (#57 PR 3, design 2 "Selecting", 3.6).
 *
 * - A click, a tap or Enter first tests the event dots: the nearest dot within its radius plus 4 px, or
 *   12 px for a finger, is selected. Only when no dot is in reach does the polity test run
 *   (`selection.ts`), exactly as before.
 * - A ring marks the selected event at the point of its detail record, not of its marker, so it shows
 *   even where the engine has not drawn the marker. An event placed by an `Area` gets no ring. The ring
 *   has its own source and layer; `EventLayer.keepOnTop` keeps that layer above the dots, also across an
 *   era swap, which never removes it.
 *
 * Everything here works on small map interfaces, so tests pass a fake.
 */
import type { GeoJSONSourceSpecification, LayerSpecification } from 'maplibre-gl';
import type { DetailShard } from '@diorama/schema';
import { DOT_RADIUS, ITEM_LAYER, ITEM_SOURCE } from './events';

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

export type MapHit = { kind: 'event'; dot: DotHit } | { kind: 'polity' };

/**
 * What a click, a tap or Enter at `point` selects: the nearest event dot in reach, else whatever the
 * polity test finds. `dotsIn` lists the dots drawn in a box of canvas pixels.
 */
export function hitAt(point: readonly [number, number], touch: boolean, dotsIn: (box: PixelBox) => readonly DotHit[]): MapHit {
  const reach = dotReach(touch);
  const [x, y] = point;
  const dot = nearestDot(point, dotsIn([[x - reach, y - reach], [x + reach, y + reach]]), reach);
  return dot ? { kind: 'event', dot } : { kind: 'polity' };
}

// --- The ring -------------------------------------------------------------------------------------------

/** The ring's colour: the halo's rust, opaque, so it reads over the ink dot and any fill. */
export const RING_COLOUR = '#b4472f';

/** The point the ring marks: the event's own `Point` geometry. Null for no event, or an `Area` event. */
export function ringPoint(detail: DetailShard | null | undefined): [number, number] | null {
  if (!detail || detail.kind !== 'event') return null;
  const g = detail.record.geometry;
  if (g.type !== 'Point') return null;
  const [lon, lat] = g.coordinates;
  return typeof lon === 'number' && typeof lat === 'number' && Number.isFinite(lon) && Number.isFinite(lat) ? [lon, lat] : null;
}

export interface RingData {
  type: 'FeatureCollection';
  features: { type: 'Feature'; properties: Record<string, never>; geometry: { type: 'Point'; coordinates: [number, number] } }[];
}

export function ringData(point: [number, number] | null): RingData {
  return {
    type: 'FeatureCollection',
    features: point ? [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: point } }] : [],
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
    // An open ring around the dot (radius 4.2 plus its 1.5 px stroke), leaving the dot itself visible.
    paint: { 'circle-radius': 9, 'circle-color': 'rgba(0, 0, 0, 0)', 'circle-stroke-color': RING_COLOUR, 'circle-stroke-width': 2.5 },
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
 * draws the ring at a point, or removes it for null, and does nothing when the point has not changed.
 */
export class ItemRing {
  private readonly map: RingMap;
  private key = 'null';

  constructor(map: RingMap) {
    this.map = map;
    if (!map.getSource(ITEM_SOURCE)) map.addSource(ITEM_SOURCE, ringSource());
    if (!map.getLayer(ITEM_LAYER)) map.addLayer(ringLayer());
  }

  set(point: [number, number] | null): void {
    const key = JSON.stringify(point);
    if (key === this.key) return;
    const source = this.map.getSource(ITEM_SOURCE) as { setData(data: unknown): unknown } | undefined;
    if (!source) return;
    source.setData(ringData(point));
    this.key = key;
  }

  dispose(): void {
    if (this.map.getLayer(ITEM_LAYER)) this.map.removeLayer(ITEM_LAYER);
    if (this.map.getSource(ITEM_SOURCE)) this.map.removeSource(ITEM_SOURCE);
  }
}
