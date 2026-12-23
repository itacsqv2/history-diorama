import { scaleLinear, scaleLog } from 'd3-scale';
import {
  BIG_BANG,
  daysInMonth,
  EARTH_FORMS,
  fromCalendar,
  HISTORY_START,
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

/**
 * The axis runs from the Big Bang to 1 January of the year after the build: `__AXIS_END_YEAR__`
 * is set by `app/vite.config.ts` at build time (and fixed by `vitest.config.ts` in tests).
 */
export const TIMELINE_START: Year = BIG_BANG;
export const TIMELINE_END: Year = __AXIS_END_YEAR__;

/** Narrowest window anywhere: two days. Widest: the whole axis. */
export const MIN_SPAN = 2 * PRECISION.day;
export const MAX_SPAN = TIMELINE_END - TIMELINE_START;

/** The end of the borders data: the last of `BOUNDARIES` in `pipeline/polities/era.py`. From here on the map has no borders. */
export const BORDERS_END: Year = 2025;

/** Opening view (design 2): the last day the borders cover, 31 December 2024, with a 200-year window. */
export const DEFAULT_T: Year = fromCalendar(BORDERS_END - 1, 12, 31);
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

/**
 * The finest step a "years ago" label can show at a given age. `format` writes at most one
 * decimal of thousands or millions and two of billions, so two ticks closer than this read the same.
 */
export function labelStepAt(age: number): number {
  if (age >= 1e9) return 1e7;
  if (age >= 1e6) return 1e5;
  if (age >= 1e4) return 100;
  return 0;
}

/**
 * The narrowest window at a date. Two days in history; in deep time a tenth of the age's order
 * of magnitude, and at least ten label steps, so the ticks and the date readout stay distinct
 * and dragging always changes what the reader sees: 1 billion years at the Big Bang,
 * 100 million at 1 Ga, 1 million at 66 Ma, 1,000 years at 10 ka.
 */
export function minSpanAt(t: Year): number {
  const age = PRESENT - t;
  const magnitude = age >= 1e4 ? 10 ** Math.floor(Math.log10(age)) / 10 : 0;
  return Math.max(MIN_SPAN, magnitude, 10 * labelStepAt(age));
}

/** A valid view: the date on the axis, the window between the narrowest at that date and the whole axis. */
export function clampView(t: Year, span: number): { t: Year; span: number } {
  const ct = clampTime(t);
  return { t: ct, span: Math.min(MAX_SPAN, Math.max(minSpanAt(ct), span)) };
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
 * Band boundaries, the spike's values. Universe age 13.797 Ga (Planck 2018) and Earth 4.54 Ga
 * come from `@diorama/time`. The base of the Cambrian (538.8 Ma) and the K–Pg boundary (66.0 Ma)
 * are from the ICS International Chronostratigraphic Chart. Prehistory starts with the earliest
 * Homo sapiens fossils (about 300 ka, Jebel Irhoud) and history with writing, 3400 BCE.
 */
export const ERA_BANDS: Readonly<Record<Era, Interval>> = {
  cosmos: { start: BIG_BANG, end: EARTH_FORMS },
  precambrian: { start: EARTH_FORMS, end: PRESENT - 538.8e6 },
  paleoMesozoic: { start: PRESENT - 538.8e6, end: PRESENT - 66e6 },
  cenozoic: { start: PRESENT - 66e6, end: PRESENT - 300e3 },
  prehistory: { start: PRESENT - 300e3, end: HISTORY_START },
  history: { start: HISTORY_START, end: TIMELINE_END },
};

/** Every era band is at least this wide, the WCAG 2.2 minimum target size (SC 2.5.8). */
export const MIN_BAND_PX = 24;

/** Overview position of a date on an undistorted log scale of age, from 0 (Big Bang) to 1 (end). */
const logScale = scaleLog()
  .domain([TIMELINE_END + 1 - TIMELINE_START, 1])
  .range([0, 1])
  .clamp(true);
const logX = (t: Year) => logScale(TIMELINE_END + 1 - clampTime(t));
const logT = (x: number) => clampTime(TIMELINE_END + 1 - logScale.invert(x));

/**
 * Pixel extent of each band on an overview `width` px wide. Bands follow a log scale of age, so
 * 13.8 Ga, 66 Ma and 1500 CE all get room. A band narrower than MIN_BAND_PX is widened to it,
 * and the other bands shrink in proportion.
 */
export function overviewBands(width: number): Readonly<Record<Era, { left: number; right: number }>> {
  const natural = ERAS.map((era) => logX(ERA_BANDS[era].end) - logX(ERA_BANDS[era].start));
  const small = natural.map((n) => n * width < MIN_BAND_PX);
  const fixed = small.filter(Boolean).length * MIN_BAND_PX;
  const rest = natural.reduce((sum, n, i) => (small[i] ? sum : sum + n), 0);
  const scale = Math.max(0, width - fixed) / rest;
  const out = {} as Record<Era, { left: number; right: number }>;
  let left = 0;
  ERAS.forEach((era, i) => {
    const w = small[i] ? Math.min(MIN_BAND_PX, width / ERAS.length) : natural[i] * scale;
    out[era] = { left, right: left + w };
    left += w;
  });
  return out;
}

/** Overview position of a date: log scale of age within its band. */
export function overviewX(t: Year, width: number): number {
  const ct = clampTime(t);
  const bands = overviewBands(width);
  const era = ERAS.find((e) => ct < ERA_BANDS[e].end) ?? 'history';
  const { start, end } = ERA_BANDS[era];
  const f = (logX(ct) - logX(start)) / (logX(end) - logX(start));
  return bands[era].left + f * (bands[era].right - bands[era].left);
}

/** The date at an overview position; the inverse of `overviewX`. */
export function overviewT(x: number, width: number): Year {
  const bands = overviewBands(width);
  const era = ERAS.find((e) => x < bands[e].right) ?? 'history';
  const { left, right } = bands[era];
  const f = Math.min(1, Math.max(0, (x - left) / (right - left)));
  const { start, end } = ERA_BANDS[era];
  return logT(logX(start) + f * (logX(end) - logX(start)));
}

/** The window opened by a jump from the overview: 40% of the age of the target. */
export function overviewSpan(t: Year): number {
  return clampView(t, (TIMELINE_END - t) * 0.4).span;
}

/** The era band that holds `t`: the band whose end is the first one after it. */
export function eraAt(t: Year): Era {
  return ERAS.find((era) => t < ERA_BANDS[era].end) ?? 'history';
}

/**
 * The window width after the reader types a date (#249). A date in another era than the current one opens that era's
 * default window, as a click on the era bar does (`overviewSpan`); a date in the same era keeps the width.
 */
export function typedSpan(from: Year, span: number, typed: Year): number {
  return eraAt(typed) === eraAt(from) ? span : overviewSpan(typed);
}

/** The point of a band a keyboard jump lands on: the middle of its log-age range. */
export function eraTarget(era: Era): Year {
  const { start, end } = ERA_BANDS[era];
  return logT((logX(start) + logX(end)) / 2);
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
  let ticks: Tick[];
  if (span / n >= 1) ticks = yearTicks(start, end, n, labelStepAt(PRESENT - start));
  else if (span / n >= 1 / 12) ticks = monthTicks(start, end, n);
  else ticks = dayTicks(start, end, n);
  return ticks.filter((tick) => tick.value >= TIMELINE_START && tick.value <= TIMELINE_END);
}

function stepOf(ticks: number[], fallback: number): number {
  return ticks.length > 1 ? ticks[1] - ticks[0] : fallback;
}

/** Year ticks no closer than `minStep`, the finest step the oldest label in the window can show. */
function yearTicks(start: Year, end: Year, count: number, minStep: number): Tick[] {
  let n = count;
  while (n > 1 && stepOf(scaleLinear().domain([start, end]).ticks(n), end - start) < minStep) n--;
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
