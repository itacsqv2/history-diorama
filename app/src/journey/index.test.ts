import { describe, expect, it } from 'vitest';
import { fetchJourneyIndex, parseJourneyIndex } from './index';

const row = (extra: Record<string, unknown> = {}) => ({ id: 'a-path', title: { en: 'A path', it: 'Un percorso' }, steps: 9, firstYear: 1494, lastYear: 1521, ...extra });
const doc = (journeys: unknown[] = [row()], extra: Record<string, unknown> = {}) => ({ schemaVersion: 1, kind: 'JourneyIndex', journeys, ...extra });

describe('the journey index guard (#271)', () => {
  it('reads an index, empty or not', () => {
    expect(parseJourneyIndex(doc())).toEqual([row()]);
    expect(parseJourneyIndex(doc([]))).toEqual([]);
  });

  it.each([
    ['not an object', null],
    ['another kind', doc([row()], { kind: 'Journey' })],
    ['another version', doc([row()], { schemaVersion: 2 })],
    ['journeys that are not a list', doc([row()], { journeys: {} })],
    ['51 rows', doc(Array.from({ length: 51 }, () => row()))],
    ['a row with an id that is not a slug', doc([row({ id: 'A Path' })])],
    ['a row with no Italian title', doc([row({ title: { en: 'x' } })])],
    ['zero steps', doc([row({ steps: 0 })])],
    ['13 steps', doc([row({ steps: 13 })])],
    ['steps that are not whole', doc([row({ steps: 2.5 })])],
    ['a year that is not a number', doc([row({ firstYear: '1494' })])],
    ['one good row and one bad', doc([row(), row({ id: '' })])],
  ])('returns null for %s', (_name, raw) => {
    expect(parseJourneyIndex(raw)).toBeNull();
  });

  it('reads the file, and throws for a missing or wrong one so the list can offer Retry', async () => {
    const reply = (body: unknown, ok = true): typeof fetch => (async () => ({ ok, status: ok ? 200 : 404, json: async () => body })) as unknown as typeof fetch;
    const signal = new AbortController().signal;
    expect(await fetchJourneyIndex(signal, false, reply(doc()))).toEqual([row()]);
    await expect(fetchJourneyIndex(signal, false, reply({}, false))).rejects.toThrow();
    await expect(fetchJourneyIndex(signal, false, reply({ nope: 1 }))).rejects.toThrow();
  });
});
