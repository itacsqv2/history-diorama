import { describe, expect, it } from 'vitest';
import type { FetchJson } from '@diorama/engine';
import { resolveId } from '@diorama/schema';
import { checkRedirects, createRedirectLoader, RedirectFormatError } from './redirects';

/** #69, design 3.3, 3.8, AC-21: the redirect map loader. The pairs are the fixture build's two. */

const PAIRS = [
  { from: 'wd:Q19701754', to: 'wd:Q12560' },
  { from: 'wd:Q25487388', to: 'wd:Q273348' },
];
const envelope = (records: unknown) => ({ schemaVersion: 1, kind: 'Redirect', records });

function fake(answers: (() => unknown)[]) {
  const calls: string[] = [];
  const fetchJson: FetchJson = async (path) => {
    calls.push(path);
    const answer = answers.shift();
    if (!answer) throw new Error(`${path}: no answer left`);
    return answer();
  };
  return { fetchJson, calls };
}

describe('checkRedirects', () => {
  it('reads a Redirect envelope into a map from merged ID to target', () => {
    const map = checkRedirects(envelope(PAIRS));
    expect(map).toEqual({ 'wd:Q19701754': 'wd:Q12560', 'wd:Q25487388': 'wd:Q273348' });
    expect(resolveId('wd:Q19701754', map)).toBe('wd:Q12560');
    expect(checkRedirects(envelope([]))).toEqual({});
  });

  it('fails on anything but a version 1 Redirect envelope', () => {
    for (const doc of [null, [], 'x', { ...envelope(PAIRS), kind: 'DetailShard' }, { ...envelope(PAIRS), schemaVersion: 2 }, envelope({}), { kind: 'Redirect', schemaVersion: 1 }]) {
      expect(() => checkRedirects(doc)).toThrow(RedirectFormatError);
    }
  });

  it('fails on one bad record: a missing field, a non-string, or an ID that is not a record ID', () => {
    const bad = [{ from: 'wd:Q1' }, { from: 'wd:Q1', to: 2 }, { from: 'Q1', to: 'wd:Q2' }, { from: 'wd:Q1', to: 'wd:Q0' }, { from: '__proto__', to: 'wd:Q2' }, null, 'wd:Q1'];
    for (const record of bad) {
      expect(() => checkRedirects(envelope([...PAIRS, record]))).toThrow(/record 2/);
    }
  });
});

describe('the redirect loader', () => {
  it('fetches redirects.json once and keeps the map', async () => {
    const { fetchJson, calls } = fake([() => envelope(PAIRS)]);
    const load = createRedirectLoader(fetchJson);
    const first = load();
    expect(load()).toBe(first);
    await expect(first).resolves.toEqual({ 'wd:Q19701754': 'wd:Q12560', 'wd:Q25487388': 'wd:Q273348' });
    await load();
    expect(calls).toEqual(['redirects.json']);
  });

  it('does not keep a failed load or a bad envelope, so the next call (a Retry) fetches again', async () => {
    const { fetchJson, calls } = fake([
      () => {
        throw new Error('redirects.json: HTTP 500');
      },
      () => envelope([{ from: 'wd:Q1' }]),
      () => envelope(PAIRS),
    ]);
    const load = createRedirectLoader(fetchJson);
    await expect(load()).rejects.toThrow('HTTP 500');
    await expect(load()).rejects.toThrow(RedirectFormatError);
    await expect(load()).resolves.toMatchObject({ 'wd:Q25487388': 'wd:Q273348' });
    await load();
    expect(calls).toEqual(['redirects.json', 'redirects.json', 'redirects.json']);
  });
});
