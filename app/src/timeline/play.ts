import { PLAY_FRACTION_PER_SECOND, TIMELINE_END } from './scale';

export interface PlayHost {
  /** The window width now (the reader may zoom while playing). */
  span(): number;
  /** Moves the date. */
  setT(t: number): void;
  /** Called once when play reaches the end of the axis. */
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
 * Advances the date from `start` by 1/12 of the window per second until the end of the axis, and
 * returns a stop function. With `stepped` (the reader asks for reduced motion, #206) the date does not
 * glide: it jumps by the same amount once per `STEP_MS`, so no needle or border is in continuous motion. Play keeps its own position: when the main thread is busy (the map
 * loading), renders lag behind frames, and adding each step to the last rendered date would lose time.
 */
export function startPlay(start: number, host: PlayHost, stepped = false): () => void {
  let at = start;
  let last = host.now();
  let frame = 0;
  const tick = (now: number) => {
    if (stepped && now - last < STEP_MS) {
      frame = host.raf(tick);
      return;
    }
    at += host.span() * PLAY_FRACTION_PER_SECOND * ((stepped ? STEP_MS : now - last) / 1000);
    last = now;
    host.setT(at);
    if (at >= TIMELINE_END) host.onEnd();
    else frame = host.raf(tick);
  };
  frame = host.raf(tick);
  return () => host.caf(frame);
}
