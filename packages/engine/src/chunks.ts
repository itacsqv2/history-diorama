/**
 * Event chunk loading (design 3.7, "Event chunks" and "Cache"). The loader picks the chunks around the
 * needle from `events/index.json` (the #48 contract), loads them through an injected function, checks
 * them, keeps them in a bounded cache and feeds their events to a `SpatiotemporalEngine`.
 *
 * No DOM, no network code of its own and no JS Date (INV-2). The app passes a `fetchJson` that wraps
 * `fetch`; tests pass a fake.
 */
import {
  EventChunkIndexSchema,
  HistoricalEventSchema,
  ID_PATTERN,
  SCHEMA_VERSION,
  VERIFICATION,
  checkRecords,
  type EventChunkIndex,
  type HistoricalEvent,
} from '@diorama/schema';
import type { Interval, Year } from '@diorama/time';
import { ChunkCache, EVENT_BYTES, fitRequired, type LoadedChunk } from './cache';
import { SpatiotemporalEngine, focusWindow } from './engine';

/** Where the chunk index sits under the data root (design 3.5). */
export const CHUNK_INDEX_PATH = 'events/index.json';

/**
 * Loads one published JSON file. `path` is relative to the data root, as `events/index.json` lists it.
 * It resolves with the parsed JSON and rejects on any failure. It should stop when `signal` aborts.
 * With `reload`, it must bypass the HTTP cache (`fetch(url, { cache: 'reload' })`): the loader asks for
 * that when it reloads the index after a chunk that does not match it.
 */
export type FetchJson = (path: string, signal: AbortSignal, options?: { reload?: boolean }) => Promise<unknown>;

/** A published file that does not match its contract. */
export class ChunkFormatError extends Error {
  override readonly name = 'ChunkFormatError';
}

// ---------------------------------------------------------------------------------------------------
// Checks. The app cannot use ajv's runtime compile (`new Function`), which its CSP forbids (design 3.11).
// The index is checked here against the #48 limits. A chunk gets local presence, type and #48 range checks
// on the fields the engine reads, then the schema package's code checks (`checkRecords`): forbidden
// characters, interval order, coordinate range, non-finite numbers and duplicate IDs. The pipeline validates every field at build time.

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isFinite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const props = EventChunkIndexSchema.properties;
const KEY = new RegExp(props.key.pattern, 'u');
const PATH = new RegExp(props.path.pattern, 'u');
const isNumber = (v: unknown): v is number => typeof v === 'number';
const ID = new RegExp(ID_PATTERN, 'u');
const ev = HistoricalEventSchema.properties;
const PRECISION_ABOVE = ev.precisionYears.exclusiveMinimum;
const ZOOM = ev.minZoom;
const SCORE = ev.relevance.properties.score;

/** A bounded interval `{start, end}` with finite numbers and `start < end`. */
const isBounded = (v: unknown): v is { start: number; end: number } =>
  isObject(v) && isFinite(v.start) && isFinite(v.end) && v.start < v.end;

/** The records of an envelope of `kind`, or a `ChunkFormatError`. */
function envelopeRecords(doc: unknown, kind: string, what: string): unknown[] {
  if (!isObject(doc) || doc.schemaVersion !== SCHEMA_VERSION || doc.kind !== kind || !Array.isArray(doc.records)) {
    throw new ChunkFormatError(`${what} is not a schemaVersion ${SCHEMA_VERSION} ${kind} envelope`);
  }
  return doc.records;
}

/**
 * Checks `events/index.json` and returns its entries. Rejects a wrong envelope, an entry outside the
 * #48 schema limits, and two entries with one key or one path, which would make chunks indistinguishable.
 */
export function checkChunkIndex(doc: unknown): EventChunkIndex[] {
  const records = envelopeRecords(doc, 'EventChunkIndex', CHUNK_INDEX_PATH);
  const keys = new Set<string>();
  const paths = new Set<string>();
  records.forEach((r, i) => {
    const bad = (why: string) => new ChunkFormatError(`${CHUNK_INDEX_PATH} entry ${i}: ${why}`);
    if (!isObject(r)) throw bad('not an object');
    if (typeof r.key !== 'string' || !KEY.test(r.key)) throw bad('key is not a slug');
    if (typeof r.path !== 'string' || !PATH.test(r.path)) throw bad('path is not events/<slug>.json');
    if (!isBounded(r.interval)) throw bad('interval is not a bounded interval with start < end');
    if (!isBounded(r.era)) throw bad('era is not a bounded interval with start < end');
    if (typeof r.long !== 'boolean') throw bad('long is not a boolean');
    if (!Number.isInteger(r.count) || (r.count as number) < props.count.minimum || (r.count as number) > props.count.maximum) {
      throw bad(`count is not an integer from ${props.count.minimum} to ${props.count.maximum}`);
    }
    if (!Number.isInteger(r.gzBytes) || (r.gzBytes as number) < props.gzBytes.minimum || (r.gzBytes as number) > props.gzBytes.maximum) {
      throw bad(`gzBytes is not an integer from ${props.gzBytes.minimum} to ${props.gzBytes.maximum}`);
    }
    if (keys.has(r.key)) throw bad(`key ${r.key} repeats`);
    if (paths.has(r.path)) throw bad(`path ${r.path} repeats`);
    keys.add(r.key);
    paths.add(r.path);
  });
  return records as EventChunkIndex[];
}

/** Why a field the engine reads is missing, of the wrong type or outside its #48 range; or `null`. */
function eventProblem(r: unknown): string | null {
  if (!isObject(r)) return 'not an object';
  if (typeof r.id !== 'string' || !ID.test(r.id)) return 'id is not a record ID';
  const iv = r.interval;
  if (!isObject(iv) || !isNumber(iv.start)) return 'interval start is not a number';
  if (iv.end !== undefined && !isNumber(iv.end)) return 'interval end is not a number';
  if (!isNumber(r.precisionYears) || !(r.precisionYears > PRECISION_ABOVE)) return `precisionYears is not a number above ${PRECISION_ABOVE}`;
  if (!isNumber(r.minZoom) || !(r.minZoom >= ZOOM.minimum && r.minZoom <= ZOOM.maximum)) {
    return `minZoom is not a number from ${ZOOM.minimum} to ${ZOOM.maximum}`;
  }
  // The engine reads `verification` for "verified only" (#156).
  if (!(VERIFICATION as readonly unknown[]).includes(r.verification)) return `verification is not one of ${VERIFICATION.join(', ')}`;
  const score = isObject(r.relevance) ? r.relevance.score : undefined;
  if (!isNumber(score) || !(score >= SCORE.minimum && score <= SCORE.maximum)) {
    return `relevance score is not a number from ${SCORE.minimum} to ${SCORE.maximum}`;
  }
  const g = r.geometry;
  if (!isObject(g)) return 'geometry is missing';
  if (g.type === 'Area') return typeof g.ref === 'string' && ID.test(g.ref) ? null : 'area geometry ref is not a record ID';
  if (g.type !== 'Point' || !Array.isArray(g.coordinates) || g.coordinates.length !== 2 || !g.coordinates.every(isNumber)) {
    return 'geometry is not a point of two numbers or an area';
  }
  return null;
}

/**
 * Checks a loaded chunk against its index entry and returns its events. Rejects a wrong envelope, a
 * record count other than the entry's `count` (the cache plans with that count), an event without the
 * fields the engine reads, and any error the schema package's code checks report.
 */
export function checkChunk(doc: unknown, entry: EventChunkIndex): HistoricalEvent[] {
  const records = envelopeRecords(doc, 'HistoricalEvent', entry.path);
  if (records.length !== entry.count) {
    throw new ChunkFormatError(`${entry.path} holds ${records.length} events, the index says ${entry.count}`);
  }
  records.forEach((r, i) => {
    const problem = eventProblem(r);
    if (problem) throw new ChunkFormatError(`${entry.path} record ${i}: ${problem}`);
  });
  const [first] = checkRecords('HistoricalEvent', records);
  if (first) throw new ChunkFormatError(`${entry.path}${first.path}: ${first.kind}, ${first.message}`);
  return records as HistoricalEvent[];
}

/** Loads and checks the chunk index. */
export async function loadChunkIndex(fetchJson: FetchJson, signal: AbortSignal, options?: { reload?: boolean }): Promise<EventChunkIndex[]> {
  return checkChunkIndex(await fetchJson(CHUNK_INDEX_PATH, signal, options));
}

// ---------------------------------------------------------------------------------------------------
// Selection.

/** The chunks a focus window needs (design 3.7). */
export interface ChunkSelection {
  /** Regular chunks that overlap the focus window (half-open), in time order. */
  focus: EventChunkIndex[];
  /** The long-items chunks of every era the focus window touches. */
  long: EventChunkIndex[];
  /** The regular chunk just before and just after the focus chunks, when they exist. */
  neighbours: EventChunkIndex[];
}

const overlaps = (a: Interval, b: Interval) => a.start < b.end && b.start < a.end;
const sameEra = (a: Interval, b: Interval) => a.start === b.start && a.end === b.end;

/**
 * Picks the chunks for a focus window: the regular chunks overlapping it, one neighbour on each side,
 * and the long-items chunks of its eras. It never looks at the timeline window, so a 5,000-year window
 * loads only the chunks around the needle.
 *
 * Eras are the `era` intervals the index names. A focus window after the last era uses the last era,
 * because the pipeline files events after it there (design 3.5). When no regular chunk overlaps the
 * focus window, the neighbours are the nearest chunk on each side.
 */
export function selectChunks(index: readonly EventChunkIndex[], focus: Interval): ChunkSelection {
  const regular = index.filter((c) => !c.long).sort((a, b) => a.interval.start - b.interval.start || a.interval.end - b.interval.end);
  const hits: number[] = [];
  regular.forEach((c, i) => {
    if (overlaps(c.interval, focus)) hits.push(i);
  });
  let before: number;
  let after: number;
  if (hits.length > 0) {
    before = hits[0] - 1;
    after = hits[hits.length - 1] + 1;
  } else {
    after = regular.findIndex((c) => c.interval.start >= focus.end);
    if (after === -1) after = regular.length;
    before = after - 1;
  }
  const neighbours = [regular[before], regular[after]].filter((c): c is EventChunkIndex => c !== undefined);

  const eras: Interval[] = [];
  for (const c of index) if (!eras.some((e) => sameEra(e, c.era))) eras.push(c.era);
  let touched = eras.filter((e) => overlaps(e, focus));
  if (touched.length === 0 && eras.length > 0) {
    const last = eras.reduce((a, b) => (b.end > a.end ? b : a));
    if (focus.start >= last.end) touched = [last];
  }
  const long = index.filter((c) => c.long && touched.some((e) => sameEra(e, c.era)));

  return { focus: hits.map((i) => regular[i]), long, neighbours };
}

// ---------------------------------------------------------------------------------------------------
// Loader.

export type ChunkState = 'loading' | 'loaded' | 'failed';
/** Why a chunk is wanted: it overlaps the focus window, it is a long-items chunk of its era, or it is prefetched. */
export type ChunkRole = 'focus' | 'long' | 'neighbour';

export interface ChunkStatus {
  readonly key: string;
  readonly role: ChunkRole;
  readonly state: ChunkState;
  /** Why the load failed: the request, or a file that breaks its contract. */
  readonly reason?: 'fetch' | 'invalid';
  /** False when the cache limit made the loader drop some of the chunk's events. */
  readonly complete?: boolean;
}

/** What the loader has for the current focus window. */
export interface ChunkView {
  readonly focus: Interval;
  /** Every chunk the focus window wants, focus chunks first, then long-items chunks, then neighbours. */
  readonly chunks: readonly ChunkStatus[];
  /** True when a focus or long-items chunk failed. The app offers Retry (design 2, AC-24). */
  readonly failed: boolean;
  /**
   * True when every focus and long-items chunk is loaded. A focus window that needs no chunk, such as
   * one before the first chunk, is ready with an empty engine: that is the "no recorded events" state
   * (design 2), not a failure. So is the loader before the first `setFocus`.
   */
  readonly ready: boolean;
  /** True when the cache limit cannot hold the required set, so the engine sees fewer events (design 3.7, AC-28). */
  readonly partial: boolean;
  /** True when the required set and its neighbours do not fit, so neighbours are not prefetched. */
  readonly neighboursSkipped: boolean;
  /** The engine over the loaded focus and long-items chunks, deduplicated by ID. */
  readonly engine: SpatiotemporalEngine;
}

export interface ChunkLoaderOptions {
  /** The entries of `events/index.json`, already checked by `checkChunkIndex`. The loader may reload it. */
  index: readonly EventChunkIndex[];
  fetchJson: FetchJson;
  /** The decoded-size limit, usually `cacheLimitBytes(...)`. */
  limitBytes: number;
  /** Called after a load settles and the view may have changed. */
  onChange?: () => void;
  /**
   * Hold the neighbour chunks back until `releaseNeighbours`: only the focus and long-items chunks load. The page
   * releases them after the first map, so they never count as critical data (design 3.9, #240).
   */
  holdNeighbours?: boolean;
}

interface Load {
  readonly controller: AbortController;
  readonly done: Promise<void>;
}

interface Plan {
  readonly focus: Interval;
  /** No `setFocus` yet. */
  readonly empty: boolean;
  readonly roles: ReadonlyMap<string, ChunkRole>;
  /** Focus and long-items chunk keys. */
  readonly required: ReadonlySet<string>;
  /** The keys to hold: the required set, plus the neighbours unless they are skipped. */
  readonly want: ReadonlySet<string>;
  readonly neighboursSkipped: boolean;
  /** The required set alone is over the limit, so its focus chunks are trimmed. */
  readonly overLimit: boolean;
}

/**
 * Keeps the chunks around the needle loaded. Call `setFocus` whenever the needle or the window
 * changes, and `view` to read the result. Loads run in the background; `onChange` reports each one.
 *
 * - A chunk is fetched at most once while it is cached or loading.
 * - A load the focus window no longer wants is aborted.
 * - A failed chunk stays failed, and is not fetched again, until `retry`, which reloads only failed chunks.
 * - A chunk that breaks its contract may come from a newer build than the index (`/data/*.json` is
 *   cached for 300 s). Before marking it failed, the loader reloads the index once, bypassing the HTTP
 *   cache, and fetches the chunk again, also bypassing it, against the fresh entry.
 */
export class ChunkLoader {
  private index: readonly EventChunkIndex[];
  private byKey: ReadonlyMap<string, EventChunkIndex>;
  /** The index reload in progress, shared by every chunk that asks for one meanwhile. */
  private indexReload: Promise<void> | null = null;
  /** Aborts the index reload in progress; `abortAll` uses it. */
  private indexController: AbortController | null = null;
  /** How many times a reloaded index replaced the one before. */
  private indexGeneration = 0;
  private readonly cache: ChunkCache;
  private readonly loads = new Map<string, Load>();
  private readonly failures = new Map<string, 'fetch' | 'invalid'>();
  private plan: Plan;
  /** The engine and the cached entries it was built from, so `view` rebuilds it only when they change. */
  private built: { entries: readonly unknown[]; engine: SpatiotemporalEngine } | null = null;

  private readonly options: ChunkLoaderOptions;
  private holdNeighbours: boolean;

  constructor(options: ChunkLoaderOptions) {
    this.options = options;
    this.holdNeighbours = options.holdNeighbours === true;
    this.index = options.index;
    this.byKey = new Map(options.index.map((c) => [c.key, c]));
    this.cache = new ChunkCache(options.limitBytes);
    this.plan = this.makePlan({ start: 0, end: 0 }, true);
  }

  /** Decoded bytes the cache holds now. */
  get cachedBytes(): number {
    return this.cache.bytes;
  }

  /** Keys of the cached chunks, least recently used first. */
  get cachedKeys(): string[] {
    return this.cache.keys();
  }

  /** Points the loader at the focus window of needle `t` and timeline window `span`, and starts the loads it needs. */
  setFocus(t: Year, span: number): ChunkView {
    if (!Number.isFinite(t) || !Number.isFinite(span) || span <= 0) throw new RangeError(`Focus needs a finite needle and a positive window: ${t}, ${span}`);
    this.applyPlan(this.makePlan(focusWindow(t, span), false));
    return this.view();
  }

  /** Lets the neighbour chunks of the focus window load, once the page has shown its first map. */
  releaseNeighbours(): void {
    if (!this.holdNeighbours) return;
    this.holdNeighbours = false;
    this.applyPlan(this.makePlan(this.plan.focus, this.plan.empty));
  }

  /** Makes `plan` current: aborts loads it does not want, drops stale trimmed chunks, starts its loads. */
  private applyPlan(plan: Plan): void {
    const old = this.plan;
    this.plan = plan;
    for (const [key, load] of [...this.loads]) {
      if (this.plan.want.has(key)) continue;
      // Forget the load now, so a later focus window that wants the chunk again starts a new one.
      this.loads.delete(key);
      load.controller.abort();
    }
    for (const key of this.plan.want) this.cache.touch(key);
    // A chunk trimmed for another required set lost events by that set's needs, so it is loaded again:
    // in full when the set now fits, or trimmed again with its new peers.
    const requiredChanged = old.required.size !== plan.required.size || [...plan.required].some((k) => !old.required.has(k));
    if (requiredChanged || !plan.overLimit) {
      for (const key of this.cache.keys()) if (this.cache.get(key)?.complete === false) this.cache.delete(key);
    }
    this.startLoads();
  }

  /** Forgets every failure and reloads the failed chunks the focus window wants. Loaded chunks are not fetched again. */
  retry(): ChunkView {
    this.failures.clear();
    this.startLoads();
    return this.view();
  }

  /** Aborts every load. The loader stays usable. */
  abortAll(): void {
    this.indexController?.abort();
    const loads = [...this.loads.values()];
    this.loads.clear();
    for (const load of loads) load.controller.abort();
  }

  /** Resolves when no load is running. */
  async idle(): Promise<void> {
    while (this.loads.size > 0) await Promise.all([...this.loads.values()].map((l) => l.done));
  }

  view(): ChunkView {
    const { focus, roles, required, neighboursSkipped, overLimit } = this.plan;
    const chunks: ChunkStatus[] = [];
    for (const [key, role] of roles) {
      if (role === 'neighbour' && neighboursSkipped) continue;
      const entry = this.cache.get(key);
      const reason = this.failures.get(key);
      if (entry) chunks.push({ key, role, state: 'loaded', complete: entry.complete });
      else if (reason) chunks.push({ key, role, state: 'failed', reason });
      else chunks.push({ key, role, state: 'loading' });
    }
    const req = chunks.filter((c) => required.has(c.key));
    const entries = req.flatMap((c) => this.cache.get(c.key) ?? []);
    const same = this.built?.entries.length === entries.length && entries.every((e, i) => this.built?.entries[i] === e);
    if (!this.built || !same) this.built = { entries, engine: new SpatiotemporalEngine(entries.flatMap((e) => e.events)) };
    return {
      focus,
      chunks,
      failed: req.some((c) => c.state === 'failed'),
      ready: req.every((c) => c.state === 'loaded'),
      partial: overLimit || req.some((c) => c.complete === false),
      neighboursSkipped,
      engine: this.built.engine,
    };
  }

  private makePlan(focus: Interval, empty: boolean): Plan {
    const sel = empty ? { focus: [], long: [], neighbours: [] } : selectChunks(this.index, focus);
    const roles = new Map<string, ChunkRole>();
    for (const c of sel.focus) roles.set(c.key, 'focus');
    for (const c of sel.long) roles.set(c.key, 'long');
    for (const c of sel.neighbours) if (!roles.has(c.key)) roles.set(c.key, 'neighbour');
    const required = new Set([...sel.focus, ...sel.long].map((c) => c.key));
    const bytes = (keys: Iterable<string>) => [...keys].reduce((n, k) => n + (this.byKey.get(k)?.count ?? 0) * EVENT_BYTES, 0);
    const limit = this.cache.limitBytes;
    const all = new Set(roles.keys());
    // Design 3.7: neighbours only when they fit with the required set; trimming when the required set alone does not.
    const neighboursSkipped = bytes(all) > limit;
    return { focus, empty, roles, required, want: neighboursSkipped || this.holdNeighbours ? required : all, neighboursSkipped, overLimit: bytes(required) > limit };
  }

  private startLoads(): void {
    const { want, required } = this.plan;
    // Required chunks first, so they start before the prefetch.
    const order = [...want].sort((a, b) => Number(required.has(b)) - Number(required.has(a)));
    for (const key of order) {
      if (this.cache.get(key) || this.loads.has(key) || this.failures.has(key)) continue;
      const entry = this.byKey.get(key);
      if (entry) this.load(entry);
    }
  }

  private load(entry: EventChunkIndex): void {
    const controller = new AbortController();
    const { signal } = controller;
    const generation = this.indexGeneration;
    const fail = (err: unknown) => {
      if (!signal.aborted) this.failures.set(entry.key, err instanceof ChunkFormatError ? 'invalid' : 'fetch');
    };
    const settle = async () => {
      let doc: unknown;
      try {
        doc = await this.options.fetchJson(entry.path, signal);
      } catch (err) {
        return fail(err);
      }
      if (signal.aborted) return;
      try {
        return this.store(entry.key, checkChunk(doc, entry));
      } catch (err) {
        if (!(err instanceof ChunkFormatError)) return fail(err);
      }
      // The chunk breaks its contract: the index may be older than the chunk, or the other way round.
      // If the index was already reloaded since this load started, only the chunk is fetched again.
      if (generation === this.indexGeneration) await this.reloadIndex(entry.key);
      const fresh = this.byKey.get(entry.key);
      if (signal.aborted || !fresh) return;
      try {
        const again = await this.options.fetchJson(fresh.path, signal, { reload: true });
        if (signal.aborted) return;
        this.store(entry.key, checkChunk(again, fresh));
      } catch (err) {
        fail(err);
      }
    };
    const done = settle().finally(() => {
      if (this.loads.get(entry.key) === load) this.loads.delete(entry.key);
      if (!signal.aborted) this.options.onChange?.();
    });
    const load: Load = { controller, done };
    this.loads.set(entry.key, load);
  }

  /**
   * Reloads the index, bypassing the HTTP cache, once for every caller that asks while it runs. A new
   * index replaces the old: cached chunks and failures whose entry changed are dropped, loads of changed
   * chunks other than `caller` are aborted, and the current focus window is planned again. A reload that
   * fails, or that `abortAll` aborts, keeps the old index and starts nothing.
   */
  private reloadIndex(caller: string): Promise<void> {
    this.indexReload ??= (async () => {
      const controller = new AbortController();
      this.indexController = controller;
      let next: EventChunkIndex[];
      try {
        next = await loadChunkIndex(this.options.fetchJson, controller.signal, { reload: true });
      } catch {
        return;
      }
      if (controller.signal.aborted) return;
      this.indexGeneration++;
      const old = this.byKey;
      this.index = next;
      this.byKey = new Map(next.map((c) => [c.key, c]));
      const changed = (key: string) => {
        const a = old.get(key);
        const b = this.byKey.get(key);
        return !a || !b || JSON.stringify(a) !== JSON.stringify(b);
      };
      for (const key of this.cache.keys()) if (changed(key)) this.cache.delete(key);
      for (const key of [...this.failures.keys()]) if (changed(key)) this.failures.delete(key);
      for (const [key, load] of [...this.loads]) {
        if (key === caller || !changed(key)) continue;
        this.loads.delete(key);
        load.controller.abort();
      }
      const { focus, empty } = this.plan;
      this.applyPlan(this.makePlan(focus, empty));
    })().finally(() => {
      this.indexReload = null;
      this.indexController = null;
    });
    return this.indexReload;
  }

  private store(key: string, events: HistoricalEvent[]): void {
    const { want, required, roles, overLimit } = this.plan;
    if (!want.has(key)) return;
    if (!overLimit) {
      this.cache.makeRoom(events.length * EVENT_BYTES, want);
      this.cache.set({ key, events, complete: true });
      return;
    }
    // Over the limit: hold only the required set, trimmed to fit (design 3.7, step 3).
    this.cache.makeRoom(Infinity, required);
    const loaded = (role: ChunkRole): LoadedChunk[] =>
      [...required].filter((k) => roles.get(k) === role).flatMap((k) => {
        if (k === key) return [{ key, events }];
        const e = this.cache.get(k);
        return e ? [{ key: k, events: e.events }] : [];
      });
    const fit = fitRequired(loaded('focus'), loaded('long'), this.cache.limitBytes);
    for (const [k, kept] of fit.kept) {
      const before = k === key ? events.length : (this.cache.get(k)?.events.length ?? 0);
      const complete = (k === key || this.cache.get(k)?.complete !== false) && kept.length === before;
      this.cache.set({ key: k, events: kept, complete });
    }
  }
}
