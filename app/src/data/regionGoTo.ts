import { cameraTo, readCamera, subscribeCamera } from './camera';

/**
 * A tap on a region's band (#272, PR 3) moves the map to a point of that region and keeps the zoom unless it is above
 * `maxZoom`, through the camera the map provides (`camera.ts`). The date never changes (INV-1). A tap before the map chunk
 * has loaded waits for the map, for 10 s at most; a later tap replaces the one that waits.
 */
const WAIT_MS = 10_000;

let stopWaiting: (() => void) | null = null;

const reduced = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Moves the camera now; false while there is no map. */
function move(point: readonly [number, number], maxZoom: number): boolean {
  const view = readCamera();
  if (!view) return false;
  return cameraTo({ center: point, zoom: Math.min(view.zoom, maxZoom) }, !reduced());
}

/** Goes to `point` at the current zoom, or `maxZoom` if that is lower. `now` is for tests. */
export function goTo(point: readonly [number, number], maxZoom: number, now: () => number = Date.now): void {
  stopWaiting?.();
  stopWaiting = null;
  if (move(point, maxZoom)) return;
  const since = now();
  const stop = subscribeCamera(() => {
    if (now() - since > WAIT_MS) {
      stop();
      if (stopWaiting === stop) stopWaiting = null;
    } else if (move(point, maxZoom)) {
      stop();
      if (stopWaiting === stop) stopWaiting = null;
    }
  });
  stopWaiting = stop;
}
