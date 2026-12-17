import { bucketOf, format, precisionNote, type Lang } from '@diorama/time';
import type { MessageKey, Translate } from '../../i18n/catalogue';

/**
 * How the event panel writes a date and a point (#57, design 2 "Selecting", 3.2, 3.10). No JS `Date`
 * (INV-2): every date goes through `@diorama/time`.
 */

const CALENDAR_KEYS: Record<string, MessageKey> = {
  julian: 'event.calendar.julian',
  unstated: 'event.calendar.unstated',
};

/** The message for a `calendarNote` of an event or a life date, or undefined for a note the app does not know. */
export function calendarKey(note: string): MessageKey | undefined {
  return CALENDAR_KEYS[note];
}

/** Interval ends this close count as equal: decimal years carry float error. */
const EPSILON = 1e-9;

/**
 * "When" at the source's precision, with the precision note ("dated only to the century"), or null for
 * day precision. An interval longer than one precision bucket is a range from its first to its last
 * bucket: the Italian Wars, `[1494, 1560)` by year, read "1494 – 1559". A missing `end` is "ongoing as
 * of the snapshot" (design 3.3), shown as its start.
 */
export function eventWhen(
  e: { interval: { start: number; end?: number }; precisionYears: number },
  lang: Lang,
  t: Translate,
): { text: string; note: string | null } {
  const { start, end } = e.interval;
  const p = e.precisionYears;
  const first = format(start, p, lang);
  const note = precisionNote(p, lang);
  if (end === undefined || end - bucketOf(start, p).end <= EPSILON) return { text: first, note };
  return { text: t('event.when.range', { from: first, to: format(end - p, p, lang) }), note };
}

/** "45.4658° N, 9.1711° E" in the reader's number format, to 4 decimals (about 10 m). */
export function formatPoint([lng, lat]: readonly [number, number], lang: Lang, t: Translate): string {
  const n = new Intl.NumberFormat(lang, { maximumFractionDigits: 4 });
  const deg = (v: number) => n.format(Math.abs(v));
  const latText = t(lat < 0 ? 'event.where.south' : 'event.where.north', { deg: deg(lat) });
  const lngText = t(lng < 0 ? 'event.where.west' : 'event.where.east', { deg: deg(lng) });
  return t('event.where.point', { lat: latText, lng: lngText });
}
