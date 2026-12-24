import { PRECISION } from '@diorama/time';
import { clampTime, DEFAULT_T, PLAY_FRACTION_PER_SECOND } from './scale';

export interface PlayHost {
  /** The window width now (the reader may zoom while playing). */
  span(): number;
  /** Moves the date. */
  setT(t: number): void;
  /** Called once when play reaches the end of the borders (`DEFAULT_T`). */
  onEnd(): void;
  now(): number;
  raf(cb: (now: number) => void): number;
  caf(id: number): void;
}

/** With reduced motion, play moves the date one step of `PLAY_FRACTION_PER_SECOND` of the window per `STEP_MS`. */
export const STEP_MS = 1000;

/**
 * The rule of who moves the date (#339): only Play, while it runs. `playDate` is Play's own setter. `setDate` is
 * everyone else's: it stops Play at once, not at the next render, since a frame in between would write Play's date
 * over the new one. `hold` keeps the stop of the running Play and returns its release.
 */
export function playGate(playDate: (t: number) => void) {
  let running: (() => void) | null = null;
  const stopPlay = () => running?.();
  return {
    playDate,
    stopPlay,
    setDate(t: number) {
      stopPlay();
      playDate(t);
    },
    hold(stop: () => void): () => void {
      running = stop;
      return () => {
        if (running === stop) running = null;
      };
    },
  };
}

/**
 * Advances the date from `start` by 1/12 of the window per second until the last day the borders cover
 * (`DEFAULT_T`), and returns a stop function. Pressed on that day or later, the run starts again one
 * window width before it, so Play never moves into dates without borders (#330). With `stepped` (the reader asks for reduced motion, #206) the date does not
 * glide: it jumps by the same amount once per `STEP_MS`, so no needle or border is in continuous motion. Play keeps its own position: when the main thread is busy (the map
 * loading), renders lag behind frames, and adding each step to the last rendered date would lose time.
 */
export function startPlay(start: number, host: PlayHost, stepped = false): () => void {
  // "On that day", not "at that instant": a link's rounded `t` can fall a fraction of the day short.
  const restart = start >= DEFAULT_T - PRECISION.day;
  let at = restart ? clampTime(DEFAULT_T - host.span()) : start;
  if (restart) host.setT(at);
  let last = host.now();
  let frame = 0;
  const tick = (now: number) => {
    if (stepped && now - last < STEP_MS) {
      frame = host.raf(tick);
      return;
    }
    // A frame is stamped when it starts, so the first one can precede `now()` at the press: no time passes
    // backwards, and `last` does not move back, or the next frame would count the same milliseconds twice.
    const elapsed = Math.max(0, now - last);
    at += host.span() * PLAY_FRACTION_PER_SECOND * ((stepped ? STEP_MS : elapsed) / 1000);
    last = Math.max(last, now);
    at = Math.min(at, DEFAULT_T);
    host.setT(at);
    if (at >= DEFAULT_T) host.onEnd();
    else frame = host.raf(tick);
  };
  frame = host.raf(tick);
  return () => host.caf(frame);
}
