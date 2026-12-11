import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LABEL_LANGUAGES } from '@diorama/schema';
import { standin } from '../data/standins';
import { SourceText } from './SourceText';
import { catalogues, markup } from './testing';

/**
 * #57, design 3.10, 3.11: every source string renders as React text through `SourceText`, with `lang`
 * and the language marker on a fallback (AC-32, app part), and markup in the data shown literally
 * (AC-25, panel part). The labels are real: re-encoded from the committed Wikidata fixtures in the
 * stand-in chunks, and Angola from its recorded `wbgetentities` reply, as in #87.
 */

type Event = { id: string; title: Record<string, string> };
const eventIn = (path: string, id: string): Event => {
  const doc = standin(path) as { records: Event[] };
  return doc.records.find((r) => r.id === id)!;
};

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const angola = Object.fromEntries(
  Object.entries(
    (JSON.parse(readFileSync(join(root, 'pipeline', 'tests', 'data', 'wbgetentities-Q916.json'), 'utf8')) as {
      entities: { Q916: { labels: Record<string, { value: string }> } };
    }).entities.Q916.labels,
  )
    .filter(([lang]) => (LABEL_LANGUAGES as readonly string[]).includes(lang))
    .map(([lang, l]) => [lang, l.value]),
);

/** AC-25's injection probe (Q4): a reserved `test:` record built here only, never published. */
const PROBE = { id: 'test:ac25-probe', title: { en: 'Probe <b>bold</b> & <script>x</script>' } };

describe('SourceText (#57)', () => {
  it('shows the reader\'s language with no lang and no marker', () => {
    const supper = eventIn('events/1450-1500.json', 'wd:Q128910#P571');
    const html = markup('it', <SourceText as="h3" testId="t" text={supper.title} />);
    expect(html).toBe('<h3 data-testid="t"><span dir="auto" data-testid="t-text">Ultima Cena</span></h3>');
  });

  it('marks an English-only title for an Italian reader with lang="en" and EN (AC-32)', () => {
    const smaradahana = eventIn('events/1100-1400.json', 'wd:Q4187393#P571');
    expect(Object.keys(smaradahana.title)).toEqual(['en']);
    const html = markup('it', <SourceText testId="t" text={smaradahana.title} />);
    expect(html).toContain('<span dir="auto" lang="en" data-testid="t-text">Smaradahana</span>');
    expect(html).toContain('<span class="lang-marker" aria-hidden="true" data-testid="t-marker">EN</span>');
    // The note is in the reader's language and outside the lang span.
    expect(html).toContain(`<span class="visually-hidden">${catalogues.it['source.fallback'].replace('{language}', 'inglese')}</span>`);
  });

  it('marks a Chinese label with lang="zh" and ZH', () => {
    // Catanauan's recorded Chinese label alone: no fixture item keeps only a zh label (plan 9).
    const catanauan = eventIn('events/1600-1800.json', 'wd:Q103872#P571');
    const html = markup('en', <SourceText testId="t" text={{ zh: catanauan.title.zh! }} />);
    expect(html).toContain('lang="zh"');
    expect(html).toContain('>ZH</span>');
  });

  it('marks a mul label with lang="mul" and MUL, Angola and Catanauan alike', () => {
    for (const lang of ['en', 'it'] as const) {
      const html = markup(lang, <SourceText testId="t" text={angola} />);
      expect(html).toContain('<span dir="auto" lang="mul" data-testid="t-text">Angola</span>');
      expect(html).toContain('>MUL</span>');
    }
    const catanauan = eventIn('events/1600-1800.json', 'wd:Q103872#P571');
    expect(markup('it', <SourceText text={catanauan.title} />)).toContain('lang="mul"');
  });

  it('renders nothing for a map with no label, or the caller\'s catalogue text, never an ID', () => {
    expect(markup('en', <SourceText text={{}} />)).toBe('');
    expect(markup('en', <SourceText text={null} />)).toBe('');
    expect(markup('en', <SourceText as="h3" text={{}} empty="Untitled in the data" />)).toBe('<h3>Untitled in the data</h3>');
  });

  it('shows an apostrophe and markup literally, as text (AC-25)', () => {
    const basilica = eventIn('events/1500-1550.json', 'wd:Q12512#P571');
    expect(basilica.title.en).toBe("St. Peter's Basilica");
    expect(markup('en', <SourceText text={basilica.title} />)).toMatch(/St\. Peter(&#x27;|')s Basilica/);
    const html = markup('en', <SourceText as="p" text={PROBE.title} />);
    expect(html).toContain('Probe &lt;b&gt;bold&lt;/b&gt; &amp; &lt;script&gt;x&lt;/script&gt;');
    expect(html).not.toMatch(/<b>|<script>/);
  });

  it('shows a plain string from the data or a link as text, with no lang', () => {
    const html = markup('it', <SourceText as="code" plain="wd:Q1<b>" />);
    expect(html).toBe('<code><span dir="auto">wd:Q1&lt;b&gt;</span></code>');
  });
});
