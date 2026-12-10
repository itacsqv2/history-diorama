import { hashWith } from './hash';

/** The URL is rewritten at most once in this many milliseconds (design 3.8). */
export const URL_WRITE_INTERVAL_MS = 150;

/** Where the writer reads and writes the hash, and how it waits: the browser, or a test double. */
export interface HashEnv {
  read(): string;
  write(hash: string): void;
  setTimer(run: () => void, ms: number): void;
}

export interface HashWriter {
  /** Queues these keys (null removes one). They reach the URL with the next write. */
  set(values: Readonly<Record<string, string | null>>): void;
}

/**
 * Collects key changes from every part of the view state and writes them together, at most once per
 * `interval`. The first change starts the wait; changes during the wait join it, the latest value of
 * each key winning. The write merges into the hash as it is then, so keys written elsewhere (`lang`)
 * and keys the reader typed stay.
 */
export function createHashWriter(env: HashEnv, interval = URL_WRITE_INTERVAL_MS): HashWriter {
  let pending: Record<string, string | null> | null = null;
  const flush = () => {
    const values = pending ?? {};
    pending = null;
    const current = env.read();
    const next = hashWith(current, values);
    // `hashWith` drops empty segments even with no change, so compare without them.
    if (next !== hashWith(current, {})) env.write(next);
  };
  return {
    set(values) {
      if (pending === null) {
        pending = {};
        env.setTimer(flush, interval);
      }
      Object.assign(pending, values);
    },
  };
}

/** The page's writer: `replaceState`, so the view adds no history entry and never reloads. */
export const urlWriter: HashWriter = createHashWriter({
  read: () => window.location.hash,
  write: (hash) => window.history.replaceState(window.history.state, '', hash),
  setTimer: (run, ms) => window.setTimeout(run, ms),
});
