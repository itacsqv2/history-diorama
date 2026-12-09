import { describe, expect, it } from 'vitest';
import en from './en.json';
import itCatalogue from './it.json';
import { isWellFormed, messageVariables } from './format';

const catalogues: Record<string, Record<string, string>> = { en, it: itCatalogue };

describe('message catalogues (AC-31)', () => {
  it('have the same keys in English and Italian', () => {
    const enKeys = Object.keys(en).sort();
    const itKeys = Object.keys(itCatalogue).sort();
    expect(enKeys.filter((k) => !itKeys.includes(k)), 'keys only in en.json').toEqual([]);
    expect(itKeys.filter((k) => !enKeys.includes(k)), 'keys only in it.json').toEqual([]);
  });

  it('have no empty message', () => {
    for (const [lang, catalogue] of Object.entries(catalogues)) {
      for (const [key, message] of Object.entries(catalogue)) {
        expect(message.trim(), `${lang} ${key}`).not.toBe('');
      }
    }
  });

  it('have well-formed messages that use the same variables in both languages', () => {
    for (const [key, message] of Object.entries(en)) {
      const other = (itCatalogue as Record<string, string>)[key] ?? '';
      expect(isWellFormed(message), `en ${key}`).toBe(true);
      expect(isWellFormed(other), `it ${key}`).toBe(true);
      expect([...messageVariables(other)].sort(), key).toEqual([...messageVariables(message)].sort());
    }
  });
});
