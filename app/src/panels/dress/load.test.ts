import { afterEach, describe, expect, it, vi } from 'vitest';
import e2e from '../../../e2e/fixtures/dress/europe-1500-1800.json' with { type: 'json' };
import { dressFile, dressUrl, forgetDress, loadDress, shardFor, watchDress, type Loaded } from './load';

/** #280: one shard per cell, fetched once; a cell without a file is "no section", a network failure is asked again. */

afterEach(() => forgetDress());
const reply = (status: number, body: string) => () => Promise.resolve(new Response(body, { status }));

describe('loadDress', () => {
  it('fetches only the shard of the cell, once, and returns it', async () => {
    const get = vi.fn(reply(200, JSON.stringify(e2e)));
    const a = await loadDress('europe', '1500-1800', get);
    const b = await loadDress('europe', '1500-1800', get);
    expect(a?.items).toHaveLength(4);
    expect(b).toBe(a);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('/data/dress/europe-1500-1800.json');
    expect(dressUrl('oceania', '1800-on')).toBe('/data/dress/oceania-1800-on.json');
    expect(dressFile('img/met-1-240.webp')).toBe('/data/dress/img/met-1-240.webp');
  });

  it('treats a 404, a page that is not JSON and a file that fails the guard as no section, and remembers it', async () => {
    const missing = vi.fn(reply(404, 'not found'));
    expect(await loadDress('oceania', '0-1000', missing)).toBeNull();
    expect(await loadDress('oceania', '0-1000', missing)).toBeNull();
    expect(missing).toHaveBeenCalledTimes(1);
    expect(await loadDress('europe', '0-1000', reply(200, '<!doctype html><title>app</title>'))).toBeNull();
    expect(await loadDress('europe', '1000-1500', reply(200, JSON.stringify(e2e)))).toBeNull(); // the file is another cell's
  });

  it('does not remember a server error or a network failure, so the next visit asks again', async () => {
    await expect(loadDress('europe', '1800-on', reply(500, 'oops'))).rejects.toThrow('HTTP 500');
    const down = vi.fn(() => Promise.reject(new TypeError('offline')));
    await expect(loadDress('europe', '1800-on', down)).rejects.toThrow('offline');
    const ok = vi.fn(reply(404, ''));
    expect(await loadDress('europe', '1800-on', ok)).toBeNull();
    expect(ok).toHaveBeenCalledTimes(1);
  });
});

describe('watchDress', () => {
  /** A fetch whose answers the test settles by hand, one per request, in the order asked. */
  function held() {
    const open: ((r: Response) => void)[] = [];
    const get = vi.fn(() => new Promise<Response>((done) => open.push(done)));
    return { get, settle: (i: number, body: unknown) => open[i]!(new Response(JSON.stringify(body), { status: 200 })) };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('shows the cell the reader is in when the answer for the cell they left comes last', async () => {
    const { get, settle } = held();
    const shown: Loaded[] = [];
    const stopA = watchDress('europe', '1500-1800', (l) => shown.push(l), () => undefined, get);
    stopA(); // the reader moved on: an effect cleanup
    watchDress('europe', '1000-1500', (l) => shown.push(l), () => undefined, get);
    settle(1, { ...e2e, era: '1000-1500' });
    await flush();
    settle(0, e2e); // the slow answer for A
    await flush();
    expect(shown.map((l) => l.key)).toEqual(['europe-1000-1500']);
  });

  it('never pairs a shard with another cell', () => {
    const loaded: Loaded = { key: 'europe-1500-1800', shard: null };
    expect(shardFor(loaded, 'europe-1000-1500')).toBeNull();
    expect(shardFor(null, 'europe-1500-1800')).toBeNull();
  });

  it('reports a failure to the live watcher only', async () => {
    const down = vi.fn(() => Promise.reject(new Error('offline')));
    const errors: unknown[] = [];
    watchDress('europe', '1800-on', () => undefined, (e) => errors.push(e), down);
    watchDress('oceania', '1800-on', () => undefined, (e) => errors.push(e), down)();
    await flush();
    expect(errors).toHaveLength(1);
  });
});
