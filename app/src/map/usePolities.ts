import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { Lang } from '../state/lang';
import { changeYearsOnce } from '../timeline/changes';
import { EraCrossing, wantedAt, wantedKey, type CrossingMap } from './crossing';
import { loadEraIndex, type EraIndex } from './eras';
import { fadeControl } from './fades';
import { FailureOverlay, hatchBoxes, LOADED, type BorderLoad, type OverlayMap } from './failures';
import { throttleLatest, type Throttled } from './timing';
import { reloadArchive } from './useMapInstance';

/** Perf samples in ms for the information-only perf tests (design 3.9). */
const filterSamples: number[] = []; // shown archive's filter change -> idle
const crossSamples: number[] = []; // date enters an era -> the swap frame
const swapIdleSamples: number[] = []; // swap -> idle

function record(samples: number[], ms: number): void {
  samples.push(ms);
  if (samples.length > 500) samples.shift();
}

declare global {
  interface Window {
    /** Read-only perf samples for browser tests. */
    readonly __mapPerf?: {
      readonly filterSamples: readonly number[];
      readonly crossSamples: readonly number[];
      readonly swapIdleSamples: readonly number[];
    };
  }
}
Object.defineProperty(window, '__mapPerf', { value: { filterSamples, crossSamples, swapIdleSamples }, configurable: true, writable: false });

/** The era index, or 'failed'. `attempt` loads it again after a failure. */
function useEraIndex(attempt: number): EraIndex | 'failed' | null {
  const [index, setIndex] = useState<EraIndex | 'failed' | null>(null);
  useEffect(() => {
    let live = true;
    loadEraIndex().then(
      (i) => live && setIndex(i),
      (error: unknown) => {
        console.error('DIORAMA: the polity era index could not load; no borders are drawn.', error);
        if (live) setIndex((i) => (i === null || i === 'failed' ? 'failed' : i));
      },
    );
    return () => {
      live = false;
    };
  }, [attempt]);
  return index;
}

const NOTHING_LOADED: BorderLoad = { kind: 'none' };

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

/**
 * Draws the polities valid at `t` from the one era archive that contains it (design 3.6).
 *
 * - Near an era boundary the neighbour archive loads hidden, and crossing the boundary swaps the two
 *   in one frame once the new one is loaded (`crossing.ts`, issue #11).
 * - The filter changes only when `t` crosses a change year, at most once per 120 ms; the last date
 *   always applies. Era changes go through the same throttle.
 * - Labels follow `lang` without reloading anything.
 * - Label fades are off while the date moves and come back when it rests (`fades.ts`).
 * - Borders that failed to load are hatched, and the returned state says what the reader must be
 *   told; `retry` asks for the failed pieces again (`failures.ts`, #12).
 */
export function usePolities(map: MapLibreMap | null, t: number, span: number, lang: Lang): { load: BorderLoad; retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const loaded = useEraIndex(attempt);
  const index = loaded === 'failed' ? null : loaded;
  const [crossingLoad, setCrossingLoad] = useState<BorderLoad>(LOADED);
  const load = loaded === 'failed' ? NOTHING_LOADED : crossingLoad;
  const years = useChangeYears();
  const wanted = index ? wantedAt(index, years, t, span) : null;
  const key = wanted ? wantedKey(wanted) : null;

  // The latest wanted state, for the throttled apply. Written after render.
  const latest = useRef({ wanted, lang });
  useLayoutEffect(() => {
    latest.current = { wanted, lang };
  });
  const crossing = useRef<EraCrossing | null>(null);
  const throttled = useRef<Throttled<void> | null>(null);

  // The hatch layer lives as long as the map; it shows whatever `load` says failed. The second effect
  // runs after the first in the same commit, so a new overlay gets the current state at once.
  const overlay = useRef<FailureOverlay | null>(null);
  useEffect(() => {
    if (!map) return;
    const o = new FailureOverlay(map as unknown as OverlayMap);
    overlay.current = o;
    return () => {
      o.dispose();
      overlay.current = null;
    };
  }, [map]);
  useEffect(() => {
    overlay.current?.show(hatchBoxes(load));
  }, [map, load]);

  useEffect(() => {
    if (!map || !index) return;
    const fc = fadeControl(map);
    let filteredAt = 0;
    const c = new EraCrossing(map as unknown as CrossingMap, index.layer, window.location.origin, latest.current.lang, {
      onVisibleChange: () => fc.quiet(),
      onFilter: () => {
        filteredAt = performance.now();
        map.once('idle', () => record(filterSamples, performance.now() - filteredAt));
      },
      onRetry: reloadArchive,
      onLoad: setCrossingLoad,
      onSwap: (_era, waitMs) => {
        record(crossSamples, waitMs);
        const swappedAt = performance.now();
        map.once('idle', () => record(swapIdleSamples, performance.now() - swappedAt));
      },
    });
    crossing.current = c;
    const th = throttleLatest<void>(() => {
      const w = latest.current.wanted;
      if (w) c.apply(w);
    });
    throttled.current = th;
    th.push();
    return () => {
      th.cancel();
      c.dispose();
      fc.dispose();
      crossing.current = null;
      throttled.current = null;
      setCrossingLoad(LOADED);
    };
  }, [map, index]);

  // Date and window: apply when the archives or the filter year they ask for change.
  useEffect(() => {
    if (key !== null) throttled.current?.push();
  }, [key]);

  // Language: label text only.
  useEffect(() => {
    crossing.current?.setLang(lang);
  }, [lang]);

  const retry = useCallback(() => {
    if (loaded === 'failed') setAttempt((n) => n + 1);
    else crossing.current?.retry();
  }, [loaded]);

  return { load, retry };
}
