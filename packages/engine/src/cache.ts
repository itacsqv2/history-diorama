/**
 * The event chunk cache (design 3.7, "Cache"): a least-recently-used cache with a fixed decoded-size
 * limit, and the rule that trims the required set when even that does not fit.
 */
import { RELEVANCE_BAND_LIMITS, type HistoricalEvent } from '@diorama/schema';
import { byRank } from './engine';

/** Decoded size of one event, as the design estimates it. */
export const EVENT_BYTES = 2 * 1024;

const MB = 1024 * 1024;
/** Cache limit on desktop. */
export const DESKTOP_CACHE_BYTES = 48 * MB;
/** Cache limit on devices with 4 GB of memory or less, or of unknown memory with a touch screen. */
export const SMALL_CACHE_BYTES = 16 * MB;

export interface DeviceHints {
  /** `navigator.deviceMemory` in GB. `undefined` when the browser does not report it. */
  deviceMemory?: number;
  /** Whether the device has a touch screen, for example `navigator.maxTouchPoints > 0`. */
  touch: boolean;
}

/** The cache limit in bytes for a device (design 3.7). A value that is not a positive number counts as unknown. */
export function cacheLimitBytes({ deviceMemory, touch }: DeviceHints): number {
  const known = typeof deviceMemory === 'number' && Number.isFinite(deviceMemory) && deviceMemory > 0;
  if (known) return deviceMemory <= 4 ? SMALL_CACHE_BYTES : DESKTOP_CACHE_BYTES;
  return touch ? SMALL_CACHE_BYTES : DESKTOP_CACHE_BYTES;
}

/** The relevance band of a score: 0 below 0.33, 1 below 0.66, 2 from 0.66, as the density histogram counts them. */
export function relevanceBand(score: number): 0 | 1 | 2 {
  const [low, mid] = RELEVANCE_BAND_LIMITS;
  return score < low ? 0 : score < mid ? 1 : 2;
}

/** One cached chunk: its decoded events, which `fitRequired` may have trimmed. */
export interface CacheEntry {
  readonly key: string;
  readonly events: readonly HistoricalEvent[];
  /** False when the cache limit made the loader drop some of the chunk's events. */
  readonly complete: boolean;
}

export const entryBytes = (e: { events: readonly unknown[] }): number => e.events.length * EVENT_BYTES;

/**
 * Decoded chunks in least-recently-used order. The cache never evicts on its own: the loader decides
 * which keys must stay, and `makeRoom` evicts the least recently used of the others.
 */
export class ChunkCache {
  /** Map order is use order: the first entry is the least recently used. */
  private readonly entries = new Map<string, CacheEntry>();
  private used = 0;
  readonly limitBytes: number;

  constructor(limitBytes: number) {
    if (!(limitBytes >= 0) || !Number.isFinite(limitBytes)) throw new RangeError(`Cache limit must be a finite number of bytes: ${limitBytes}`);
    this.limitBytes = limitBytes;
  }

  /** Decoded bytes held now. */
  get bytes(): number {
    return this.used;
  }

  /** Keys from least to most recently used. */
  keys(): string[] {
    return [...this.entries.keys()];
  }

  get(key: string): CacheEntry | undefined {
    return this.entries.get(key);
  }

  /** Marks a chunk as just used. */
  touch(key: string): void {
    const e = this.entries.get(key);
    if (!e) return;
    this.entries.delete(key);
    this.entries.set(key, e);
  }

  /** Stores or replaces a chunk as the most recently used. The caller makes room first. */
  set(entry: CacheEntry): void {
    this.delete(entry.key);
    this.entries.set(entry.key, entry);
    this.used += entryBytes(entry);
  }

  delete(key: string): boolean {
    const e = this.entries.get(key);
    if (!e) return false;
    this.entries.delete(key);
    this.used -= entryBytes(e);
    return true;
  }

  /**
   * Evicts least recently used chunks outside `keep` until `incoming` more bytes fit under the limit
   * (design 3.7, step 1). Returns the evicted keys. Chunks in `keep` are never evicted, so the result
   * may still not fit; the loader plans for that before it loads.
   */
  makeRoom(incoming: number, keep: ReadonlySet<string>): string[] {
    const evicted: string[] = [];
    for (const key of [...this.entries.keys()]) {
      if (this.used + incoming <= this.limitBytes) break;
      if (keep.has(key)) continue;
      this.delete(key);
      evicted.push(key);
    }
    return evicted;
  }
}

/** A loaded chunk of the required set. */
export interface LoadedChunk {
  readonly key: string;
  readonly events: readonly HistoricalEvent[];
}

export interface Fit {
  /** The events each chunk keeps, by key. */
  kept: Map<string, readonly HistoricalEvent[]>;
  /** How many relevance bands, from the lowest, the focus chunks lost entirely: 0 when nothing was dropped. */
  droppedBands: number;
  /** True when even after dropping bands the loader kept only the best-ranked events that fit. */
  truncated: boolean;
}

/**
 * Trims the required set to the cache limit (design 3.7, step 3). The focus chunks lose their lowest
 * relevance band, then the next, until the set fits. If the highest band alone still does not fit,
 * the focus chunks keep their best-ranked events that fit, and if the long-items chunks alone do not
 * fit, they keep their best-ranked events that fit and the focus chunks keep none. The result never
 * holds more than `limitBytes` of events.
 */
export function fitRequired(focus: readonly LoadedChunk[], long: readonly LoadedChunk[], limitBytes: number): Fit {
  const budget = Math.floor(limitBytes / EVENT_BYTES);
  const longCount = long.reduce((n, c) => n + c.events.length, 0);
  const kept = new Map<string, readonly HistoricalEvent[]>();

  for (let band = 0; band <= 2; band++) {
    const atOrAbove = focus.map((c) => (band === 0 ? c.events : c.events.filter((e) => relevanceBand(e.relevance.score) >= band)));
    const count = atOrAbove.reduce((n, es) => n + es.length, 0);
    if (longCount + count <= budget) {
      focus.forEach((c, i) => kept.set(c.key, atOrAbove[i]));
      for (const c of long) kept.set(c.key, c.events);
      return { kept, droppedBands: band, truncated: false };
    }
  }

  if (longCount <= budget) {
    const top = focus.map((c) => ({ key: c.key, events: c.events.filter((e) => relevanceBand(e.relevance.score) === 2) }));
    for (const [key, events] of best(top, budget - longCount)) kept.set(key, events);
    for (const c of long) kept.set(c.key, c.events);
  } else {
    for (const c of focus) kept.set(c.key, []);
    for (const [key, events] of best(long, budget)) kept.set(key, events);
  }
  return { kept, droppedBands: 2, truncated: true };
}

/** The `n` best-ranked events across chunks, each returned under its own chunk, in the chunk's own order. */
function best(chunks: readonly LoadedChunk[], n: number): Map<string, HistoricalEvent[]> {
  const all = chunks.flatMap((c) => c.events.map((event) => ({ key: c.key, event })));
  const chosen = new Set([...all].sort((a, b) => byRank(a.event, b.event)).slice(0, Math.max(0, n)));
  const out = new Map<string, HistoricalEvent[]>(chunks.map((c) => [c.key, []]));
  for (const x of all) if (chosen.has(x)) out.get(x.key)?.push(x.event);
  return out;
}
