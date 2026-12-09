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
    only: (unit: string) => `datato solo ${unit}`,
    within: (span: string) => `datato solo entro ${span}`,
    units: { month: 'al mese', year: "all'anno", decade: 'al decennio', century: 'al secolo', millennium: 'al millennio' },
  },
} as const;

/** Values 10,000 or more years ago (after rounding to their precision) are written as "years ago". */
const DEEP_THRESHOLD = 1e4;

/** True when a value is shown in "years ago" form rather than as a calendar year. */
export function isDeepTime(year: Year, precisionYears: number): boolean {
  return roundTo(PRESENT - year, precisionYears) >= DEEP_THRESHOLD;
}

/** A date written no more precisely than its source (AC-8, AC-34). */
export function format(year: Year, precisionYears: number, lang: Lang): string {
  const w = WORDS[lang];
  if (isDeepTime(year, precisionYears)) {
    return magnitude(roundTo(PRESENT - year, precisionYears), precisionYears, lang, w.billion, w.million, w.thousand);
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
  return w.within(magnitude(precisionYears, precisionYears, lang, w.spanBillion, w.spanMillion, w.spanThousand));
}

/** 44 BCE / 44 a.C., 79 CE / 79 d.C., 1500. Never grouped: "1500", not "1.500". */
export function yearLabel(y: number, lang: Lang): string {
  const w = WORDS[lang];
  if (y <= 0) return `${1 - y} ${w.bce}`;
  if (y < 1000) return `${y} ${w.ce}`;
  return String(y);
}

/**
 * `years` must already be rounded to the precision. The unit is chosen from the rounded value,
 * so 999,950 at 100 ka precision reads "1 million", and the decimals never exceed the precision.
 */
function magnitude(
  years: number,
  precisionYears: number,
  lang: Lang,
  billion: readonly string[],
  million: readonly string[],
  thousand: readonly string[],
): string {
  const [unit, words] = years >= 1e9 ? [1e9, billion] : years >= 1e6 ? [1e6, million] : [1e3, thousand];
  const digits = Math.min(3, Math.max(0, Math.ceil(Math.log10(unit / Math.max(precisionYears, 1)) - 1e-9)));
  const text = new Intl.NumberFormat(lang, { maximumFractionDigits: digits }).format(years / unit);
  return `${text} ${text === '1' ? words[0] : words[1]}`;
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
