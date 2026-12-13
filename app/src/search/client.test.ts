import { describe, expect, it, vi } from 'vitest';
import { createSearchClientWith, type SearchPort, type SearchView } from './client';
import { createSearchHost } from './host';
import type { FromSearchWorker, ToSearchWorker } from './protocol';

const bucketBytes = (records: unknown[]) => new TextEncoder().encode(JSON.stringify({ kind: 'SearchEntry', schemaVersion: 1, records })).buffer as ArrayBuffer;

const F = [
  { id: 'wd:Q148540', k: 1, n: { it: 'Repubblica di Firenze', en: 'Republic of Florence' } },
  { id: 'wd:Q2252973', k: 0, n: { it: 'Ducato di Firenze', en: 'Duchy of Florence' } },
];
const M = [{ id: 'wd:Q153529', k: 1, n: { it: 'Ducato di Milano', en: 'Duchy of Milan' } }];

/** A port whose worker side is the real host, run when `flush` is called, so a test controls the order. */
function harness(files: Record<string, unknown[] | 'fail' | 'garbage'>, maxBytes?: number) {
  const toWorker: ToSearchWorker[] = [];
  const fromWorker: FromSearchWorker[] = [];
  const host = createSearchHost((m) => fromWorker.push(m), { maxBytes, now: () => 0 });
  const port: SearchPort = { postMessage: (m) => void toWorker.push(m), onmessage: null };
  const fetched: { bucket: string; reload: boolean }[] = [];
  const views: SearchView[] = [];
  const pendingFetches: (() => void)[] = [];
  const client = createSearchClientWith({
    port,
    fetchBucket: (bucket, reload) => {
      fetched.push({ bucket, reload });
      return new Promise((resolve, reject) => {
        pendingFetches.push(() => {
          const file = files[bucket];
          if (file === undefined || file === 'fail') reject(new Error('HTTP 404'));
          else if (file === 'garbage') resolve(new TextEncoder().encode('{').buffer as ArrayBuffer);
          else resolve(bucketBytes(file));
        });
      });
    },
    onView: (v) => views.push(v),
  });
  /** Resolves the fetches, runs the worker and delivers its answers until nothing is left. */
  const flush = async () => {
    for (let round = 0; round < 10; round++) {
      const fetches = pendingFetches.splice(0);
      for (const run of fetches) run();
      await new Promise((r) => setTimeout(r, 0));
      const messages = toWorker.splice(0);
      for (const m of messages) host.handle(m);
      const answers = fromWorker.splice(0);
      for (const a of answers) port.onmessage?.({ data: a });
      if (!fetches.length && !messages.length && !answers.length) return;
    }
  };
  const last = () => views[views.length - 1];
  return { client, fetched, views, last, flush, toWorker };
}

const resultIds = (v: SearchView | undefined) => (v?.status === 'results' ? v.results.map((r) => r.record.id) : null);

describe('the search client (#155)', () => {
  it('loads the bucket of the first letter once, then answers every keystroke from it', async () => {
    const h = harness({ f: F });
    h.client.query('f', 'it');
    expect(h.last()).toEqual({ status: 'loading', bucket: 'f' });
    await h.flush();
    expect(resultIds(h.last())).toEqual(['wd:Q2252973', 'wd:Q148540']);
    h.client.query('firenze', 'it');
    h.client.query('Firenze', 'it');
    await h.flush();
    expect(h.fetched).toEqual([{ bucket: 'f', reload: false }]);
    expect(resultIds(h.last())).toEqual(['wd:Q2252973', 'wd:Q148540']);
  });

  it('a query with no letter or digit is idle and loads nothing', async () => {
    const h = harness({});
    h.client.query(' - ', 'en');
    await h.flush();
    expect(h.views).toEqual([{ status: 'idle' }]);
    expect(h.fetched).toEqual([]);
  });

  it('drops an answer for an older query', async () => {
    const h = harness({ f: F, m: M });
    h.client.query('firenze', 'it');
    h.client.query('milano', 'it');
    await h.flush();
    const results = h.views.filter((v) => v.status === 'results');
    expect(results.map(resultIds)).toEqual([['wd:Q153529']]);
  });

  it('a failed bucket shows the failed state until Retry, which fetches past the HTTP cache', async () => {
    const files: Record<string, unknown[] | 'fail'> = { f: 'fail' };
    const h = harness(files);
    h.client.query('firenze', 'it');
    await h.flush();
    expect(h.last()).toEqual({ status: 'failed', bucket: 'f' });
    h.client.query('firenz', 'it');
    await h.flush();
    expect(h.last()).toEqual({ status: 'failed', bucket: 'f' });
    expect(h.fetched).toHaveLength(1);
    files.f = F;
    h.client.retry();
    expect(h.last()).toEqual({ status: 'loading', bucket: 'f' });
    await h.flush();
    expect(h.fetched[1]).toEqual({ bucket: 'f', reload: true });
    expect(resultIds(h.last())).toEqual(['wd:Q2252973', 'wd:Q148540']);
  });

  it('a body that is not a SearchEntry envelope is a failed load', async () => {
    const h = harness({ f: 'garbage' });
    h.client.query('firenze', 'it');
    await h.flush();
    expect(h.last()).toEqual({ status: 'failed', bucket: 'f' });
  });

  it('a failure in one bucket does not stick to another', async () => {
    const h = harness({ f: 'fail', m: M });
    h.client.query('firenze', 'it');
    await h.flush();
    h.client.query('milano', 'it');
    await h.flush();
    expect(resultIds(h.last())).toEqual(['wd:Q153529']);
  });

  it('a bucket the worker evicted is loaded again', async () => {
    const big = Array.from({ length: 50 }, (_, i) => ({ id: `wd:Q${i + 1}`, k: 0, n: { en: `Milano ${i}` } }));
    const h = harness({ f: F, m: big }, 1000);
    h.client.query('firenze', 'it');
    await h.flush();
    h.client.query('milano', 'it'); // m is over the bound on its own: f is evicted
    await h.flush();
    h.client.query('firenze', 'it');
    await h.flush();
    expect(h.fetched.map((f) => f.bucket)).toEqual(['f', 'm', 'f']);
    expect(resultIds(h.last())).toEqual(['wd:Q2252973', 'wd:Q148540']);
  });

  it('reports each load with its bytes and the cache size', async () => {
    const onLoad = vi.fn();
    const host = createSearchHost((m) => port.onmessage?.({ data: m }), { now: () => 0 });
    const port: SearchPort = { postMessage: (m) => host.handle(m), onmessage: null };
    const client = createSearchClientWith({ port, fetchBucket: async () => bucketBytes(F), onView: () => {}, onLoad });
    client.query('firenze', 'en');
    await new Promise((r) => setTimeout(r, 0));
    const bytes = bucketBytes(F).byteLength;
    expect(onLoad).toHaveBeenCalledWith({ bucket: 'f', bytes, ms: 0, cachedBytes: bytes });
  });
});
