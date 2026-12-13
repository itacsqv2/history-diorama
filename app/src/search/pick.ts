import type { SearchRecord } from './match';

/**
 * What picking a search result does (#155, design 2 "Independence", lead's D2 ruling), as a plan the shell
 * carries out. It is pure, so Vitest checks it.
 *
 * A dated result sets the date to the item's date: an event's start, a person's death (birth when there
 * is no death). A polity is a span, so its date is any year inside its life: the date stays when it lies
 * inside, and otherwise goes to the nearest year inside. A place keeps the date. The map keeps its zoom
 * and moves only to bring the item's point into view (the reveal, #170); a record without a point
 * (a person with no known place) does not move it. A coarse event widens the window to twice its
 * precision, so its marker can draw (D4); the window never narrows.
 */

/** `DETAIL_KINDS` (`@diorama/schema`), spelled out so the schema stays out of the initial JS; a test checks it. */
export const SEARCH_KINDS = ['event', 'entity', 'place', 'person'] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

export interface PickPlan {
  /** The new date, or null to keep it. */
  t: number | null;
  /** The new window, or null to keep it. */
  span: number | null;
  /** Where the map reveals the item, or null to leave the map. */
  reveal: readonly [number, number] | null;
  select: { kind: 'item'; id: string } | { kind: 'polity'; e: string };
}

/** The kind of a record, or null for a `k` the app does not know. */
export function kindOf(record: Pick<SearchRecord, 'k'>): SearchKind | null {
  return SEARCH_KINDS[record.k] ?? null;
}

/**
 * The year a polity pick shows: `now` when it lies in `[f, t)`, the first whole year from `f` when it is
 * before, and the last year before `t` when it is after. A missing bound is open.
 */
export function polityDate(f: number | undefined, t: number | undefined, now: number): number {
  if (f !== undefined && now < f) return Math.ceil(f);
  if (t !== undefined && now >= t) return Math.max(Math.ceil(t) - 1, f === undefined ? -Infinity : Math.ceil(f));
  return now;
}

/** The plan for picking `record` while the timeline shows date `t` with window `span`; null for an unknown kind. */
export function pickPlan(record: SearchRecord, view: { t: number; span: number }): PickPlan | null {
  const reveal = record.x ?? null;
  switch (kindOf(record)) {
    case 'event': {
      const span = record.p !== undefined && record.p > view.span / 2 ? 2 * record.p : null;
      return { t: record.f ?? null, span, reveal, select: { kind: 'item', id: record.id } };
    }
    case 'place':
      return { t: null, span: null, reveal, select: { kind: 'item', id: record.id } };
    case 'entity': {
      const t = polityDate(record.f, record.t, view.t);
      return { t: t === view.t ? null : t, span: null, reveal, select: { kind: 'polity', e: record.id } };
    }
    case 'person':
      return { t: record.t ?? record.f ?? null, span: null, reveal, select: { kind: 'item', id: record.id } };
    default:
      return null;
  }
}
