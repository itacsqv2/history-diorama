/**
 * The search worker's bucket cache (#155, D6): least recently used first, bounded by the raw bytes of the
 * bucket files it holds. Adding a bucket evicts the least recent ones while the total is over the bound,
 * but never the bucket named `keep` (the current query's), so the reader's own results stay.
 */

/**
 * The cache bound: the raw bytes of the buckets held (lead's ruling, design 3.9). A folded bucket takes
 * about 7 times its raw size in the worker's heap, so 2 MB raw is about 14 MB. The current query's bucket
 * is never evicted, so one bucket larger than the bound (`c` is 1.14 MB raw on `data-2026-12-11`, well
 * inside) would still be held, over the bound.
 */
export const SEARCH_CACHE_MAX_BYTES = 2_000_000;

export class ByteLru<V> {
  private readonly entries = new Map<string, { value: V; bytes: number }>();
  private total = 0;
  private readonly maxBytes: number;

  constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
  }

  /** The value of `key`, now the most recent; undefined when it is not held. */
  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  /** Holds `value` under `key` as the most recent, then evicts the least recent while over the bound, never `keep` or `key`. */
  set(key: string, value: V, bytes: number, keep: string | null): void {
    const old = this.entries.get(key);
    if (old) {
      this.total -= old.bytes;
      this.entries.delete(key);
    }
    this.entries.set(key, { value, bytes });
    this.total += bytes;
    for (const [k, entry] of this.entries) {
      if (this.total <= this.maxBytes) break;
      if (k === key || k === keep) continue;
      this.entries.delete(k);
      this.total -= entry.bytes;
    }
  }

  /** The raw bytes held. */
  bytes(): number {
    return this.total;
  }

  /** The keys held, least recent first. */
  keys(): string[] {
    return [...this.entries.keys()];
  }
}
