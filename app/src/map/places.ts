/**
 * Place squares on the map (#58 PR 1; design 2 "Zooming in", 3.5 "Places archive", 3.6 "Places versus events").
 *
 * - One vector source, `places`, on `places.pmtiles`, with `minzoom` 11 (`PLACE_TILE_MIN_ZOOM`): no tile
 *   loads below zoom 11. The source and its layers are added the first time the camera reaches zoom 11, so
 *   a reader who never zooms in to city scale never requests the archive, not even its header.
 * - Two layers: `place-square`, a hollow square drawn from an SDF image made in code (`addImage`, no URL,
 *   so the CSP needs nothing new), and `place-label`, the upright Inter 600 name. Squares always draw; a
 *   name that collides with another label is left out while its square stays.
 * - Both layers show the places whose interval holds the drawn year (`placeFilter`), following the date
 *   at most once per 120 ms, the last date always applying (`throttleLatest`, as the polities).
 * - `EventLayer.keepOnTop` keeps both layers directly under the event halo, so a dot stays above a square
 *   and the selected item's ring stays last.
 *
 * Names follow the polity and event convention (design 3.10): Italian shows `n_it`, else `n` with the
 * smaller, lighter language marker; English shows `n`, with the marker when `n` is not English (`n_lang`).
 *
 * A failed archive draws no squares, sets `__places.failed` and raises no page error; the crossing's
 * `error` listener logs it (`crossing.ts`). A click, a tap or Enter on a square opens the place view (#58 PR 2, `items.ts`).
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { ExpressionSpecification, FilterSpecification, LayerSpecification, VectorSourceSpecification } from 'maplibre-gl';
import { PLACE_TILE_MIN_ZOOM } from '@diorama/schema';
import type { Lang } from '../state/lang';
import { DATA_ROOT } from './eras';
import { FALLBACK_MARKER_COLOUR, LABEL_FONT, polityTileUrl } from './style';
import { withVisibility } from './shown';
import { throttleLatest, type Throttled } from './timing';

export const PLACE_SOURCE = 'places';
/** The archive's path and its one point layer (`pipeline/publish/places.py`). */
export const PLACES_ARCHIVE = `${DATA_ROOT}places.pmtiles`;
export const PLACE_SOURCE_LAYER = 'places';
export const PLACE_LAYERS = { square: 'place-square', label: 'place-label' } as const;
/** The place layers in drawing order, bottom first. */
export const PLACE_LAYER_ORDER: readonly string[] = [PLACE_LAYERS.square, PLACE_LAYERS.label];
/** The style image of the hollow square. */
export const PLACE_ICON = 'place-square-icon';

/** The square's outer half-size and stroke, in CSS px. A click reaches it within half-size + 4 px (#58 PR 2). */
export const SQUARE_HALF_PX = 5.5;
export const SQUARE_STROKE_PX = 2;

const INK = '#2b2621';
const PAPER = '#fbf8f1';

/**
 * Stands for an open bound: a missing `f` is -∞, a missing `t` is +∞ (design 3.5). It lies beyond the
 * timeline at both ends (the Big Bang is about -1.38e10), so no date the reader can pick passes it.
 */
export const OPEN_BOUND = 1e15;

/**
 * The places whose interval `[f, t)` holds `year`. A missing bound is read with `coalesce`: comparing a
 * missing `t` with a number is false, which would hide every ongoing place, such as Santa Maria delle
 * Grazie (`f` 1401, no `t`). Design 3.5 gives this rule; the polity filter must not be copied.
 */
export function placeFilter(year: number): FilterSpecification {
  return ['all', ['<=', ['coalesce', ['get', 'f'], -OPEN_BOUND], year], ['>', ['coalesce', ['get', 't'], OPEN_BOUND], year]];
}

/**
 * The year the place filter uses at date `t`: the calendar year that holds it, as the polity filter
 * (`changeKey` in `timing.ts` floors `t`). A place that starts in the middle of a year shows from the next.
 */
export function placeYear(t: number): number {
  return Math.floor(t);
}

/** `n` followed by the marker of the language `lang` names, as " EN" or " MUL" (design 3.10). */
function marked(lang: ExpressionSpecification | string): ExpressionSpecification {
  return ['format', ['get', 'n'], {}, ['concat', ' ', ['upcase', lang]], { 'font-scale': 0.75, 'text-color': FALLBACK_MARKER_COLOUR }];
}

/**
 * The place name in the reader's language. Italian: `n_it`, else `n` and the marker of its language
 * (`n_lang`, English when absent). English: `n`, marked when `n_lang` says it is not English.
 */
export function placeLabelText(lang: Lang): ExpressionSpecification {
  if (lang === 'en') return ['case', ['has', 'n_lang'], marked(['get', 'n_lang']), ['get', 'n']];
  return ['case', ['has', 'n_it'], ['get', 'n_it'], marked(['coalesce', ['get', 'n_lang'], 'en'])];
}

export function placeSource(origin: string): VectorSourceSpecification {
  return { type: 'vector', url: polityTileUrl(PLACES_ARCHIVE, origin), minzoom: PLACE_TILE_MIN_ZOOM };
}

export function placeLayers(year: number, lang: Lang): LayerSpecification[] {
  const shared = { source: PLACE_SOURCE, 'source-layer': PLACE_SOURCE_LAYER, minzoom: PLACE_TILE_MIN_ZOOM, filter: placeFilter(year) } as const;
  return [
    {
      id: PLACE_LAYERS.square,
      type: 'symbol',
      ...shared,
      // Every square draws, and none blocks a label: like the event dots, a square is never left out.
      layout: { 'icon-image': PLACE_ICON, 'icon-allow-overlap': true, 'icon-ignore-placement': true },
      paint: { 'icon-color': INK, 'icon-halo-color': PAPER, 'icon-halo-width': 1 },
    },
    {
      id: PLACE_LAYERS.label,
      type: 'symbol',
      ...shared,
      layout: {
        'text-field': placeLabelText(lang),
        'text-font': [LABEL_FONT],
        'text-size': 11.5,
        // Right of the square when there is room, else left of it.
        'text-variable-anchor': ['left', 'right'],
        'text-radial-offset': 0.9,
        'text-justify': 'auto',
        'text-max-width': 12,
      },
      paint: { 'text-color': INK, 'text-halo-color': 'rgba(251, 248, 241, 0.9)', 'text-halo-width': 1.4 },
    },
  ];
}

/** One step of the SDF encoding: MapLibre reads alpha 192 as the edge and 8 px as its full range. */
const SDF_EDGE = 192;
const SDF_PER_PX = 255 / 8;
/** Room around the square for the halo, which the SDF draws up to 6 px out. */
const SDF_PAD = 6;

/** The signed distance from `(x, y)` to a centred box of half-size `h`: negative inside. */
function boxDistance(x: number, y: number, h: number): number {
  const qx = Math.abs(x) - h;
  const qy = Math.abs(y) - h;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0);
}

/**
 * The hollow square as a signed distance field, at 1 image px per CSS px: the alpha channel holds
 * 192 on the stroke's edge, more inside the stroke and less outside it. `icon-color` fills the stroke
 * and `icon-halo-*` draws the paper edge on both sides of it.
 */
export function squareImage(): { width: number; height: number; data: Uint8Array } {
  const outer = SQUARE_HALF_PX;
  const inner = SQUARE_HALF_PX - SQUARE_STROKE_PX;
  const size = Math.ceil(2 * (outer + SDF_PAD));
  const data = new Uint8Array(size * size * 4);
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const x = col + 0.5 - size / 2;
      const y = row + 0.5 - size / 2;
      // Inside the outer box and outside the inner one.
      const d = Math.max(boxDistance(x, y, outer), -boxDistance(x, y, inner));
      const i = (row * size + col) * 4;
      data[i + 3] = Math.max(0, Math.min(255, Math.round(SDF_EDGE - d * SDF_PER_PX)));
    }
  }
  return { width: size, height: size, data };
}

/** The part of the MapLibre map the place layer uses, so tests can pass a fake. */
export interface PlaceMap {
  addSource(id: string, source: VectorSourceSpecification): unknown;
  getSource(id: string): unknown;
  removeSource(id: string): unknown;
  addLayer(layer: LayerSpecification, before?: string): unknown;
  getLayer(id: string): unknown;
  removeLayer(id: string): unknown;
  setFilter(id: string, filter: FilterSpecification): unknown;
  setLayoutProperty(id: string, name: string, value: unknown): unknown;
  addImage(id: string, image: { width: number; height: number; data: Uint8Array }, options: { sdf: boolean; pixelRatio: number }): unknown;
  hasImage(id: string): boolean;
  removeImage(id: string): unknown;
  getZoom(): number;
  on(type: string, listener: (event?: unknown) => void): unknown;
  off(type: string, listener: (event?: unknown) => void): unknown;
}

export interface PlaceInputs {
  t: number;
  lang: Lang;
}

export interface PlaceLayerOptions {
  /** The layer the place layers go under when added: the event halo. */
  before?: string;
  /** Throttles date changes. Defaults to `throttleLatest` (120 ms). */
  throttle?: (apply: () => void) => Throttled<void>;
}

/**
 * The places source and layers on one map. Nothing is added until the camera first reaches zoom 11;
 * from then on the layers follow the date (throttled) and the language.
 */
export class PlaceLayer {
  private readonly map: PlaceMap;
  private readonly origin: string;
  private readonly inputs: () => PlaceInputs;
  private readonly before: string | undefined;
  private readonly throttled: Throttled<void>;
  /** The year and language the layers draw; null until they are added. */
  private drawn: { year: number; lang: Lang } | null = null;
  /** True once the archive's header or TileJSON failed to load. */
  failed = false;

  constructor(map: PlaceMap, origin: string, inputs: () => PlaceInputs, options: PlaceLayerOptions = {}) {
    this.map = map;
    this.origin = origin;
    this.inputs = inputs;
    this.before = options.before;
    const throttle = options.throttle ?? ((apply: () => void) => throttleLatest<void>(apply));
    this.throttled = throttle(() => this.applyYear());
    map.on('error', this.onError);
    map.on('zoom', this.onZoom);
    this.onZoom();
  }

  /** True once the source and layers are on the map. */
  get added(): boolean {
    return this.drawn !== null;
  }

  /** The year the layers are filtered to, or null before they are added. */
  get year(): number | null {
    return this.drawn?.year ?? null;
  }

  /** The date changed. */
  timeChanged(): void {
    this.throttled.push();
  }

  /** The language changed: only the label text follows it. */
  langChanged(): void {
    const { lang } = this.inputs();
    if (!this.drawn || this.drawn.lang === lang) return;
    this.drawn.lang = lang;
    this.map.setLayoutProperty(PLACE_LAYERS.label, 'text-field', placeLabelText(lang));
  }

  private readonly onZoom = (): void => {
    if (this.drawn || this.map.getZoom() < PLACE_TILE_MIN_ZOOM) return;
    this.map.off('zoom', this.onZoom);
    const { t, lang } = this.inputs();
    this.drawn = { year: placeYear(t), lang };
    if (!this.map.hasImage(PLACE_ICON)) this.map.addImage(PLACE_ICON, squareImage(), { sdf: true, pixelRatio: 1 });
    this.map.addSource(PLACE_SOURCE, placeSource(this.origin));
    const before = this.before && this.map.getLayer(this.before) ? this.before : undefined;
    for (const layer of placeLayers(this.drawn.year, lang)) this.map.addLayer(withVisibility(layer, 'places'), before);
  };

  private applyYear(): void {
    if (!this.drawn) return;
    const year = placeYear(this.inputs().t);
    if (year === this.drawn.year) return;
    this.drawn.year = year;
    for (const id of PLACE_LAYER_ORDER) this.map.setFilter(id, placeFilter(year));
  }

  /** An error of the places source with no tile is a failed archive: its header or TileJSON did not load. */
  private readonly onError = (event?: unknown): void => {
    const { sourceId, tile } = (event ?? {}) as { sourceId?: unknown; tile?: unknown };
    if (sourceId === PLACE_SOURCE && tile === undefined) this.failed = true;
  };

  /**
   * Removes what this layer added. React may run this after `map.remove()`, which drops the style:
   * `getLayer` and `getSource` then return undefined, but `hasImage` throws, so the image is touched only
   * while the style still holds the square layer.
   */
  dispose(): void {
    this.throttled.cancel();
    this.map.off('zoom', this.onZoom);
    this.map.off('error', this.onError);
    const styled = this.drawn !== null && !!this.map.getLayer(PLACE_LAYERS.square);
    for (const id of [...PLACE_LAYER_ORDER].reverse()) if (this.map.getLayer(id)) this.map.removeLayer(id);
    if (this.map.getSource(PLACE_SOURCE)) this.map.removeSource(PLACE_SOURCE);
    if (styled && this.map.hasImage(PLACE_ICON)) this.map.removeImage(PLACE_ICON);
    this.drawn = null;
  }
}

declare global {
  interface Window {
    /**
     * Read-only state for browser tests (TESTING.md): whether the place layers are on the map, the year
     * they are filtered to, and whether the places archive failed to load.
     */
    readonly __places?: { readonly added: boolean; readonly year: number | null; readonly failed: boolean };
  }
}

/**
 * Draws the place squares on a loaded map (#58). `before` is the layer they go under, the event halo.
 * Only the lazy map chunk imports this. `expose` is false for the right map of compare mode (#158): the test handle is the left map's.
 */
export function usePlaces(map: PlaceMap | null, t: number, lang: Lang, before: string, expose = true): void {
  const inputs = useRef<PlaceInputs>({ t, lang });
  useLayoutEffect(() => {
    inputs.current = { t, lang };
  });
  const layer = useRef<PlaceLayer | null>(null);

  useEffect(() => {
    if (!map) return;
    const places = new PlaceLayer(map, window.location.origin, () => inputs.current, { before });
    layer.current = places;
    const state = {
      get added() {
        return places.added;
      },
      get year() {
        return places.year;
      },
      get failed() {
        return places.failed;
      },
    };
    if (expose) Object.defineProperty(window, '__places', { value: state, configurable: true, writable: false });
    return () => {
      if (window.__places === state) Reflect.deleteProperty(window, '__places');
      places.dispose();
      layer.current = null;
    };
  }, [map, before, expose]);

  useEffect(() => {
    layer.current?.timeChanged();
  }, [t]);

  useEffect(() => {
    layer.current?.langChanged();
  }, [lang]);
}
