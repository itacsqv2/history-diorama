import { searchQueryTokens, searchTokenBucket } from '@diorama/schema';
import { DATA_ROOT } from '../map/eras';
import type { SearchResult } from './match';
import type { FromSearchWorker, ToSearchWorker } from './protocol';

/**
 * The page's side of search (#155, design 3.8), loaded with `import()` on the first use of the search box,
 * so `@diorama/schema` stays out of the initial JS. It folds the query, picks its bucket, fetches
 * `search/<bucket>.json` when that bucket is first needed (never on focus), and hands the bytes to the
 * search worker, which matches. Every query carries a sequence number; an answer for an older one is
 * dropped. A bucket that failed stays failed until Retry, which fetches it past the HTTP cache.
 */

export type SearchView =
  /** No query with a letter or a digit. */
  | { status: 'idle' }
  | { status: 'loading'; bucket: string }
  | { status: 'failed'; bucket: string }
  | { status: 'results'; bucket: string; results: SearchResult[]; total: number };

/** The worker as the client uses it: a real `Worker`, or a test double. */
export interface SearchPort {
  postMessage(message: ToSearchWorker, transfer?: Transferable[]): void;
  onmessage: ((e: { data: FromSearchWorker }) => void) | null;
}

/** One bucket load as the worker measured it, for the PR's recorded numbers. */
export interface SearchLoadStat {
  bucket: string;
  bytes: number;
  ms: number;
  cachedBytes: number;
}

export interface SearchClientDeps {
  port: SearchPort;
  /** The bytes of `search/<bucket>.json`; rejects on a failed load. */
  fetchBucket(bucket: string, reload: boolean): Promise<ArrayBuffer>;
  onView(view: SearchView): void;
  onLoad?(stat: SearchLoadStat): void;
}

export interface SearchClient {
  query(text: string, lang: string): void;
  /** Fetches the current query's failed bucket again, past the HTTP cache. */
  retry(): void;
}

export function createSearchClientWith({ port, fetchBucket, onView, onLoad }: SearchClientDeps): SearchClient {
  let seq = 0;
  let last: { seq: number; bucket: string; tokens: string[]; lang: string } | null = null;
  const loaded = new Set<string>();
  const failed = new Set<string>();
  /** The load in flight per bucket, by its number, with its byte count once fetched. */
  const loading = new Map<string, { load: number; bytes: number }>();
  let loads = 0;

  const fail = (bucket: string, load: number) => {
    if (loading.get(bucket)?.load !== load) return;
    loading.delete(bucket);
    failed.add(bucket);
    if (last?.bucket === bucket) onView({ status: 'failed', bucket });
  };

  const startLoad = (bucket: string, reload: boolean) => {
    if (loading.has(bucket)) return;
    const load = ++loads;
    const entry = { load, bytes: 0 };
    loading.set(bucket, entry);
    fetchBucket(bucket, reload).then(
      (buffer) => {
        if (loading.get(bucket) !== entry) return;
        entry.bytes = buffer.byteLength;
        port.postMessage({ type: 'load', load, bucket, buffer, keep: last?.bucket ?? null }, [buffer]);
      },
      () => fail(bucket, load),
    );
  };

  const send = () => {
    const q = last;
    if (!q) return;
    if (loaded.has(q.bucket)) {
      port.postMessage({ type: 'query', seq: q.seq, bucket: q.bucket, tokens: q.tokens, lang: q.lang });
      return;
    }
    if (failed.has(q.bucket)) {
      onView({ status: 'failed', bucket: q.bucket });
      return;
    }
    onView({ status: 'loading', bucket: q.bucket });
    startLoad(q.bucket, false);
  };

  port.onmessage = ({ data: m }) => {
    switch (m.type) {
      case 'loaded': {
        const entry = loading.get(m.bucket);
        if (entry?.load !== m.load) return;
        loading.delete(m.bucket);
        loaded.add(m.bucket);
        onLoad?.({ bucket: m.bucket, bytes: entry.bytes, ms: m.ms, cachedBytes: m.cachedBytes });
        if (last?.bucket === m.bucket) send();
        return;
      }
      case 'invalid':
        fail(m.bucket, m.load);
        return;
      case 'results':
        if (m.seq === last?.seq) onView({ status: 'results', bucket: last.bucket, results: m.results, total: m.total });
        return;
      case 'missing':
        // The worker evicted it: load it again.
        loaded.delete(m.bucket);
        if (m.seq === last?.seq) send();
        return;
    }
  };

  return {
    query(text, lang) {
      const tokens = searchQueryTokens(text);
      if (!tokens.length) {
        last = null;
        onView({ status: 'idle' });
        return;
      }
      last = { seq: ++seq, bucket: searchTokenBucket(tokens[0]), tokens, lang };
      send();
    },
    retry() {
      if (!last || !failed.has(last.bucket)) return;
      failed.delete(last.bucket);
      onView({ status: 'loading', bucket: last.bucket });
      startLoad(last.bucket, true);
    },
  };
}

/** `search/<bucket>.json` from the data root. `reload` goes past the HTTP cache, as Retry does. */
async function fetchBucket(bucket: string, reload: boolean): Promise<ArrayBuffer> {
  const url = `${DATA_ROOT}search/${bucket}.json`;
  const res = await fetch(url, { cache: reload ? 'reload' : 'default' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.arrayBuffer();
}

declare global {
  interface Window {
    /** Test only (#155): each bucket load the worker measured. Written only when Playwright drives the page. */
    __dioramaSearchLoads?: SearchLoadStat[];
  }
}

/** Starts the search worker (a same-origin module, so the CSP's `worker-src 'self'` is enough) and its client. */
export function createSearchClient(onView: (view: SearchView) => void): SearchClient {
  const worker = new Worker(new URL('./search.worker.ts', import.meta.url), { type: 'module', name: 'search' });
  return createSearchClientWith({
    port: worker as unknown as SearchPort,
    fetchBucket,
    onView,
    onLoad: (stat) => {
      if (navigator.webdriver) (window.__dioramaSearchLoads ??= []).push(stat);
    },
  });
}
