import { daysInMonth, fromCalendar, toCalendar, type Interval, type Year } from './calendar';

/**
 * Precision is stored as a span in years (`precisionYears`). These are the exact values used,
 * so equality comparisons are safe. Sub-day precisions all store as one day (design 3.2).
 */
export const PRECISION = {
  day: 1 / 365.2425,
  month: 1 / 12,
  year: 1,
  decade: 10,
  century: 100,
  millennium: 1e3,
  tenThousandYears: 1e4,
  hundredThousandYears: 1e5,
  millionYears: 1e6,
  tenMillionYears: 1e7,
  hundredMillionYears: 1e8,
  billionYears: 1e9,
} as const;

/** Wikidata timePrecision 0..14 to precisionYears. */
export function precisionFromWikidata(p: number): number {
  if (!Number.isInteger(p) || p < 0 || p > 14) throw new RangeError(`Wikidata precision out of range: ${p}`);
  if (p >= 11) return PRECISION.day;
  if (p === 10) return PRECISION.month;
  return 10 ** (9 - p);
}

/**
 * The interval a value of a given precision covers.
 *
 * - day, month: that calendar day or month.
 * - year: [Y, Y+1).
 * - decade: [10k, 10k+10).
 * - century, millennium: ordinal buckets. The Nth century CE is [100(N-1)+1, 100N+1);
 *   Wikidata writes the 15th century as 1401 or 1500, both giving [1401, 1501).
 *   BCE uses the BCE ordinal: 100 BCE (-99) is in the 1st century BCE, [-99, 1).
 * - 10 thousand years and coarser: centred on the value.
 */
export function bucketOf(value: Year, precisionYears: number): Interval {
  if (precisionYears <= PRECISION.day) {
    const { year, month, day } = toCalendar(value);
    return { start: fromCalendar(year, month, day), end: nextDay(year, month, day) };
  }
  if (precisionYears <= PRECISION.month) {
    const { year, month } = toCalendar(value);
    const start = fromCalendar(year, month, 1);
    const end = month === 12 ? year + 1 : fromCalendar(year, month + 1, 1);
    return { start, end };
  }
  const y = Math.floor(value);
  if (precisionYears === PRECISION.year) return { start: y, end: y + 1 };
  if (precisionYears === PRECISION.decade) {
    const start = Math.floor(y / 10) * 10;
    return { start, end: start + 10 };
  }
  if (precisionYears === PRECISION.century || precisionYears === PRECISION.millennium) {
    const size = precisionYears;
    if (y >= 1) {
      const n = Math.ceil(y / size);
      return { start: size * (n - 1) + 1, end: size * n + 1 };
    }
    const bce = 1 - y; // 0 -> 1 BCE, -99 -> 100 BCE
    const n = Math.ceil(bce / size);
    return { start: -size * n + 1, end: -size * (n - 1) + 1 };
  }
  return { start: value - precisionYears / 2, end: value + precisionYears / 2 };
}

function nextDay(year: number, month: number, day: number): Year {
  if (day < daysInMonth(year, month)) return fromCalendar(year, month, day + 1);
  if (month < 12) return fromCalendar(year, month + 1, 1);
  return year + 1;
}
