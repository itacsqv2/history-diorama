import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { loadPaleoIndex, SliceSwap, wantedSlices, wantedSlicesKey, type PaleoIndex, type PaleoLoad, type Slice, type SliceMap } from './paleo';
import { throttleLatest, type Throttled } from './timing';

/** The modern land and water layers the paleogeography renderer hides: today's geography is not the reconstruction's. */
export const MODERN_LAND_LAYERS = ['land-edge', 'lakes', 'rivers'] as const;

export interface PaleoState {
  /** The slice on screen, or null. */
  shown: Slice | null;
  load: PaleoLoad;
  retry(): void;
  /** True when the index itself failed to load. */
  indexFailed: boolean;
  /** The loaded index, for the models' names. */
  index: PaleoIndex | null;
}

const OK: PaleoLoad = { kind: 'ok' };

/**
 * Draws the paleogeography slice for the date while `active` (the renderer registry picked it, #201).
 * The index loads the first time the renderer is active, never before, so the 1500 world view requests
 * nothing from `paleo/`. Modern land and water are hidden while it is active and come back after.
 */
export function usePaleo(map: MapLibreMap | null, t: number, active: boolean): PaleoState {
  const [index, setIndex] = useState<PaleoIndex | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [indexFailed, setIndexFailed] = useState(false);
  const [shown, setShown] = useState<Slice | null>(null);
  const [swapLoad, setSwapLoad] = useState<PaleoLoad>(OK);

  useEffect(() => {
    if (!active || index) return;
    let live = true;
    loadPaleoIndex().then(
      (i) => live && setIndex(i),
      (error: unknown) => {
        console.error('DIORAMA: the paleogeography index could not load; no reconstruction is drawn.', error);
        if (live) setIndexFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [active, index, attempt]);

  const wanted = active && index ? wantedSlices(index, t) : { target: null, prefetch: [] };
  const key = wantedSlicesKey(wanted);
  const latest = useRef(wanted);
  useLayoutEffect(() => {
    latest.current = wanted;
  });
  const swap = useRef<SliceSwap | null>(null);
  const throttled = useRef<Throttled<void> | null>(null);

  useEffect(() => {
    if (!map || !active) return;
    const s = new SliceSwap(map as unknown as SliceMap, window.location.origin, { onShown: setShown, onLoad: setSwapLoad });
    swap.current = s;
    const th = throttleLatest<void>(() => s.apply(latest.current));
    throttled.current = th;
    th.push();
    return () => {
      th.cancel();
      s.dispose();
      swap.current = null;
      throttled.current = null;
      setShown(null);
      setSwapLoad(OK);
    };
  }, [map, active]);

  useEffect(() => {
    throttled.current?.push();
  }, [key, index]);

  useEffect(() => {
    if (!map || !active) return;
    for (const id of MODERN_LAND_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'none');
    return () => {
      for (const id of MODERN_LAND_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'visible');
    };
  }, [map, active]);

  const retry = useCallback(() => {
    if (indexFailed) {
      setIndexFailed(false);
      setAttempt((n) => n + 1);
    }
    else swap.current?.retry();
  }, [indexFailed]);

  const load: PaleoLoad = indexFailed ? { kind: 'none' } : swapLoad;
  return { shown, load, retry, indexFailed, index };
}
