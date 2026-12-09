import { useEffect, useLayoutEffect, useRef } from 'react';
import * as maplibregl from 'maplibre-gl';
import type { FilterSpecification, GeoJSONSource, StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Protocol } from 'pmtiles';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import type { Marker } from '../engine/engine';
import { type Era, PRESENT } from '../engine/time';
import { perf } from '../perf';

let protocolAdded = false;

/**
 * The polity layer follows time with setFilter on [f, t), applied only when the needle crosses a
 * documented change year. Feature-state visibility was measured and rejected (p50 4.6 s vs 157 ms):
 * see docs/diorama/design.md section 3.6.
 */
/** Spike: which polity archive to load (?tiles=polities-1400-1600 for an era partition). */
const TILES = new URLSearchParams(location.search).get('tiles') ?? 'polities';
/** Spike benchmark switches: no animations (?bench=1), no polity labels (?nolabels=1). */
const BENCH = new URLSearchParams(location.search).has('bench');
const NOLABELS = new URLSearchParams(location.search).has('nolabels');

/** Muted, print-like polity palette. Ten slots; the pipeline assigns a stable slot per polity. */
const POLITY_COLORS = ['#c9a27e', '#9fb28f', '#b9919a', '#8fa7b8', '#c8b47a', '#a99bbd', '#b5a08a', '#90b0a6', '#c39a85', '#a6ad7d'];

export interface MapMove {
  center: [number, number];
  zoom: number;
  bbox: [number, number, number, number];
}

interface Props {
  initialCenter: [number, number];
  initialZoom: number;
  projection: 'globe' | 'mercator';
  t: number;
  era: Era;
  changeYears: number[];
  markers: Marker[];
  selected: string | null;
  flyTo: { center: [number, number]; zoom: number; seq: number } | null;
  onMove: (m: MapMove) => void;
  onSelectEvent: (id: string) => void;
  onSelectPolity: (p: { name: string; from: number; to: number; wikidata: string } | null) => void;
}

/** Largest documented change year <= t. The polity layer cannot differ between two change years. */
export function changeKey(changeYears: number[], t: number): number {
  const y = Math.floor(t);
  let lo = 0;
  let hi = changeYears.length - 1;
  if (hi < 0 || y < changeYears[0]) return Number.NEGATIVE_INFINITY;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (changeYears[mid] <= y) lo = mid;
    else hi = mid - 1;
  }
  return changeYears[lo];
}

function polityFilter(year: number, agg: 0 | 1): FilterSpecification {
  return ['all', ['<=', ['get', 'f'], year], ['>', ['get', 't'], year], ['==', ['get', 'agg'], agg]];
}

function stipple(dark: boolean): ImageData {
  const s = 8;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d')!;
  g.fillStyle = dark ? '#d9d2c3' : '#e6dfcf';
  g.fillRect(0, 0, s, s);
  g.fillStyle = dark ? '#b9b09d' : '#c9c0ad';
  g.fillRect(1, 1, 1, 1);
  g.fillRect(5, 5, 1, 1);
  return g.getImageData(0, 0, s, s);
}

const STYLE: StyleSpecification = {
  version: 8,
  glyphs: '/fonts/{fontstack}/{range}.pbf',
  projection: { type: 'globe' },
  sources: {
    land: { type: 'geojson', data: '/data/ne_50m_land.geojson', attribution: 'Natural Earth (public domain)' },
    lakes: { type: 'geojson', data: '/data/ne_50m_lakes.geojson' },
    rivers: { type: 'geojson', data: '/data/ne_50m_rivers_lake_centerlines.geojson' },
    graticule: { type: 'geojson', data: '/data/ne_50m_graticules_10.geojson' },
    polities: {
      type: 'vector',
      url: 'pmtiles://' + location.origin + `/tiles/${TILES}.pmtiles`,
      attribution: 'Polities: Cliopatria, Seshat Global History Databank (CC BY 4.0)',
    },
    paleo: { type: 'geojson', data: '/data/paleo/coastlines_200Ma.geojson', attribution: 'Paleo coastlines: Müller et al. 2019 via GPlates (CC BY 4.0)' },
    politylabels: { type: 'geojson', data: '/tiles/polity-labels.geojson' },
    events: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
  },
  layers: [
    { id: 'sea', type: 'background', paint: { 'background-color': '#c7d3d4' } },
    { id: 'graticule', type: 'line', source: 'graticule', paint: { 'line-color': '#b3c2c4', 'line-width': 0.5 } },
    // Land with no polity in the source: drawn as stippled paper, never as empty or "uninhabited".
    { id: 'land-nodata', type: 'fill', source: 'land', paint: { 'fill-pattern': 'stipple' } },
    { id: 'land-edge', type: 'line', source: 'land', paint: { 'line-color': '#9aa9a8', 'line-width': 0.6 } },
    {
      id: 'polity-fill',
      type: 'fill',
      source: 'polities',
      'source-layer': 'polities',
      filter: polityFilter(1500, 0),
      paint: {
        'fill-color': ['match', ['get', 'c'], ...POLITY_COLORS.flatMap((c, i) => [i, c]), '#bbb'] as unknown as string,
        'fill-opacity': ['interpolate', ['linear'], ['zoom'], 2, 0.78, 8, 0.5, 12, 0.18],
        'fill-opacity-transition': { duration: 250 },
      },
    },
    { id: 'lakes', type: 'fill', source: 'lakes', paint: { 'fill-color': '#c7d3d4' } },
    { id: 'rivers', type: 'line', source: 'rivers', minzoom: 3, paint: { 'line-color': '#a9bcbe', 'line-width': 0.7 } },
    {
      // Reconstructed borders: soft line, never a hard "certain" edge (Cliopatria has no certainty field).
      id: 'polity-line',
      type: 'line',
      source: 'polities',
      'source-layer': 'polities',
      filter: polityFilter(1500, 0),
      paint: { 'line-color': '#fbf8f1', 'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.6, 7, 1.6], 'line-blur': 0.6 },
    },
    {
      // Aggregates such as "(Holy Roman Empire)": outline only, they overlap their members by design.
      id: 'polity-agg',
      type: 'line',
      source: 'polities',
      'source-layer': 'polities',
      filter: polityFilter(1500, 1),
      paint: { 'line-color': '#6b5a48', 'line-width': 1.2, 'line-dasharray': [3, 2], 'line-opacity': 0.55 },
    },
    {
      id: 'polity-selected',
      type: 'line',
      source: 'polities',
      'source-layer': 'polities',
      filter: ['==', ['get', 'w'], '__none__'],
      paint: { 'line-color': '#b4472f', 'line-width': 2.2 },
    },
    {
      id: 'paleo-fill',
      type: 'fill',
      source: 'paleo',
      layout: { visibility: 'none' },
      paint: { 'fill-color': '#cdbf9f', 'fill-outline-color': '#8c7b5a' },
    },
    {
      id: 'polity-label',
      type: 'symbol',
      source: 'politylabels',
      filter: polityFilter(1500, 0),
      layout: {
        'text-field': ['get', 'n'],
        'text-font': ['Noto Sans Medium'],
        // Bigger polities get bigger names; small ones appear as the map zooms in.
        'text-size': ['interpolate', ['linear'], ['zoom'], 1, ['interpolate', ['linear'], ['get', 'a'], 1, 8, 400, 12], 6, ['interpolate', ['linear'], ['get', 'a'], 0.05, 10, 20, 15]],
        'text-transform': 'uppercase',
        'text-letter-spacing': 0.12,
        'text-max-width': 8,
        'text-padding': 4,
        'symbol-sort-key': ['-', 0, ['get', 'a']],
      },
      paint: { 'text-color': '#4a3f33', 'text-halo-color': 'rgba(251,248,241,0.85)', 'text-halo-width': 1.2 },
    },
    {
      id: 'polity-agg-label',
      type: 'symbol',
      source: 'politylabels',
      filter: polityFilter(1500, 1),
      layout: {
        'text-field': ['get', 'n'],
        'text-font': ['Noto Sans Italic'],
        'text-size': 12,
        'text-letter-spacing': 0.2,
        'text-max-width': 12,
        'text-offset': [0, 1.6],
      },
      paint: { 'text-color': '#6b5a48', 'text-halo-color': 'rgba(251,248,241,0.8)', 'text-halo-width': 1 },
    },
    {
      id: 'event-halo',
      type: 'circle',
      source: 'events',
      paint: {
        'circle-radius': ['+', 7, ['min', 8, ['*', 1.5, ['ln', ['+', 1, ['get', 'k']]]]]],
        'circle-color': 'rgba(180,71,47,0.16)',
      },
    },
    {
      id: 'event-dot',
      type: 'circle',
      source: 'events',
      paint: {
        'circle-radius': ['case', ['==', ['get', 'sel'], 1], 6.5, 4.2],
        'circle-color': ['case', ['==', ['get', 'sel'], 1], '#b4472f', '#2b2621'],
        'circle-stroke-color': '#fbf8f1',
        'circle-stroke-width': 1.5,
      },
    },
    {
      id: 'event-label',
      type: 'symbol',
      source: 'events',
      layout: {
        'text-field': ['get', 'title'],
        'text-font': ['Noto Sans Italic'],
        'text-size': 11.5,
        'text-anchor': 'left',
        'text-offset': [0.9, 0],
        'text-max-width': 14,
        'text-optional': true,
        'symbol-sort-key': ['get', 'rank'],
      },
      paint: { 'text-color': '#2b2621', 'text-halo-color': 'rgba(251,248,241,0.9)', 'text-halo-width': 1.4 },
    },
  ],
};

export function MapView(props: Props) {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const keyRef = useRef<number | null>(null);
  const ready = useRef(false);
  const pending = useRef<(() => void)[]>([]);
  /** Run now if the style has loaded once, otherwise right after the first load. */
  const run = (fn: () => void) => (ready.current ? fn() : pending.current.push(fn));
  const cb = useRef(props);
  // Keep the latest props for map event handlers; written after render, not during it.
  useLayoutEffect(() => {
    cb.current = props;
  });

  useEffect(() => {
    if (!protocolAdded) {
      maplibregl.setWorkerUrl(workerUrl);
      maplibregl.addProtocol('pmtiles', new Protocol().tile);
      protocolAdded = true;
    }
    const map = new maplibregl.Map({
      container: el.current!,
      style: STYLE,
      center: props.initialCenter,
      zoom: props.initialZoom,
      attributionControl: false,
      maxPitch: 0,
      fadeDuration: BENCH ? 0 : 300,
      renderWorldCopies: false,
    });
    mapRef.current = map;
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
    map.setMissingStyleImageResolver((id) => {
      if (id === 'stipple' && !map.hasImage('stipple')) map.addImage('stipple', stipple(false));
    });
    const emit = () => {
      const b = map.getBounds();
      const c = map.getCenter();
      cb.current.onMove({
        center: [c.lng, c.lat],
        zoom: map.getZoom(),
        bbox: [b.getWest(), Math.max(-85, b.getSouth()), b.getEast(), Math.min(85, b.getNorth())],
      });
    };
    map.on('moveend', emit);
    map.on('load', () => {
      // Start the attribution collapsed; it opens on tap. Keeps the map clear on phones.
      el.current?.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
      if (BENCH) map.setPaintProperty('polity-fill', 'fill-opacity-transition', { duration: 0 });
      if (NOLABELS) ['polity-label', 'polity-agg-label'].forEach((l) => map.setLayoutProperty(l, 'visibility', 'none'));
      ready.current = true;
      pending.current.splice(0).forEach((fn) => fn());
      emit();
      (window as unknown as { __map: maplibregl.Map }).__map = map;
    });
    map.on('click', 'event-dot', (e) => {
      const id = e.features?.[0]?.properties?.id;
      if (id) cb.current.onSelectEvent(String(id));
    });
    map.on('click', (e) => {
      const hits = map.queryRenderedFeatures(e.point, { layers: ['event-dot'] });
      if (hits.length) return;
      const p = map
        .queryRenderedFeatures(e.point, { layers: ['polity-fill'] })
        .at(0);
      cb.current.onSelectPolity(
        p ? { name: String(p.properties.n), from: Number(p.properties.f), to: Number(p.properties.t), wikidata: String(p.properties.w ?? '') } : null,
      );
    });
    for (const layer of ['event-dot', 'polity-fill']) {
      map.on('mouseenter', layer, () => (map.getCanvas().style.cursor = 'pointer'));
      map.on('mouseleave', layer, () => (map.getCanvas().style.cursor = ''));
    }
    return () => {
      ready.current = false;
      map.remove();
    };
    // The map is created once; later prop changes are applied by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Projection toggle.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => map.setProjection({ type: props.projection });
    run(apply);
  }, [props.projection]);

  // Time -> polity filter, only when t crosses a documented change year.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const key = changeKey(props.changeYears, props.t);
    if (key === keyRef.current) return;
    keyRef.current = key;
    const year = Math.floor(props.t);
    const apply = () => {
      const t0 = performance.now();
      map.setFilter('polity-fill', polityFilter(year, 0));
      map.setFilter('polity-line', polityFilter(year, 0));
      map.setFilter('polity-label', polityFilter(year, 0));
      map.setFilter('polity-agg', polityFilter(year, 1));
      map.setFilter('polity-agg-label', polityFilter(year, 1));
      perf.filterCalls++;
      map.once('idle', () => perf.record(performance.now() - t0));
    };
    run(apply);
  }, [props.t, props.changeYears]);

  // Era -> which layers exist at all. No terrestrial map before Earth; no polities before writing.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const history = props.era === 'history';
      const geologic = props.era === 'geologic';
      const show = (ids: string[], on: boolean) => ids.forEach((id) => map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'));
      show(['polity-fill', 'polity-line', 'polity-agg', 'polity-label', 'polity-agg-label', 'polity-selected'], history);
      show(['land-nodata', 'land-edge', 'lakes', 'rivers'], !geologic);
      show(['paleo-fill'], geologic && Math.abs(PRESENT - props.t - 200e6) < 25e6);
    };
    run(apply);
  }, [props.era, props.t]);

  // Engine markers -> GeoJSON source.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const src = map.getSource('events') as GeoJSONSource | undefined;
      src?.setData({
        type: 'FeatureCollection',
        features: props.markers.map((m, i) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [m.event.lon, m.event.lat] },
          properties: { id: m.event.id, title: m.event.title, k: m.clustered, rank: i, sel: m.event.id === props.selected ? 1 : 0 },
        })),
      });
    };
    run(apply);
  }, [props.markers, props.selected]);

  // External fly-to (from "Meanwhile" or search). Time is untouched by design.
  useEffect(() => {
    if (props.flyTo && mapRef.current) {
      mapRef.current.flyTo({ center: props.flyTo.center, zoom: props.flyTo.zoom, speed: 1.4, essential: true });
    }
  }, [props.flyTo]);

  return (
    <div className="map" data-testid="map">
      <div ref={el} className="map-canvas" />
    </div>
  );
}

export function highlightPolity(wikidata: string | null) {
  const map = (window as unknown as { __map?: maplibregl.Map }).__map;
  map?.setFilter('polity-selected', ['all', ['==', ['get', 'w'], wikidata ?? '__none__'], ['==', ['get', 'agg'], 0]]);
}
