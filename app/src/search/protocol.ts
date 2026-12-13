import type { SearchResult } from './match';

/** The messages between the page and the search worker (#155). */

/**
 * The page fetched `search/<bucket>.json`: its bytes, transferred. `load` numbers the load; `keep` is the
 * current query's bucket, which the cache must not evict to make room.
 */
export type ToSearchWorker =
  | { type: 'load'; load: number; bucket: string; buffer: ArrayBuffer; keep: string | null }
  | { type: 'query'; seq: number; bucket: string; tokens: readonly string[]; lang: string };

export type FromSearchWorker =
  /** The bucket is checked, folded and cached. `ms`: the time to parse and fold it; `cachedBytes`: the cache's raw bytes after. */
  | { type: 'loaded'; load: number; bucket: string; ms: number; cachedBytes: number }
  /** The bytes are not a `SearchEntry` envelope the search can read: a failed load. */
  | { type: 'invalid'; load: number; bucket: string }
  | { type: 'results'; seq: number; results: SearchResult[]; total: number }
  /** The bucket is not cached (evicted, or never loaded): the page loads it again. */
  | { type: 'missing'; seq: number; bucket: string };

/** The most results a query returns; the popup says how many matched in all. */
export const SEARCH_LIMIT = 20;
