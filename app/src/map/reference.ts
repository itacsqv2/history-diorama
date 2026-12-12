/**
 * The modern city-scale reference (#61; design 3.4, 3.6 "City scale"; decision B5): today's streets, water,
 * buildings and place names under the historical borders, for the Milan metropolitan area only.
 *
 * - The data is one PMTiles extract, `/data/osm/milan.pmtiles`, in the Protomaps basemap schema. It is an
 *   OpenStreetMap Derivative Database under ODbL 1.0, so it stays its own file and the map credits it while
 *   the layer shows (`MapAttribution`).
 * - The layer is visible when the zoom is at least 10 (`REFERENCE_MIN_ZOOM`) and the view meets the B5
 *   rectangle (`REFERENCE_AREA`): `referenceVisible`. Nothing is requested before the camera first makes it
 *   visible, not even the archive's header.
 * - The first time it is visible the archive's header is read (`probe`). When that fails (the file is
 *   missing, as on a build without the extract, or is not a PMTiles archive) the layer stays absent for the
 *   life of the page: no source, no layer, no attribution, no notice and no logged error.
 * - Once the header loads, the source and the layers are added between the polity fills and the lakes
 *   (`REFERENCE_SLOT`, `REFERENCE_BEFORE` in `style.ts`). Each layer has `minzoom` 10, so MapLibre requests
 *   no tile below it, and the archive's bounds keep it from requesting tiles outside the extract.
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
import { LABEL_FONT, polityTileUrl, REFERENCE_BEFORE } from './style';

export const REFERENCE_SOURCE = 'ref';
/** The extract's path (#61 PR A writes it; absent until then). */
export const REFERENCE_ARCHIVE = `${DATA_ROOT}osm/milan.pmtiles`;
/** No reference below this zoom (B5: zoom 10 to 15, overzoomed above 15). */
export const REFERENCE_MIN_ZOOM = 10;
/** The highest zoom the extract holds. MapLibre overzooms its tiles above it. */
export const REFERENCE_MAX_ZOOM = 15;
/** The B5 rectangle around the Città metropolitana di Milano, `[west, south, east, north]`. */
export const REFERENCE_AREA = [8.7, 45.15, 9.56, 45.66] as const;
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

/** True when the reference shows: zoom at least 10 and a view that meets the B5 rectangle (edges count). */
export function referenceVisible(zoom: number, view: Bounds): boolean {
  const [west, south, east, north] = REFERENCE_AREA;
  return zoom >= REFERENCE_MIN_ZOOM && view.west <= east && view.east >= west && view.south <= north && view.north >= south;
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
 * Where the reference is: `idle` until the camera first makes it visible, `loading` while the header is
 * read, then `ready` (on the map) or `missing` (no usable archive; never retried in this page).
 */
export type ReferenceState = 'idle' | 'loading' | 'ready' | 'missing';

export interface ReferenceOptions {
  /** Reads the archive's header at `url` and registers it; rejects when there is no usable archive. */
  probe(url: string): Promise<void>;
  /** The active language. */
  lang(): Lang;
  /** Called with true when the reference starts to show, and with false when it stops. */
  onShown?(shown: boolean): void;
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

  /** Called after every camera move: loads the archive the first time it is needed, and reports `shown`. */
  readonly update = (): void => {
    if (!this.live) return;
    const visible = this.visible();
    if (visible && this.state === 'idle') this.load();
    this.setShown(visible && this.state === 'ready');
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
        // A build without the extract is a normal state (#61 PR A ships it), not an error.
        if (this.live) this.state = 'missing';
      },
    );
  }

  private add(): void {
    const lang = this.options.lang();
    this.lang = lang;
    this.map.addSource(REFERENCE_SOURCE, referenceSource(this.origin));
    const before = this.map.getLayer(REFERENCE_BEFORE) ? REFERENCE_BEFORE : undefined;
    for (const layer of referenceLayers(lang)) this.map.addLayer(layer, before);
  }

  /** The language changed: only the label text follows it. */
  langChanged(): void {
    const lang = this.options.lang();
    if (this.state !== 'ready' || this.lang === lang) return;
    this.lang = lang;
    for (const id of LABEL_LAYERS) this.map.setLayoutProperty(refId(id), 'text-field', referenceLabel(lang));
  }

  private setShown(shown: boolean): void {
    if (shown === this.shown) return;
    this.shown = shown;
    this.options.onShown?.(shown);
  }

  /** Removes what this layer added. Safe after `map.remove()`, when `getLayer` and `getSource` return undefined. */
  dispose(): void {
    this.live = false;
    this.map.off('moveend', this.update);
    for (const l of referenceLayers(this.lang ?? 'en').reverse()) if (this.map.getLayer(l.id)) this.map.removeLayer(l.id);
    if (this.map.getSource(REFERENCE_SOURCE)) this.map.removeSource(REFERENCE_SOURCE);
    this.setShown(false);
  }
}

declare global {
  interface Window {
    /** Read-only state for browser tests (TESTING.md): where the reference is, and whether it shows. */
    readonly __reference?: { readonly state: ReferenceState; readonly shown: boolean };
  }
}

/**
 * Draws the modern reference on a loaded map (#61) and reports whether it shows, for the attribution and
 * the legend. Only the lazy map chunk imports this.
 */
export function useReference(map: ReferenceMap | null, lang: Lang, probe: (url: string) => Promise<void>, onShown: (shown: boolean) => void): void {
  const current = useRef({ lang, onShown });
  useLayoutEffect(() => {
    current.current = { lang, onShown };
  });
  const layer = useRef<ReferenceLayer | null>(null);

  useEffect(() => {
    if (!map) return;
    const reference = new ReferenceLayer(map, window.location.origin, {
      probe,
      lang: () => current.current.lang,
      onShown: (shown) => current.current.onShown(shown),
    });
    layer.current = reference;
    const state = {
      get state() {
        return reference.state;
      },
      get shown() {
        return reference.shown;
      },
    };
    Object.defineProperty(window, '__reference', { value: state, configurable: true, writable: false });
    return () => {
      if (window.__reference === state) Reflect.deleteProperty(window, '__reference');
      reference.dispose();
      layer.current = null;
    };
  }, [map, probe]);

  useEffect(() => {
    layer.current?.langChanged();
  }, [lang]);
}
