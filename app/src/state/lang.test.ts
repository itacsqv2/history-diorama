import { describe, expect, it } from 'vitest';
import { defaultLang, hashWithLang, initialLang, langFromHash } from './lang';

describe('language choice (PRD-I18N-01, AC-33)', () => {
  it('defaults to Italian for any it* browser language, else English', () => {
    expect(defaultLang('it-IT')).toBe('it');
    expect(defaultLang('it')).toBe('it');
    expect(defaultLang('IT-ch')).toBe('it');
    expect(defaultLang('en-US')).toBe('en');
    expect(defaultLang('fr-FR')).toBe('en');
    expect(defaultLang('')).toBe('en');
    expect(defaultLang(undefined)).toBe('en');
  });

  it('reads lang from the hash among other keys', () => {
    expect(langFromHash('#lang=it')).toBe('it');
    expect(langFromHash('#t=1500&lang=en&z=3')).toBe('en');
    expect(langFromHash('lang=it')).toBe('it');
  });

  it('ignores a missing or unknown lang', () => {
    expect(langFromHash('')).toBeNull();
    expect(langFromHash('#t=1500')).toBeNull();
    expect(langFromHash('#lang=fr')).toBeNull();
    expect(langFromHash('#lang=')).toBeNull();
    expect(langFromHash('#xlang=it')).toBeNull();
  });

  it('lets the URL win over the browser, and falls back per field', () => {
    expect(initialLang('#lang=en', 'it-IT')).toBe('en');
    expect(initialLang('#lang=it', 'en-US')).toBe('it');
    expect(initialLang('#lang=xx', 'it-IT')).toBe('it');
    expect(initialLang('', 'en-GB')).toBe('en');
  });
});

describe('hashWithLang keeps other view state untouched', () => {
  it('adds lang to an empty hash', () => {
    expect(hashWithLang('', 'it')).toBe('#lang=it');
    expect(hashWithLang('#', 'en')).toBe('#lang=en');
  });

  it('replaces lang in place and keeps the other keys verbatim', () => {
    expect(hashWithLang('#t=-44&lang=en&c=12.5%2C41.9', 'it')).toBe('#t=-44&lang=it&c=12.5%2C41.9');
  });

  it('appends lang after existing keys', () => {
    expect(hashWithLang('#t=1500&z=3', 'en')).toBe('#t=1500&z=3&lang=en');
  });

  it('drops empty segments and keeps the others', () => {
    expect(hashWithLang('#&t=1500&&z=3&', 'it')).toBe('#t=1500&z=3&lang=it');
  });

  it('replaces an invalid lang and drops duplicates', () => {
    expect(hashWithLang('#lang=fr&t=1&lang=it', 'en')).toBe('#lang=en&t=1');
    expect(hashWithLang('#lang', 'it')).toBe('#lang=it');
  });
});
