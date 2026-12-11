import type { Lang } from '@diorama/time';
import type { LookupItem, LookupOut } from './protocol';

/**
 * Where the event panel reaches the engine worker for related events (#57). The map starts the worker
 * once it has loaded (`useEvents`) and provides its client here; the panel is a separate lazy chunk, so
 * it asks through this module. A lookup made before the map provides a client waits for it.
 *
 * It fails closed: a lookup with no answer after `LOOKUP_TIMEOUT_MS`, the wait for a client included,
 * rejects, so the panel shows "could not be loaded" with Retry instead of loading for ever.
 */

/** How long a lookup waits for the worker's answer, the wait for the map's client included. */
export const LOOKUP_TIMEOUT_MS = 10_000;

export class LookupTimeoutError extends Error {}

export interface LookupClient {
  lookup(items: readonly LookupItem[], lang: Lang, options?: { reload?: boolean }): Promise<LookupOut[]>;
}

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
export function lookupEvents(items: readonly LookupItem[], lang: Lang, options?: { reload?: boolean }): Promise<LookupOut[]> {
  let resume: ((client: LookupClient) => void) | null = null;
  const answer = current
    ? current.lookup(items, lang, options)
    : new Promise<LookupClient>((resolve) => waiting.push((resume = resolve))).then((client) => client.lookup(items, lang, options));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      waiting = waiting.filter((w) => w !== resume); // a lookup that timed out is never sent later
      reject(new LookupTimeoutError(`no lookup answer within ${LOOKUP_TIMEOUT_MS} ms`));
    }, LOOKUP_TIMEOUT_MS);
  });
  return Promise.race([answer, timeout]).finally(() => clearTimeout(timer));
}
