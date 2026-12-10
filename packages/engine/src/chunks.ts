/**
 * Event chunk loading (design 3.7, "Event chunks" and "Cache"). The loader picks the chunks around the
 * needle from `events/index.json` (the #48 contract), loads them through an injected function, checks
 * them, keeps them in a bounded cache and feeds their events to a `SpatiotemporalEngine`.
 *
 * No DOM, no network code of its own and no JS Date (INV-2). The app passes a `fetchChunk` that wraps
 * `fetch`; tests pass a fake.
 */
import {
  EventChunkIndexSchema,
  HistoricalEventSchema,
  ID_PATTERN,
  SCHEMA_VERSION,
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
 */
export type FetchJson = (path: string, signal: AbortSignal) => Promise<unknown>;

/** A published file that does not match its contract. */
export class ChunkFormatError extends Error {
  override readonly name = 'ChunkFormatError';
}

// ---------------------------------------------------------------------------------------------------
// Checks. The app cannot run the ajv validator (its CSP forbids `new Function`, design 3.11), so these
// check the envelope and every field the loader and the engine read, with the limits of the #48 schemas.
// The pipeline validates every field at build time.

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isFinite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const props = EventChunkIndexSchema.properties;
const KEY = new RegExp(props.key.pattern, 'u');
const PATH = new RegExp(props.path.pattern, 'u');
const ID = new RegExp(ID_PATTERN, 'u');
const MAX_ZOOM = HistoricalEventSchema.properties.minZoom.maximum;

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

/** The reason an event record cannot be used, or `null`. */
function eventProblem(r: unknown): string | null {
  if (!isObject(r)) return 'not an object';
  if (typeof r.id !== 'string' || !ID.test(r.id)) return 'id is not a record ID';
  const iv = r.interval;
  if (!isObject(iv) || !isFinite(iv.start)) return 'interval start is not a finite number';
  if (iv.end !== undefined && !(isFinite(iv.end) && iv.start < iv.end)) return 'interval end is not a finite number after start';
  if (!isFinite(r.precisionYears) || r.precisionYears <= 0) return 'precisionYears is not a positive number';
  if (!isFinite(r.minZoom) || r.minZoom < 0 || r.minZoom > MAX_ZOOM) return `minZoom is not a number from 0 to ${MAX_ZOOM}`;
  if (!isObject(r.relevance) || !isFinite(r.relevance.score) || r.relevance.score < 0 || r.relevance.score > 1) {
    return 'relevance score is not a number from 0 to 1';
  }
  const g = r.geometry;
  if (!isObject(g)) return 'geometry is missing';
  if (g.type === 'Area') return typeof g.ref === 'string' && ID.test(g.ref) ? null : 'area geometry has no record ID';
  if (g.type !== 'Point' || !Array.isArray(g.coordinates) || g.coordinates.length !== 2) return 'geometry is not a point or an area';
  const [lon, lat] = g.coordinates as unknown[];
  if (!isFinite(lon) || !isFinite(lat) || lon < -180 || lon > 180 || lat < -90 || lat > 90) return 'point is outside ±180, ±90';
  return null;
}

/**
 * Checks a loaded chunk against its index entry and returns its events. Rejects a wrong envelope, a
 * record count other than the entry's `count` (the cache plans with that count), and any event the
 * engine could not use.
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
  return records as HistoricalEvent[];
}

/** Loads and checks the chunk index. */
export async function loadChunkIndex(fetchJson: FetchJson, signal: AbortSignal): Promise<EventChunkIndex[]> {
  return checkChunkIndex(await fetchJson(CHUNK_INDEX_PATH, signal));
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
  /** True when every focus and long-items chunk is loaded. */
  readonly ready: boolean;
  /** True when the cache limit cannot hold the required set, so the engine sees fewer events (design 3.7, AC-28). */
  readonly partial: boolean;
  /** True when the required set and its neighbours do not fit, so neighbours are not prefetched. */
  readonly neighboursSkipped: boolean;
  /** The engine over the loaded focus and long-items chunks, deduplicated by ID. */
  readonly engine: SpatiotemporalEngine;
}

export interface ChunkLoaderOptions {
  /** The entries of `events/index.json`, already checked by `checkChunkIndex`. */
  index: readonly EventChunkIndex[];
  fetchJson: FetchJson;
  /** The decoded-size limit, usually `cacheLimitBytes(...)`. */
  limitBytes: number;
  /** Called after a load settles and the view may have changed. */
  onChange?: () => void;
}

interface Load {
  readonly controller: AbortController;
  readonly done: Promise<void>;
}

interface Plan {
  readonly focus: Interval;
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
 */
export class ChunkLoader {
  private readonly byKey: ReadonlyMap<string, EventChunkIndex>;
  private readonly cache: ChunkCache;
  private readonly loads = new Map<string, Load>();
  private readonly failures = new Map<string, 'fetch' | 'invalid'>();
  private plan: Plan;
  /** The engine and the cached entries it was built from, so `view` rebuilds it only when they change. */
  private built: { entries: readonly unknown[]; engine: SpatiotemporalEngine } | null = null;

  private readonly options: ChunkLoaderOptions;

  constructor(options: ChunkLoaderOptions) {
    this.options = options;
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
    const focus = focusWindow(t, span);
    this.plan = this.makePlan(focus, false);

    for (const [key, load] of [...this.loads]) {
      if (this.plan.want.has(key)) continue;
      // Forget the load now, so a later focus window that wants the chunk again starts a new one.
      this.loads.delete(key);
      load.controller.abort();
    }
    for (const key of this.plan.want) this.cache.touch(key);
    // A chunk trimmed under an earlier plan is complete again when its set now fits.
    if (!this.plan.overLimit) for (const key of this.plan.want) if (this.cache.get(key)?.complete === false) this.cache.delete(key);
    this.startLoads();
    return this.view();
  }

  /** Forgets every failure and reloads the failed chunks the focus window wants. Loaded chunks are not fetched again. */
  retry(): ChunkView {
    this.failures.clear();
    this.startLoads();
    return this.view();
  }

  /** Aborts every load. The loader stays usable. */
  abortAll(): void {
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
    const sel = empty ? { focus: [], long: [], neighbours: [] } : selectChunks(this.options.index, focus);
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
    return { focus, roles, required, want: neighboursSkipped ? required : all, neighboursSkipped, overLimit: bytes(required) > limit };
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
    const settle = async () => {
      let events: HistoricalEvent[];
      try {
        const doc = await this.options.fetchJson(entry.path, controller.signal);
        if (controller.signal.aborted) return;
        events = checkChunk(doc, entry);
      } catch (err) {
        if (controller.signal.aborted) return;
        this.failures.set(entry.key, err instanceof ChunkFormatError ? 'invalid' : 'fetch');
        return;
      }
      this.store(entry.key, events);
    };
    const done = settle().finally(() => {
      if (this.loads.get(entry.key) === load) this.loads.delete(entry.key);
      if (!controller.signal.aborted) this.options.onChange?.();
    });
    const load: Load = { controller, done };
    this.loads.set(entry.key, load);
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
