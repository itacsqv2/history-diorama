import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { FossilController, IDLE_FOSSILS, type FossilSnapshot } from './fossilController';
import type { FossilMap } from './fossils';
import { EMPTY_SNAPSHOT, PaleoController, type PaleoMap, type PaleoSnapshot } from './paleoController';
import { throttleLatest } from './timing';

export interface PaleoState extends PaleoSnapshot {
  retry(): void;
  /** The fossil layer (#203): what it draws, and why not when it draws nothing. */
  fossils: FossilSnapshot;
  retryFossils(): void;
}

/**
 * Draws the paleogeography slice for the date while `active` (the renderer registry picked it, #201), and the fossil
 * cells over it while `life` is also true (#203). All the work is in `PaleoController` and `FossilController`; the
 * slice swap tells the fossil controller in its own turn, so land and fossils change together. The map changes happen
 * in layout effects, as in `useLayerVisibility`, so the modern land is hidden before the browser paints the first
 * deep-time frame.
 */
export function usePaleo(map: MapLibreMap | null, t: number, active: boolean, life = false): PaleoState {
  const [snapshot, setSnapshot] = useState<PaleoSnapshot>(EMPTY_SNAPSHOT);
  const [fossils, setFossils] = useState<FossilSnapshot>(IDLE_FOSSILS);
  const controller = useRef<PaleoController | null>(null);
  const fossilController = useRef<FossilController | null>(null);

  useLayoutEffect(() => {
    if (!map) return;
    const f = new FossilController(map as unknown as FossilMap, { onChange: setFossils });
    const c = new PaleoController(map as unknown as PaleoMap, {
      origin: window.location.origin,
      schedule: (apply) => throttleLatest<void>(apply),
      onChange: (s) => {
        setSnapshot(s);
        f.setIndex(s.index);
      },
      onShown: (slice) => f.setShown(slice),
    });
    controller.current = c;
    fossilController.current = f;
    return () => {
      c.dispose();
      f.dispose();
      controller.current = null;
      fossilController.current = null;
      setSnapshot(EMPTY_SNAPSHOT);
      setFossils(IDLE_FOSSILS);
    };
  }, [map]);
  useLayoutEffect(() => {
    controller.current?.setActive(active);
  }, [map, active]);
  useLayoutEffect(() => {
    fossilController.current?.setActive(active && life);
  }, [map, active, life]);
  useEffect(() => {
    controller.current?.setDate(t);
    fossilController.current?.setDate(t);
  }, [map, active, life, t]);

  const retry = useCallback(() => controller.current?.retry(), []);
  const retryFossils = useCallback(() => fossilController.current?.retry(), []);
  return { ...snapshot, retry, fossils, retryFossils };
}
