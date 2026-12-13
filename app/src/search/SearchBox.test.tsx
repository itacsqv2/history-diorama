import { describe, expect, it } from 'vitest';
import { parse } from '@diorama/time';
import { searchQueryBucket } from '@diorama/schema';
import { catalogues, markup } from '../panels/testing';
import { translator, type Catalogue } from '../i18n/catalogue';
import { resultWhen, SearchBox } from './SearchBox';

const noop = () => {};

describe('the search box (#155)', () => {
  it.each(['en', 'it'] as const)('is a labelled combobox, closed, in %s', (lang) => {
    const html = markup(lang, <SearchBox onPick={noop} onDate={noop} expanded={false} onExpanded={noop} />);
    const c = catalogues[lang];
    const field = /<input[^>]*>/.exec(html)?.[0] ?? '';
    expect(field).toContain('role="combobox"');
    expect(field).toContain('aria-autocomplete="list"');
    expect(field).toContain('aria-expanded="false"');
    // No listbox is shown, so the field controls none and names no active option.
    expect(field).not.toContain('aria-controls=');
    expect(field).not.toContain('aria-activedescendant=');
    expect(html).not.toContain('role="listbox"');
    expect(html).toContain(`aria-label="${c['search.label']}"`);
    expect(html).toContain(`placeholder="${c['search.placeholder']}"`);
    expect(html).toContain(c['search.hint'].replace(/'/g, '&#x27;'));
    expect(html).toContain(`>${c['search.open']}<`);
    expect(html).toContain(`aria-label="${c['search.close']}"`);
  });
});

describe('the date on a result row (#155)', () => {
  const t = (lang: 'en' | 'it') => translator(catalogues[lang] as Catalogue, lang);
  it('an event at its precision, a polity by its years, a person birth to death, a place none', () => {
    expect(resultWhen({ id: 'a', k: 0, n: {}, f: 1494, t: 1560, p: 1 }, 'en', t('en'))).toBe('1494 – 1559');
    expect(resultWhen({ id: 'a', k: 0, n: {}, f: 1401, p: 100 }, 'it', t('it'))).toBe('XV secolo');
    expect(resultWhen({ id: 'a', k: 1, n: {}, f: 1395, t: 1797 }, 'en', t('en'))).toBe('1395 – 1796');
    expect(resultWhen({ id: 'a', k: 3, n: {}, f: 1452, t: 1519, p: 1 }, 'en', t('en'))).toBe('1452 – 1519');
    expect(resultWhen({ id: 'a', k: 3, n: {}, t: -43, p: 1 }, 'it', t('it'))).toBe('44 a.C.');
    expect(resultWhen({ id: 'a', k: 2, n: {}, f: 1490 }, 'en', t('en'))).toBeNull();
    expect(resultWhen({ id: 'a', k: 2, n: {} }, 'en', t('en'))).toBeNull();
  });
});

describe('a date-like query still searches the index (#155, design 3.8)', () => {
  it('reads a date and keeps the digit bucket', () => {
    expect(parse('1556', 'en')).toBe(1556);
    expect(searchQueryBucket('1556')).toBe('0');
    // Not a date: the names that start with "1556" are still found.
    expect(parse('1556 sh', 'en')).toBeNull();
    expect(searchQueryBucket('1556 sh')).toBe('0');
    expect(parse('44 a.C.', 'it')).toBe(-43);
    expect(searchQueryBucket('44 a.C.')).toBe('0');
    expect(parse('1.500', 'it')).toBe(1500);
    expect(parse('1.500', 'en')).toBeNull();
  });
});
