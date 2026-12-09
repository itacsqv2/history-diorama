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

/**
 * Advances the date from `start` by 1/12 of the window per second until the end of the axis, and
 * returns a stop function. Play keeps its own position: when the main thread is busy (the map
 * loading), renders lag behind frames, and adding each step to the last rendered date would lose time.
 */
export function startPlay(start: number, host: PlayHost): () => void {
  let at = start;
  let last = host.now();
  let frame = 0;
  const tick = (now: number) => {
    at += host.span() * PLAY_FRACTION_PER_SECOND * ((now - last) / 1000);
    last = now;
    host.setT(at);
    if (at >= TIMELINE_END) host.onEnd();
    else frame = host.raf(tick);
  };
  frame = host.raf(tick);
  return () => host.caf(frame);
}
