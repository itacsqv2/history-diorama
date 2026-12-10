import { describe, expect, it } from 'vitest';
import en from '../../i18n/en.json';
import itCatalogue from '../../i18n/it.json';
import { translator, type Catalogue } from '../../i18n/catalogue';
import { formatYears, nameIn, wikidataUrl } from './format';

/** Issue #13: how the panel writes a polity's years, name and Wikidata link. */

const tEn = translator(en as Catalogue, 'en');
const tIt = translator(itCatalogue as Catalogue, 'it');

describe('years of a shape (historical notation, INV-2)', () => {
  it('writes CE, BCE and the year-0 edge in both languages, with no JS Date', () => {
    expect(formatYears({ start: 1497, last: 1501 }, 'en', tEn)).toBe('1497 – 1501');
    expect(formatYears({ start: 1497, last: 1501 }, 'it', tIt)).toBe('1497 – 1501');
    expect(formatYears({ start: -13, last: 0 }, 'en', tEn)).toBe('14 BCE – 1 BCE');
    expect(formatYears({ start: -13, last: 0 }, 'it', tIt)).toBe('14 a.C. – 1 a.C.');
    expect(formatYears({ start: 0, last: 5 }, 'en', tEn)).toBe('1 BCE – 5 CE');
    expect(formatYears({ start: 1, last: 5 }, 'it', tIt)).toBe('1 d.C. – 5 d.C.');
    expect(formatYears({ start: 1500, last: 1500 }, 'en', tEn)).toBe('1500');
    expect(formatYears({ start: 0, last: 0 }, 'en', tEn)).toBe('1 BCE');
  });
});

describe('names and links', () => {
  it('shows the Italian label in Italian, and English otherwise (design 3.10)', () => {
    expect(nameIn({ n: 'Duchy of Milan', nIt: 'Ducato di Milano' }, 'it')).toEqual({ text: 'Ducato di Milano', fallback: null });
    expect(nameIn({ n: 'Duchy of Milan', nIt: 'Ducato di Milano' }, 'en')).toEqual({ text: 'Duchy of Milan', fallback: null });
  });

  it('marks the English name as a fallback in Italian when there is no Italian label (AC-32: Kingdom of Hungary)', () => {
    expect(nameIn({ n: 'Kingdom of Hungary' }, 'it')).toEqual({ text: 'Kingdom of Hungary', fallback: 'en' });
  });

  it('links only wd:Q entities, always over https', () => {
    expect(wikidataUrl('wd:Q153529')).toBe('https://www.wikidata.org/wiki/Q153529');
    for (const bad of ['cliopatria:Some%20Name', 'wd:Q0', 'wd:Q12/../x', 'wd:q12', ' wd:Q12', 'wd:Q12 ']) expect(wikidataUrl(bad), bad).toBeNull();
  });
});
