import { PRESENT, toCalendar, type Year } from './calendar';
import { bucketOf, PRECISION } from './precision';

export type Lang = 'en' | 'it';

const WORDS = {
  en: {
    bce: 'BCE',
    ce: 'CE',
    century: 'century',
    millennium: 'millennium',
    billion: ['billion years ago', 'billion years ago'],
    million: ['million years ago', 'million years ago'],
    thousand: ['thousand years ago', 'thousand years ago'],
    spanBillion: ['billion years', 'billion years'],
    spanMillion: ['million years', 'million years'],
    spanThousand: ['thousand years', 'thousand years'],
    /** Short units for the phone axis: 4.5 Ga, 610 Ma, 12 ka. */
    shortBillion: ['Ga', 'Ga'],
    shortMillion: ['Ma', 'Ma'],
    shortThousand: ['ka', 'ka'],
    only: (unit: string) => `dated only to the ${unit}`,
    within: (span: string) => `dated only to within ${span}`,
    units: { month: 'month', year: 'year', decade: 'decade', century: 'century', millennium: 'millennium' },
  },
  it: {
    bce: 'a.C.',
    ce: 'd.C.',
    century: 'secolo',
    millennium: 'millennio',
    billion: ['miliardo di anni fa', 'miliardi di anni fa'],
    million: ['milione di anni fa', 'milioni di anni fa'],
    thousand: ['mila anni fa', 'mila anni fa'],
    spanBillion: ['miliardo di anni', 'miliardi di anni'],
    spanMillion: ['milione di anni', 'milioni di anni'],
    spanThousand: ['mila anni', 'mila anni'],
    shortBillion: ['Ga fa', 'Ga fa'],
    shortMillion: ['Ma fa', 'Ma fa'],
    shortThousand: ['ka fa', 'ka fa'],
    only: (unit: string) => `datato solo ${unit}`,
    within: (span: string) => `datato solo entro ${span}`,
    units: { month: 'al mese', year: "all'anno", decade: 'al decennio', century: 'al secolo', millennium: 'al millennio' },
  },
} as const;

/** Values 10,000 or more years ago (after rounding to their precision) are written as "years ago". */
const DEEP_THRESHOLD = 1e4;

/** True when a value is shown in "years ago" form rather than as a calendar year. */
export function isDeepTime(year: Year, precisionYears: number): boolean {
  const age = PRESENT - year;
  return age >= DEEP_THRESHOLD || roundTo(age, precisionYears) >= DEEP_THRESHOLD;
}

/**
 * Age rounded to its precision, but never to zero: when the precision is coarser than the age,
 * round to the age's own order of magnitude instead (400,000 years at 1 Ma precision stays 400,000).
 */
function ageStep(age: number, precisionYears: number): number {
  return age > 0 ? Math.min(precisionYears, 10 ** Math.floor(Math.log10(age))) : precisionYears;
}

/**
 * A date written no more precisely than its source (AC-8, AC-34). With `short`, a deep-time date uses the short
 * units of the phone axis ("610 Ma", "610 Ma fa"); every other date is written the same.
 */
export function format(year: Year, precisionYears: number, lang: Lang, short = false): string {
  const w = WORDS[lang];
  if (isDeepTime(year, precisionYears)) {
    const age = PRESENT - year;
    const step = ageStep(age, precisionYears);
    return short
      ? magnitude(roundTo(age, step), step, precisionYears, lang, w.shortBillion, w.shortMillion, w.shortThousand)
      : magnitude(roundTo(age, step), step, precisionYears, lang, w.billion, w.million, w.thousand);
  }
  // A coarse deep-time precision on a recent value is written as its millennium.
  if (precisionYears > PRECISION.millennium) precisionYears = PRECISION.millennium;

  if (precisionYears === PRECISION.century || precisionYears === PRECISION.millennium) {
    const { start } = bucketOf(year, precisionYears);
    const bce = start < 1;
    const n = bce ? Math.round((1 - start) / precisionYears) : Math.round((start - 1) / precisionYears) + 1;
    const unit = precisionYears === PRECISION.century ? w.century : w.millennium;
    const label = lang === 'en' ? `${ordinal(n)} ${unit}` : `${roman(n)} ${unit}`;
    return bce ? `${label} ${w.bce}` : label;
  }
  if (precisionYears === PRECISION.decade) {
    const { start } = bucketOf(year, precisionYears);
    if (start >= 1) return lang === 'en' ? `${start}s` : `${start}–${start + 9}`;
    if (start === 0) return `1 ${w.bce}–9 ${w.ce}`;
    return `${1 - start}–${1 - (start + 9)} ${w.bce}`;
  }
  const y = Math.floor(year);
  if (precisionYears >= PRECISION.year) return yearLabel(y, lang);

  const { month, day } = toCalendar(year);
  const name = monthName(month, lang);
  if (precisionYears >= PRECISION.month) return `${name} ${yearLabel(y, lang)}`;
  return `${day} ${name} ${yearLabel(y, lang)}`;
}

/** The note shown next to a coarse date, or null for day precision. */
export function precisionNote(precisionYears: number, lang: Lang): string | null {
  const w = WORDS[lang];
  if (precisionYears <= PRECISION.day) return null;
  if (precisionYears <= PRECISION.month) return w.only(w.units.month);
  if (precisionYears === PRECISION.year) return w.only(w.units.year);
  if (precisionYears === PRECISION.decade) return w.only(w.units.decade);
  if (precisionYears === PRECISION.century) return w.only(w.units.century);
  if (precisionYears === PRECISION.millennium) return w.only(w.units.millennium);
  return w.within(magnitude(precisionYears, precisionYears, precisionYears, lang, w.spanBillion, w.spanMillion, w.spanThousand));
}

/** 44 BCE / 44 a.C., 79 CE / 79 d.C., 1500. Never grouped: "1500", not "1.500". */
export function yearLabel(y: number, lang: Lang): string {
  const w = WORDS[lang];
  if (y <= 0) return `${1 - y} ${w.bce}`;
  if (y < 1000) return `${y} ${w.ce}`;
  return String(y);
}

/**
 * `years` must already be rounded to `step`. The unit comes from the larger of the value and its precision,
 * so 999,950 at 100 ka reads "1 million" and 400,000 at 1 Ma reads "0.4 million": the unit itself
 * shows how coarse the date is. Decimals never exceed the precision, and are capped at 1 for
 * thousand and million and 2 for billion so that year-precise deep dates stay readable.
 */
function magnitude(
  years: number,
  step: number,
  precisionYears: number,
  lang: Lang,
  billion: readonly string[],
  million: readonly string[],
  thousand: readonly string[],
): string {
  const units: [number, readonly string[]][] = [[1e3, thousand], [1e6, million], [1e9, billion]];
  // The unit shows how coarse the date is (400,000 at 1 Ma reads 0.4 million), but follows the
  // precision only up to ten times the age, so a far coarser precision cannot shrink the value to 0.
  const scale = Math.max(years, Math.min(precisionYears, years * 10));
  let i = scale >= 1e9 ? 2 : scale >= 1e6 ? 1 : 0;
  let shown = displayValue(years, step, units[i][0]);
  // The display rounding can overflow (999,950 years at year precision is 1000.0 thousand): move up.
  while (shown >= 1000 && i < 2) shown = displayValue(years, step, units[++i][0]);
  // A precision far coarser than the age can round the value to 0: move down until it is not.
  while (shown === 0 && i > 0 && years > 0) shown = displayValue(years, step, units[--i][0]);
  const words = units[i][1];
  const text = new Intl.NumberFormat(lang, { maximumFractionDigits: 3 }).format(shown);
  return `${text} ${text === '1' ? words[0] : words[1]}`;
}

/** Value in the given unit, rounded to the decimals the rounding step allows (capped at 1, or 2 for billions). */
function displayValue(years: number, step: number, unit: number): number {
  const cap = unit === 1e9 ? 2 : 1;
  const digits = Math.min(cap, Math.max(0, Math.ceil(Math.log10(unit / Math.max(step, 1)) - 1e-9)));
  const f = 10 ** digits;
  return Math.round((years / unit) * f) / f;
}

function roundTo(value: number, step: number): number {
  return step > 1 ? Math.round(value / step) * step : value;
}

const MONTH_START_1970 = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];

/** Month name from Intl on a fixed reference instant (15th of the month, 1970), never from the event. */
function monthName(month: number, lang: Lang): string {
  const msPerDay = 86_400_000;
  return new Intl.DateTimeFormat(lang, { month: 'long', timeZone: 'UTC' }).format((MONTH_START_1970[month - 1] + 14) * msPerDay);
}

function ordinal(n: number): string {
  const suffix = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (suffix[(v - 20) % 10] || suffix[v] || suffix[0]);
}

function roman(n: number): string {
  const table: [number, string][] = [
    [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'],
    [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
  ];
  let out = '';
  for (const [v, s] of table) while (n >= v) { out += s; n -= v; }
  return out;
}
