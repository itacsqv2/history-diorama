import { useEffect, useMemo, useState } from 'react';
import type { DetailShard } from '@diorama/schema';
import type { Lang } from '@diorama/time';
import { lookupAnswer } from '../../data/lookup';
import type { LookupAnswer, LookupItem, LookupOut } from '../../data/protocol';
import { uniqueRelated } from '../event/related';
import { limited, NAME_LIMIT } from '../event/names';

/**
 * A place's history (#58 PR 2, design 3.5 "A place's history"): the events its detail lists in
 * `relatedEvents`, with their titles, dates and people from the engine worker's `lookup`, so the page
 * never parses a chunk and loads no event shard (Q2).
 *
 * A place can list many chunks, so the history comes in pages: the first reads the `HISTORY_CHUNKS`
 * chunks nearest the date the place was opened at, and "Load more" reads the next ones (Q2 of 12-10).
 */

/** The most chunks one page of a place's history reads. */
export const HISTORY_CHUNKS = 6;

/** The history rows, oldest first: by start, then end (an open end last), then ID. */
export function sortHistory(events: readonly LookupOut[]): LookupOut[] {
  const end = (e: LookupOut) => e.interval.end ?? Infinity;
  return [...events].sort((a, b) => a.interval.start - b.interval.start || end(a) - end(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The people of the rows, each once, in row order: the first `NAME_LIMIT` to name and the count of the rest. */
export function historyPeople(events: readonly LookupOut[]): { shown: string[]; more: number } {
  return limited(distinctPeople(events));
}

function distinctPeople(events: readonly LookupOut[]): string[] {
  const seen = new Set<string>();
  for (const e of events) for (const p of e.personIds) seen.add(p);
  return [...seen];
}

/**
 * The people to name once more rows have come: the IDs `kept` from before stay, in their order, and new
 * ones join only while fewer than `NAME_LIMIT` are named, so a selection never names, and never loads
 * the shards of, more than `NAME_LIMIT` people. `more` counts the people of the rows not named.
 */
export function keepPeople(kept: readonly string[], events: readonly LookupOut[]): { shown: string[]; more: number } {
  const all = distinctPeople(events);
  const shown = [...kept];
  for (const p of all) if (shown.length < NAME_LIMIT && !shown.includes(p)) shown.push(p);
  return { shown, more: all.filter((p) => !shown.includes(p)).length };
}

/** The year a history pages from: the timeline date, or 0 when the store has none (a test, or no shell). */
export function historyNeedle(date: number): number {
  return Number.isFinite(date) ? date : 0;
}

export interface History {
  /** The rows found so far, oldest first; undefined while the first page loads. */
  events: LookupOut[] | undefined;
  /** True while a page loads. */
  loading: boolean;
  /** True when the last page asked for failed; `retry` asks for it again past the HTTP cache. */
  failed: boolean;
  /** Items in pages not loaded yet. */
  more: number;
  loadMore(): void;
  retry(): void;
}

type Pages = { lang: Lang; pages: (LookupAnswer | null)[]; reload: boolean };

/**
 * The history of `detail` in `lang`, paged from the date `near`. Pages already loaded stay when a later
 * one loads or fails; a new language loads again from the first page. A lookup the panel no longer
 * needs is aborted, and its answer dropped.
 */
export function useHistory(detail: DetailShard, lang: Lang, near: number): History {
  const items: LookupItem[] = useMemo(() => uniqueRelated(detail.relatedEvents), [detail]);
  const [wanted, setWanted] = useState(1);
  const [got, setGot] = useState<Pages>({ lang, pages: [], reload: false });
  const current = got.lang === lang ? got : { lang, pages: [], reload: false };
  const { pages, reload } = current;
  const last = pages.at(-1);
  const failed = last === null;
  const next = pages.length;
  const loading = items.length > 0 && !failed && next < wanted;

  useEffect(() => {
    if (!loading) return;
    const controller = new AbortController();
    const add = (page: LookupAnswer | null) =>
      setGot((g) => {
        const before = g.lang === lang ? g.pages : [];
        return before.length === next ? { lang, pages: [...before, page], reload: false } : g;
      });
    lookupAnswer(items, lang, { reload, signal: controller.signal, window: { near, skip: next * HISTORY_CHUNKS, take: HISTORY_CHUNKS } }).then(
      (answer) => {
        if (!controller.signal.aborted) add(answer);
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn('DIORAMA: the history of the place could not be loaded', error);
        add(null);
      },
    );
    return () => controller.abort();
  }, [loading, items, lang, near, next, reload]);

  const found = pages.filter((p): p is LookupAnswer => p !== null);
  const events = items.length === 0 ? [] : found.length === 0 ? undefined : sortHistory(found.flatMap((p) => p.events));
  return {
    events,
    loading,
    failed,
    more: found.at(-1)?.more ?? 0,
    loadMore: () => setWanted(pages.length + 1),
    retry: () => setGot({ lang, pages: pages.slice(0, -1), reload: true }),
  };
}
