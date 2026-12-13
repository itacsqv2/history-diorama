import { searchQueryTokens, searchTokenBucket } from '@diorama/schema';
import { DATA_ROOT } from '../map/eras';
import type { SearchResult } from './match';
import type { FromSearchWorker, ToSearchWorker } from './protocol';

/**
 * The page's side of search (#155, design 3.8), loaded with `import()` on the first use of the search box,
 * so `@diorama/schema` stays out of the initial JS. It folds the query, picks its bucket, fetches
 * `search/<bucket>.json` when that bucket is first needed (never on focus), and hands the bytes to the
 * search worker, which matches. Every query carries a sequence number; an answer for an older one is
 * dropped. A bucket that failed stays failed until Retry, which fetches it past the HTTP cache. A worker
 * that fails (a script error, a message it cannot read) is ended: every bucket it held counts as failed,
 * and Retry starts a new worker.
 */

export type SearchView =
  /** No query with a letter or a digit. */
  | { status: 'idle' }
  | { status: 'loading'; bucket: string }
  | { status: 'failed'; bucket: string }
  /** `text` and `lang`: the query these results answer, so the box never shows them for another. */
  | { status: 'results'; bucket: string; text: string; lang: string; results: SearchResult[]; total: number };

/** The worker as the client uses it: a real `Worker`, or a test double. */
export interface SearchPort {
  postMessage(message: ToSearchWorker, transfer?: Transferable[]): void;
  onmessage: ((e: { data: FromSearchWorker }) => void) | null;
  onerror?: ((e: unknown) => void) | null;
  onmessageerror?: ((e: unknown) => void) | null;
  terminate?(): void;
}

/** One bucket load as the worker measured it, for the PR's recorded numbers. */
export interface SearchLoadStat {
  bucket: string;
  bytes: number;
  ms: number;
  cachedBytes: number;
}

export interface SearchClientDeps {
  /** Starts a worker; called on the first load, and again after a worker failed. */
  createPort(): SearchPort;
  /** The bytes of `search/<bucket>.json`; rejects on a failed load. */
  fetchBucket(bucket: string, reload: boolean): Promise<ArrayBuffer>;
  onView(view: SearchView): void;
  onLoad?(stat: SearchLoadStat): void;
}

export interface SearchClient {
  query(text: string, lang: string): void;
  /** Fetches the current query's failed bucket again, past the HTTP cache, in a new worker if the last one failed. */
  retry(): void;
}

export function createSearchClientWith({ createPort, fetchBucket, onView, onLoad }: SearchClientDeps): SearchClient {
  let seq = 0;
  let last: { seq: number; bucket: string; text: string; tokens: string[]; lang: string } | null = null;
  const loaded = new Set<string>();
  const failed = new Set<string>();
  /** The load in flight per bucket, by its number, with its byte count once fetched. */
  const loading = new Map<string, { load: number; bytes: number }>();
  let loads = 0;
  let port: SearchPort | null = null;

  const fail = (bucket: string, load: number) => {
    if (loading.get(bucket)?.load !== load) return;
    loading.delete(bucket);
    failed.add(bucket);
    if (last?.bucket === bucket) onView({ status: 'failed', bucket });
  };

  /** The worker failed: end it, count what it held or was loading as failed, and say so for the current query. */
  const portFailed = (dead: SearchPort) => {
    if (port !== dead) return;
    port = null;
    dead.onmessage = null;
    dead.onerror = null;
    dead.onmessageerror = null;
    dead.terminate?.();
    console.warn('DIORAMA: the search worker failed; Retry starts a new one.');
    for (const bucket of [...loaded, ...loading.keys()]) failed.add(bucket);
    loaded.clear();
    loading.clear();
    if (last) onView({ status: 'failed', bucket: last.bucket });
  };

  const onMessage = ({ data: m }: { data: FromSearchWorker }) => {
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
        console.warn(`DIORAMA: ${DATA_ROOT}search/${m.bucket}.json is not a search bucket the app can read.`);
        fail(m.bucket, m.load);
        return;
      case 'results':
        if (m.seq === last?.seq) onView({ status: 'results', bucket: last.bucket, text: last.text, lang: last.lang, results: m.results, total: m.total });
        return;
      case 'missing':
        // The worker evicted it: load it again.
        loaded.delete(m.bucket);
        if (m.seq === last?.seq) send();
        return;
    }
  };

  const getPort = (): SearchPort => {
    if (port) return port;
    const created = createPort();
    created.onmessage = onMessage;
    created.onerror = () => portFailed(created);
    created.onmessageerror = () => portFailed(created);
    port = created;
    return created;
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
        getPort().postMessage({ type: 'load', load, bucket, buffer, keep: last?.bucket ?? null }, [buffer]);
      },
      (error: unknown) => {
        console.warn(`DIORAMA: ${DATA_ROOT}search/${bucket}.json could not be loaded.`, error instanceof Error ? error.message : error);
        fail(bucket, load);
      },
    );
  };

  const send = () => {
    const q = last;
    if (!q) return;
    if (loaded.has(q.bucket)) {
      getPort().postMessage({ type: 'query', seq: q.seq, bucket: q.bucket, tokens: q.tokens, lang: q.lang });
      return;
    }
    if (failed.has(q.bucket)) {
      onView({ status: 'failed', bucket: q.bucket });
      return;
    }
    onView({ status: 'loading', bucket: q.bucket });
    startLoad(q.bucket, false);
  };

  return {
    query(text, lang) {
      const tokens = searchQueryTokens(text);
      if (!tokens.length) {
        last = null;
        onView({ status: 'idle' });
        return;
      }
      last = { seq: ++seq, bucket: searchTokenBucket(tokens[0]), text, tokens, lang };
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

/** The search client over a same-origin module worker (so the CSP's `worker-src 'self'` is enough), started on the first load. */
export function createSearchClient(onView: (view: SearchView) => void): SearchClient {
  return createSearchClientWith({
    createPort: () => new Worker(new URL('./search.worker.ts', import.meta.url), { type: 'module', name: 'search' }) as unknown as SearchPort,
    fetchBucket,
    onView,
    onLoad: (stat) => {
      if (navigator.webdriver) (window.__dioramaSearchLoads ??= []).push(stat);
    },
  });
}
