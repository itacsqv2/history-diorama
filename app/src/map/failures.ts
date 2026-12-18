import { format, PRECISION } from '@diorama/time';
import type { GeoJSONSourceSpecification, LayerSpecification, SourceSpecification } from 'maplibre-gl';
import type { Translate } from '../i18n/catalogue';
import type { Lang } from '../state/lang';
import { withVisibility } from './shown';

/**
 * Borders that failed to load (design 2 "Empty, failed and limited states", 3.6 "Failed tiles"; #12).
 *
 * A failure must never look like a fact about history (INV-3). Land with no polity recorded is
 * stippled paper (`stipple.ts`); an area whose border data did not load gets a grey "not loaded" hatch,
 * a different image with different colours. The hatch is one small GeoJSON layer of boxes, drawn just
 * above the stipple and under every polity fill, so loaded polities always cover it and only holes
 * show it.
 */

/** The pattern image for "not loaded". It never shares pixels or colours with `STIPPLE` (AC-9). */
export const HATCH = 'hatch-not-loaded';
export const HATCH_SIZE = 16;
export const HATCH_GROUND: readonly [number, number, number] = [0xd6, 0xd6, 0xd3];
export const HATCH_LINE: readonly [number, number, number] = [0xa5, 0xa5, 0xa2];
/** Line width in pixels. Wide spacing and low contrast keep the hatch from shimmering on the globe at world zoom. */
export const HATCH_LINE_WIDTH = 3;

/** RGBA pixels of the hatch tile: one diagonal line per tile, so tiles join into continuous stripes. */
export function hatchPixels(): { width: number; height: number; data: Uint8Array } {
  const data = new Uint8Array(HATCH_SIZE * HATCH_SIZE * 4);
  for (let y = 0; y < HATCH_SIZE; y++) {
    for (let x = 0; x < HATCH_SIZE; x++) {
      const line = (x + y) % HATCH_SIZE < HATCH_LINE_WIDTH;
      data.set([...(line ? HATCH_LINE : HATCH_GROUND), 255], (y * HATCH_SIZE + x) * 4);
    }
  }
  return { width: HATCH_SIZE, height: HATCH_SIZE, data };
}

export const FAILED_SOURCE = 'not-loaded';
export const FAILED_LAYER = 'not-loaded';
/** The hatch goes right above the stipple: under the land edge and every polity layer. */
export const FAILED_BEFORE = 'land-edge';

/** A tile of a polity archive, by its canonical coordinates. */
export interface TileKey {
  z: number;
  x: number;
  y: number;
}

export const tileKey = ({ z, x, y }: TileKey): string => `${z}/${x}/${y}`;

/** Web Mercator's latitude limit: the edge of tile row 0 and of the last row. */
const MAX_LAT = 85.0511287798066;

/** The lng/lat box of a Web Mercator tile: [west, south, east, north]. */
export function tileBox({ z, x, y }: TileKey): [number, number, number, number] {
  const n = 2 ** z;
  const lat = (row: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / n))) * 180) / Math.PI;
  return [(x / n) * 360 - 180, lat(y + 1), ((x + 1) / n) * 360 - 180, lat(y)];
}

/** The whole world, for when no borders loaded at all. */
export const WORLD: [number, number, number, number] = [-180, -MAX_LAT, 180, MAX_LAT];

type Box = [number, number, number, number];

/** A GeoJSON collection of the boxes to hatch. */
export function hatchData(boxes: readonly Box[]): GeoJSONSourceSpecification['data'] {
  return {
    type: 'FeatureCollection',
    features: boxes.map(([w, s, e, n]) => ({
      type: 'Feature',
      properties: {},
      geometry: { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] },
    })),
  };
}

export function failedSource(): SourceSpecification {
  return { type: 'geojson', data: hatchData([]) };
}

export function failedLayer(): LayerSpecification {
  return { id: FAILED_LAYER, type: 'fill', source: FAILED_SOURCE, paint: { 'fill-pattern': HATCH, 'fill-antialias': false } };
}

/** The part of MapLibre's `Map` the overlay uses. */
export interface OverlayMap {
  addSource(id: string, source: SourceSpecification): unknown;
  removeSource(id: string): unknown;
  getSource(id: string): unknown;
  addLayer(layer: LayerSpecification, before?: string): unknown;
  removeLayer(id: string): unknown;
  getLayer(id: string): unknown;
  hasImage(id: string): boolean;
  addImage(id: string, image: { width: number; height: number; data: Uint8Array }): unknown;
}

/** The hatch layer on one map. `show` replaces every box at once. */
export class FailureOverlay {
  private readonly map: OverlayMap;
  private key = '[]';

  constructor(map: OverlayMap) {
    this.map = map;
    if (!map.hasImage(HATCH)) map.addImage(HATCH, hatchPixels());
    map.addSource(FAILED_SOURCE, failedSource());
    map.addLayer(withVisibility(failedLayer(), 'borders'), map.getLayer(FAILED_BEFORE) ? FAILED_BEFORE : undefined);
  }

  show(boxes: readonly Box[]): void {
    const key = JSON.stringify(boxes);
    if (key === this.key) return;
    this.key = key;
    (this.map.getSource(FAILED_SOURCE) as { setData(d: unknown): unknown }).setData(hatchData(boxes));
  }

  dispose(): void {
    if (this.map.getLayer(FAILED_LAYER)) this.map.removeLayer(FAILED_LAYER);
    if (this.map.getSource(FAILED_SOURCE)) this.map.removeSource(FAILED_SOURCE);
  }
}

/**
 * What the reader must be told about the borders (design 2, "Load failure").
 *
 * - `ok`: the borders drawn are those of the selected date, and every tile of them loaded.
 * - `tiles`: the borders are those of the date, but the listed tiles failed; they are hatched.
 * - `stale`: the archive for the date failed (header, TileJSON or labels). The map still draws the
 *   borders of `shownYear`, which are not those of the date (#11 keeps them rather than show nothing).
 * - `none`: no borders loaded at all (the era index or the first archive failed); the land is hatched.
 */
export type BorderLoad =
  | { kind: 'ok' }
  | { kind: 'tiles'; tiles: readonly TileKey[] }
  | { kind: 'stale'; shownYear: number; tiles: readonly TileKey[] }
  | { kind: 'none' };

export const LOADED: BorderLoad = { kind: 'ok' };

/**
 * True when the borders have nothing more to wait for at the first map: the era index failed, or the date has no
 * archive, or the archive of the date is shown, or it failed (`load` says so). The preview and the held event
 * neighbours wait for this (`watchFirstMap`, #240). It follows the current date, never the one at mount.
 */
export function bordersSettled(i: { loaded: unknown; target: { start: number } | null; shownStart: number | null; load: BorderLoad }): boolean {
  if (i.loaded === 'failed') return true;
  if (i.loaded === null) return false;
  if (!i.target) return true;
  if (i.shownStart === i.target.start) return true;
  return i.load.kind === 'none' || i.load.kind === 'stale';
}

/** The boxes to hatch for a load state. */
export function hatchBoxes(load: BorderLoad): Box[] {
  if (load.kind === 'none') return [WORLD];
  if (load.kind === 'ok') return [];
  return load.tiles.map(tileBox);
}

/**
 * The notice for a load state at date `t`, or null when there is nothing to tell. Every failure starts
 * with the same sentence (AC-24); stale borders also name the year they show and the date asked for,
 * so they are never read as the borders of the date.
 */
export function borderNotice(load: BorderLoad, t: number, lang: Lang, tr: Translate): { text: string; hatched: boolean } | null {
  const year = (y: number) => format(y, PRECISION.year, lang);
  switch (load.kind) {
    case 'ok':
      return null;
    case 'tiles':
      return { text: tr('map.partial'), hatched: true };
    case 'stale':
      return { text: tr('map.partial.stale', { shown: year(load.shownYear), date: year(Math.floor(t)) }), hatched: load.tiles.length > 0 };
    case 'none':
      return { text: tr('map.partial.none'), hatched: true };
  }
}
