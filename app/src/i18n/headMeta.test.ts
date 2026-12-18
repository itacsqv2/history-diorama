import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import en from './en.json';
import it_ from './it.json';
import { translator, type Catalogue } from './catalogue';
import { applyHeadMeta, headMeta } from './headMeta';

const t = { en: translator(en as Catalogue, 'en'), it: translator(it_ as Catalogue, 'it') };

/** A head with the tags `index.html` ships, enough DOM for `applyHeadMeta`. */
function fakeDoc() {
  const tags = new Map<string, { content: string; setAttribute(n: string, v: string): void }>();
  for (const key of ['description', 'og:title', 'og:description', 'og:locale', 'twitter:title', 'twitter:description']) {
    const tag = { content: '', setAttribute(_n: string, v: string) { this.content = v; } };
    tags.set(key, tag);
  }
  const doc = {
    title: '',
    head: { querySelector: (sel: string) => tags.get(/"([^"]+)"/.exec(sel)![1]) ?? null },
  };
  return { doc: doc as unknown as Document, tags };
}

describe('head metadata', () => {
  it('follows the language: title, description and Open Graph locale', () => {
    expect(headMeta('en', t.en)).toEqual({
      title: 'DIORAMA: The world map with a fourth dimension: time',
      description: en['app.description'],
      locale: 'en_GB',
    });
    expect(headMeta('it', t.it)).toEqual({
      title: 'DIORAMA: La mappa del mondo con una quarta dimensione: il tempo',
      description: it_['app.description'],
      locale: 'it_IT',
    });
  });

  it('rewrites every tag and the title, and skips a tag the page lacks', () => {
    const { doc, tags } = fakeDoc();
    applyHeadMeta(doc, headMeta('it', t.it));
    expect(doc.title).toBe(headMeta('it', t.it).title);
    expect(tags.get('description')!.content).toBe(it_['app.description']);
    expect(tags.get('og:locale')!.content).toBe('it_IT');
    expect(tags.get('twitter:title')!.content).toBe(doc.title);
    tags.delete('og:title');
    expect(() => applyHeadMeta(doc, headMeta('en', t.en))).not.toThrow();
  });

  it('matches the static English head of index.html, which holds no absolute URL or external request', () => {
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
    const meta = headMeta('en', t.en);
    expect(html).toContain(`<title>${meta.title}</title>`);
    for (const key of ['description', 'og:title', 'og:description', 'og:locale', 'twitter:title', 'twitter:description']) {
      const m = new RegExp(`<meta (?:name|property)="${key}" content="([^"]*)"`).exec(html);
      expect(m, key).not.toBeNull();
      expect(m![1], key).toBe({ description: meta.description, 'og:title': meta.title, 'og:description': meta.description, 'og:locale': meta.locale, 'twitter:title': meta.title, 'twitter:description': meta.description }[key]);
    }
    expect(html).not.toMatch(/(?:content|href|src)="https?:/);
  });
});
