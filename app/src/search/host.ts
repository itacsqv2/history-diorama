import { ByteLru, SEARCH_CACHE_MAX_BYTES } from './cache';
import { checkBucket, prepareBucket, searchBucket, type PreparedRecord } from './match';
import { SEARCH_LIMIT, type FromSearchWorker, type ToSearchWorker } from './protocol';

/**
 * What the search worker does (#155, D3), apart from the worker scope so Vitest can drive it. It parses,
 * checks and folds each bucket once, keeps it in the byte-bounded cache, and answers queries with the
 * ranked results. The page keeps the fetch, so request logs and routes see it.
 */
export function createSearchHost(post: (message: FromSearchWorker) => void, options: { maxBytes?: number; now?: () => number } = {}) {
  const cache = new ByteLru<PreparedRecord[]>(options.maxBytes ?? SEARCH_CACHE_MAX_BYTES);
  const now = options.now ?? (() => performance.now());
  return {
    handle(message: ToSearchWorker): void {
      if (message.type === 'load') {
        const { load, bucket, buffer, keep } = message;
        const start = now();
        let prepared: PreparedRecord[];
        try {
          prepared = prepareBucket(checkBucket(JSON.parse(new TextDecoder().decode(buffer)), bucket));
        } catch {
          post({ type: 'invalid', load, bucket });
          return;
        }
        cache.set(bucket, prepared, buffer.byteLength, keep);
        post({ type: 'loaded', load, bucket, ms: now() - start, cachedBytes: cache.bytes() });
        return;
      }
      const { seq, bucket, tokens, lang } = message;
      const prepared = cache.get(bucket);
      if (!prepared) {
        post({ type: 'missing', seq, bucket });
        return;
      }
      post({ type: 'results', seq, ...searchBucket(prepared, tokens, lang, SEARCH_LIMIT) });
    },
  };
}
