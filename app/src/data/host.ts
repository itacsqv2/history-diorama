/**
 * The engine side of the worker (#56, design 3.7). `engine.worker.ts` only wires this class to the
 * worker's messages, so Vitest tests all of it without a Worker.
 *
 * It loads the chunk index, keeps a `ChunkLoader` on the focus window of the newest query, runs the
 * engine query and posts markers with their titles picked by `pickLabel`. It never posts a whole
 * `HistoricalEvent`.
 *
 * Latest reply only:
 * - one slot holds the newest query, and a burst of queries schedules one drain on a macrotask, so only
 *   the newest of them runs;
 * - when a load settles, the newest query runs again and the reply keeps its `seq`. The page applies a
 *   reply whose `seq` is at least the last one it applied (`client.ts`).
 */
import {
  ChunkLoader,
  SpatiotemporalEngine,
  loadChunkIndex,
  type ChunkView,
  type FetchJson,
  type QueryResult,
} from '@diorama/engine';
import { pickLabel } from '@diorama/schema';
import type { Interval } from '@diorama/time';
import type { EventQuery, FromWorker, LoadOut, MarkerOut, ToWorker } from './protocol';

export interface HostOptions {
  /** The `fetchJson` for a data root (`fetchJsonFrom` in the worker; a fake in tests). */
  fetchFor(dataRoot: string): FetchJson;
  post(message: FromWorker): void;
  /** Runs `fn` on a later macrotask. Defaults to `setTimeout(fn, 0)`. */
  schedule?(fn: () => void): void;
}

type IndexState = LoadOut['index'];

export class EngineHost {
  private readonly options: HostOptions;
  private readonly schedule: (fn: () => void) => void;
  private index: IndexState = 'loading';
  private loader: ChunkLoader | null = null;
  private readonly indexController = new AbortController();
  /** The newest query. It stays after its reply, so a settled load can answer it again. */
  private latest: { seq: number; query: EventQuery } | null = null;
  private focus: Interval | null = null;
  private drainScheduled = false;
  private disposed = false;

  constructor(options: HostOptions) {
    this.options = options;
    this.schedule = options.schedule ?? ((fn) => setTimeout(fn, 0));
  }

  handle(message: ToWorker): void {
    if (this.disposed) return;
    if (message.type === 'init') this.init(message.dataRoot, message.limitBytes);
    else {
      this.latest = { seq: message.seq, query: message.query };
      this.scheduleDrain();
    }
  }

  /** Aborts every load. The host answers nothing afterwards. */
  dispose(): void {
    this.disposed = true;
    this.indexController.abort();
    this.loader?.abortAll();
  }

  private init(dataRoot: string, limitBytes: number): void {
    const fetchJson = this.options.fetchFor(dataRoot);
    loadChunkIndex(fetchJson, this.indexController.signal).then(
      (index) => {
        if (this.disposed) return;
        this.loader = new ChunkLoader({ index, fetchJson, limitBytes, onChange: () => this.scheduleDrain() });
        this.index = 'loaded';
        this.scheduleDrain();
      },
      (error: unknown) => {
        if (this.disposed) return;
        // Until #53 publishes `events/`, every build lands here: the map simply shows no events.
        console.warn('DIORAMA: the event chunk index could not load; no events are shown.', error);
        this.index = 'failed';
        this.scheduleDrain();
      },
    );
  }

  private scheduleDrain(): void {
    if (this.drainScheduled || this.latest === null) return;
    this.drainScheduled = true;
    this.schedule(() => {
      this.drainScheduled = false;
      if (!this.disposed) this.drain();
    });
  }

  private drain(): void {
    const latest = this.latest;
    if (!latest) return;
    const { seq, query } = latest;
    try {
      this.options.post(this.answer(seq, query));
    } catch (error) {
      // A query the engine rejects (a non-finite zoom, a bad bbox) is answered once; the next query works.
      this.latest = null;
      this.options.post({ type: 'error', seq, message: error instanceof Error ? error.message : String(error) });
    }
  }

  private answer(seq: number, query: EventQuery): FromWorker {
    const { t, span, bbox, zoom, cap, lang } = query;
    const q = { t, span, bbox, zoom, cap: cap ?? undefined };
    // The engine's own checks reject a bad query before it can move the loader's focus window.
    const { focus } = NO_EVENTS.query(q);
    if (!this.loader) return { type: 'reply', seq, query, focus, markers: [], load: this.emptyLoad() };
    // `setFocus` aborts the loads the new focus window no longer wants, so it runs only when the window moves.
    const view = this.focus && sameInterval(this.focus, focus) ? this.loader.view() : this.loader.setFocus(t, span);
    this.focus = focus;
    return { type: 'reply', seq, query, focus, markers: markersOut(view.engine.query(q), lang), load: loadOut(view) };
  }

  private emptyLoad(): LoadOut {
    const failed = this.index === 'failed';
    return { index: this.index, ready: false, failed, partial: false, neighboursSkipped: false, chunks: [] };
  }
}

/** An engine with no events: it checks a query and gives its focus window before any chunk is loaded. */
const NO_EVENTS = new SpatiotemporalEngine([]);

const sameInterval = (a: Interval, b: Interval) => a.start === b.start && a.end === b.end;

/** The markers as the page draws them: position, hidden count and the picked title. */
function markersOut(result: QueryResult, lang: string): MarkerOut[] {
  return result.markers.map((m) => {
    const picked = pickLabel(m.event.title, lang);
    return {
      id: m.event.id,
      lon: m.lon,
      lat: m.lat,
      hidden: m.hidden,
      title: picked?.text ?? null,
      titleLang: picked?.lang ?? null,
      fallback: picked?.fallback ?? false,
    };
  });
}

function loadOut(view: ChunkView): LoadOut {
  return {
    index: 'loaded',
    ready: view.ready,
    failed: view.failed,
    partial: view.partial,
    neighboursSkipped: view.neighboursSkipped,
    chunks: view.chunks,
  };
}
