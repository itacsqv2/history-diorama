import { hashValue, hashWith } from './hash';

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
  /**
   * The reader edited the hash: queued keys that `hash` holds are dropped, so a write still on its way
   * cannot undo the edit. Each part of the view reads the edit and queues its own value again if needed.
   */
  forget(hash: string): void;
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
    forget(hash) {
      if (!pending) return;
      for (const key of Object.keys(pending)) if (hashValue(hash, key) !== null) delete pending[key];
    },
  };
}

/**
 * Calls `write` each time the value differs from the one before, starting from `initial`, the value
 * the page opened with. Returning to `initial` is a change too, so it is written (review, important 1).
 * A repeated value is not, so React running an effect twice in development writes nothing.
 */
export function changesOnly<T>(initial: T, write: (value: T) => void): (value: T) => void {
  let last = initial;
  return (value) => {
    if (Object.is(value, last)) return;
    last = value;
    write(value);
  };
}

/** The page's writer: `replaceState`, so the view adds no history entry and never reloads. */
export const urlWriter: HashWriter = createHashWriter({
  read: () => window.location.hash,
  write: (hash) => window.history.replaceState(window.history.state, '', hash),
  setTimer: (run, ms) => window.setTimeout(run, ms),
});

// Registered when the module loads, before any component's `hashchange` listener, so the queue is
// cleared before the view reads the edit and queues its own values.
// Unit tests import this module without a window.
if (typeof window !== 'undefined') window.addEventListener('hashchange', () => urlWriter.forget(window.location.hash));
