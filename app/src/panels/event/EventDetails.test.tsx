import { describe, expect, it, vi } from 'vitest';
import { DOMAINS, REGIONS, type DetailShard } from '@diorama/schema';
import withCitation from '../../credits/fixtures/sources-with-citation.json';
import { creditEntries, parseSources } from '../../credits/entries';
import { standin } from '../../data/standins';
import type { Lang } from '../../state/lang';
import { PolityContext, type PolityStore } from '../polity/store';
import { catalogues, markup } from '../testing';
import { EventDetails, SourceLine } from './EventDetails';
import { EMPTY_ITEM, ItemContext, type ItemState, type ItemStore } from './store';

/**
 * #57, design 2 "Selecting": every field of the event panel, rendered with `react-dom/server`. The
 * records are the stand-in re-encodings of the committed Wikidata fixtures; the AC-25 probe is a
 * reserved `test:` record built here only (Q4).
 */

type Rec = Record<string, unknown> & { id: string };
const recordIn = (path: string, id: string): Rec => (standin(path) as { records: Rec[] }).records.find((r) => r.id === id)!;
const asDetail = (record: Rec, kind: 'event' | 'place' = 'event') =>
  ({ id: record.id, kind, record, relationships: [], relatedEvents: [] }) as unknown as DetailShard;

const polity = { focusMap: { current: null }, state: {} } as unknown as PolityStore;
function render(lang: Lang, state: Partial<ItemState>): string {
  const store: ItemStore = { state: { ...EMPTY_ITEM, ...state }, link: vi.fn(), retry: vi.fn(), clear: vi.fn(), replace: vi.fn() };
  return markup(
    lang,
    <PolityContext value={polity}>
      <ItemContext value={store}>
        <EventDetails />
      </ItemContext>
    </PolityContext>,
  );
}
const selected = (record: Rec, kind: 'event' | 'place' = 'event') => ({ selected: { id: record.id, kind, detail: asDetail(record, kind) } });

const SMG = recordIn('events/long-1000-1500.json', 'wd:Q244952#P571');

describe('the event panel', () => {
  it('shows title, domain, region, when with its note, where, sources and verification (PRD-TRU-02)', () => {
    const html = render('en', selected(SMG));
    expect(html).toContain('data-testid="event-title"');
    expect(html).toContain('>Santa Maria delle Grazie</span>');
    expect(html).toContain(`data-testid="event-domain">${catalogues.en['domain.politics']}<`);
    expect(html).toContain(`data-testid="event-region">${catalogues.en['region.europe']}<`);
    expect(html).toContain('data-testid="event-when-text">15th century<');
    expect(html).toContain('data-testid="event-when-note">dated only to the century<');
    expect(html).toContain('data-testid="event-where">45.4658° N, 9.1711° E<');
    expect(html).toContain('class="verification-mark verification-unreviewed" aria-hidden="true"');
    expect(html).toContain(catalogues.en['event.verification.unreviewed']);
    // The Wikidata item link from the checked locator; sources.json has not loaded in a first render.
    expect(html).toContain('<a href="https://www.wikidata.org/wiki/Q244952" target="_blank" rel="noopener noreferrer"><span><span dir="auto">Q244952</span></span></a>');
    expect(html).toContain('<span lang="en">src:wikidata</span>');
    expect(html).toContain(`>${catalogues.en['event.clear']}</button>`);
  });

  it('writes the same in Italian: XV secolo, datato solo al secolo', () => {
    const html = render('it', selected(SMG));
    expect(html).toContain('>chiesa di Santa Maria delle Grazie</span>');
    expect(html).toContain('data-testid="event-when-text">XV secolo<');
    expect(html).toContain('data-testid="event-when-note">datato solo al secolo<');
    expect(html).toContain(`>${catalogues.it['event.heading']}</h2>`);
  });

  it('shows The Last Supper, with its original calendar (Q1: wd:Q128910#P571)', () => {
    const supper = recordIn('events/1450-1500.json', 'wd:Q128910#P571');
    const html = render('en', selected(supper));
    expect(html).toContain('>The Last Supper</span>');
    expect(html).toContain('data-testid="event-when-text">1490s<');
    expect(html).toContain(`data-testid="event-calendar">${catalogues.en['event.calendar.julian']}<`);
  });

  it('marks a fallback title for an Italian reader (AC-32)', () => {
    const html = render('it', selected(recordIn('events/1100-1400.json', 'wd:Q4187393#P571')));
    expect(html).toContain('lang="en" data-testid="event-title-text">Smaradahana</span>');
    expect(html).toContain('data-testid="event-title-marker">EN</span>');
  });

  it('shows the description through SourceText, and markup in it as text (AC-25, Q4 probe)', () => {
    const probe = { ...SMG, id: 'test:ac25-probe', title: { en: 'Probe <b>title</b>' }, description: { en: "it's <b>bold</b>" } };
    const html = render('en', selected(probe));
    expect(html).toContain('Probe &lt;b&gt;title&lt;/b&gt;');
    expect(html).toMatch(/it(&#x27;|')s &lt;b&gt;bold&lt;\/b&gt;/);
    expect(html).not.toContain('<b>');
  });

  it('shows "untitled" for a title with no label, never the ID', () => {
    const html = render('en', selected({ ...SMG, title: {} }));
    expect(html).toContain(catalogues.en['event.untitled']);
    expect(html).not.toContain('>wd:Q244952#P571<');
  });

  it('shows a place by its name only, until the place view (#58)', () => {
    const place = { id: 'wd:Q244952', names: SMG.title };
    const html = render('en', selected(place, 'place'));
    expect(html).toContain(`>${catalogues.en['place.heading']}</h2>`);
    expect(html).toContain('>Santa Maria delle Grazie</span>');
    expect(html).not.toContain('event-when');
  });

  it('shows the loading text, the load failure with Retry, and the unknown-ID note with the ID as text', () => {
    expect(render('en', { pending: { id: SMG.id, via: 'link' } })).toContain(catalogues.en['event.loading']);
    const failed = render('en', { failed: { id: SMG.id, via: 'link' } });
    expect(failed).toContain(catalogues.en['event.failed']);
    expect(failed).toContain('data-testid="event-retry"');
    const unknown = render('en', { unresolved: 'wd:Q244952#P999' });
    expect(unknown).toContain('<code><span dir="auto">wd:Q244952#P999</span></code>');
    expect(render('en', {})).toBe('');
  });
});

describe('a source line', () => {
  const datasets = creditEntries(parseSources(withCitation)).datasets;
  const wikidata = datasets.find((d) => d.id === 'src:wikidata')!;

  it('links the source and its licence through safeUrl, with rel, and the checked QID', () => {
    const html = markup('en', <SourceLine cite={{ sourceId: 'src:wikidata', locator: 'Q244952' }} entry={wikidata} />);
    for (const a of html.match(/<a [^>]*>/g) ?? []) {
      expect(a).toMatch(/href="https:\/\/[^"]+"/);
      expect(a).toContain('rel="noopener noreferrer"');
      expect(a).toContain('target="_blank"');
    }
    expect(html).toContain(`href="${wikidata.url}"`);
    expect(html).toContain('href="https://www.wikidata.org/wiki/Q244952"');
  });

  it('shows an unchecked URL and any other locator as text', () => {
    const html = markup('en', <SourceLine cite={{ sourceId: 'src:wikidata', locator: 'P571 row 3' }} entry={{ ...wikidata, url: 'javascript:alert(1)' }} />);
    expect(html).not.toContain('javascript:');
    expect(html).toContain('<span><span dir="auto">P571 row 3</span></span>');
    expect(html).not.toContain('wikidata.org/wiki/');
  });
});

describe('panel catalogue keys', () => {
  it('name every domain and region in both languages', () => {
    for (const c of Object.values(catalogues)) {
      for (const d of DOMAINS) expect(c, d).toHaveProperty([`domain.${d}`]);
      for (const r of REGIONS) expect(c, r).toHaveProperty([`region.${r}`]);
    }
  });
});
