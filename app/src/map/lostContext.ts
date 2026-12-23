import { flushSync } from 'react-dom';

/**
 * Handles MapLibre's `webglcontextlost`: `report` sets the React state that unmounts the map.
 *
 * MapLibre fires the event in two cases (6.21, `Map._contextLost` and `Map._handleWorkersRestarted`):
 * - The context is lost. The style is gone, and `getProjection()` throws without one. So the map unmounts inside the
 *   event, before a frame or a late load of a hook can read it (#329).
 * - The workers restarted. The style is still there, and MapLibre rebuilds it right after the event. Removing the map
 *   inside the event would leave the rebuilt style behind, so React unmounts it later.
 */
export function contextLost(map: { style?: unknown }, report: () => void, flush: (fn: () => void) => void = flushSync): void {
  if (map.style) report();
  else flush(report);
}
