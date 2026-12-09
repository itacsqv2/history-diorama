import { afterEach, describe, expect, it, vi } from 'vitest';
import sample from './fixtures/polities.changes.json' with { type: 'json' };
import { CHANGES_URL, changesInWindow, loadChangeYears, parseChangeYears } from './changes';

/** A fetch stub that answers every request with `body` and `status`. */
function answer(body: string, status = 200): typeof fetch {
  return vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch;
}

afterEach(() => vi.restoreAllMocks());

describe('changes.json shape (design 3.5)', () => {
  it('accepts the real fixture: an ascending array of integer years', () => {
    const years = parseChangeYears(sample);
    expect(years).toEqual(sample);
    expect(years).toHaveLength(71);
    expect(years?.[0]).toBe(1305);
    expect(years?.at(-1)).toBe(1700);
  });

  it('rejects anything else', () => {
    expect(parseChangeYears({ years: [1500] })).toBeNull();
    expect(parseChangeYears([1500, '1502'])).toBeNull();
    expect(parseChangeYears([1500.5])).toBeNull();
    expect(parseChangeYears([1502, 1500])).toBeNull();
    expect(parseChangeYears([1500, 1500])).toBeNull();
    expect(parseChangeYears([1500, null])).toBeNull();
    expect(parseChangeYears(null)).toBeNull();
    expect(parseChangeYears([])).toEqual([]);
  });
});

describe('loading changes.json', () => {
  it('reads the documented URL', async () => {
    const fetchFn = answer(JSON.stringify(sample));
    expect(await loadChangeYears(undefined, fetchFn)).toEqual(sample);
    expect(fetchFn).toHaveBeenCalledWith(CHANGES_URL);
  });

  it('gives no years, never an error, when the file is missing, broken or the wrong shape', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failing = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    await expect(loadChangeYears(CHANGES_URL, failing)).resolves.toEqual([]);
    await expect(loadChangeYears(CHANGES_URL, answer('not found', 404))).resolves.toEqual([]);
    // A static host's fallback page instead of JSON.
    await expect(loadChangeYears(CHANGES_URL, answer('<!doctype html><html></html>'))).resolves.toEqual([]);
    await expect(loadChangeYears(CHANGES_URL, answer('{"years":[1500]}'))).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledTimes(4);
  });
});

describe('ticks in the window', () => {
  it('returns the real change years inside [start, end], ends included', () => {
    expect(changesInWindow(sample, 1450, 1500)).toEqual([1450, 1453, 1459, 1463, 1468, 1475, 1482, 1487, 1492, 1497]);
    expect(changesInWindow(sample, 1495, 1505)).toEqual([1497, 1502]);
    expect(changesInWindow(sample, 1200, 1300)).toEqual([]);
    expect(changesInWindow(sample, -1e10, 1e4)).toEqual(sample);
    expect(changesInWindow([], 1400, 1600)).toEqual([]);
  });
});
