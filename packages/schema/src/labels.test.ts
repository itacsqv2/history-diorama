import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LABEL_LANGUAGES, pickLabel } from './index';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

type Body = { entities: Record<string, { labels: Record<string, { value: string }> }> };

/**
 * Angola (wd:Q916) as the refresh recorded it on 2026-12-10 (`pipeline/tests/data`): a `mul` label and no
 * `it` or `en` one. Cut to the chain languages, as the pipeline keeps them.
 */
const recorded = JSON.parse(readFileSync(join(root, 'pipeline', 'tests', 'data', 'wbgetentities-Q916.json'), 'utf8')) as Body;
const angola = Object.fromEntries(
  Object.entries(recorded.entities.Q916.labels)
    .filter(([lang]) => (LABEL_LANGUAGES as readonly string[]).includes(lang))
    .map(([lang, l]) => [lang, l.value]),
);

describe('pickLabel (design 3.10)', () => {
  it('shows the mul name of a mul-only item, marked with mul', () => {
    expect(pickLabel({ mul: 'Angola' }, 'it')).toEqual({ text: 'Angola', lang: 'mul', fallback: true });
    expect(pickLabel({ mul: 'Angola' }, 'en')).toEqual({ text: 'Angola', lang: 'mul', fallback: true });
    expect(Object.keys(angola)).not.toContain('it');
    expect(Object.keys(angola)).not.toContain('en');
    expect(pickLabel(angola, 'it')).toEqual({ text: 'Angola', lang: 'mul', fallback: true });
    expect(pickLabel(angola, 'en')).toEqual({ text: 'Angola', lang: 'mul', fallback: true });
  });

  it("orders the reader's language, then en, then mul, then the chain", () => {
    const all = { ar: 'ar', fr: 'fr', mul: 'mul', en: 'en', it: 'it' };
    expect(pickLabel(all, 'it')).toEqual({ text: 'it', lang: 'it', fallback: false });
    expect(pickLabel(all, 'en')).toEqual({ text: 'en', lang: 'en', fallback: false });
    const { it: _it, ...noIt } = all;
    expect(pickLabel(noIt, 'it')).toEqual({ text: 'en', lang: 'en', fallback: true });
    const { en: _en, ...noEn } = noIt;
    expect(pickLabel(noEn, 'it')?.lang).toBe('mul');
    expect(pickLabel(noEn, 'en')?.lang).toBe('mul');
    const { mul: _mul, ...chainOnly } = noEn;
    expect(pickLabel(chainOnly, 'it')?.lang).toBe('fr');
    expect(pickLabel({ zh: 'zh', ar: 'ar', ja: 'ja' }, 'it')?.lang).toBe('zh');
  });

  it('puts the chain before it for a reader of another language', () => {
    expect(pickLabel({ it: 'Italiano', fr: 'Français' }, 'en')).toEqual({ text: 'Français', lang: 'fr', fallback: true });
    expect(pickLabel({ it: 'Italiano', fr: 'Français' }, 'sw')).toEqual({ text: 'Français', lang: 'fr', fallback: true });
    expect(pickLabel({ it: 'Italiano', sw: 'Jina' }, 'sw')).toEqual({ text: 'Jina', lang: 'sw', fallback: false });
    expect(pickLabel({ it: 'Italiano' }, 'en')).toEqual({ text: 'Italiano', lang: 'it', fallback: true });
  });

  it('never returns null, and so never lets a raw QID through, while any label exists', () => {
    for (const lang of LABEL_LANGUAGES) {
      expect(pickLabel({ [lang]: `name in ${lang}` }, 'it')?.text, lang).toBe(`name in ${lang}`);
    }
    // The earliest-edition fallback can be in a language outside the chain (here Swahili).
    expect(pickLabel({ sw: 'Jina' }, 'it')).toEqual({ text: 'Jina', lang: 'sw', fallback: true });
  });

  it('picks the same label from several outside the chain, whatever their key order', () => {
    const a = { sw: 'Jina', ca: 'Nom', ko: 'Ireum' };
    const b = { ko: 'Ireum', sw: 'Jina', ca: 'Nom' };
    expect(pickLabel(a, 'en')).toEqual({ text: 'Nom', lang: 'ca', fallback: true });
    expect(pickLabel(b, 'en')).toEqual(pickLabel(a, 'en'));
    expect(pickLabel(b, 'it')).toEqual(pickLabel(a, 'it'));
  });

  it('returns null only when there is no label at all', () => {
    expect(pickLabel({}, 'it')).toBeNull();
    expect(pickLabel(undefined, 'it')).toBeNull();
    expect(pickLabel(null, 'en')).toBeNull();
  });

  it('matches the languages the pipeline asks Wikidata for', () => {
    const py = readFileSync(join(root, 'pipeline', 'fetch', 'wikidata.py'), 'utf8');
    const line = /^LABEL_LANGUAGES = \(([^)]*)\)/m.exec(py);
    expect(line).not.toBeNull();
    expect([...line![1].matchAll(/"([^"]+)"/g)].map((m) => m[1])).toEqual([...LABEL_LANGUAGES]);
  });
});
