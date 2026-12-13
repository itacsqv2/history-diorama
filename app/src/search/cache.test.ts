import { describe, expect, it } from 'vitest';
import { ByteLru, SEARCH_CACHE_MAX_BYTES } from './cache';

describe('the search bucket cache (#155, D6)', () => {
  it('is bounded by 2,000,000 raw bytes (lead\'s ruling)', () => {
    expect(SEARCH_CACHE_MAX_BYTES).toBe(2_000_000);
  });

  it('holds the current bucket even when it alone is over the bound', () => {
    const lru = new ByteLru<string>(SEARCH_CACHE_MAX_BYTES);
    lru.set('a', 'A', 1_200_000, null);
    lru.set('c', 'C', 2_500_000, 'c');
    expect(lru.keys()).toEqual(['c']);
    expect(lru.bytes()).toBe(2_500_000);
  });

  it('evicts the least recent buckets while over the bound', () => {
    const lru = new ByteLru<string>(100);
    lru.set('a', 'A', 40, null);
    lru.set('b', 'B', 40, null);
    expect(lru.get('a')).toBe('A'); // a is now the most recent
    lru.set('c', 'C', 40, null);
    expect(lru.keys()).toEqual(['a', 'c']);
    expect(lru.bytes()).toBe(80);
  });

  it('never evicts the current query\'s bucket or the one just added', () => {
    const lru = new ByteLru<string>(100);
    lru.set('cur', 'X', 60, null);
    lru.set('big', 'Y', 90, 'cur');
    expect(lru.keys()).toEqual(['cur', 'big']);
    expect(lru.bytes()).toBe(150);
    lru.set('next', 'Z', 10, 'big');
    expect(lru.keys()).toEqual(['big', 'next']);
  });

  it('replacing a bucket counts its bytes once', () => {
    const lru = new ByteLru<string>(100);
    lru.set('a', 'A', 40, null);
    lru.set('a', 'A2', 50, null);
    expect(lru.bytes()).toBe(50);
    expect(lru.get('a')).toBe('A2');
    expect(lru.get('missing')).toBeUndefined();
  });
});
