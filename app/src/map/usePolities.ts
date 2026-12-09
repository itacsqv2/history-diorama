import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { Lang } from '../state/lang';
import { changeYearsOnce } from '../timeline/changes';
import { eraAt, loadEraIndex, type Era, type EraIndex } from './eras';
import {
  LABEL_SOURCE,
  labelFilter,
  labelText,
  POLITY_FILL_BEFORE,
  POLITY_LAYER_IDS,
  POLITY_LAYERS,
  POLITY_SOURCE,
  polityLayers,
  politySources,
  timeFilter,
} from './style';
import { fadeControl, type FadeControl } from './fades';
import { filterYear, throttleLatest, type Throttled } from './timing';

/** Filter-change-to-idle times in ms, for the information-only perf test (design 3.9). */
const filterSamples: number[] = [];

declare global {
  interface Window {
    /** Read-only perf samples for browser tests. */
    readonly __mapPerf?: { readonly filterSamples: readonly number[] };
  }
}
Object.defineProperty(window, '__mapPerf', { value: { filterSamples }, configurable: true, writable: false });

function useEraIndex(): EraIndex | null {
  const [index, setIndex] = useState<EraIndex | null>(null);
  useEffect(() => {
    let live = true;
    loadEraIndex().then(
      (i) => live && setIndex(i),
      // Failed-data UX belongs to #12; until then the map shows the basemap only.
      (error: unknown) => console.warn('DIORAMA: polity era index unavailable; no polities are drawn.', error),
    );
    return () => {
      live = false;
    };
  }, []);
  return index;
}

function useChangeYears(): readonly number[] {
  const [years, setYears] = useState<readonly number[]>([]);
  useEffect(() => {
    let live = true;
    changeYearsOnce().then((y) => live && setYears(y));
    return () => {
      live = false;
    };
  }, []);
  return years;
}

function removePolities(map: MapLibreMap): void {
  for (const id of POLITY_LAYER_IDS) if (map.getLayer(id)) map.removeLayer(id);
  for (const id of [POLITY_SOURCE, LABEL_SOURCE]) if (map.getSource(id)) map.removeSource(id);
}

/** Adds the era's archive filtered to `year`. An era without rows has no archive: nothing is drawn (design 3.6). */
function addPolities(map: MapLibreMap, era: Era, layer: string, year: number, lang: Lang): boolean {
  if (!era.tiles) return false;
  const archive = { tiles: era.tiles, labels: era.labels, layer };
  for (const [id, source] of Object.entries(politySources(archive, window.location.origin))) map.addSource(id, source);
  const { below, above } = polityLayers(archive, year, lang);
  for (const l of below) map.addLayer(l, POLITY_FILL_BEFORE);
  for (const l of above) map.addLayer(l);
  return true;
}

function setPolityFilters(map: MapLibreMap, year: number): void {
  const t0 = performance.now();
  map.setFilter(POLITY_LAYERS.fill, timeFilter(year, 0));
  map.setFilter(POLITY_LAYERS.line, timeFilter(year, 0));
  map.setFilter(POLITY_LAYERS.agg, timeFilter(year, 1));
  map.setFilter(POLITY_LAYERS.label, labelFilter(year));
  map.once('idle', () => {
    filterSamples.push(performance.now() - t0);
    if (filterSamples.length > 500) filterSamples.shift();
  });
}

/**
 * Draws the polities valid at `t` from the one era archive that contains it (design 3.6).
 *
 * - The archive changes when `t` enters another era. This task swaps it at once; #11 replaces the
 *   swap with the prefetching crossing.
 * - The filter changes only when `t` crosses a change year, at most once per 120 ms; the last date
 *   always applies.
 * - Labels follow `lang` without reloading anything.
 * - Label fades are off while the date moves and come back when it rests (`fades.ts`).
 */
export function usePolities(map: MapLibreMap | null, t: number, lang: Lang): void {
  const index = useEraIndex();
  const years = useChangeYears();
  // `eraAt` returns the index's own objects, so `era` keeps its identity while `t` stays in it.
  const era = index ? eraAt(index, t) : null;
  const year = era ? filterYear(years, t, era.start) : null;

  // The latest wanted state, for the archive swap and the throttled filter. Written after render.
  const wanted = useRef({ year, lang });
  useLayoutEffect(() => {
    wanted.current = { year, lang };
  });
  // The year the drawn layers are filtered to; null when no archive is drawn.
  const drawn = useRef<number | null>(null);
  const throttled = useRef<Throttled<number> | null>(null);
  const fades = useRef<FadeControl | null>(null);

  useEffect(() => {
    if (!map) return;
    const fc = fadeControl(map);
    fades.current = fc;
    const th = throttleLatest<number>((y) => {
      if (drawn.current === null || drawn.current === y) return;
      fc.quiet();
      setPolityFilters(map, y);
      drawn.current = y;
    });
    throttled.current = th;
    return () => {
      th.cancel();
      fc.dispose();
    };
  }, [map]);

  // Era: swap the archive, or draw none.
  useEffect(() => {
    if (!map || !index) return;
    throttled.current?.cancel();
    fades.current?.quiet();
    removePolities(map);
    drawn.current = null;
    const { year: y, lang: l } = wanted.current;
    if (era && y !== null && addPolities(map, era, index.layer, y, l)) drawn.current = y;
  }, [map, index, era]);

  // Date: re-filter on a change year only.
  useEffect(() => {
    if (year !== null && year !== drawn.current) throttled.current?.push(year);
  }, [year]);

  // Language: label text only.
  useEffect(() => {
    if (map?.getLayer(POLITY_LAYERS.label)) map.setLayoutProperty(POLITY_LAYERS.label, 'text-field', labelText(lang));
  }, [map, lang]);
}
