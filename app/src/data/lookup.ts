import type { Lang } from '@diorama/time';
import type { LookupItem, LookupOut } from './protocol';

/**
 * Where the event panel reaches the engine worker for related events (#57). The map starts the worker
 * once it has loaded (`useEvents`) and provides its client here; the panel is a separate lazy chunk, so
 * it asks through this module. A lookup made before the map provides a client waits for it.
 */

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
  if (current) return current.lookup(items, lang, options);
  return new Promise<LookupClient>((resolve) => waiting.push(resolve)).then((client) => client.lookup(items, lang, options));
}
