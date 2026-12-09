import { PRESENT, type Year } from './calendar';
import type { Lang } from './format';

const DEEP_UNITS: [RegExp, number][] = [
  [/^(ga|miliardi di anni fa|miliardo di anni fa|billion years ago)$/, 1e9],
  [/^(ma|milioni di anni fa|milione di anni fa|million years ago)$/, 1e6],
  [/^(ka|mila anni fa|thousand years ago)$/, 1e3],
];
const BCE = /^(b\.?\s?c\.?(\s?e\.?)?|a\.?\s?c\.?)$/;
const CE = /^(c\.?\s?e\.?|a\.?\s?d\.?|d\.?\s?c\.?)$/;

/**
 * Parse a typed date. Numbers use the active language's separators: in Italian `1.500` is 1500
 * and `4,5` is 4.5; in English `1,500` is 1500 and `4.5` is 4.5. Era words and deep-time units
 * are accepted in both languages. Returns null when the text is not a date.
 * Radiocarbon "BP" and free "N years ago" forms are out of scope for typed input.
 */
export function parse(text: string, lang: Lang): Year | null {
  const m = /^(-?)\s*(\d[\d.,]*)\s*(.*)$/.exec(text.trim().toLowerCase());
  if (!m) return null;
  const value = parseNumber(m[2], lang);
  if (value === null) return null;
  const sign = m[1] === '-' ? -1 : 1;
  const suffix = m[3].trim();

  for (const [re, mult] of DEEP_UNITS) if (re.test(suffix)) return sign === -1 ? null : PRESENT - value * mult;
  if (!Number.isInteger(value)) return null;
  if (suffix === '') return sign * value || 0;
  if (sign === -1) return null;
  if (BCE.test(suffix)) return value >= 1 ? 1 - value : null;
  if (CE.test(suffix)) return value >= 1 ? value : null;
  return null;
}

function parseNumber(raw: string, lang: Lang): number | null {
  const [group, decimal] = lang === 'it' ? ['.', ','] : [',', '.'];
  if (raw.split(decimal).length > 2 || raw.endsWith(decimal) || raw.endsWith(group)) return null;
  const [intPart, frac = ''] = raw.split(decimal);
  const groups = intPart.split(group);
  // Grouping must look like 1.500 / 1,500,000: first group 1-3 digits, then groups of exactly 3.
  if (groups.length > 1 && (!/^\d{1,3}$/.test(groups[0]) || groups.slice(1).some((g) => !/^\d{3}$/.test(g)))) return null;
  if (!/^\d*$/.test(frac)) return null;
  const n = Number(groups.join('') + (frac ? `.${frac}` : ''));
  return Number.isFinite(n) ? n : null;
}
