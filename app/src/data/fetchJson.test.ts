import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchJsonFrom } from './fetchJson';

/** Stubs `fetch` with one response and records its calls. */
function stubFetch(body: string, status = 200) {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(body, { status }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchJsonFrom (#55, #56: the app side of the chunk loader)', () => {
  it('turns reload: true into cache: reload, so a stale index is fetched afresh (design 3.7)', async () => {
    const fetch = stubFetch('{"a":1}');
    const signal = new AbortController().signal;
    await expect(fetchJsonFrom('/data/')('events/index.json', signal, { reload: true })).resolves.toEqual({ a: 1 });
    expect(fetch).toHaveBeenCalledWith('/data/events/index.json', { signal, cache: 'reload' });
  });

  it('uses the default cache otherwise, and passes the signal through', async () => {
    const fetch = stubFetch('[]');
    const signal = new AbortController().signal;
    await fetchJsonFrom('/data/')('events/1500-1550.json', signal);
    await fetchJsonFrom('/data/')('events/1500-1550.json', signal, {});
    expect(fetch.mock.calls).toEqual([
      ['/data/events/1500-1550.json', { signal, cache: 'default' }],
      ['/data/events/1500-1550.json', { signal, cache: 'default' }],
    ]);
  });

  it('rejects a status that is not ok', async () => {
    stubFetch('not found', 404);
    await expect(fetchJsonFrom('/data/')('events/index.json', new AbortController().signal)).rejects.toThrow('HTTP 404');
  });

  it('rejects a body that is not JSON', async () => {
    stubFetch('<html>');
    await expect(fetchJsonFrom('/data/')('events/index.json', new AbortController().signal)).rejects.toThrow();
  });
});
