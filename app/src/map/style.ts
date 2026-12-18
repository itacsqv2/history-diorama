import type {
  ExpressionSpecification,
  FilterSpecification,
  FontFacesSpecification,
  LayerSpecification,
  SourceSpecification,
  StyleSpecification,
} from 'maplibre-gl';
import type { Lang } from '../state/lang';
import { COLOUR_PROPERTY, NEUTRAL_FILL, POLITY_PALETTE } from './palette';

/**
 * The map style (design 2 "Opening", 3.6). Pure data: no MapLibre runtime, so Vitest checks it.
 *
 * Rules the style test enforces (AC-9, AC-10, INV-3, INV-4):
 * - polygons never fade or morph between dates: every paint transition is 0 ms, and no paint value
 *   reads the polity years;
 * - land with no polity in the sources is stippled paper (`STIPPLE`), never plain or empty;
 * - aggregates such as "(Holy Roman Empire)" are a dashed outline only, never a fill (D1).
 */

export const BASEMAP = {
  land: '/data/basemap/land.geojson',
  /** A coarser land outline for the first frame of a world view (#240): the major land masses, simplified. */
  landPreview: '/data/basemap/land.lo.geojson',
  lakes: '/data/basemap/lakes.geojson',
  rivers: '/data/basemap/rivers.geojson',
} as const;

/** What the style's basemap sources start with: the full files, or a preview that `basemap.ts` completes. */
export type BasemapStart = 'full' | 'preview';
const EMPTY = { type: 'FeatureCollection', features: [] } as const;

/** The pattern image for "no polity recorded in the sources" (made in `stipple.ts`). */
export const STIPPLE = 'stipple';

export const SEA = '#c7d3d4';
const INK = '#4a3f33';
const PAPER_HALO = 'rgba(251, 248, 241, 0.85)';

/** Base source and layer IDs of a polity archive. On the map each ID names its era (`polityIds`). */
export const POLITY_SOURCE = 'polities';
export const LABEL_SOURCE = 'polity-labels';
/**
 * The event title layer (#56, `events.ts`). The crossing moves it under the shown polity name in the same turn as
 * its own label moves (#186), so an era swap costs one style change and one render, not two.
 */
export const EVENT_LABEL_LAYER = 'event-label';

export const POLITY_LAYERS = {
  fill: 'polity-fill',
  line: 'polity-line',
  agg: 'polity-agg',
  label: 'polity-label',
} as const;

/** The source and layer IDs of one archive on the map. */
export interface PolityIds {
  source: string;
  labels: string;
  fill: string;
  line: string;
  agg: string;
  label: string;
}

/** The base IDs, for a style with one archive (the style tests). */
export const BASE_IDS: PolityIds = { source: POLITY_SOURCE, labels: LABEL_SOURCE, ...POLITY_LAYERS };

/**
 * The IDs of the archive of the era that starts at `eraStart`, such as `polity-fill@1500`. During an
 * era crossing two or three archives are on the map at once (design 3.6, "Rendering"), so each ID
 * names its era. A fresh copy that Retry loads beside the shown one (#12) adds its generation:
 * `polity-fill@1500~1`. The era is always the integer right after `@`.
 */
export function polityIds(eraStart: number, generation = 0): PolityIds {
  const at = `@${eraStart}${generation ? `~${generation}` : ''}`;
  return {
    source: POLITY_SOURCE + at,
    labels: LABEL_SOURCE + at,
    fill: POLITY_LAYERS.fill + at,
    line: POLITY_LAYERS.line + at,
    agg: POLITY_LAYERS.agg + at,
    label: POLITY_LAYERS.label + at,
  };
}

/** Aggregate outlines show below this zoom only (design 3.6, D1). The legend swatch uses the same tone. */
export const AGG_MAX_ZOOM = 5;
export const AGG_COLOUR = '#6b5a48';
export const AGG_OPACITY = 0.33;

/**
 * The paint property that hides each polity layer, and its value when shown. A hidden archive keeps
 * its layers visible at opacity 0, so MapLibre still loads and parses its tiles (design 3.6).
 */
export const SHOWN_OPACITY = {
  fill: ['fill-opacity', 1],
  line: ['line-opacity', 1],
  agg: ['line-opacity', AGG_OPACITY],
  label: ['text-opacity', 1],
} as const satisfies Record<keyof typeof POLITY_LAYERS, readonly [string, number]>;

/** Map font for polity names: the Inter files the UI already ships, drawn by MapLibre (`font-faces`). */
export const LABEL_FONT = 'Inter SemiBold';
/** Map font for event titles: the italic Inter 600 files (design 2, "dots with italic labels"). */
export const EVENT_LABEL_FONT = 'Inter SemiBold Italic';

/** Rows valid in `year`: f <= year < t (half-open, design 3.3), and aggregate or not. */
export function timeFilter(year: number, agg: 0 | 1): FilterSpecification {
  return ['all', ['<=', ['get', 'f'], year], ['>', ['get', 't'], year], ['==', ['get', 'agg'], agg]];
}

/** The year a `timeFilter` selects, or null for any other filter. Selection reads the drawn year with it (#13). */
export function timeFilterYear(filter: unknown): number | null {
  if (!Array.isArray(filter) || filter[0] !== 'all') return null;
  const first: unknown = filter[1];
  if (!Array.isArray(first) || first[0] !== '<=') return null;
  const get: unknown = first[1];
  if (!Array.isArray(get) || get[0] !== 'get' || get[1] !== 'f') return null;
  const year: unknown = first[2];
  return typeof year === 'number' && Number.isInteger(year) ? year : null;
}

/**
 * The smallest polity area (km²) that gets a label at integer zoom `z`: a polity must span about
 * 40 px, so √area ≥ 40 px × (40,075 km / (512 px × 2^z)). That gives 2.4 million km² at zoom 1
 * and 600 km² at zoom 7. Label points exist even where the polygon vanished from a low-zoom tile
 * (design 3.6), so this gate also hides names of polities too small to draw.
 */
export function minLabelArea(z: number): number {
  const kmPerPx = 40_075 / (512 * 2 ** z);
  return (40 * kmPerPx) ** 2;
}

/** Integer zooms at which the label gate steps; from the last one every label may show. */
const LABEL_ZOOMS = [1, 2, 3, 4, 5, 6, 7, 8] as const;

/**
 * Labels valid in `year`, not aggregates, and large enough for the zoom. MapLibre only accepts
 * `zoom` as the input of a top-level `step`, so the time test is repeated in each branch.
 */
export function labelFilter(year: number): FilterSpecification {
  const at = (z: number): ExpressionSpecification =>
    ['all', ['<=', ['get', 'f'], year], ['>', ['get', 't'], year], ['==', ['get', 'agg'], 0], ['>=', ['get', 'a'], Math.round(minLabelArea(z))]];
  const stops = LABEL_ZOOMS.flatMap((z) => [z, z === LABEL_ZOOMS.at(-1) ? timeFilter(year, 0) : at(z)]);
  return ['step', ['zoom'], at(0), ...stops] as FilterSpecification;
}

/** The marker after a name shown in another language than the reader's (design 3.10). */
export const FALLBACK_MARKER = ' EN';
export const FALLBACK_MARKER_COLOUR = '#8a7d6c';

/**
 * The name in the active language (design 3.10). English is Cliopatria's name `n`. Italian is the
 * Wikidata label `n_it`; without one the label shows `n`, never silently: a smaller, lighter "EN"
 * follows it, naming the language actually shown.
 */
export function labelText(lang: Lang): ExpressionSpecification {
  if (lang === 'en') return ['get', 'n'];
  return ['case', ['has', 'n_it'], ['get', 'n_it'],
    ['format', ['get', 'n'], {}, FALLBACK_MARKER, { 'font-scale': 0.75, 'text-color': FALLBACK_MARKER_COLOUR }]];
}

/** Colour slot to palette tone; any other value is the neutral fill. */
export function fillColour(): ExpressionSpecification {
  return ['match', ['get', COLOUR_PROPERTY], ...POLITY_PALETTE.flatMap((c, i) => [i, c]), NEUTRAL_FILL] as unknown as ExpressionSpecification;
}

export interface PolityArchive {
  /** Absolute path of the PMTiles file. */
  tiles: string;
  /** Absolute path of the label points. */
  labels: string;
  /** The vector layer inside the archive. */
  layer: string;
}

export const PMTILES_SCHEME = 'pmtiles://';

export function polityTileUrl(tiles: string, origin: string): string {
  return `${PMTILES_SCHEME}${origin}${tiles}`;
}

export function politySources(archive: PolityArchive, origin: string, ids: PolityIds = BASE_IDS): Record<string, SourceSpecification> {
  return {
    [ids.source]: { type: 'vector', url: polityTileUrl(archive.tiles, origin) },
    [ids.labels]: { type: 'geojson', data: archive.labels },
  };
}

/**
 * The polity layers for `year` and `lang`, in drawing order. Lakes and rivers go between fill and line.
 * A hidden archive (`shown` false) has every layer at opacity 0 (`SHOWN_OPACITY`).
 */
export function polityLayers(
  archive: PolityArchive,
  year: number,
  lang: Lang,
  ids: PolityIds = BASE_IDS,
  shown = true,
): { below: LayerSpecification[]; above: LayerSpecification[] } {
  const vector = { source: ids.source, 'source-layer': archive.layer } as const;
  const opacity = (k: keyof typeof SHOWN_OPACITY) => (shown ? SHOWN_OPACITY[k][1] : 0);
  return {
    below: [
      {
        id: ids.fill,
        type: 'fill',
        ...vector,
        filter: timeFilter(year, 0),
        paint: {
          'fill-color': fillColour(),
          // Opaque: the "no polity recorded" stipple must never show through a recorded polity (INV-3).
          // Lakes and rivers draw above the fill, so nothing of the basemap is hidden.
          'fill-opacity': opacity('fill'),
          'fill-antialias': true,
        },
      },
    ],
    above: [
      {
        // Reconstructed borders: a soft, blurred line, never a hard "certain" edge (design 3.3, "Border status").
        id: ids.line,
        type: 'line',
        ...vector,
        filter: timeFilter(year, 0),
        paint: {
          'line-color': '#fbf8f1',
          'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.6, 7, 1.6],
          'line-blur': 0.6,
          'line-opacity': opacity('line'),
        },
      },
      {
        // Aggregates overlap their members by design: a faint dashed outline only (D1), and only at
        // continental scale. Closer in, their dashes would lie on most member borders.
        id: ids.agg,
        type: 'line',
        ...vector,
        maxzoom: AGG_MAX_ZOOM,
        filter: timeFilter(year, 1),
        paint: { 'line-color': AGG_COLOUR, 'line-width': 0.8, 'line-dasharray': [3, 2], 'line-opacity': opacity('agg') },
      },
      {
        id: ids.label,
        type: 'symbol',
        source: ids.labels,
        filter: labelFilter(year),
        layout: {
          'text-field': labelText(lang),
          'text-font': [LABEL_FONT],
          // Bigger polities get bigger names, and are placed first.
          'text-size': ['interpolate', ['linear'], ['zoom'],
            1, ['interpolate', ['linear'], ['get', 'a'], 1e5, 9, 5e6, 13],
            6, ['interpolate', ['linear'], ['get', 'a'], 1e3, 10, 1e5, 15]],
          'text-transform': 'uppercase',
          'text-letter-spacing': 0.1,
          'text-max-width': 8,
          'text-padding': 4,
          'symbol-sort-key': ['-', 0, ['get', 'a']],
        },
        paint: { 'text-color': INK, 'text-halo-color': PAPER_HALO, 'text-halo-width': 1.2, 'text-opacity': opacity('label') },
      },
    ],
  };
}

/** The basemap (Natural Earth land, lakes, rivers) with no polity archive. `polityLayers` slot in around the lakes. */
export function baseStyle(fontFaces: FontFacesSpecification, start: BasemapStart = 'full'): StyleSpecification {
  const preview = start === 'preview';
  return {
    version: 8,
    projection: { type: 'globe' },
    // No paint property ever animates: a border change swaps at once (INV-4). Label fades are separate (`fadeDuration`).
    transition: { duration: 0, delay: 0 },
    'font-faces': fontFaces,
    sources: {
      land: { type: 'geojson', data: preview ? BASEMAP.landPreview : BASEMAP.land },
      // Lakes and rivers are small at a world view: they come with the full land, after the first map.
      lakes: { type: 'geojson', data: preview ? EMPTY : BASEMAP.lakes },
      rivers: { type: 'geojson', data: preview ? EMPTY : BASEMAP.rivers },
    },
    layers: [
      { id: 'sea', type: 'background', paint: { 'background-color': SEA } },
      // Land with no polity in the sources: stippled paper, never empty land (INV-3, AC-9).
      { id: 'land-unrecorded', type: 'fill', source: 'land', paint: { 'fill-pattern': STIPPLE } },
      { id: 'land-edge', type: 'line', source: 'land', paint: { 'line-color': '#9aa9a8', 'line-width': 0.6 } },
      // Draws nothing. Polity fills go under it and the modern reference (#61, `reference.ts`) over it,
      // so a fill added later for a new era never covers the reference streets.
      { id: REFERENCE_SLOT, type: 'background', layout: { visibility: 'none' }, paint: {} },
      { id: 'lakes', type: 'fill', source: 'lakes', paint: { 'fill-color': SEA } },
      { id: 'rivers', type: 'line', source: 'rivers', minzoom: 3, paint: { 'line-color': '#a9bcbe', 'line-width': 0.7 } },
    ],
  };
}

/**
 * The empty marker layer between the polity fills and the lakes. Polity fills go before it, the modern
 * reference layers (#61) after it and before the lakes. The other polity layers go on top.
 */
export const REFERENCE_SLOT = 'reference-slot';
/** Polity layers that sit below the reference and the lakes go before this layer. */
export const POLITY_FILL_BEFORE = REFERENCE_SLOT;
/** The modern reference layers (#61) go before this layer: over the polity fills, under the lakes. */
export const REFERENCE_BEFORE = 'lakes';
