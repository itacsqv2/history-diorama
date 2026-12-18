import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { EMPTY_SNAPSHOT, PaleoController, type PaleoMap, type PaleoSnapshot } from './paleoController';
import { throttleLatest } from './timing';

export interface PaleoState extends PaleoSnapshot {
  retry(): void;
}

/**
 * Draws the paleogeography slice for the date while `active` (the renderer registry picked it, #201). All the
 * work is in `PaleoController`. The map changes happen in layout effects, as in `useLayerVisibility`, so the
 * modern land is hidden before the browser paints the first deep-time frame.
 */
export function usePaleo(map: MapLibreMap | null, t: number, active: boolean): PaleoState {
  const [snapshot, setSnapshot] = useState<PaleoSnapshot>(EMPTY_SNAPSHOT);
  const controller = useRef<PaleoController | null>(null);

  useLayoutEffect(() => {
    if (!map) return;
    const c = new PaleoController(map as unknown as PaleoMap, {
      origin: window.location.origin,
      schedule: (apply) => throttleLatest<void>(apply),
      onChange: setSnapshot,
    });
    controller.current = c;
    return () => {
      c.dispose();
      controller.current = null;
      setSnapshot(EMPTY_SNAPSHOT);
    };
  }, [map]);
  useLayoutEffect(() => {
    controller.current?.setActive(active);
  }, [map, active]);
  useEffect(() => {
    controller.current?.setDate(t);
  }, [map, active, t]);

  const retry = useCallback(() => controller.current?.retry(), []);
  return { ...snapshot, retry };
}
