/**
 * The engine side of the worker (#56, design 3.7). `engine.worker.ts` only wires this class to the
 * worker's messages, so Vitest tests all of it without a Worker.
 *
 * It loads the chunk index, keeps a `ChunkLoader` on the focus window of the newest query, runs the
 * engine query and posts markers with their titles picked by `pickLabel`. It never posts a whole
 * `HistoricalEvent`.
 *
 * Latest reply only:
 * - one slot per pane (#158) holds that pane's newest query, and a burst of queries schedules one drain on
 *   a macrotask, so only the newest of each pane runs;
 * - when a load settles, each pane's newest query runs again and its reply keeps its `seq`. The page
 *   applies a reply whose `seq` is at least the last one it applied for that pane (`client.ts`).
 * - Only pane `a` moves the loader's focus window. Pane `b` is answered from the chunks loaded for it,
 *   so it never aborts or evicts pane `a`'s loads. Both panes share the date and window, so pane `b`
 *   normally asks for that same window; when it does not (a query sent between two date changes), its
 *   reply is marked `partial`, not failed, until pane `a` catches up. One worker and one chunk cache serve
 *   compare mode. A drain answers pane `a` first, then pane `b`.
 * - `release` forgets a pane's query, so a closed map is answered no more.
 *
 * Lookups (#57) answer the event panel's related events: the title, picked as a marker's is, and the
 * date of each. They have their own `seq`, so they never touch the query slot. The chunks they read sit
 * in a small cache of their own, at most `LOOKUP_CHUNKS`, least recently used first out: the
 * `ChunkLoader` cache keeps only its focus window, and may have trimmed a chunk's events.
 */
import {
  ChunkLoader,
  SpatiotemporalEngine,
  checkChunk,
  loadChunkIndex,
  type ChunkView,
  type FetchJson,
  type ListRow,
  type QueryResult,
} from '@diorama/engine';
import { pickLabel, type EventChunkIndex, type HistoricalEvent } from '@diorama/schema';
import type { Interval, Lang } from '@diorama/time';
import { PANES, paneOf, type EventQuery, type FromWorker, type LoadOut, type LookupItem, type LookupOut, type LookupWindow, type LookupWithin, type MarkerOut, type Pane, type Reply, type RowOut, type ToWorker } from './protocol';

/** The most chunks the lookup cache keeps (#57, Q5). */
export const LOOKUP_CHUNKS = 6;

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
  /** The newest query of each pane. It stays after its reply, so a settled load can answer it again. */
  private readonly latest = new Map<Pane, { seq: number; query: EventQuery }>();
  private focus: Interval | null = null;
  private drainScheduled = false;
  private fetchJson: FetchJson | null = null;
  private limitBytes = 0;
  /** The page asked to hold the neighbour chunks back (#240) and has not released them yet. */
  private holdNeighbours = false;
  /** How many `retry` messages arrived; every reply carries it (#59). */
  private retries = 0;
  /** The chunk index lookups read; rejects when it failed, until a lookup with `reload` fetches it again. */
  private chunkIndex: Promise<EventChunkIndex[]> | null = null;
  private chunkIndexFailed = false;
  /** The lookup cache: chunk key to its events, least recently used first. */
  private readonly lookupChunks = new Map<string, Promise<HistoricalEvent[]>>();

  constructor(options: HostOptions) {
    this.options = options;
    this.schedule = options.schedule ?? ((fn) => setTimeout(fn, 0));
  }

  handle(message: ToWorker): void {
    if (message.type === 'init') this.init(message.dataRoot, message.limitBytes, message.holdNeighbours === true);
    else if (message.type === 'neighbours') this.releaseNeighbours();
    else if (message.type === 'retry') this.retry();
    else if (message.type === 'lookup') void this.lookup(message.seq, message.items, message.lang, message.reload === true, message.window, message.within);
    else if (message.type === 'release') {
      const pane = paneOf(message.pane);
      if (pane) this.latest.delete(pane);
    } else {
      const pane = paneOf(message.pane);
      if (!pane) return; // not a pane: dropped
      this.latest.set(pane, { seq: message.seq, query: message.query });
      this.scheduleDrain();
    }
  }

  private init(dataRoot: string, limitBytes: number, holdNeighbours: boolean): void {
    this.holdNeighbours = holdNeighbours;
    this.fetchJson = this.options.fetchFor(dataRoot);
    this.limitBytes = limitBytes;
    this.loadIndex(false);
  }

  private releaseNeighbours(): void {
    this.holdNeighbours = false;
    this.loader?.releaseNeighbours();
  }

  /** Loads the chunk index for the map's loader; `reload` fetches it past the HTTP cache, as Retry does. */
  private loadIndex(reload: boolean): void {
    const fetchJson = this.fetchJson!;
    this.index = 'loading';
    // The page ends the worker with `terminate()`, which stops every load, so nothing here aborts the index.
    const chunkIndex = this.watchIndex(loadChunkIndex(fetchJson, new AbortController().signal, { reload }));
    this.chunkIndex = chunkIndex;
    chunkIndex.then(
      (index) => {
        this.loader = new ChunkLoader({ index, fetchJson, limitBytes: this.limitBytes, holdNeighbours: this.holdNeighbours, onChange: () => this.scheduleDrain() });
        this.index = 'loaded';
        this.scheduleDrain();
      },
      (error: unknown) => {
        console.warn('DIORAMA: the event chunk index could not load; no events are shown.', error);
        this.index = 'failed';
        this.scheduleDrain();
      },
    );
  }

  /**
   * Retry (#59, design 2 "Load failure"): a failed index is fetched again past the HTTP cache; otherwise
   * the loader reloads only its failed chunks. Either way the newest query is answered again.
   */
  private retry(): void {
    if (!this.fetchJson) return;
    this.retries += 1;
    if (this.index === 'failed') this.loadIndex(true);
    else if (this.loader) this.loader.retry();
    this.scheduleDrain();
  }

  /** Answers the lookup `seq`; any failed load fails the whole lookup, and Retry asks again. */
  private async lookup(seq: number, items: readonly LookupItem[], lang: Lang, reload: boolean, window?: LookupWindow, within?: LookupWithin): Promise<void> {
    try {
      const index = await this.lookupIndex(reload);
      const page = within ? withinPage(items, index, within) : window ? pageOf(items, index, window) : { items, more: 0 };
      const found: HistoricalEvent[] = [];
      for (const item of page.items) {
        const event = await this.findEvent(index, item, reload);
        if (event) found.push(event);
      }
      if (within && 'inPeriod' in page) {
        // A polity's row (#58 PR 3): `more` counts what lies in the row's years but is not listed.
        const spatial = new Set(page.items.flatMap((i) => (i.spatial ? [i.id] : [])));
        const kept = nearestInYears(found, within, spatial);
        const events = kept.events.map((e) => lookupOut(e, lang, spatial.has(e.id)));
        this.options.post({ type: 'lookup', seq, events, more: page.inPeriod + kept.inPeriod, elsewhere: page.elsewhere + kept.elsewhere });
      } else {
        this.options.post({ type: 'lookup', seq, events: found.map((e) => lookupOut(e, lang)), more: 'more' in page ? page.more : 0 });
      }
    } catch (error) {
      this.options.post({ type: 'lookupError', seq, message: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Remembers when `index` fails, so a lookup with `reload` (Retry) can fetch it again. */
  private watchIndex(index: Promise<EventChunkIndex[]>): Promise<EventChunkIndex[]> {
    this.chunkIndexFailed = false;
    index.catch(() => {
      if (this.chunkIndex === index) this.chunkIndexFailed = true;
    });
    return index;
  }

  /**
   * The index for a lookup. A failed index is final for the map's loader, but a lookup with `reload`
   * fetches it again past the HTTP cache, so Retry on the panel can recover.
   */
  private lookupIndex(reload: boolean): Promise<EventChunkIndex[]> {
    if (!this.chunkIndex || !this.fetchJson) return Promise.reject(new Error('lookup before init'));
    if (reload && this.chunkIndexFailed) {
      this.chunkIndex = this.watchIndex(loadChunkIndex(this.fetchJson, new AbortController().signal, { reload: true }));
    }
    return this.chunkIndex;
  }

  /** The event `item.id` from the first of its chunks that holds it, or null when none does. */
  private async findEvent(index: readonly EventChunkIndex[], item: LookupItem, reload: boolean): Promise<HistoricalEvent | null> {
    for (const key of item.chunks) {
      const entry = index.find((c) => c.key === key);
      if (!entry) continue; // a key the index does not list holds nothing this build can read
      const hit = (await this.lookupChunk(entry, reload)).find((e) => e.id === item.id);
      if (hit) return hit;
    }
    return null;
  }

  private lookupChunk(entry: EventChunkIndex, reload: boolean): Promise<HistoricalEvent[]> {
    const cache = this.lookupChunks;
    let loading = cache.get(entry.key);
    if (loading) {
      cache.delete(entry.key); // moved to the most recent end
    } else {
      const fetchJson = this.fetchJson!;
      loading = fetchJson(entry.path, new AbortController().signal, { reload }).then((doc) => checkChunk(doc, entry));
      const mine = loading;
      // A failed load leaves no entry, so Retry fetches it again.
      mine.catch(() => {
        if (cache.get(entry.key) === mine) cache.delete(entry.key);
      });
    }
    cache.set(entry.key, loading);
    while (cache.size > LOOKUP_CHUNKS) cache.delete(cache.keys().next().value!);
    return loading;
  }

  /** Keys of the lookup cache, least recently used first. For tests. */
  get lookupKeys(): string[] {
    return [...this.lookupChunks.keys()];
  }

  private scheduleDrain(): void {
    if (this.drainScheduled || this.latest.size === 0) return;
    this.drainScheduled = true;
    this.schedule(() => {
      this.drainScheduled = false;
      this.drain();
    });
  }

  private drain(): void {
    for (const pane of PANES) {
      const latest = this.latest.get(pane);
      if (!latest) continue;
      const { seq, query } = latest;
      const tag = pane === 'a' ? {} : { pane };
      try {
        this.options.post({ ...this.answer(seq, query, pane), ...tag });
      } catch (error) {
        // A query the engine rejects (a non-finite zoom, a bad bbox) is answered once; the next query works.
        // Only its own pane's slot is cleared: the other pane is still answered.
        this.latest.delete(pane);
        this.options.post({ type: 'error', seq, message: error instanceof Error ? error.message : String(error), ...tag });
      }
    }
  }

  private answer(seq: number, query: EventQuery, pane: Pane): Reply {
    const { t, span, bbox, zoom, cap, lang, region, verified } = query;
    const q = { t, span, bbox, zoom, cap: cap ?? undefined, region: region ?? null, verified: verified === true };
    // The engine's own checks reject a bad query before it can move the loader's focus window.
    const { focus, area } = NO_EVENTS.query(q);
    if (!this.loader) return { type: 'reply', seq, query, focus, markers: [], load: this.emptyLoad(), area, here: [], meanwhile: [] };
    const same = this.focus !== null && sameInterval(this.focus, focus);
    let view: ChunkView;
    if (pane === 'a') {
      // `setFocus` aborts the loads the new focus window no longer wants, so it runs only when the window moves.
      view = same ? this.loader.view() : this.loader.setFocus(t, span);
      this.focus = focus;
    } else {
      view = this.loader.view(); // pane `b` never moves the focus window (#158)
    }
    const result = view.engine.query(q);
    const load = loadOut(view, this.retries);
    // Pane `b` asking for another window than the loaded one gets what is loaded, marked partial.
    if (pane !== 'a' && !same) load.partial = true;
    return {
      type: 'reply',
      seq,
      query,
      focus,
      markers: markersOut(result, lang),
      load,
      area: result.area,
      here: result.here.map((r) => rowOut(r, lang)),
      meanwhile: result.meanwhile.map((r) => rowOut(r, lang)),
    };
  }

  private emptyLoad(): LoadOut {
    const failed = this.index === 'failed';
    return { index: this.index, ready: false, failed, partial: false, neighboursSkipped: false, chunks: [], retries: this.retries };
  }
}

/**
 * How far chunk `c` lies from the year `near`: -1 when its half-open interval holds it, so it comes before
 * a chunk that ends exactly at `near`, else the gap in years.
 */
export function chunkDistance(c: EventChunkIndex, near: number): number {
  if (near < c.interval.start) return c.interval.start - near;
  if (near >= c.interval.end) return near - c.interval.end;
  return -1;
}

/**
 * The page `window` of `items` (#58, Q2 of 12-10). The distinct chunks the items name, among those the
 * index lists, are ordered nearest `near` first (then by key, so the order is stable); the page holds the
 * `take` chunks from position `skip`. An item belongs to the page of its nearest chunk and keeps only the
 * chunks of that page, so the page reads at most `take` chunks. `more` counts the items of later pages.
 * An item with no chunk the index lists can never be found, so it is in no page and not counted.
 */
export function pageOf(items: readonly LookupItem[], index: readonly EventChunkIndex[], window: LookupWindow): { items: LookupItem[]; more: number } {
  const byKey = new Map(index.map((c) => [c.key, c]));
  const keys = [...new Set(items.flatMap((i) => i.chunks))].filter((k) => byKey.has(k));
  keys.sort((a, b) => chunkDistance(byKey.get(a)!, window.near) - chunkDistance(byKey.get(b)!, window.near) || (a < b ? -1 : a > b ? 1 : 0));
  const rank = new Map(keys.map((k, i) => [k, i]));
  const end = window.skip + window.take;
  const page: LookupItem[] = [];
  let more = 0;
  for (const item of items) {
    const ranks = item.chunks.flatMap((k) => (rank.has(k) ? [rank.get(k)!] : []));
    if (ranks.length === 0) continue;
    const best = Math.min(...ranks);
    if (best < window.skip) continue;
    if (best >= end) {
      more++;
      continue;
    }
    page.push({ id: item.id, chunks: item.chunks.filter((k) => rank.has(k) && rank.get(k)! >= window.skip && rank.get(k)! < end) });
  }
  return { items: page, more };
}

/** True when the half-open interval `[start, end)` overlaps the polity row's years `within`. */
const overlaps = (start: number, end: number, within: LookupWithin) => start < within.end && end > within.start;

/**
 * The chunks a polity's lookup reads (#58 PR 3, Q3 of 12-12). Of the distinct chunks the items name, those
 * the index lists and whose interval overlaps the row's years are ordered: first those a linked (not
 * `spatial`, #125) item names, so the cap never trades a linked item's chunk for a spatial one's; then
 * nearest `near`; then by key. The first `within.chunks` are read. An item joins the page with only its
 * chunks among those, and keeps its `spatial` mark.
 * An item with a listed chunk but none read is counted: in `inPeriod` when one of its chunks overlaps the
 * years (past the chunk cap: the chunk is not read, so the count follows the chunk, not the event), else in
 * `elsewhere`, other periods, but only a linked item: a spatial one belongs to the row's years by
 * definition. An item with no listed chunk can never be found, so it is not counted, as in `pageOf`.
 */
export function withinPage(items: readonly LookupItem[], index: readonly EventChunkIndex[], within: LookupWithin): { items: LookupItem[]; inPeriod: number; elsewhere: number } {
  const byKey = new Map(index.map((c) => [c.key, c]));
  const overlapping = (k: string) => {
    const c = byKey.get(k);
    return c !== undefined && overlaps(c.interval.start, c.interval.end, within);
  };
  const keys = [...new Set(items.flatMap((i) => i.chunks))].filter(overlapping);
  const linked = new Set(items.flatMap((i) => (i.spatial ? [] : i.chunks)));
  const spatialOnly = (k: string) => (linked.has(k) ? 0 : 1);
  keys.sort((a, b) =>
    spatialOnly(a) - spatialOnly(b) ||
    chunkDistance(byKey.get(a)!, within.near) - chunkDistance(byKey.get(b)!, within.near) ||
    (a < b ? -1 : a > b ? 1 : 0));
  const read = new Set(keys.slice(0, Math.max(0, within.chunks)));
  const page: LookupItem[] = [];
  let inPeriod = 0;
  let elsewhere = 0;
  for (const item of items) {
    if (!item.chunks.some((k) => byKey.has(k))) continue;
    const chunks = item.chunks.filter((k) => read.has(k));
    if (chunks.length > 0) page.push(item.spatial ? { id: item.id, chunks, spatial: true } : { id: item.id, chunks });
    else if (item.chunks.some(overlapping)) inPeriod++;
    else if (!item.spatial) elsewhere++;
  }
  return { items: page, inPeriod, elsewhere };
}

/**
 * How far an event's interval lies from the year `near`: -1 when its half-open interval holds it, so it
 * comes before one that ended exactly at `near`, else the gap in years.
 */
function eventDistance(e: HistoricalEvent, near: number): number {
  const end = e.interval.end ?? Infinity;
  if (near < e.interval.start) return e.interval.start - near;
  if (near >= end) return near - end;
  return -1;
}

/**
 * The events found for a polity's row (#58 PR 3): those whose interval overlaps the row's years, at most
 * `within.rows`. Linked events come first, then those whose IDs are in `spatial` (#125); within each,
 * nearest `near` first, then by start, then ID. `inPeriod` counts the events inside the years past the
 * cap; `elsewhere` the linked events outside the years.
 */
export function nearestInYears(found: readonly HistoricalEvent[], within: LookupWithin, spatial: ReadonlySet<string> = new Set()): { events: HistoricalEvent[]; inPeriod: number; elsewhere: number } {
  const inside = found.filter((e) => overlaps(e.interval.start, e.interval.end ?? Infinity, within));
  const kind = (e: HistoricalEvent) => (spatial.has(e.id) ? 1 : 0);
  inside.sort((a, b) =>
    kind(a) - kind(b) ||
    eventDistance(a, within.near) - eventDistance(b, within.near) ||
    a.interval.start - b.interval.start ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const events = inside.slice(0, Math.max(0, within.rows));
  const held = new Set(inside);
  const outside = found.filter((e) => !held.has(e) && !spatial.has(e.id)).length;
  return { events, inPeriod: inside.length - events.length, elsewhere: outside };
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
      placeId: m.event.placeId ?? null,
    };
  });
}

/** A list row as the panel shows it (#154): the picked title and the fields of its second line. */
function rowOut(row: ListRow, lang: string): RowOut {
  const { event } = row;
  const picked = pickLabel(event.title, lang);
  return {
    id: event.id,
    lon: row.lon,
    lat: row.lat,
    title: picked?.text ?? null,
    titleLang: picked?.lang ?? null,
    fallback: picked?.fallback ?? false,
    interval: event.interval.end === undefined ? { start: event.interval.start } : { start: event.interval.start, end: event.interval.end },
    precisionYears: event.precisionYears,
    region: event.region,
    domain: event.domain,
    verification: event.verification,
  };
}

function lookupOut(event: HistoricalEvent, lang: string, spatial = false): LookupOut {
  const picked = pickLabel(event.title, lang);
  return {
    ...(spatial ? { spatial: true as const } : {}),
    id: event.id,
    title: picked?.text ?? null,
    titleLang: picked?.lang ?? null,
    fallback: picked?.fallback ?? false,
    interval: event.interval.end === undefined ? { start: event.interval.start } : { start: event.interval.start, end: event.interval.end },
    precisionYears: event.precisionYears,
    personIds: [...event.personIds],
    placeId: event.placeId ?? null,
  };
}

function loadOut(view: ChunkView, retries: number): LoadOut {
  return {
    index: 'loaded',
    ready: view.ready,
    failed: view.failed,
    partial: view.partial,
    neighboursSkipped: view.neighboursSkipped,
    chunks: view.chunks,
    retries,
  };
}
