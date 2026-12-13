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
 *
 * After a Retry, a reply the worker posted before it handled the Retry still carries the old failures.
 * Its `load.retries` is below the number of Retries sent, so its failures are not counted.
 *
 * The region grid (#148, #154) counts too: below zoom 3 the lists need it, so a failed grid there is a
 * failure like a failed chunk (`reportRegionGap`, from `lists.ts`). The one Retry reloads both (D7).
 */
import type { LoadOut, Reply } from './protocol';

/**
 * Why the lists may lack a region (#154): `none`, they have one or need none (from zoom 3); `loading`, the
 * region grid is loading, so nothing was computed yet; `failed`, the grid failed.
 */
export type RegionGap = 'none' | 'loading' | 'failed';

/**
 * - `none`: no engine answers (before the map starts, or after it stops);
 * - `loading`: the index or a required chunk is still loading, or, below zoom 3, the region grid with nothing else to show;
 * - `failed`: the index or a required chunk failed, or the worker did: "Some data could not be loaded", with Retry;
 * - `empty`: every required chunk loaded in full and nothing matches, neither a marker nor a list row: the empty-data text;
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
  /** What the reply shows: its markers plus its "here" and "meanwhile" rows (#154). */
  readonly shows: number;
  /** The engine worker failed: nothing will answer, and Retry cannot restart it. */
  readonly workerFailed: boolean;
}

export const NO_LOAD: StickyLoad = { failed: new Set(), index: 'loading', ready: false, partial: false, shows: 0, workerFailed: false };

/**
 * The sticky state after a reply: failures of required chunks add, loads of any chunk remove. A reply
 * posted before the worker handled Retry number `retries` (`load.retries` below it) adds no failure.
 */
export function nextLoad(prev: StickyLoad, load: LoadOut, shows: number, retries = 0): StickyLoad {
  const stale = (load.retries ?? 0) < retries;
  const failed = new Set(prev.failed);
  for (const c of load.chunks) {
    if (c.state === 'loaded') failed.delete(c.key);
    else if (c.state === 'failed' && c.role !== 'neighbour' && !stale) failed.add(c.key);
  }
  const index = stale && load.index === 'failed' ? 'loading' : load.index;
  return { failed, index, ready: load.ready && !stale, partial: load.partial, shows, workerFailed: prev.workerFailed };
}

/**
 * What the panel says for a sticky state. A failure always wins over the empty text, and so does a region
 * grid still loading: with nothing to show, the lists below zoom 3 were not computed yet (INV-3).
 */
export function statusOf(s: StickyLoad, regionGap: RegionGap = 'none'): Exclude<LoadStatus, 'none'> {
  if (s.workerFailed || s.index === 'failed' || s.failed.size > 0 || regionGap === 'failed') return 'failed';
  if (s.index !== 'loaded' || !s.ready) return 'loading';
  if (s.partial) return 'partial';
  if (s.shows > 0) return 'shown';
  return regionGap === 'loading' ? 'loading' : 'empty';
}

/** The engine client that reports here: what Retry calls. `retry` returns false when nothing will answer. */
export interface LoadSource {
  retry(): boolean;
}

let source: LoadSource | null = null;
let sticky: StickyLoad = NO_LOAD;
/** Retries sent to the current source. */
let retries = 0;
let status: LoadStatus = 'none';
/** False while the reader has turned events off (#62): the panel says nothing about them. */
let shown = true;
/** Below zoom 3, whether the lists lack a region and why (#154). */
let regionGap: RegionGap = 'none';
/** What Retry calls to load the region grid again; the map provides it. */
let regionRetry: (() => void) | null = null;
const listeners = new Set<() => void>();

function set(next: StickyLoad, nextSource: LoadSource | null): void {
  if (nextSource !== source) retries = 0;
  sticky = next;
  source = nextSource;
  const now = nextSource && shown ? statusOf(next, regionGap) : 'none';
  if (now === status) return;
  status = now;
  for (const l of [...listeners]) l();
}

/** The client applied `reply`. A reply from another client than the current one starts afresh. */
export function reportReply(from: LoadSource, reply: Reply): void {
  // Events off: a reply still on its way, or a test query, says nothing about markers the map does not draw.
  if (!shown) return;
  const mine = from === source;
  const shows = reply.markers.length + reply.here.length + reply.meanwhile.length;
  set(nextLoad(mine ? sticky : NO_LOAD, reply.load, shows, mine ? retries : 0), from);
}

/** The client's worker failed: the panel says "could not be loaded" until the map starts a new one. */
export function reportWorkerFailed(from: LoadSource): void {
  set({ ...(from === source ? sticky : NO_LOAD), workerFailed: true }, from);
}

/** The client stopped: the panel says nothing about events it no longer has. */
export function withdrawLoad(from: LoadSource): void {
  if (from === source) set(NO_LOAD, null);
}

/** Retry: forgets every failure and asks the client to reload what failed. A failed worker stays failed. */
export function retryEvents(): void {
  if (!shown) return; // events off: nothing to retry, and no query goes out (#62)
  if (regionGap === 'failed') regionRetry?.();
  const s = source;
  if (!s || !s.retry()) return;
  retries += 1;
  set({ ...sticky, failed: new Set(), index: sticky.index === 'failed' ? 'loading' : sticky.index, ready: false }, s);
}

/**
 * The reader turned events off or on (#62). Off, the status is `none`: no failure notice, no handle mark, no
 * empty or partial text, and Retry does nothing. Every chunk failure is forgotten both ways, so turning
 * events on never shows a stale one: the status is `loading` until the next reply. A failed worker stays
 * failed, since nothing will answer.
 */
export function setEventsShown(on: boolean): void {
  if (on === shown) return;
  shown = on;
  set({ ...NO_LOAD, workerFailed: sticky.workerFailed }, source);
}

/**
 * `lists.ts` reports whether the lists lack a region (#154): below zoom 3, after a reply with no area.
 * While the grid loads, a view with nothing else to show is `loading`, not `empty`; once it failed, the
 * status is `failed` until the gap closes.
 */
export function reportRegionGap(gap: RegionGap): void {
  if (gap === regionGap) return;
  regionGap = gap;
  set(sticky, source);
}

/** The map provides how Retry loads the region grid again, and withdraws it (null) when it stops. */
export function provideRegionRetry(retry: (() => void) | null): void {
  regionRetry = retry;
}

export function loadStatus(): LoadStatus {
  return status;
}

/** For `useSyncExternalStore`: `listener` runs whenever the status changes. */
export function subscribeLoad(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
