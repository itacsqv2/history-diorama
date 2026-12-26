/**
 * The page side of the engine worker (#56, design 3.7 "Latest reply only"). It numbers each query and
 * applies a reply only when its `seq` is at least the last one applied. Replies from one worker arrive
 * in order, so an equal `seq` (a load settled and the worker answered the same query again) always
 * carries newer data.
 *
 * Lookups (#57) are numbered apart from queries and never move that gate: each reply settles the promise
 * of its own `seq`. The event panel drops the answer of a lookup a newer selection overtook.
 *
 * Compare mode (#158) has two panes, `a` and `b`, on one worker. Each pane numbers its own queries and
 * has its own gate, so a reply for one pane never moves or blocks the other. Pane `a`'s replies reach `onReply`;
 * pane `b`'s reach the callback of `openRight`. The panel's load state is pane `a`'s alone: both maps share the
 * window and its chunks, and a right map that lags the date would report it partial. The lists follow the map the
 * reader last used (`showLists`). `release` closes a pane: the worker forgets its query, and replies already on their way are dropped.
 * A reply naming no valid pane is dropped.
 */
import { cacheLimitBytes } from '@diorama/engine';
import type { Lang } from '@diorama/time';
import { reportReply, reportWorkerFailed, withdrawLoad } from './eventLoad';
import { nameListsPane, reportLists, withdrawLists } from './lists';
import { LOOKUP_TIMEOUT_MS, LookupTimeoutError, abortError, type LookupOptions } from './lookup';
import { paneOf, type EventQuery, type FromWorker, type LookupAnswer, type LookupItem, type Pane, type Reply, type ToWorker } from './protocol';

/** The part of `Worker` the client uses, so tests can pass a fake. */
export interface WorkerLike {
  postMessage(message: ToWorker): void;
  onmessage: ((e: MessageEvent<FromWorker>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  terminate(): void;
}

export interface ClientOptions {
  worker: WorkerLike;
  /** Where `events/index.json` sits, such as `/data/`. */
  dataRoot: string;
  /** The chunk cache limit, from `cacheLimitBytes` on the page. */
  limitBytes: number;
  /** Hold the neighbour chunks back until `releaseNeighbours` (#240). */
  holdNeighbours?: boolean;
  /** Pane `a`'s applied replies only (#158); pane `b` has its own callback (`openRight`). */
  onReply(reply: Reply): void;
}

export class EngineClient {
  private readonly options: ClientOptions;
  /**
   * Per pane: the `seq` of the newest query sent and of the last reply applied, and `released`, the newest
   * `seq` sent before the pane was released: replies up to it are dropped.
   */
  private readonly gates: Record<Pane, { seq: number; applied: number; released: number }> = {
    a: { seq: 0, applied: 0, released: 0 },
    b: { seq: 0, applied: 0, released: 0 },
  };
  /** Pane `b`'s applied replies go here while its map is open (#158). */
  private onRight: ((reply: Reply) => void) | null = null;
  /** The last reply applied of each pane, so the lists can change map without a new query. */
  private readonly last: Record<Pane, Reply | null> = { a: null, b: null };
  /** The map the lists follow, and whether they name it: only while two maps are open. */
  private lists: { pane: Pane; named: boolean } = { pane: 'a', named: false };
  private failed = false;
  private lookupSeq = 0;
  private readonly lookups = new Map<number, { resolve(answer: LookupAnswer): void; reject(error: Error): void }>();

  constructor(options: ClientOptions) {
    this.options = options;
    const { worker, dataRoot, limitBytes } = options;
    worker.onmessage = (e) => this.receive(e.data);
    worker.onerror = (e) => {
      // The worker could not start or threw: the map keeps working without events.
      this.failed = true;
      console.error('DIORAMA: the event engine worker failed; no events are shown.', e);
      this.rejectLookups('the event engine worker failed');
      reportWorkerFailed(this); // the panel says "could not be loaded", never "loading" for ever (#59)
    };
    worker.postMessage(options.holdNeighbours ? { type: 'init', dataRoot, limitBytes, holdNeighbours: true } : { type: 'init', dataRoot, limitBytes });
  }

  /** The `seq` of pane `a`'s newest query sent; 0 before the first. */
  get sent(): number {
    return this.gates.a.seq;
  }

  /** The `seq` of pane `a`'s last reply applied; 0 before the first. */
  get lastApplied(): number {
    return this.gates.a.applied;
  }

  /** The `seq` of `pane`'s newest query sent; 0 before the first. */
  sentFor(pane: Pane): number {
    return this.gates[pane].seq;
  }

  /** The `seq` of `pane`'s last reply applied; 0 before the first. */
  appliedFor(pane: Pane): number {
    return this.gates[pane].applied;
  }

  /** True after the worker reported an error of its own. */
  get workerFailed(): boolean {
    return this.failed;
  }

  /**
   * `pane`'s map has closed (#158): the worker forgets its query, and replies to queries sent before now
   * are dropped. A later query opens the pane again.
   */
  release(pane: Pane): void {
    if (pane !== 'a' && pane !== 'b') throw new RangeError(`not a pane: ${String(pane)}`);
    const gate = this.gates[pane];
    gate.released = gate.seq;
    this.last[pane] = null;
    if (pane === 'b') this.onRight = null;
    this.options.worker.postMessage({ type: 'release', pane });
  }

  /** The right map of compare mode (#158) is open: its applied replies go to `onReply` until `release('b')`. */
  openRight(onReply: (reply: Reply) => void): void {
    this.onRight = onReply;
  }

  /**
   * The lists follow `pane` from now on (#158), starting with its last reply; a map that has none yet leaves them
   * loading, never showing the other map's rows. `named` says two maps are open, so the area line names the map.
   */
  showLists(pane: Pane, named: boolean): void {
    const before = this.lists;
    if (before.pane === pane && before.named === named) return;
    this.lists = { pane, named };
    nameListsPane(named ? pane : null);
    if (before.pane === pane) return;
    const reply = this.last[pane];
    if (reply) reportLists(this, reply);
    else withdrawLists(this);
  }

  /** Sends `query` for `pane` and returns its `seq`, numbered within that pane. */
  query(query: EventQuery, pane: Pane = 'a'): number {
    if (pane !== 'a' && pane !== 'b') throw new RangeError(`not a pane: ${String(pane)}`);
    const gate = this.gates[pane];
    gate.seq += 1;
    this.options.worker.postMessage(pane === 'a' ? { type: 'query', seq: gate.seq, query } : { type: 'query', seq: gate.seq, query, pane });
    return gate.seq;
  }

  /**
   * The titles and dates of related events (#57), picked in `lang`, and with `options.window` one page of
   * a place's history and the count of later items (#58). Rejects when the worker failed, a
   * chunk did not load, or the worker has not answered within `LOOKUP_TIMEOUT_MS`; rejects with an
   * `AbortError` when `signal` aborts. A lookup that settles any of these ways is dropped, so a late
   * answer finds nothing to settle.
   */
  lookup(items: readonly LookupItem[], lang: Lang, options: LookupOptions = {}): Promise<LookupAnswer> {
    const { signal } = options;
    if (this.failed) return Promise.reject(new Error('the event engine worker failed'));
    if (signal?.aborted) return Promise.reject(abortError());
    this.lookupSeq += 1;
    const seq = this.lookupSeq;
    return new Promise((resolve, reject) => {
      const settle = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.lookups.delete(seq);
      };
      const timer = setTimeout(() => {
        settle();
        reject(new LookupTimeoutError(`event lookup ${seq}: no answer within ${LOOKUP_TIMEOUT_MS} ms`));
      }, LOOKUP_TIMEOUT_MS);
      const onAbort = () => {
        settle();
        reject(abortError());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.lookups.set(seq, {
        resolve: (answer) => {
          settle();
          resolve(answer);
        },
        reject: (error) => {
          settle();
          reject(error);
        },
      });
      const message: ToWorker = { type: 'lookup', seq, items, lang, reload: options.reload === true };
      if (options.window) message.window = options.window;
      if (options.within) message.within = options.within;
      this.options.worker.postMessage(message);
    });
  }

  /**
   * Retry on the panel's load notice (#59): the worker reloads only what failed and answers again.
   * Returns false when the worker failed, so nothing will answer.
   */
  retry(): boolean {
    if (this.failed) return false;
    this.options.worker.postMessage({ type: 'retry' });
    return true;
  }

  /** The first map is shown: the worker may load the neighbour chunks now (#240). */
  releaseNeighbours(): void {
    if (!this.failed) this.options.worker.postMessage({ type: 'neighbours' });
  }

  /** Lookups waiting for an answer. For tests. */
  get pendingLookups(): number {
    return this.lookups.size;
  }

  dispose(): void {
    withdrawLoad(this);
    withdrawLists(this);
    nameListsPane(null);
    this.rejectLookups('the event engine stopped');
    const { worker } = this.options;
    worker.onmessage = null;
    worker.onerror = null;
    worker.terminate();
  }

  private rejectLookups(why: string): void {
    for (const { reject } of [...this.lookups.values()]) reject(new Error(why));
  }

  private receive(message: FromWorker): void {
    if (message.type === 'lookup' || message.type === 'lookupError') {
      const waiting = this.lookups.get(message.seq);
      if (!waiting) return;
      this.lookups.delete(message.seq);
      if (message.type === 'lookup') {
        const { events, more, elsewhere } = message;
        waiting.resolve(elsewhere === undefined ? { events, more } : { events, more, elsewhere });
      }
      else waiting.reject(new Error(`event lookup ${message.seq} failed: ${message.message}`));
      return;
    }
    const pane = paneOf(message.pane);
    if (!pane) return; // not a pane: dropped
    const gate = this.gates[pane];
    if (message.seq < gate.applied || message.seq <= gate.released) return;
    if (message.type === 'error') {
      console.error(`DIORAMA: event query ${message.seq}${pane === 'a' ? '' : ` of pane ${pane}`} failed: ${message.message}`);
      return;
    }
    gate.applied = message.seq;
    this.last[pane] = message;
    if (pane === 'a') {
      this.options.onReply(message);
      reportReply(this, message); // the panel's load state (#59)
    } else this.onRight?.(message);
    if (pane === this.lists.pane) reportLists(this, message); // the "here" and "meanwhile" lists (#154)
  }
}

declare global {
  interface Window {
    /** Test only (#59, AC-28): the chunk cache limit in bytes. Read only when Playwright drives the page. */
    __dioramaCacheLimit?: number;
  }
}

/**
 * The cache limit a Playwright test forces (AC-28), or null. It counts only under browser automation
 * (`navigator.webdriver`), so a reader's page never reads it.
 */
export function testCacheLimit(nav: { webdriver?: boolean }, win: { __dioramaCacheLimit?: number }): number | null {
  const forced = win.__dioramaCacheLimit;
  return nav.webdriver === true && typeof forced === 'number' && Number.isFinite(forced) && forced > 0 ? forced : null;
}

/** The chunk cache limit for this device (design 3.7, "Cache"). `deviceMemory` is Chromium only. */
export function deviceCacheLimit(): number {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const forced = testCacheLimit(nav, window);
  if (forced !== null) return forced;
  return cacheLimitBytes({ deviceMemory: nav.deviceMemory, touch: nav.maxTouchPoints > 0 });
}

/** Starts the engine worker: the same-origin module Vite emits, so the CSP's `worker-src 'self'` is enough. */
export function startEngine(dataRoot: string, onReply: (reply: Reply) => void, holdNeighbours = false): EngineClient {
  const worker = new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module', name: 'engine' });
  return new EngineClient({ worker, dataRoot, limitBytes: deviceCacheLimit(), onReply, holdNeighbours });
}
