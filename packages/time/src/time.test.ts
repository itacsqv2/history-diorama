import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BIG_BANG, bucketOf, EARTH_FORMS, format, fromCalendar, fromYearsAgo, intersects, parse,
  PRECISION, precisionFromWikidata, precisionNote, PRESENT, toCalendar, type Lang,
} from './index';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = <T>(name: string): T => JSON.parse(readFileSync(join(here, '..', 'fixtures', name), 'utf8')) as T;
type PrecisionName = keyof typeof PRECISION;

describe('calendar dates round-trip exactly (AC-8, INV-2)', () => {
  const cases = fixture<{ date: [number, number, number]; dayOfYear: number; daysInYear: number }[]>('calendar.json');
  it.each(cases)('$date', ({ date: [y, m, d], dayOfYear, daysInYear }) => {
    const value = fromCalendar(y, m, d);
    expect(value).toBe(y + (dayOfYear - 1) / daysInYear);
    expect(toCalendar(value)).toEqual({ year: y, month: m, day: d });
  });

  it('round-trips every day of a common and a leap year', () => {
    for (const y of [1500, 1600, -99]) {
      for (let m = 1; m <= 12; m++) {
        for (let d = 1; d <= 28; d++) expect(toCalendar(fromCalendar(y, m, d))).toEqual({ year: y, month: m, day: d });
      }
    }
  });

  it('rejects impossible dates', () => {
    expect(() => fromCalendar(1500, 2, 29)).toThrow(RangeError);
    expect(() => fromCalendar(1500, 13, 1)).toThrow(RangeError);
  });
});

describe('coarse values cover their whole bucket (AC-8)', () => {
  const cases = fixture<{ value: number; precision: PrecisionName; start: number; end: number }[]>('buckets.json');
  it.each(cases)('$value at $precision', ({ value, precision, start, end }) => {
    expect(bucketOf(value, PRECISION[precision])).toEqual({ start, end });
  });

  it('month and day buckets are calendar months and days', () => {
    expect(bucketOf(fromCalendar(1500, 2, 10), PRECISION.month)).toEqual({ start: fromCalendar(1500, 2, 1), end: fromCalendar(1500, 3, 1) });
    expect(bucketOf(fromCalendar(1500, 12, 31), PRECISION.day)).toEqual({ start: fromCalendar(1500, 12, 31), end: 1501 });
  });
});

describe('Wikidata precision maps to a span in years', () => {
  const cases = fixture<{ wikidata: number; precision: PrecisionName }[]>('precision.json');
  it.each(cases)('$wikidata -> $precision', ({ wikidata, precision }) => {
    expect(precisionFromWikidata(wikidata)).toBe(PRECISION[precision]);
  });
  it('rejects values outside 0..14', () => {
    expect(() => precisionFromWikidata(15)).toThrow(RangeError);
  });
});

describe('formatting in English and Italian (AC-34)', () => {
  const cases = fixture<{ year?: number; date?: [number, number, number]; precision: PrecisionName; en: string; it: string }[]>('format.json');
  it.each(cases)('$en / $it', (c) => {
    const value = c.date ? fromCalendar(...c.date) : c.year!;
    for (const lang of ['en', 'it'] as Lang[]) expect(format(value, PRECISION[c.precision], lang)).toBe(c[lang]);
  });

  it('writes the precision note in both languages', () => {
    expect(precisionNote(PRECISION.decade, 'en')).toBe('dated only to the decade');
    expect(precisionNote(PRECISION.decade, 'it')).toBe('datato solo al decennio');
    expect(precisionNote(PRECISION.year, 'it')).toBe("datato solo all'anno");
    expect(precisionNote(PRECISION.millionYears, 'en')).toBe('dated only to within 1 million years');
    expect(precisionNote(PRECISION.tenThousandYears, 'it')).toBe('datato solo entro 10 mila anni');
    expect(precisionNote(PRECISION.day, 'en')).toBeNull();
  });
});

describe('parsing uses the active language separators (AC-34)', () => {
  const cases = fixture<{ text: string; lang: Lang; year: number | null }[]>('parse.json');
  it.each(cases)('"$text" ($lang)', ({ text, lang, year }) => {
    expect(parse(text, lang)).toBe(year);
  });
});

describe('deep time shares the same axis', () => {
  it('anchors present at 2000 and converts BP from 1950', () => {
    expect(PRESENT).toBe(2000);
    expect(EARTH_FORMS).toBe(2000 - 4.54e9);
    expect(BIG_BANG).toBe(2000 - 13.787e9);
    expect(fromYearsAgo(1000, 1950)).toBe(950);
    expect(fromYearsAgo(1000, 2000)).toBe(1000);
  });
  it('intersects half-open intervals', () => {
    expect(intersects({ start: 1401, end: 1501 }, { start: 1500, end: 1501 })).toBe(true);
    expect(intersects({ start: 1401, end: 1501 }, { start: 1501, end: 1600 })).toBe(false);
  });
});

describe('INV-2: JS Date is forbidden in packages/time', () => {
  it('oxlint rejects a file that uses Date', () => {
    const root = resolve(here, '../../..');
    const probe = join(here, '__lint_probe_date.ts');
    writeFileSync(probe, 'export const now = Date.now();\n');
    const bin = join(dirname(createRequire(import.meta.url).resolve('oxlint/package.json')), 'bin', 'oxlint');
    try {
      let failed = false;
      try {
        execFileSync(process.execPath, [bin, '--deny-warnings', probe], { cwd: root, stdio: 'pipe' });
      } catch (e) {
        failed = true;
        expect(String((e as { stdout: Buffer }).stdout)).toContain('INV-2');
      }
      expect(failed).toBe(true);
    } finally {
      rmSync(probe, { force: true });
    }
  });
});
