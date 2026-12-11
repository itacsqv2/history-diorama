import type { Lang } from '@diorama/time';
import type { LookupItem, LookupOut } from './protocol';

/**
 * Where the event panel reaches the engine worker for related events (#57). The map starts the worker
 * once it has loaded (`useEvents`) and provides its client here; the panel is a separate lazy chunk, so
 * it asks through this module. A lookup made before the map provides a client waits for it.
 *
 * It fails closed: once a lookup reaches the client, the client rejects it when the worker has not
 * answered within `LOOKUP_TIMEOUT_MS`, so the panel shows "could not be loaded" with Retry instead of
 * loading for ever. An aborted lookup (the panel moved on) rejects with an `AbortError` and is dropped.
 */

/** How long the client waits for the worker's answer to one lookup. The wait for the map is not counted. */
export const LOOKUP_TIMEOUT_MS = 10_000;

export class LookupTimeoutError extends Error {}

export interface LookupOptions {
  /** Fetch the chunks, and a failed index, again past the HTTP cache, as Retry does. */
  reload?: boolean;
  /** Aborting drops the lookup: its timer stops and its answer is ignored. */
  signal?: AbortSignal;
}

export interface LookupClient {
  lookup(items: readonly LookupItem[], lang: Lang, options?: LookupOptions): Promise<LookupOut[]>;
}

/** The error an aborted lookup rejects with. */
export const abortError = (): DOMException => new DOMException('The lookup was aborted', 'AbortError');

let current: LookupClient | null = null;
let waiting: ((client: LookupClient) => void)[] = [];

/** The map provides its engine client, and withdraws it (null) when it stops the worker. */
export function provideLookup(client: LookupClient | null): void {
  current = client;
  if (!client) return;
  const queued = waiting;
  waiting = [];
  for (const resume of queued) resume(client);
}

/** Looks up related events through the map's engine worker, once there is one. */
export function lookupEvents(items: readonly LookupItem[], lang: Lang, options: LookupOptions = {}): Promise<LookupOut[]> {
  const { signal } = options;
  if (signal?.aborted) return Promise.reject(abortError());
  if (current) return current.lookup(items, lang, options);
  return new Promise<LookupClient>((resolve, reject) => {
    const resume = (client: LookupClient) => {
      signal?.removeEventListener('abort', onAbort);
      resolve(client);
    };
    const onAbort = () => {
      waiting = waiting.filter((w) => w !== resume); // an aborted lookup is never sent later
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    waiting.push(resume);
  }).then((client) => client.lookup(items, lang, options));
}
