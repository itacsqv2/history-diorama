import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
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
type Ymd = [number, number, number];

describe('the shared precision table matches the module', () => {
  it('fixtures/precisions.json equals PRECISION, so Python reads the same numbers', () => {
    expect(fixture<Record<string, number>>('precisions.json')).toEqual(PRECISION);
  });
});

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
    for (const bad of [[1500, 2, 29], [1500, 13, 1], [1500, 0, 1], [1500, 1, 0], [1500, 1.5, 1], [1500, 1, 1.5], [1500.5, 1, 1]] as Ymd[]) {
      expect(() => fromCalendar(...bad)).toThrow(RangeError);
    }
  });

  it('a value just below the next year reads as 31 December', () => {
    expect(toCalendar(1501 - 1e-12)).toEqual({ year: 1500, month: 12, day: 31 });
    expect(toCalendar(-1e-12)).toEqual({ year: -1, month: 12, day: 31 });
  });
});

describe('coarse values cover their whole bucket (AC-8)', () => {
  type Row = { value?: number; date?: Ymd; precision: PrecisionName; start?: number; end?: number; startDate?: Ymd; endDate?: Ymd };
  const cases = fixture<Row[]>('buckets.json');
  it.each(cases)('$value$date at $precision', (r) => {
    const value = r.date ? fromCalendar(...r.date) : r.value!;
    const start = r.startDate ? fromCalendar(...r.startDate) : r.start;
    const end = r.endDate ? fromCalendar(...r.endDate) : r.end;
    expect(bucketOf(value, PRECISION[r.precision])).toEqual({ start, end });
  });
});

describe('Wikidata precision maps to a span in years', () => {
  const cases = fixture<{ wikidata: number; precision: PrecisionName }[]>('precision.json');
  it.each(cases)('$wikidata -> $precision', ({ wikidata, precision }) => {
    expect(precisionFromWikidata(wikidata)).toBe(PRECISION[precision]);
  });
  it('rejects values outside 0..14', () => {
    for (const bad of [15, -1, 1.5]) expect(() => precisionFromWikidata(bad)).toThrow(RangeError);
  });
});

describe('formatting in English and Italian (AC-34)', () => {
  const cases = fixture<{ year?: number; date?: Ymd; precision: PrecisionName; en: string; it: string }[]>('format.json');
  it.each(cases)('$en / $it', (c) => {
    const value = c.date ? fromCalendar(...c.date) : c.year!;
    for (const lang of ['en', 'it'] as Lang[]) expect(format(value, PRECISION[c.precision], lang)).toBe(c[lang]);
  });

  it('writes deep-time dates with short units on request, in both languages', () => {
    const at = (ageYears: number) => 2000 - ageYears;
    expect(format(at(610e6), 5e6, 'en', true)).toBe('610 Ma');
    expect(format(at(610e6), 5e6, 'it', true)).toBe('610 Ma fa');
    expect(format(at(2.5e9), 5e8, 'en', true)).toBe('2.5 Ga');
    expect(format(at(2.5e9), 5e8, 'it', true)).toBe('2,5 Ga fa');
    expect(format(at(12e3), 1e3, 'en', true)).toBe('12 ka');
    expect(format(at(12e3), 1e3, 'it', true)).toBe('12 ka fa');
    // Rounding up to the next unit: a value just under the boundary reads as the next unit, not "1000".
    expect(format(at(999.9e3), 1e3, 'en', true)).toBe('1 Ma');
    expect(format(at(999.9e3), 1e3, 'it', true)).toBe('1 Ma fa');
    expect(format(at(999.9e3), 1e3, 'en')).toBe('1 million years ago');
    expect(format(at(999.95e6), 1e6, 'en', true)).toBe('1 Ga');
    expect(format(at(999.95e6), 1e6, 'it', true)).toBe('1 Ga fa');
    expect(format(at(999.95e6), 1e6, 'en')).toBe('1 billion years ago');
    expect(format(at(1000e6), 1e6, 'en', true)).toBe('1 Ga');
    expect(format(at(1000e6), 1e6, 'it', true)).toBe('1 Ga fa');
    expect(format(at(1000e6), 1e6, 'en')).toBe('1 billion years ago');
    expect(format(at(1000e6), 1e6, 'it')).toBe('1 miliardo di anni fa');
    // Unchanged: the long form is the default, and a calendar date has no short form.
    expect(format(at(610e6), 5e6, 'en')).toBe('610 million years ago');
    expect(format(1500, PRECISION.year, 'en', true)).toBe(format(1500, PRECISION.year, 'en'));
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
    expect(BIG_BANG).toBe(2000 - 13.797e9);
    expect(fromYearsAgo(1000, 1950)).toBe(950);
    expect(fromYearsAgo(1000, 2000)).toBe(1000);
  });
  it('intersects half-open intervals', () => {
    expect(intersects({ start: 1401, end: 1501 }, { start: 1500, end: 1501 })).toBe(true);
    expect(intersects({ start: 1401, end: 1501 }, { start: 1501, end: 1600 })).toBe(false);
  });
});

/**
 * Runs oxlint with the repository config on one probe file and returns its findings.
 * The probe is written to `dir` as `<stem>.<pid>-<random><ext>`, so overlapping test runs
 * in one checkout never share or delete each other's probe. It stays in `dir` because the
 * lint config scopes rules by path.
 */
function lintProbe(dir: string, stem: string, ext: string, source: string): string {
  const root = resolve(here, '../../..');
  const bin = join(dirname(createRequire(import.meta.url).resolve('oxlint/package.json')), 'bin', 'oxlint');
  const path = join(dir, `${stem}.${process.pid}-${randomBytes(4).toString('hex')}${ext}`);
  try {
    writeFileSync(path, source, { flag: 'wx' });
    execFileSync(process.execPath, [bin, '--deny-warnings', path], { cwd: root, stdio: 'pipe' });
    return '';
  } catch (e) {
    const stdout = (e as { stdout?: Buffer }).stdout;
    if (stdout === undefined) throw e;
    return String(stdout);
  } finally {
    rmSync(path, { force: true });
  }
}

describe('lint rules that protect invariants', () => {
  it('INV-2: Date and globalThis.Date are rejected in packages/time', () => {
    const out = lintProbe(here, '__lint_probe_date', '.ts', 'export const a = Date.now();\nexport const b = globalThis.Date;\n');
    expect(out.match(/INV-2/g)?.length).toBe(2);
  });

  it('AC-31: literal UI text in JSX is rejected, class names are not', () => {
    const out = lintProbe(
      resolve(here, '../../../app/src'),
      '__lint_probe_jsx',
      '.tsx',
      [
        'export const A = () => <div className="ok">Hello</div>;',
        "export const B = () => <div>{'World'}</div>;",
        'export const C = () => <input placeholder="Type" aria-label="Name" title="T" />;',
        'export const D = () => <div aria-description="d" aria-valuetext="v" />;',
      ].join('\n'),
    );
    const flagged = out.match(/jsx-no-literals/g)?.length ?? 0;
    expect(flagged).toBe(7);
    expect(out).not.toMatch(/__lint_probe_jsx\.\d+-[0-9a-f]+\.tsx:1:\d+:.*\n?.*className/);
  });

  it('design 3.11, AC-25: dangerouslySetInnerHTML is a lint error in the app (#57)', () => {
    const out = lintProbe(
      resolve(here, '../../../app/src'),
      '__lint_probe_danger',
      '.tsx',
      'export const A = ({ html }: { html: string }) => <div dangerouslySetInnerHTML={{ __html: html }} />;\n',
    );
    expect(out).toMatch(/react\(no-danger\)/);
  });
});
