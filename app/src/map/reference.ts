/**
 * The modern city-scale reference (#61; design 3.4, 3.6 "City scale"; decision B5): today's streets, water,
 * buildings and place names under the historical borders, for the city of Milan only.
 *
 * - The data is one PMTiles extract, `/data/osm/milan.pmtiles`, in the Protomaps basemap schema. It is an
 *   OpenStreetMap Derivative Database under ODbL 1.0, so it stays its own file and the map credits it while
 *   the layer shows (`MapAttribution`).
 * - Nothing is requested below zoom 10 (`REFERENCE_MIN_ZOOM`). The first time the camera reaches zoom 10,
 *   anywhere, the archive's header is read (`probe`), so the legend can say where the layer is available
 *   (decision B5). When that fails (the file is missing, as on a build without the extract, or is not a
 *   PMTiles archive) the layer stays absent for the life of the page: no source, no layer, no attribution,
 *   no legend entry, no notice and no logged error.
 * - Once the header loads, the source and the layers are added between the polity fills and the lakes
 *   (`REFERENCE_SLOT`, `REFERENCE_BEFORE` in `style.ts`). Each layer has `minzoom` 10, so MapLibre requests
 *   no tile below it, and the archive's bounds keep it from requesting tiles outside the extract.
 * - The layer shows, and the attribution credits it, when the zoom is at least 10 and the view meets the
 *   extract's rectangle padded by one zoom-10 tile (`CREDIT_AREA`): `referenceVisible`. The extract keeps whole
 *   tiles, so its data reaches up to one zoom-10 tile past the rectangle, and the credit errs toward showing.
 * - The layer does not depend on the date, so scrubbing never touches it. Only the label text follows the
 *   language.
 *
 * The style is `@protomaps/basemaps` (BSD-3-Clause) cut to water, roads, buildings and locality and
 * neighbourhood names, with a muted flavor: no road labels, POIs, icons or sprites, low opacities, and the
 * Inter files the app ships (decision 3 of the plan; Noto with #63).
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { GRAYSCALE, layers as protomapsLayers, type Flavor } from '@protomaps/basemaps';
import type { ExpressionSpecification, LayerSpecification, VectorSourceSpecification } from 'maplibre-gl';
import type { Lang } from '../state/lang';
import { DATA_ROOT } from './eras';
import { withVisibility } from './shown';
import { LABEL_FONT, polityTileUrl, REFERENCE_BEFORE } from './style';

export const REFERENCE_SOURCE = 'ref';
/** The extract's path (`data:refresh` cuts it, `pipeline/fetch/osm.py`; absent in a build whose lock has none). */
export const REFERENCE_ARCHIVE = `${DATA_ROOT}osm/milan.pmtiles`;
/** No reference below this zoom (B5). The extract stops at 14 and is overzoomed above it. */
export const REFERENCE_MIN_ZOOM = 10;
/** The highest zoom the extract holds (the archive's header says it). MapLibre overzooms its tiles above it. */
export const REFERENCE_MAX_ZOOM = 14;
/**
 * The rectangle around the city of Milan the extract is cut to, `[west, south, east, north]`: `BBOX` in
 * `pipeline/fetch/osm.py`, where the 5 MB limit that sets it is explained.
 */
export const REFERENCE_AREA = [9.06, 45.4, 9.28, 45.535] as const;

/** The size of one zoom-10 tile in degrees of longitude. */
const Z10_TILES = 2 ** REFERENCE_MIN_ZOOM;

/** The latitude of the Web Mercator tile row edge `y` (fractional) at zoom 10. */
function rowLat(y: number): number {
  return (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / Z10_TILES))) * 180) / Math.PI;
}

/** The fractional zoom-10 tile row of latitude `lat`. */
function latRow(lat: number): number {
  const rad = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * Z10_TILES;
}

/**
 * `REFERENCE_AREA` padded by one zoom-10 tile on every side, `[west, south, east, north]`: the most the extract's
 * whole tiles can reach past it at any zoom from 10 (about 0.35° of longitude and 0.25° of latitude at Milan).
 */
export const CREDIT_AREA: readonly [number, number, number, number] = (() => {
  const [west, south, east, north] = REFERENCE_AREA;
  const lon = 360 / Z10_TILES;
  return [west - lon, rowLat(latRow(south) + 1), east + lon, rowLat(latRow(north) - 1)];
})();

/** Every reference layer ID starts with this. */
export const REFERENCE_PREFIX = 'ref-';

/** Opacity caps (plan 4.2): water and buildings at most 0.35, roads at most 0.5. Labels are small and grey. */
export const REFERENCE_OPACITY = { water: 0.35, buildings: 0.3, roads: 0.5, rivers: 0.5 } as const;

const ROAD = '#6f675c';
const WATER = '#8fa7ab';
const LABEL_INK = '#6b6257';
const LABEL_HALO = 'rgba(251, 248, 241, 0.8)';

/** The muted flavor: one grey for every road, the basemap's river tone for water, a warm grey for buildings. */
export const MUTED: Flavor = {
  ...GRAYSCALE,
  water: WATER,
  buildings: '#7d7468',
  other: ROAD, minor_service: ROAD, minor_a: ROAD, minor_b: ROAD, link: ROAD, major: ROAD, highway: ROAD,
  bridges_other: ROAD, bridges_minor: ROAD, bridges_link: ROAD, bridges_major: ROAD, bridges_highway: ROAD,
  subplace_label: LABEL_INK, subplace_label_halo: LABEL_HALO, city_label: LABEL_INK, city_label_halo: LABEL_HALO,
};

/** The Protomaps layers kept, by their Protomaps ID. Tunnels, casings, road labels, POIs and the rest are dropped. */
export const KEPT_LAYERS = [
  'water', 'water_stream', 'water_river', 'buildings',
  'roads_other', 'roads_link', 'roads_minor_service', 'roads_minor', 'roads_major', 'roads_highway',
  'roads_bridges_other', 'roads_bridges_minor', 'roads_bridges_link', 'roads_bridges_major', 'roads_bridges_highway',
  'places_subplace', 'places_locality',
] as const;
/** The kept label layers, whose text follows the language. */
export const LABEL_LAYERS = ['places_subplace', 'places_locality'] as const;

/** The reference IDs of a Protomaps layer ID. */
export const refId = (id: string): string => REFERENCE_PREFIX + id;

/** Drops every `icon-*` layout property: the app ships no sprite. */
function withoutIcons(layout: Record<string, unknown> | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(layout ?? {}).filter(([k]) => !k.startsWith('icon-')));
}

/**
 * The label text in `lang`: the name in that language, else the local name. Protomaps' own text adds a
 * second line in Noto for names in another script, a font the app does not ship; Milan's names are Latin.
 */
export function referenceLabel(lang: Lang): ExpressionSpecification {
  return ['coalesce', ['get', `name:${lang}`], ['get', 'name']];
}

/** One Protomaps layer made muted, renamed and moved to zoom 10 and up. */
function mute(layer: LayerSpecification, lang: Lang): LayerSpecification {
  const id = refId(layer.id);
  const minzoom = Math.max(REFERENCE_MIN_ZOOM, 'minzoom' in layer ? (layer.minzoom ?? 0) : 0);
  const base = { ...layer, id, source: REFERENCE_SOURCE, minzoom } as LayerSpecification;
  switch (base.type) {
    case 'fill': {
      const cap = layer.id === 'buildings' ? REFERENCE_OPACITY.buildings : REFERENCE_OPACITY.water;
      return { ...base, paint: { ...base.paint, 'fill-opacity': cap } };
    }
    case 'line': {
      const cap = layer.id.startsWith('water') ? REFERENCE_OPACITY.rivers : REFERENCE_OPACITY.roads;
      return { ...base, paint: { ...base.paint, 'line-opacity': cap } };
    }
    case 'symbol':
      return {
        ...base,
        layout: {
          ...withoutIcons(base.layout),
          'text-field': referenceLabel(lang),
          'text-font': [LABEL_FONT],
          'text-size': ['interpolate', ['linear'], ['zoom'], 10, 9, 15, 12],
        },
        paint: { 'text-color': LABEL_INK, 'text-halo-color': LABEL_HALO, 'text-halo-width': 1 },
      } as LayerSpecification;
    default:
      return base;
  }
}

/** The reference layers in drawing order, bottom first, with names in `lang`. */
export function referenceLayers(lang: Lang): LayerSpecification[] {
  const kept = new Set<string>(KEPT_LAYERS);
  return protomapsLayers(REFERENCE_SOURCE, MUTED, { lang })
    .filter((l) => kept.has(l.id))
    .map((l) => mute(l as LayerSpecification, lang));
}

export function referenceSource(origin: string): VectorSourceSpecification {
  return { type: 'vector', url: polityTileUrl(REFERENCE_ARCHIVE, origin), minzoom: REFERENCE_MIN_ZOOM };
}

export interface Bounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** True when the longitudes `[w, e]` meet `[aw, ae]`, with `w`, `e` in any world copy (L1 of the #140 review). */
function lonsMeet(w: number, e: number, aw: number, ae: number): boolean {
  const width = e - w;
  if (width >= 360) return true;
  const w0 = ((((w + 180) % 360) + 360) % 360) - 180;
  return [-360, 0, 360].some((shift) => w0 + shift <= ae && w0 + width + shift >= aw);
}

/** True when the reference shows: zoom at least 10 and a view that meets `CREDIT_AREA` (edges count). */
export function referenceVisible(zoom: number, view: Bounds): boolean {
  const [west, south, east, north] = CREDIT_AREA;
  return zoom >= REFERENCE_MIN_ZOOM && lonsMeet(view.west, view.east, west, east) && view.south <= north && view.north >= south;
}

/** The part of the MapLibre map the reference uses, so tests can pass a fake. */
export interface ReferenceMap {
  addSource(id: string, source: VectorSourceSpecification): unknown;
  getSource(id: string): unknown;
  removeSource(id: string): unknown;
  addLayer(layer: LayerSpecification, before?: string): unknown;
  getLayer(id: string): unknown;
  removeLayer(id: string): unknown;
  setLayoutProperty(id: string, name: string, value: unknown): unknown;
  getZoom(): number;
  getBounds(): { getWest(): number; getSouth(): number; getEast(): number; getNorth(): number };
  on(type: string, listener: () => void): unknown;
  off(type: string, listener: () => void): unknown;
}

/**
 * Where the reference is: `idle` until the camera first reaches zoom 10, `loading` while the header is
 * read, then `ready` (on the map) or `missing` (no usable archive; never retried in this page).
 */
export type ReferenceState = 'idle' | 'loading' | 'ready' | 'missing';

export interface ReferenceOptions {
  /** Reads the archive's header at `url` and registers it; rejects when there is no usable archive. */
  probe(url: string): Promise<void>;
  /** The active language. */
  lang(): Lang;
  /** Called when what the page must show changes. */
  onChange?(view: ReferenceView): void;
}

/**
 * What the page shows: `shown`, the layer is in view, so the attribution credits it; `legend`, the archive
 * exists and the zoom is at least 10, so the legend says where the layer is available (B5).
 */
export interface ReferenceView {
  shown: boolean;
  legend: boolean;
}

/** The reference source and layers on one map. */
export class ReferenceLayer {
  private readonly map: ReferenceMap;
  private readonly origin: string;
  private readonly options: ReferenceOptions;
  private live = true;
  private lang: Lang | null = null;
  state: ReferenceState = 'idle';
  /** True while the layers are on the map and the view makes them visible. */
  shown = false;
  /** True while the archive exists and the zoom is at least 10. */
  legend = false;

  constructor(map: ReferenceMap, origin: string, options: ReferenceOptions) {
    this.map = map;
    this.origin = origin;
    this.options = options;
    map.on('moveend', this.update);
    this.update();
  }

  private visible(): boolean {
    const b = this.map.getBounds();
    return referenceVisible(this.map.getZoom(), { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() });
  }

  /** Called after every camera move: reads the header the first time zoom 10 is reached, and reports the view. */
  readonly update = (): void => {
    if (!this.live) return;
    const city = this.map.getZoom() >= REFERENCE_MIN_ZOOM;
    if (city && this.state === 'idle') this.load();
    const ready = this.state === 'ready';
    this.report({ shown: ready && this.visible(), legend: ready && city });
  };

  private load(): void {
    this.state = 'loading';
    const url = `${this.origin}${REFERENCE_ARCHIVE}`;
    this.options.probe(url).then(
      () => {
        if (!this.live) return;
        this.add();
        this.state = 'ready';
        this.update();
      },
      () => {
        // A build without the extract is a normal state, not an error.
        if (this.live) this.state = 'missing';
      },
    );
  }

  private add(): void {
    const lang = this.options.lang();
    this.lang = lang;
    this.map.addSource(REFERENCE_SOURCE, referenceSource(this.origin));
    const before = this.map.getLayer(REFERENCE_BEFORE) ? REFERENCE_BEFORE : undefined;
    for (const layer of referenceLayers(lang)) this.map.addLayer(withVisibility(layer, 'reference'), before);
  }

  /** The language changed: only the label text follows it. */
  langChanged(): void {
    const lang = this.options.lang();
    if (this.state !== 'ready' || this.lang === lang) return;
    this.lang = lang;
    for (const id of LABEL_LAYERS) this.map.setLayoutProperty(refId(id), 'text-field', referenceLabel(lang));
  }

  private report(view: ReferenceView): void {
    if (view.shown === this.shown && view.legend === this.legend) return;
    this.shown = view.shown;
    this.legend = view.legend;
    this.options.onChange?.(view);
  }

  /** Removes what this layer added. Safe after `map.remove()`, when `getLayer` and `getSource` return undefined. */
  dispose(): void {
    this.live = false;
    this.map.off('moveend', this.update);
    for (const l of referenceLayers(this.lang ?? 'en').reverse()) if (this.map.getLayer(l.id)) this.map.removeLayer(l.id);
    if (this.map.getSource(REFERENCE_SOURCE)) this.map.removeSource(REFERENCE_SOURCE);
    this.report({ shown: false, legend: false });
  }
}

declare global {
  interface Window {
    /** Read-only state for browser tests (TESTING.md): where the reference is, whether it shows, and the legend. */
    readonly __reference?: { readonly state: ReferenceState; readonly shown: boolean; readonly legend: boolean };
  }
}

/**
 * Draws the modern reference on a loaded map (#61) and reports whether it shows, for the attribution and
 * the legend. Only the lazy map chunk imports this. `expose` is false for the right map of compare mode (#158): the test
 * handle is the left map's.
 */
export function useReference(map: ReferenceMap | null, lang: Lang, probe: (url: string) => Promise<void>, onChange: (view: ReferenceView) => void, expose = true): void {
  const current = useRef({ lang, onChange });
  useLayoutEffect(() => {
    current.current = { lang, onChange };
  });
  const layer = useRef<ReferenceLayer | null>(null);

  useEffect(() => {
    if (!map) return;
    const reference = new ReferenceLayer(map, window.location.origin, {
      probe,
      lang: () => current.current.lang,
      onChange: (view) => current.current.onChange(view),
    });
    layer.current = reference;
    const state = {
      get state() {
        return reference.state;
      },
      get shown() {
        return reference.shown;
      },
      get legend() {
        return reference.legend;
      },
    };
    if (expose) Object.defineProperty(window, '__reference', { value: state, configurable: true, writable: false });
    return () => {
      if (window.__reference === state) Reflect.deleteProperty(window, '__reference');
      reference.dispose();
      layer.current = null;
    };
  }, [map, probe, expose]);

  useEffect(() => {
    layer.current?.langChanged();
  }, [lang]);
}
