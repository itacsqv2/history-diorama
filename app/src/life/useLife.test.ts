import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const GOOD = { schemaVersion: 1, kind: 'FirstAppearances', appearances: [], extinctions: [] };
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('the shared life store', () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks for the file once however many readers start it, and tells every subscriber', async () => {
    const fetchFn = vi.fn(async (url: string) => ({ ok: true, status: 200, json: async () => (String(url).includes('geologic') ? { intervals: [] } : GOOD) }));
    vi.stubGlobal('fetch', fetchFn);
    const { retryLife, lifeStore } = await import('./useLife');
    const seen = vi.fn();
    lifeStore.subscribe(seen);
    retryLife();
    retryLife();
    await flush();
    expect(fetchFn.mock.calls.filter(([u]) => String(u).includes('life/'))).toHaveLength(1);
    expect(lifeStore.snapshot().life).not.toBeNull();
    expect(seen).toHaveBeenCalled();
  });

  it('keeps the failure for every reader and loads again on one Retry', async () => {
    let ok = false;
    const fetchFn = vi.fn(async (url: string) => ({ ok: ok || String(url).includes('geologic'), status: ok ? 200 : 503, json: async () => (String(url).includes('geologic') ? { intervals: [] } : GOOD) }));
    vi.stubGlobal('fetch', fetchFn);
    const { retryLife, lifeStore } = await import('./useLife');
    retryLife();
    await flush();
    expect(lifeStore.snapshot()).toMatchObject({ life: null, failed: true });
    const asked = fetchFn.mock.calls.length;
    await flush();
    expect(fetchFn.mock.calls.length).toBe(asked);
    ok = true;
    retryLife();
    expect(lifeStore.snapshot().failed).toBe(false);
    await flush();
    expect(lifeStore.snapshot()).toMatchObject({ failed: false });
    expect(lifeStore.snapshot().life).not.toBeNull();
  });
});
