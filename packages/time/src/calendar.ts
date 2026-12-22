/**
 * The DIORAMA time axis (design 3.2, INV-2).
 *
 * Every instant is one float64 astronomical decimal year: 1 CE = 1, 1 BCE = 0, 100 BCE = -99.
 * Deep time uses the same axis with "present" fixed at 2000.0, so 66 Ma is 2000 - 66e6.
 * Calendar dates are proleptic Gregorian. JS Date is never used here (lint-enforced).
 */

export type Year = number;

/** Half-open interval [start, end). */
export interface Interval {
  start: Year;
  end: Year;
}

export const PRESENT: Year = 2000;
/** The age of the universe, 13.797 Gyr: Planck 2018 Table 2, column TT,TE,EE+lowE+lensing, the same value as `cosmos/epochs.json` (#196, #198). */
export const BIG_BANG: Year = PRESENT - 13.797e9;
export const EARTH_FORMS: Year = PRESENT - 4.54e9;
/** Where history with writing starts, 3400 BCE (astronomical year -3399). Events and polities begin here; before it the map shows reconstructions or nothing. */
export const HISTORY_START: Year = 1 - 3400;

/** "Years ago" conventions: 2000 for most sources, 1950 for radiocarbon BP. */
export type Epoch = 2000 | 1950;

export function fromYearsAgo(yearsAgo: number, epoch: Epoch): Year {
  return epoch - yearsAgo;
}

export function intersects(a: Interval, b: Interval): boolean {
  return a.start < b.end && b.start < a.end;
}

export function isLeapYear(year: number): boolean {
  return mod(year, 4) === 0 && (mod(year, 100) !== 0 || mod(year, 400) === 0);
}

export function daysInYear(year: number): number {
  return isLeapYear(year) ? 366 : 365;
}

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function daysInMonth(year: number, month: number): number {
  return month === 2 && isLeapYear(year) ? 29 : MONTH_DAYS[month - 1];
}

/** Calendar date (month and day are 1-based) to decimal year: year + (dayOfYear - 1) / daysInYear. */
export function fromCalendar(year: number, month = 1, day = 1): Year {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day) || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    throw new RangeError(`Invalid calendar date ${year}-${month}-${day}`);
  }
  let dayOfYear = day;
  for (let m = 1; m < month; m++) dayOfYear += daysInMonth(year, m);
  return year + (dayOfYear - 1) / daysInYear(year);
}

export interface CalendarDate {
  year: number;
  month: number;
  day: number;
}

/** Exact inverse of fromCalendar for any value it produced; other values round down to their day. */
export function toCalendar(value: Year): CalendarDate {
  const year = Math.floor(value);
  const days = daysInYear(year);
  // The epsilon absorbs float error so that a value built from day N never reads back as day N - 1.
  let dayOfYear = Math.min(days, Math.floor((value - year) * days + 1e-6) + 1);
  let month = 1;
  while (dayOfYear > daysInMonth(year, month)) {
    dayOfYear -= daysInMonth(year, month);
    month++;
  }
  return { year, month, day: dayOfYear };
}

function mod(a: number, n: number): number {
  return ((a % n) + n) % n;
}
