import type { DetailShard } from '@diorama/schema';
import type { LookupItem, LookupOut, LookupWithin } from '../../data/protocol';
import { uniqueRelated } from '../event/related';
import { sortHistory } from '../place/history';

/**
 * A polity's related events by link and by space and time (#125), apart from the panel so a data test
 * can run them on the real build. The data links an event to a polity in `relatedEvents`; the build
 * adds in `spatialEvents` the events inside the polity's borders, with the years of the match.
 */

/**
 * The items of a polity's lookup (#125): each linked event once, then each spatial event once whose `years`
 * overlap the row's `[start, end)` and that is not linked, marked `spatial`.
 */
export function relatedItems(detail: Extract<DetailShard, { kind: 'entity' }>, within: Pick<LookupWithin, 'start' | 'end'>): LookupItem[] {
  const linked = uniqueRelated(detail.relatedEvents);
  const seen = new Set(linked.map((i) => i.id));
  const spatial: LookupItem[] = [];
  for (const s of detail.spatialEvents ?? []) {
    if (seen.has(s.id) || !s.years.some((y) => y.start < within.end && y.end > within.start)) continue;
    seen.add(s.id);
    spatial.push({ id: s.id, chunks: s.chunks, spatial: true });
  }
  return [...linked, ...spatial];
}

/** The rows as the list shows them (#125): the linked events, then the spatial ones, each part oldest first. */
export function relatedOrder(events: readonly LookupOut[]): LookupOut[] {
  return [...sortHistory(events.filter((e) => !e.spatial)), ...sortHistory(events.filter((e) => e.spatial))];
}
