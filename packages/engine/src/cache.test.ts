import { describe, expect, it } from 'vitest';
import type { HistoricalEvent } from '@diorama/schema';
import {
  ChunkCache, DESKTOP_CACHE_BYTES, EVENT_BYTES, SMALL_CACHE_BYTES, cacheLimitBytes, fitRequired, relevanceBand, type CacheEntry,
} from './cache';
import { point } from './fixtures';

const MILAN = { lon: 9.19, lat: 45.46 };
const ev = (id: string, score: number) => point({ id, ...MILAN, start: 1500, score });
const entry = (key: string, n: number): CacheEntry => ({
  key,
  events: Array.from({ length: n }, (_, i) => ev(`${key}-${i}`, 0.5)),
  complete: true,
});
const ids = (es: readonly HistoricalEvent[] | undefined) => (es ?? []).map((e) => e.id);

describe('cache limit (design 3.7)', () => {
  it('is 48 MB on desktop and 16 MB with 4 GB of memory or less', () => {
    expect(DESKTOP_CACHE_BYTES).toBe(48 * 1024 * 1024);
    expect(SMALL_CACHE_BYTES).toBe(16 * 1024 * 1024);
    expect(cacheLimitBytes({ deviceMemory: 8, touch: false })).toBe(DESKTOP_CACHE_BYTES);
    expect(cacheLimitBytes({ deviceMemory: 8, touch: true })).toBe(DESKTOP_CACHE_BYTES);
    expect(cacheLimitBytes({ deviceMemory: 4, touch: false })).toBe(SMALL_CACHE_BYTES);
    expect(cacheLimitBytes({ deviceMemory: 0.5, touch: false })).toBe(SMALL_CACHE_BYTES);
  });

  it('is 16 MB when memory is unknown on a touch device, 48 MB without touch', () => {
    expect(cacheLimitBytes({ touch: true })).toBe(SMALL_CACHE_BYTES);
    expect(cacheLimitBytes({ deviceMemory: Number.NaN, touch: true })).toBe(SMALL_CACHE_BYTES);
    expect(cacheLimitBytes({ touch: false })).toBe(DESKTOP_CACHE_BYTES);
  });

  it('counts 2 KB per decoded event', () => {
    expect(EVENT_BYTES).toBe(2048);
    const cache = new ChunkCache(DESKTOP_CACHE_BYTES);
    cache.set(entry('a', 3));
    expect(cache.bytes).toBe(3 * 2048);
  });

  it('rejects a limit that is not a finite number of bytes', () => {
    expect(() => new ChunkCache(Number.NaN)).toThrow(RangeError);
    expect(() => new ChunkCache(-1)).toThrow(RangeError);
  });
});

describe('relevance bands', () => {
  it('match the density histogram: below 0.33, below 0.66, from 0.66', () => {
    expect([0, 0.329, 0.33, 0.659, 0.66, 1].map(relevanceBand)).toEqual([0, 0, 1, 1, 2, 2]);
  });
});

describe('LRU eviction (design 3.7, step 1)', () => {
  it('evicts the least recently used chunk outside the kept set, and only as much as needed', () => {
    const cache = new ChunkCache(4 * EVENT_BYTES);
    cache.set(entry('a', 1));
    cache.set(entry('b', 1));
    cache.set(entry('c', 1));
    cache.set(entry('d', 1));
    cache.touch('a');
    expect(cache.keys()).toEqual(['b', 'c', 'd', 'a']);
    expect(cache.makeRoom(2 * EVENT_BYTES, new Set(['b']))).toEqual(['c', 'd']);
    expect(cache.keys()).toEqual(['b', 'a']);
    expect(cache.bytes).toBe(2 * EVENT_BYTES);
  });

  it('never evicts a kept chunk, even when the incoming chunk then does not fit', () => {
    const cache = new ChunkCache(2 * EVENT_BYTES);
    cache.set(entry('a', 2));
    expect(cache.makeRoom(EVENT_BYTES, new Set(['a']))).toEqual([]);
    expect(cache.keys()).toEqual(['a']);
  });

  it('replacing a chunk updates its size', () => {
    const cache = new ChunkCache(10 * EVENT_BYTES);
    cache.set(entry('a', 5));
    cache.set(entry('a', 2));
    expect(cache.bytes).toBe(2 * EVENT_BYTES);
    expect(cache.delete('a')).toBe(true);
    expect(cache.bytes).toBe(0);
  });
});

describe('trimming the required set (design 3.7, step 3; AC-28)', () => {
  const focus = [
    { key: 'f1', events: [ev('f1-low', 0.1), ev('f1-mid', 0.5), ev('f1-high', 0.9)] },
    { key: 'f2', events: [ev('f2-low', 0.2), ev('f2-mid', 0.4), ev('f2-high', 0.7)] },
  ];
  const long = [{ key: 'long', events: [ev('long-low', 0.1)] }];

  it('keeps everything when the set fits', () => {
    const fit = fitRequired(focus, long, 7 * EVENT_BYTES);
    expect(fit).toMatchObject({ droppedBands: 0, truncated: false });
    expect(ids(fit.kept.get('f1'))).toHaveLength(3);
  });

  it('drops the lowest band from the focus chunks first, never from the long-items chunks', () => {
    const fit = fitRequired(focus, long, 5 * EVENT_BYTES);
    expect(fit).toMatchObject({ droppedBands: 1, truncated: false });
    expect(ids(fit.kept.get('f1'))).toEqual(['test:f1-mid', 'test:f1-high']);
    expect(ids(fit.kept.get('f2'))).toEqual(['test:f2-mid', 'test:f2-high']);
    expect(ids(fit.kept.get('long'))).toEqual(['test:long-low']);
  });

  it('then drops the middle band', () => {
    const fit = fitRequired(focus, long, 3 * EVENT_BYTES);
    expect(fit).toMatchObject({ droppedBands: 2, truncated: false });
    expect([...ids(fit.kept.get('f1')), ...ids(fit.kept.get('f2'))]).toEqual(['test:f1-high', 'test:f2-high']);
  });

  it('keeps the best-ranked top-band events when the top band alone does not fit', () => {
    const fit = fitRequired(focus, long, 2 * EVENT_BYTES);
    expect(fit).toMatchObject({ droppedBands: 2, truncated: true });
    expect(ids(fit.kept.get('f1'))).toEqual(['test:f1-high']);
    expect(ids(fit.kept.get('f2'))).toEqual([]);
  });

  it('keeps the best-ranked long items and no focus events when the long-items chunks alone do not fit', () => {
    const longs = [{ key: 'long', events: [ev('l1', 0.2), ev('l2', 0.8), ev('l3', 0.5)] }];
    const fit = fitRequired(focus, longs, 2 * EVENT_BYTES);
    expect(ids(fit.kept.get('long'))).toEqual(['test:l2', 'test:l3']);
    expect(ids(fit.kept.get('f1'))).toEqual([]);
  });

  it('never keeps more than the limit, down to a limit below one event', () => {
    for (const events of [0, 1, 2, 3, 5, 7]) {
      const fit = fitRequired(focus, long, events * EVENT_BYTES + 100);
      const kept = [...fit.kept.values()].reduce((n, es) => n + es.length, 0);
      expect(kept).toBeLessThanOrEqual(events);
    }
  });
});
