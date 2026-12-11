import { useEffect, useMemo, useState } from 'react';
import type { DetailShard } from '@diorama/schema';
import type { Lang } from '@diorama/time';
import { lookupEvents, type LookupOptions } from '../../data/lookup';
import type { LookupItem, LookupOut } from '../../data/protocol';
import { answerFor } from './names';

/**
 * The related events of an event panel (#57 PR 2): their titles and dates come from the engine worker's
 * `lookup`, so the page never parses a chunk.
 */

/** Each related event once, in the detail's order, so a repeated ID cannot repeat a button or a React key. */
export function uniqueRelated(related: DetailShard['relatedEvents']): LookupItem[] {
  const seen = new Set<string>();
  return related.filter((r) => !seen.has(r.id) && (seen.add(r.id), true));
}

/** The lookup options of an attempt: the first reads the HTTP cache, every Retry reloads past it. */
export function lookupOptions(attempt: number, signal?: AbortSignal): LookupOptions {
  return { reload: attempt > 0, signal };
}

/**
 * The related events of `items` in `lang`: undefined while they load, null when the lookup failed, else
 * the events found. `retry` asks again past the HTTP cache. A newer request drops and aborts the older one.
 */
export function useRelated(items: readonly LookupItem[], lang: Lang): { events: LookupOut[] | null | undefined; retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(() => ({ items, lang, attempt }), [items, lang, attempt]);
  const [answer, setAnswer] = useState<{ key: typeof request; value: LookupOut[] | null } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lookupEvents(request.items, request.lang, lookupOptions(request.attempt, controller.signal)).then(
      (events) => {
        if (!controller.signal.aborted) setAnswer({ key: request, value: events });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn('DIORAMA: the related events could not be loaded', error);
        setAnswer({ key: request, value: null });
      },
    );
    return () => controller.abort();
  }, [request]);
  return { events: answerFor(answer, request), retry: () => setAttempt((a) => a + 1) };
}
