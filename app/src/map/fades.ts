/**
 * Label fades while the date moves (design 3.6, "No crossfade"; lead decision on #37).
 *
 * MapLibre fades symbols in and out over `fadeDuration` (300 ms) after every placement change, and its
 * `idle` waits for the fade. When a border change re-places labels, that fade made every timeline step
 * take about 600 ms to settle. So while the date moves, label fades are off; they come back
 * `REST_MS` after the last date change, so zooming and panning a still map keep their fades.
 *
 * MapLibre 6.21 has no public setter for the fade: `fadeDuration` is a constructor option stored in
 * the private field `_fadeDuration`, which the placement reads on every frame. If a MapLibre update
 * renames the field, `quietFades` does nothing (fades stay on) rather than break the map, and the
 * fade test in `app/e2e/map.spec.ts` fails.
 */
import { prefersReducedMotion } from '../state/motion';

export const REST_MS = 400;

interface Fadeable {
  _fadeDuration?: unknown;
}

export interface FadeControl {
  /** Turns label fades off now, and back on `REST_MS` after the last call. */
  quiet(): void;
  /** Restores the fade at once and drops the timer. */
  dispose(): void;
}

export function fadeControl(
  map: object,
  timers: { set(fn: () => void, ms: number): unknown; clear(id: unknown): void } = {
    set: (fn, ms) => window.setTimeout(fn, ms),
    clear: (id) => window.clearTimeout(id as number),
  },
  reducedMotion: () => boolean = prefersReducedMotion,
): FadeControl {
  const target = map as Fadeable;
  const original = target._fadeDuration;
  const supported = typeof original === 'number';
  // With reduced motion the fade never comes back (#206): the labels appear and disappear at once.
  const normal = () => (reducedMotion() ? 0 : original);
  let timer: unknown = null;
  const restore = () => {
    timer = null;
    target._fadeDuration = normal();
  };
  if (supported) restore();
  return {
    quiet() {
      if (!supported) return;
      target._fadeDuration = 0;
      if (timer !== null) timers.clear(timer);
      timer = timers.set(restore, REST_MS);
    },
    dispose() {
      if (timer !== null) timers.clear(timer);
      if (supported) restore();
    },
  };
}
