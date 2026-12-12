/**
 * The load state of the map's events, as the panel tells it (#59, design 2 "Empty, failed and limited
 * states"; AC-24, AC-28, INV-3). The engine client reports each reply it applies here; the panel reads the
 * status through `subscribeLoad` and `loadStatus`, and its Retry reaches the client through `retryEvents`.
 * Like `lookup.ts`, this module bridges the lazy map chunk and the panel without React.
 *
 * A failure is sticky: a required chunk that failed stays counted until a reply shows it loaded or the
 * reader presses Retry. While the reader drags the timeline the focus window moves, and the failed chunk
 * may drop out of the loader's view; the notice must not flicker off and on as it does. A failed
 * neighbour is not counted: it does not make the view failed (design 3.7, "Failures").
 */
import type { LoadOut, Reply } from './protocol';

/**
 * - `none`: no engine answers (before the map starts, or after it stops);
 * - `loading`: the index or a required chunk is still loading;
 * - `failed`: the index or a required chunk failed: "Some data could not be loaded", with Retry;
 * - `empty`: every required chunk loaded in full and nothing matches: the empty-data text;
 * - `partial`: every required chunk loaded, but the cache limit dropped events (AC-28);
 * - `shown`: markers are drawn from complete data.
 */
export type LoadStatus = 'none' | 'loading' | 'failed' | 'empty' | 'partial' | 'shown';

export interface StickyLoad {
  /** Keys of the required chunks that failed and have not loaded since. */
  readonly failed: ReadonlySet<string>;
  readonly index: LoadOut['index'];
  readonly ready: boolean;
  readonly partial: boolean;
  readonly markers: number;
}

export const NO_LOAD: StickyLoad = { failed: new Set(), index: 'loading', ready: false, partial: false, markers: 0 };

/** The sticky state after a reply: failures of required chunks add, loads of any chunk remove. */
export function nextLoad(prev: StickyLoad, load: LoadOut, markers: number): StickyLoad {
  const failed = new Set(prev.failed);
  for (const c of load.chunks) {
    if (c.state === 'loaded') failed.delete(c.key);
    else if (c.state === 'failed' && c.role !== 'neighbour') failed.add(c.key);
  }
  return { failed, index: load.index, ready: load.ready, partial: load.partial, markers };
}

/** What the panel says for a sticky state. A failure always wins over the empty text (INV-3). */
export function statusOf(s: StickyLoad): Exclude<LoadStatus, 'none'> {
  if (s.index === 'failed' || s.failed.size > 0) return 'failed';
  if (s.index !== 'loaded' || !s.ready) return 'loading';
  if (s.partial) return 'partial';
  return s.markers === 0 ? 'empty' : 'shown';
}

/** The engine client that reports here: what `reportReply` needs of it, and what Retry calls. */
export interface LoadSource {
  retry(): void;
}

let source: LoadSource | null = null;
let sticky: StickyLoad = NO_LOAD;
let status: LoadStatus = 'none';
const listeners = new Set<() => void>();

function set(next: StickyLoad, nextSource: LoadSource | null): void {
  sticky = next;
  source = nextSource;
  const now = nextSource ? statusOf(next) : 'none';
  if (now === status) return;
  status = now;
  for (const l of [...listeners]) l();
}

/** The client applied `reply`. A reply from another client than the current one starts afresh. */
export function reportReply(from: LoadSource, reply: Reply): void {
  set(nextLoad(from === source ? sticky : NO_LOAD, reply.load, reply.markers.length), from);
}

/** The client stopped: the panel says nothing about events it no longer has. */
export function withdrawLoad(from: LoadSource): void {
  if (from === source) set(NO_LOAD, null);
}

/** Retry: forgets every failure and asks the client to reload what failed. */
export function retryEvents(): void {
  const s = source;
  if (!s) return;
  set({ ...sticky, failed: new Set(), index: sticky.index === 'failed' ? 'loading' : sticky.index, ready: false }, s);
  s.retry();
}

export function loadStatus(): LoadStatus {
  return status;
}

/** For `useSyncExternalStore`: `listener` runs whenever the status changes. */
export function subscribeLoad(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
