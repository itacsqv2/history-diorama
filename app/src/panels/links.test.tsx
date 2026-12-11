import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ExternalLink, SafeLink, wikidataItemUrl } from './links';

/** Link text, as a call so the JSX-literal lint rule (AC-31) stays on. */
const text = (s: string) => s;

/** #57, design 3.11: only `https:` URLs with a host become links, each with `rel="noopener noreferrer"`. */
describe('panel links', () => {
  it('links an https URL with a host, in a new tab, with rel', () => {
    const html = renderToStaticMarkup(<SafeLink url="https://www.wikidata.org/">{text('Wikidata')}</SafeLink>);
    expect(html).toBe('<a href="https://www.wikidata.org/" target="_blank" rel="noopener noreferrer">Wikidata</a>');
  });

  it('renders every other URL as text, with no link', () => {
    for (const url of ['http://example.org/', 'javascript:alert(1)', 'data:text/html,<b>x</b>', '/data/sources.json', 'https://', '', undefined, 42]) {
      const html = renderToStaticMarkup(<SafeLink url={url}>{text('Source')}</SafeLink>);
      expect(html, String(url)).toBe('<span>Source</span>');
    }
  });

  it('keeps lang on the link or the text', () => {
    expect(renderToStaticMarkup(<SafeLink url="https://a.example/" lang="en">{text('A')}</SafeLink>)).toContain('lang="en"');
    expect(renderToStaticMarkup(<SafeLink url="ftp://a.example/" lang="en">{text('A')}</SafeLink>)).toBe('<span lang="en">A</span>');
  });

  it('builds a Wikidata item link only from a checked QID', () => {
    expect(wikidataItemUrl('Q244952')).toBe('https://www.wikidata.org/wiki/Q244952');
    for (const bad of ['Q0', 'q1', 'P31', 'Q1/../x', 'Q1?x', ' Q1', 'wd:Q1']) expect(wikidataItemUrl(bad), bad).toBeNull();
    const html = renderToStaticMarkup(<ExternalLink href={wikidataItemUrl('Q1')!}>{text('Q1')}</ExternalLink>);
    expect(html).toBe('<a href="https://www.wikidata.org/wiki/Q1" target="_blank" rel="noopener noreferrer">Q1</a>');
  });
});
