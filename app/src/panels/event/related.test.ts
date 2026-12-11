import { describe, expect, it } from 'vitest';
import { lookupOptions, uniqueRelated } from './related';

/** #57 PR 2: the pure parts of the related-event block. The IDs are the real Battle of Marignano's. */

describe('related events', () => {
  it('reads the HTTP cache on the first attempt and reloads on every Retry', () => {
    const signal = new AbortController().signal;
    expect(lookupOptions(0, signal)).toEqual({ reload: false, signal });
    expect(lookupOptions(1)).toEqual({ reload: true, signal: undefined });
    expect(lookupOptions(2).reload).toBe(true);
  });

  it('keeps each related event once, in order, so no button or React key repeats', () => {
    const cambrai = { id: 'wd:Q636365', chunks: ['1500-1590'] };
    const italianWars = { id: 'wd:Q273348', chunks: ['1450-1500'] };
    expect(uniqueRelated([cambrai, italianWars, { ...cambrai, chunks: ['other'] }])).toEqual([cambrai, italianWars]);
    expect(uniqueRelated([])).toEqual([]);
  });
});
