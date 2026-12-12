import type { Lang } from '@diorama/time';
import type { LookupAnswer, LookupItem, LookupOut, LookupWindow, LookupWithin } from './protocol';

/**
 * Where the event panel reaches the engine worker for related events (#57). The map starts the worker
 * once it has loaded (`useEvents`) and provides its client here; the panel is a separate lazy chunk, so
 * it asks through this module. A lookup made before the map provides a client waits for it, at most
 * `MAP_WAIT_MS`. When the map cannot start (no WebGL2, a failed map chunk, a map that stopped),
 * `MapArea` provides `NO_MAP`, which rejects at once.
 *
 * It fails closed: once a lookup reaches the client, the client rejects it when the worker has not
 * answered within `LOOKUP_TIMEOUT_MS`, so the panel shows "could not be loaded" with Retry instead of
 * loading for ever. An aborted lookup (the panel moved on) rejects with an `AbortError` and is dropped.
 */

/** How long the client waits for the worker's answer to one lookup. The wait for the map is not counted. */
export const LOOKUP_TIMEOUT_MS = 10_000;

/** The backstop on waiting for the map to provide a client: a lookup still waiting after it fails. */
export const MAP_WAIT_MS = 30_000;

export class LookupTimeoutError extends Error {}

/** The map cannot start, so no worker will answer. */
export class MapUnavailableError extends Error {}

export interface LookupOptions {
  /** Fetch the chunks, and a failed index, again past the HTTP cache, as Retry does. */
  reload?: boolean;
  /** Aborting drops the lookup: its timer stops and its answer is ignored. */
  signal?: AbortSignal;
  /** One page of a place's history: at most `take` chunks, nearest the date first (#58). */
  window?: LookupWindow;
  /** A polity's related events: only a row's years, with chunk and row caps (#58 PR 3). */
  within?: LookupWithin;
}

export interface LookupClient {
  lookup(items: readonly LookupItem[], lang: Lang, options?: LookupOptions): Promise<LookupAnswer>;
}

/** The error an aborted lookup rejects with. */
export const abortError = (): DOMException => new DOMException('The lookup was aborted', 'AbortError');

/** The client while the map cannot start: every lookup rejects at once. */
export const NO_MAP: LookupClient = {
  lookup: () => Promise.reject(new MapUnavailableError('the map could not start, so no engine worker answers')),
};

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

/** The map withdraws its client when it stops the worker; a client provided since stays. */
export function withdrawLookup(client: LookupClient): void {
  if (current === client) current = null;
}

/**
 * `MapArea` says whether the map can start. While it cannot, lookups reject at once (`NO_MAP`); when it
 * can again (Retry), lookups wait for the map's own client.
 */
export function mapUnavailable(down: boolean): void {
  if (down) provideLookup(NO_MAP);
  else withdrawLookup(NO_MAP);
}

/** Looks up related events through the map's engine worker, once there is one. */
export function lookupEvents(items: readonly LookupItem[], lang: Lang, options: LookupOptions = {}): Promise<LookupOut[]> {
  return lookupAnswer(items, lang, options).then((answer) => answer.events);
}

/** As `lookupEvents`, with the count of items not answered when `options.window` or `options.within` is set (#58). */
export function lookupAnswer(items: readonly LookupItem[], lang: Lang, options: LookupOptions = {}): Promise<LookupAnswer> {
  const { signal } = options;
  if (signal?.aborted) return Promise.reject(abortError());
  if (current) return current.lookup(items, lang, options);
  return new Promise<LookupClient>((resolve, reject) => {
    const leave = () => {
      clearTimeout(backstop);
      signal?.removeEventListener('abort', onAbort);
      waiting = waiting.filter((w) => w !== resume); // a lookup that left is never sent later
    };
    const resume = (client: LookupClient) => {
      leave();
      resolve(client);
    };
    const onAbort = () => {
      leave();
      reject(abortError());
    };
    const backstop = setTimeout(() => {
      leave();
      reject(new LookupTimeoutError(`no engine client within ${MAP_WAIT_MS} ms`));
    }, MAP_WAIT_MS);
    signal?.addEventListener('abort', onAbort, { once: true });
    waiting.push(resume);
  }).then((client) => client.lookup(items, lang, options));
}
