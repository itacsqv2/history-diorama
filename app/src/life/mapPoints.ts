import type { GeoJSONSource, GeoJSONSourceSpecification, LayerSpecification, SourceSpecification } from 'maplibre-gl';
import { FIRST_POINTS_BOTTOM, FIRST_POINTS_SOURCE, FOSSIL_PREFIX } from '../map/fossils';
import { withVisibility } from '../map/shown';
import { firstsIn, type Appearance, type Life } from './life';

/**
 * The map point of the first known fossils (#247, PR 3, design 3.78): for the stage under the date, one small point for each
 * group whose oldest occurrence our plate models place on the slice on screen. The point is the present-day place of
 * the occurrence moved to that slice by the build, so it sits on the coastline drawn with it; it is not PBDB's own
 * paleocoordinate. The point says "oldest fossil the database holds", never "where the group began".
 */
export interface LifePoint {
  id: string;
  name: string;
  rank: Appearance['rank'];
  collection: string;
  /** The collection's own age range in Ma, older bound first. */
  rangeMa: readonly [number, number];
  lng: number;
  lat: number;
}

/** The groups of `stage` placed on the slice of age `sliceAgeMa`, in file order. A group the plate model could not place there has no point. */
export function pointsFor(life: Life, stage: { id: string }, sliceAgeMa: number): LifePoint[] {
  const out: LifePoint[] = [];
  for (const a of firstsIn(life, stage)) {
    const at = a.place?.slices.find((s) => s[0] === sliceAgeMa);
    if (a.place && at) out.push({ id: a.id, name: a.name, rank: a.rank, collection: a.place.collection, rangeMa: a.place.rangeMa, lng: at[1], lat: at[2] });
  }
  return out;
}

/** The human page of a PBDB collection. */
export const collectionUrl = (collection: string): string => `https://paleobiodb.org/classic/basicCollectionSearch?collection_no=${encodeURIComponent(collection)}`;

export interface PointCollection {
  type: 'FeatureCollection';
  features: { type: 'Feature'; properties: { id: string; name: string; rank: string; collection: string; max: number; min: number }; geometry: { type: 'Point'; coordinates: [number, number] } }[];
}

export function pointGeoJson(points: readonly LifePoint[]): PointCollection {
  return {
    type: 'FeatureCollection',
    features: points.map((p) => ({
      type: 'Feature',
      properties: { id: p.id, name: p.name, rank: p.rank, collection: p.collection, max: p.rangeMa[0], min: p.rangeMa[1] },
      geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
    })),
  };
}

/** The ids start with the fossil layer's prefix, so the Fossils layer switch shows and hides them (`visibility.ts`). */
export const POINTS_SOURCE = FIRST_POINTS_SOURCE;
export const POINTS_HALO = FIRST_POINTS_BOTTOM;
export const POINTS_DOT = `${FOSSIL_PREFIX}first-dot`;
const POINTS_BEFORE = 'lakes';

export function pointLayers(): LayerSpecification[] {
  return [
    withVisibility({ id: POINTS_HALO, type: 'circle', source: POINTS_SOURCE, paint: { 'circle-radius': 12, 'circle-color': '#fbf8f1', 'circle-opacity': 0.9 } }, 'life'),
    withVisibility({ id: POINTS_DOT, type: 'circle', source: POINTS_SOURCE, paint: { 'circle-radius': 5, 'circle-color': '#26231f', 'circle-stroke-color': '#b4472f', 'circle-stroke-width': 2 } }, 'life'),
  ];
}

/**
 * The ids of the groups whose point is drawn now, for the panel: its rows say "marked on the map" only for these. LifePoints sets it,
 * and clears it when it goes. A set, so one render of the panel reads one answer (`useSyncExternalStore`).
 */
let drawnIds: ReadonlySet<string> = new Set();
const drawnListeners = new Set<() => void>();
export const setDrawnIds = (ids: readonly string[]): void => {
  drawnIds = new Set(ids);
  for (const l of [...drawnListeners]) l();
};
export const getDrawnIds = (): ReadonlySet<string> => drawnIds;
export const subscribeDrawnIds = (l: () => void): (() => void) => {
  drawnListeners.add(l);
  return () => void drawnListeners.delete(l);
};

/** What a click on the points tells: the groups under the pointer. */
export interface PointHit {
  name: string;
  rank: string;
  collection: string;
  max: number;
  min: number;
}

type Clicked = { features?: { properties?: Record<string, unknown> | null }[]; lngLat?: { lng: number; lat: number } };

/** The part of MapLibre's `Map` the points use. */
export interface PointsMap {
  addSource(id: string, source: SourceSpecification): unknown;
  getSource(id: string): unknown;
  removeSource(id: string): unknown;
  addLayer(layer: LayerSpecification, before?: string): unknown;
  getLayer(id: string): unknown;
  removeLayer(id: string): unknown;
  on(type: 'click', layer: string, listener: (e: Clicked) => void): unknown;
  off(type: 'click', layer: string, listener: (e: Clicked) => void): unknown;
  on(type: 'mouseenter' | 'mouseleave', layer: string, listener: () => void): unknown;
  off(type: 'mouseenter' | 'mouseleave', layer: string, listener: () => void): unknown;
  getCanvas(): { style: { cursor: string } };
}

/** The points on one map: one source and two layers, made once and refilled with `set`. Removed with `dispose`. */
export class LifePointsLayer {
  private readonly map: PointsMap;
  private readonly onHit: (hits: PointHit[], at: [number, number] | null) => void;
  private on = false;

  constructor(map: PointsMap, onHit: (hits: PointHit[], at: [number, number] | null) => void) {
    this.map = map;
    this.onHit = onHit;
  }

  set(points: readonly LifePoint[]): void {
    const data = pointGeoJson(points) as GeoJSONSourceSpecification['data'];
    const source = this.map.getSource(POINTS_SOURCE) as GeoJSONSource | undefined;
    if (source) {
      source.setData(data);
      return;
    }
    this.map.addSource(POINTS_SOURCE, { type: 'geojson', data });
    const before = this.map.getLayer(POINTS_BEFORE) ? POINTS_BEFORE : undefined;
    for (const layer of pointLayers()) this.map.addLayer(layer, before);
    // The halo is the touch target (24 px across): it lies under the dot, so a tap on either lands on it.
    this.map.on('click', POINTS_HALO, this.click);
    this.map.on('mouseenter', POINTS_HALO, this.enter);
    this.map.on('mouseleave', POINTS_HALO, this.leave);
    this.on = true;
  }

  dispose(): void {
    if (!this.on) return;
    this.map.off('click', POINTS_HALO, this.click);
    this.map.off('mouseenter', POINTS_HALO, this.enter);
    this.map.off('mouseleave', POINTS_HALO, this.leave);
    for (const id of [POINTS_DOT, POINTS_HALO]) if (this.map.getLayer(id)) this.map.removeLayer(id);
    if (this.map.getSource(POINTS_SOURCE)) this.map.removeSource(POINTS_SOURCE);
    this.on = false;
  }

  private readonly click = (e: Clicked): void => {
    const hits: PointHit[] = [];
    for (const f of e.features ?? []) {
      const p = f.properties ?? {};
      if (typeof p.name === 'string' && typeof p.collection === 'string' && typeof p.max === 'number' && typeof p.min === 'number') {
        hits.push({ name: p.name, rank: String(p.rank ?? ''), collection: p.collection, max: p.max, min: p.min });
      }
    }
    // The pointer's features come in drawing order, which is not stable: the popup lists the groups by name.
    hits.sort((a, b) => a.name.localeCompare(b.name));
    if (hits.length > 0) this.onHit(hits, e.lngLat ? [e.lngLat.lng, e.lngLat.lat] : null);
  };
  private readonly enter = (): void => {
    this.map.getCanvas().style.cursor = 'pointer';
  };
  private readonly leave = (): void => {
    this.map.getCanvas().style.cursor = '';
  };
}
