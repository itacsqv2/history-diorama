import { withTimeKeys } from '../timeline/url';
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
   * cannot undo the edit. So is a queued key the edit took out, when it only repeats the value the last
   * known hash had: writing it would put the key back, and the `hashchange` would then see no removal.
   * A queued `modes` key the edit took out is dropped whatever its value.
   * Each part of the view reads the edit and queues its own value again if needed.
   */
  forget(hash: string): void;
  /**
   * Another part of the page (`lang`) replaced the hash `before` with `after`: that is not the reader's
   * edit. It is adopted only over the hash the writer knows of, so a paste whose `hashchange` has not run
   * yet is still seen as an edit. The page also seeds the writer this way when it loads.
   */
  replaced(before: string, after: string): void;
}

/**
 * Collects key changes from every part of the view state and writes them together, at most once per
 * `interval`. The first change starts the wait; changes during the wait join it, the latest value of
 * each key winning. The write merges into the hash as it is then, so keys written elsewhere (`lang`)
 * and keys the reader typed stay.
 *
 * The reader's edit always wins. Setting `location.hash` changes the URL at once, but `hashchange` is a
 * task queued behind it, and a busy page can run the timer first. So the writer remembers the last hash
 * it knows of: its own write, a `hashchange` it was told of, or another writer's. A hash that differs at
 * write time is a reader's edit whose `hashchange` has not run yet: the write forgets first, as the event
 * would have made it.
 *
 * `complete` may add keys to a write, from the hash before it and the hash about to be written.
 *
 * `modes` are the keys whose presence is itself a state of the view, as `cmp` is (#158). Removing one by hand turns the mode
 * off, so a change of its value still on its way must not turn it on again.
 */
export function createHashWriter(
  env: HashEnv,
  interval = URL_WRITE_INTERVAL_MS,
  complete: (before: string, after: string) => string = (_, after) => after,
  modes: readonly string[] = [],
): HashWriter {
  let pending: Record<string, string | null> | null = null;
  // Seeded by the page when it loads (below); a writer that was never seeded reads it at its first change.
  let known: string | null = null;
  const forget = (hash: string) => {
    const before = known;
    known = hash;
    if (!pending) return;
    for (const key of Object.keys(pending)) {
      const had = before === null ? null : hashValue(before, key);
      const removed = had !== null && (had === pending[key] || modes.includes(key));
      if (hashValue(hash, key) !== null || removed) delete pending[key];
    }
  };
  const flush = () => {
    const current = env.read();
    if (current !== known) forget(current);
    const values = pending ?? {};
    pending = null;
    const next = hashWith(current, values);
    // `hashWith` drops empty segments even with no change, so compare without them.
    if (next !== hashWith(current, {})) env.write(complete(current, next));
    known = env.read();
  };
  return {
    set(values) {
      if (pending === null) {
        known ??= env.read();
        pending = {};
        env.setTimer(flush, interval);
      }
      Object.assign(pending, values);
    },
    forget,
    replaced(before, after) {
      if (known === null || known === before) known = after;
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

/**
 * The page's writer: `replaceState`, so the view adds no history entry and never reloads. A link to a
 * view always carries its date (`withTimeKeys`, #330). `lang` does not pass through here.
 */
export const urlWriter: HashWriter = createHashWriter(
  {
    read: () => window.location.hash,
    write: (hash) => window.history.replaceState(window.history.state, '', hash),
    setTimer: (run, ms) => window.setTimeout(run, ms),
  },
  URL_WRITE_INTERVAL_MS,
  withTimeKeys,
  ['cmp'],
);

// Registered when the module loads, before any component's `hashchange` listener, so the queue is
// cleared before the view reads the edit and queues its own values.
// Unit tests import this module without a window.
// The hash the page opened with is seeded here, so a paste before the first change is still an edit.
if (typeof window !== 'undefined') {
  urlWriter.replaced(window.location.hash, window.location.hash);
  window.addEventListener('hashchange', () => urlWriter.forget(window.location.hash));
}
