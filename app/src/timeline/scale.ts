import { scaleLinear, scaleLog } from 'd3-scale';
import {
  BIG_BANG,
  daysInMonth,
  EARTH_FORMS,
  fromCalendar,
  PRECISION,
  PRESENT,
  toCalendar,
  type Interval,
  type Year,
} from '@diorama/time';

/**
 * Timeline geometry (design 2, "Timeline"). Every value is an astronomical decimal year
 * from `@diorama/time` (INV-2); nothing here builds a JS Date.
 */

/** The axis runs from the Big Bang to 1 January 2027, the end of the current calendar year. */
export const TIMELINE_START: Year = BIG_BANG;
export const TIMELINE_END: Year = 2027;

/** Narrowest window: two days. Widest: the whole axis. */
export const MIN_SPAN = 2 * PRECISION.day;
export const MAX_SPAN = TIMELINE_END - TIMELINE_START;

/** Opening view (design 2): 1500 CE with a 200-year window. */
export const DEFAULT_T: Year = 1500;
export const DEFAULT_SPAN = 200;

/** The focus window is 1/20 of the window; play moves 1/12 of the window per second. */
export const FOCUS_FRACTION = 1 / 20;
export const PLAY_FRACTION_PER_SECOND = 1 / 12;

export function clampTime(t: Year): Year {
  return Math.min(TIMELINE_END, Math.max(TIMELINE_START, t));
}

export function clampSpan(span: number): number {
  return Math.min(MAX_SPAN, Math.max(MIN_SPAN, span));
}

/** The visible window, centred on the needle. */
export function windowOf(t: Year, span: number): Interval {
  return { start: t - span / 2, end: t + span / 2 };
}

/** The focus window: the slice of time whose events are on the map. */
export function focusOf(t: Year, span: number): Interval {
  return windowOf(t, span * FOCUS_FRACTION);
}

export const RESOLUTIONS = ['eons', 'periods', 'millennia', 'centuries', 'decades', 'years', 'months', 'days'] as const;
export type Resolution = (typeof RESOLUTIONS)[number];

/** The resolution label for a window width, for example "viewing decades" for 200 years. */
export function resolutionOf(span: number): Resolution {
  if (span >= 1e9) return 'eons';
  if (span >= 1e7) return 'periods';
  if (span >= 1e4) return 'millennia';
  if (span >= 500) return 'centuries';
  if (span >= 50) return 'decades';
  if (span >= 2) return 'years';
  if (span >= 0.2) return 'months';
  return 'days';
}

const LADDER = Object.values(PRECISION).sort((a, b) => a - b);

/** Largest stored precision not coarser than `years`, never finer than a day. */
function precisionAtMost(years: number): number {
  let p: number = PRECISION.day;
  for (const step of LADDER) if (step <= years) p = step;
  return p;
}

/**
 * The precision the current date is written at: about 1/100 of the window. A 200-year window
 * shows the year, a 10-year window the month, a 1-year window the day, 1 million years the
 * nearest ten thousand years.
 */
export function displayPrecision(span: number): number {
  return precisionAtMost(span / 100);
}

/** Era bands on the overview (design 2). */
export const ERAS = ['cosmos', 'precambrian', 'paleoMesozoic', 'cenozoic', 'prehistory', 'history'] as const;
export type Era = (typeof ERAS)[number];

/**
 * Band boundaries, the spike's values. Universe age 13.787 Ga (Planck 2018) and Earth 4.54 Ga
 * come from `@diorama/time`. The base of the Cambrian (538.8 Ma) and the K–Pg boundary (66.0 Ma)
 * are from the ICS International Chronostratigraphic Chart. Prehistory starts with the earliest
 * Homo sapiens fossils (about 300 ka, Jebel Irhoud) and history with writing, 3400 BCE.
 */
export const ERA_BANDS: Readonly<Record<Era, Interval>> = {
  cosmos: { start: BIG_BANG, end: EARTH_FORMS },
  precambrian: { start: EARTH_FORMS, end: PRESENT - 538.8e6 },
  paleoMesozoic: { start: PRESENT - 538.8e6, end: PRESENT - 66e6 },
  cenozoic: { start: PRESENT - 66e6, end: PRESENT - 300e3 },
  prehistory: { start: PRESENT - 300e3, end: 1 - 3400 },
  history: { start: 1 - 3400, end: TIMELINE_END },
};

/**
 * The overview strip is a log scale of age, counted from one year after the end of the axis,
 * so 13.8 Ga, 66 Ma and 1500 CE all get room. 0 is the Big Bang, `width` is the end.
 */
function overviewScale(width: number) {
  return scaleLog()
    .domain([TIMELINE_END + 1 - TIMELINE_START, 1])
    .range([0, width])
    .clamp(true);
}

export function overviewX(t: Year, width: number): number {
  return overviewScale(width)(TIMELINE_END + 1 - clampTime(t));
}

export function overviewT(x: number, width: number): Year {
  return clampTime(TIMELINE_END + 1 - overviewScale(width).invert(x));
}

/** The window opened by a jump from the overview: 40% of the age of the target. */
export function overviewSpan(t: Year): number {
  return clampSpan((TIMELINE_END - t) * 0.4);
}

/** The point of a band a keyboard jump lands on: its middle on the overview. */
export function eraTarget(era: Era): Year {
  const { start, end } = ERA_BANDS[era];
  return overviewT((overviewX(start, 1) + overviewX(end, 1)) / 2, 1);
}

/** Scale of the detail axis: the window maps to [0, width], the needle sits at width / 2. */
export function detailScale(t: Year, span: number, width: number) {
  const { start, end } = windowOf(t, span);
  return scaleLinear().domain([start, end]).range([0, width]);
}

/** An axis tick and the precision its label is written at. */
export interface Tick {
  value: Year;
  precision: number;
}

/**
 * Ticks for the detail axis, about `count` of them, on values a reader expects:
 * - round ages ("66 million years ago") for steps of 10,000 years or more;
 * - round historical years (500 BCE, not the astronomical -500, which is 501 BCE) for steps of a year or more;
 * - month or day starts for shorter windows.
 */
export function detailTicks(t: Year, span: number, count: number): Tick[] {
  const { start, end } = windowOf(t, span);
  const n = Math.max(2, Math.round(count));
  if (span / n >= 1) return yearTicks(start, end, n);
  if (span / n >= 1 / 12) return monthTicks(start, end, n);
  return dayTicks(start, end, n);
}

function stepOf(ticks: number[], fallback: number): number {
  return ticks.length > 1 ? ticks[1] - ticks[0] : fallback;
}

function yearTicks(start: Year, end: Year, n: number): Tick[] {
  const step = stepOf(scaleLinear().domain([start, end]).ticks(n), end - start);
  if (step >= 1e4) {
    // Round ages: tick at PRESENT - age.
    const ages = scaleLinear().domain([PRESENT - end, PRESENT - start]).ticks(n);
    const ageStep = stepOf(ages, step);
    return ages.map((age) => ({ value: PRESENT - age, precision: precisionAtMost(ageStep) })).reverse();
  }
  // Round historical years: h = y for CE, y - 1 for BCE, with no year 0.
  const toH = (y: number) => (y <= 0 ? y - 1 : y);
  const fromH = (h: number) => (h < 0 ? h + 1 : h);
  const hs = scaleLinear().domain([toH(start), toH(end)]).ticks(n);
  return hs
    .map((h) => Math.round(h))
    .filter((h) => h !== 0)
    .map((h) => ({ value: fromH(h), precision: PRECISION.year }));
}

function monthTicks(start: Year, end: Year, n: number): Tick[] {
  const months = (end - start) * 12;
  const every = [1, 2, 3, 6].find((k) => months / k <= n) ?? 6;
  const out: Tick[] = [];
  let { year, month } = toCalendar(start);
  for (let v = fromCalendar(year, month, 1); v <= end; ) {
    if (v >= start && (month - 1) % every === 0) out.push({ value: v, precision: PRECISION.month });
    month += 1;
    if (month > 12) [year, month] = [year + 1, 1];
    v = fromCalendar(year, month, 1);
  }
  return out;
}

function dayTicks(start: Year, end: Year, n: number): Tick[] {
  const days = (end - start) / PRECISION.day;
  const every = [1, 2, 5, 10].find((k) => days / k <= n) ?? 10;
  const out: Tick[] = [];
  let { year, month, day } = toCalendar(start);
  for (let v = fromCalendar(year, month, day); v <= end; ) {
    if (v >= start && (day - 1) % every === 0 && day + every <= daysInMonth(year, month) + 1) {
      out.push({ value: v, precision: PRECISION.day });
    }
    day += 1;
    if (day > daysInMonth(year, month)) {
      day = 1;
      month += 1;
      if (month > 12) [year, month] = [year + 1, 1];
    }
    v = fromCalendar(year, month, day);
  }
  return out;
}
