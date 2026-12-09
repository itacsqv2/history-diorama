/**
 * DIORAMA time model (spike).
 *
 * One number covers every era: an astronomical decimal year.
 *   - Year 1 CE = 1, 1 BCE = 0, 2 BCE = -1 (astronomical numbering, no year zero gap).
 *   - 13.787 billion years ago = 2000 - 13.787e9 (we anchor deep time on 2000 CE, "present").
 *   - Fractions carry months and days: 1500.5 is about mid-1500.
 * Float64 keeps sub-day resolution at historic magnitudes and ~1e-6 year at 1e10,
 * so a single representation is enough. JS Date is never used for history.
 *
 * Every dated item also has a precision. A date is never shown more precisely than its source.
 */

export type Year = number;

/** Half-open interval [start, end). */
export interface Interval {
  start: Year;
  end: Year;
}

export const PRESENT: Year = 2000;
export const BIG_BANG: Year = PRESENT - 13.787e9;
export const EARTH_FORMS: Year = PRESENT - 4.54e9;

export type Precision =
  | 'day'
  | 'month'
  | 'year'
  | 'decade'
  | 'century'
  | 'millennium'
  | 'ka'
  | 'Ma'
  | 'Ga';

/** Wikidata timePrecision (9 = year, 10 = month, 11 = day, 8 = decade, 7 = century, 6 = millennium). */
export function precisionFromWikidata(p: number): Precision {
  if (p >= 11) return 'day';
  if (p === 10) return 'month';
  if (p === 9) return 'year';
  if (p === 8) return 'decade';
  if (p === 7) return 'century';
  if (p === 6) return 'millennium';
  if (p >= 3) return 'ka';
  if (p >= 1) return 'Ma';
  return 'Ga';
}

/** Width in years that a value of the given precision may cover. */
export function precisionSpan(p: Precision): number {
  switch (p) {
    case 'day':
      return 1 / 365.25;
    case 'month':
      return 1 / 12;
    case 'year':
      return 1;
    case 'decade':
      return 10;
    case 'century':
      return 100;
    case 'millennium':
      return 1000;
    case 'ka':
      return 1e4;
    case 'Ma':
      return 1e6;
    case 'Ga':
      return 1e9;
  }
}

/**
 * Convert a Wikidata/ISO-like year string as returned by the query service
 * ("1498-05-20T00:00:00Z", "-0099-01-01T00:00:00Z") to an astronomical decimal year.
 * The query service already writes 100 BCE as -0099 (astronomical), so no shift is applied.
 */
export function fromIsoLike(s: string): Year {
  const m = /^([+-]?\d+)-(\d\d)-(\d\d)/.exec(s);
  if (!m) throw new Error(`Unparseable date: ${s}`);
  const y = Number(m[1]);
  const mo = Math.max(1, Number(m[2]));
  const d = Math.max(1, Number(m[3]));
  return y + (mo - 1) / 12 + (d - 1) / 365.25;
}

/** Interval an item of a given date and precision may occupy. */
export function intervalOf(start: Year, precision: Precision, end?: Year): Interval {
  const span = precisionSpan(precision);
  const s = precision === 'day' || precision === 'month' || precision === 'year'
    ? start
    : Math.floor(start / span) * span; // a "15th century" value covers the whole century bucket
  const e = end !== undefined && end > s ? end : s + span;
  return { start: s, end: e };
}

export function intersects(a: Interval, b: Interval): boolean {
  return a.start < b.end && b.start < a.end;
}

/** Temporal resolution implied by the visible timeline span (the temporal zoom). */
export type Resolution = 'eon' | 'period' | 'millennium' | 'century' | 'decade' | 'year' | 'month' | 'day';

export function resolutionForSpan(span: number): Resolution {
  if (span >= 1e9) return 'eon';
  if (span >= 1e7) return 'period';
  if (span >= 1e4) return 'millennium';
  if (span >= 500) return 'century';
  if (span >= 50) return 'decade';
  if (span >= 2) return 'year';
  if (span >= 0.2) return 'month';
  return 'day';
}

/** Human label for a point in time at a given resolution. */
export function formatYear(t: Year, res: Resolution = 'year'): string {
  const ago = PRESENT - t;
  if (ago >= 1e9) return `${trim(ago / 1e9)} billion years ago`;
  if (ago >= 1e6) return `${trim(ago / 1e6)} million years ago`;
  if (ago >= 1e4) return `${Math.round(ago / 1000).toLocaleString('en')} thousand years ago`;
  const y = Math.floor(t);
  const era = y <= 0 ? ' BCE' : y < 1000 ? ' CE' : '';
  const shown = y <= 0 ? 1 - y : y;
  if (res === 'millennium') {
    const c = Math.floor((shown - 1) / 100) + 1;
    return `${ordinal(c)} century${y <= 0 ? ' BCE' : ''}`;
  }
  if (res === 'month' || res === 'day') {
    const frac = t - y;
    const month = Math.min(11, Math.floor(frac * 12));
    const name = MONTHS[month];
    if (res === 'month') return `${name} ${shown}${era}`;
    const day = Math.floor((frac * 365.25) - DAYS_BEFORE[month]) + 1;
    return `${Math.max(1, day)} ${name} ${shown}${era}`;
  }
  return `${shown}${era}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS_BEFORE = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];

function trim(n: number): string {
  return n >= 100 ? Math.round(n).toString() : n >= 10 ? n.toFixed(1).replace(/\.0$/, '') : n.toFixed(2).replace(/0$/, '').replace(/\.0$/, '');
}

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/** Era decides the renderer (PRD-DTM-04): one timeline, different views. */
export type Era = 'cosmic' | 'geologic' | 'prehistory' | 'history';

export function eraOf(t: Year): Era {
  if (t < EARTH_FORMS) return 'cosmic';
  if (t < PRESENT - 3e6) return 'geologic';
  if (t < -3400) return 'prehistory';
  return 'history';
}
