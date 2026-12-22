import { describe, expect, it, vi } from 'vitest';
import { DOMAINS, REGIONS, type DetailShard } from '@diorama/schema';
import withCitation from '../../credits/fixtures/sources-with-citation.json';
import { creditEntries, parseSources } from '../../credits/entries';
import { standin } from '../../data/standins';
import type { Lang } from '../../state/lang';
import { PolityContext, type PolityStore } from '../polity/store';
import { catalogues, markup } from '../testing';
import { backRow, EventDetails, nextInStack, refocusAfterLine, WhereText, NameItems, RelatedItems, SourceLine } from './EventDetails';
import { EMPTY_ITEM, ItemContext, type ItemState, type ItemStore } from './store';

/**
 * #57, design 2 "Selecting": every field of the event panel, rendered with `react-dom/server`. The
 * records are the stand-in re-encodings of the committed Wikidata fixtures; the AC-25 probe is a
 * reserved `test:` record built here only (Q4).
 */

type Rec = Record<string, unknown> & { id: string };
const recordIn = (path: string, id: string): Rec => (standin(path) as { records: Rec[] }).records.find((r) => r.id === id)!;
const asDetail = (record: Rec, kind: 'event' | 'place' | 'person' = 'event') =>
  ({ id: record.id, kind, record, relationships: [], relatedEvents: [] }) as unknown as DetailShard;

const polity = { focusMap: { current: null }, state: {} } as unknown as PolityStore;
function render(lang: Lang, state: Partial<ItemState>, year: number | null = null): string {
  const store: ItemStore = { state: { ...EMPTY_ITEM, ...state }, link: vi.fn(), retry: vi.fn(), clear: vi.fn(), replace: vi.fn(), date: () => 1500 };
  return markup(
    lang,
    <PolityContext value={polity}>
      <ItemContext value={store}>
        <EventDetails year={year} />
      </ItemContext>
    </PolityContext>,
  );
}
const selected = (record: Rec, kind: 'event' | 'place' | 'person' = 'event') => ({ selected: { id: record.id, kind, detail: asDetail(record, kind) } });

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

  it('shows The Last Supper, with its original calendar', () => {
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

  const PHOTO = {
    file: 'media/Q1757.webp', width: 320, height: 210, author: 'Old Pionear', license: 'CC-BY-SA-4.0', licenseName: 'CC BY-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/', page: 'https://commons.wikimedia.org/wiki/File:Helsinki.jpg', title: 'Helsinki.jpg',
  };

  it('passes the whole image list to the gallery, so an item with several images shows its strip (#279)', () => {
    const second = { ...PHOTO, file: 'media/Q1757-1.webp', role: 'p242', title: 'Map.svg', page: 'https://commons.wikimedia.org/wiki/File:Map.svg' };
    const withList = { ...SMG, id: 'wd:Q1757', description: { en: 'A church' }, photo: PHOTO, photos: [PHOTO, second] };
    const html = render('en', selected(withList));
    expect(html).toContain('data-testid="photo-strip"');
    expect(html.match(/data-testid="photo-thumb"/g)).toHaveLength(2);
  });

  it.each(['en', 'it'] as const)('shows the photo of an event with its credit, after the sources and before the facts, in %s (#130)', (lang) => {
    const withPhoto = { ...SMG, id: 'wd:Q1757', description: { en: 'A church', it: 'Una chiesa' }, photo: PHOTO };
    const html = render(lang, selected(withPhoto));
    expect(html).toContain('<img src="/data/media/Q1757.webp"');
    expect(html).toContain('data-testid="event-photo-credit"');
    expect(html).toContain('CC BY-SA 4.0</a>');
    // After the sources, so on a phone it does not push them below the fold (#209, #167); before the facts list.
    expect(html.indexOf('data-testid="event-sources"')).toBeLessThan(html.indexOf('data-testid="event-photo"'));
    expect(html.indexOf('data-testid="event-photo"')).toBeLessThan(html.indexOf('data-testid="event-domain"'));
    expect(html).toContain(`alt="${catalogues[lang]['photo.alt'].replace('{name}', lang === 'it' ? 'chiesa di Santa Maria delle Grazie' : 'Santa Maria delle Grazie')}"`);
  });

  it('shows no photo and no empty box on an event without one (#130; the place photo is in PlaceDetails.test.tsx)', () => {
    expect(render('en', selected(SMG))).not.toContain('event-photo');
  });

  it.each(['wd:Q1757#P571', 'wd:Q1757#P580', 'wd:Q1757#P585', 'noaa-eq:1757'])('shows no photo on the record %s, even if the record carries one (#130)', (id) => {
    const html = render('en', selected({ ...SMG, id, photo: PHOTO }));
    expect(html).not.toContain('event-photo');
    expect(html).not.toContain('<img');
  });

  it('shows "untitled" for a title with no label, never the ID', () => {
    const html = render('en', selected({ ...SMG, title: {} }));
    expect(html).toContain(catalogues.en['event.untitled']);
    expect(html).not.toContain('>wd:Q244952#P571<');
  });

  it('shows a place by its name as the h3, and its view from a lazy chunk of its own (#58)', () => {
    const place = { id: 'wd:Q244952', names: SMG.title };
    const html = render('en', selected(place, 'place'));
    expect(html).toContain(`>${catalogues.en['place.heading']}</h2>`);
    expect(html).toContain('<h3 class="event-title event-head" tabindex="-1" data-testid="event-title"><span dir="auto" data-testid="event-title-text">Santa Maria delle Grazie</span></h3>');
    expect(html).not.toContain('event-when');
    // The place chunk has not loaded in a first render: the panel waits for it in its own Suspense.
    expect(html).toContain(`data-testid="place-loading">${catalogues.en['event.loading']}<`);
    expect(html).not.toContain('data-testid="event-back"');
  });

  it('shows a person by name as the h3 under "Selected person", and the view from a lazy chunk of its own (#151)', () => {
    const person = { id: 'test:person-a', names: { en: 'Synthetic Person', it: 'Persona Sintetica' } };
    const en = render('en', selected(person, 'person'));
    expect(en).toContain(`>${catalogues.en['person.heading']}</h2>`);
    expect(en).toContain('<h3 class="event-title event-head" tabindex="-1" data-testid="event-title"><span dir="auto" data-testid="event-title-text">Synthetic Person</span></h3>');
    expect(en).toContain(`data-testid="person-loading">${catalogues.en['event.loading']}<`);
    expect(en).not.toContain('event-when');
    expect(en).not.toContain('place-loading');
    const it = render('it', selected(person, 'person'));
    expect(it).toContain(`>${catalogues.it['person.heading']}</h2>`);
    expect(it).toContain('>Persona Sintetica</span></h3>');
  });

  it('offers Back on an event a place history row opened, before the title; never on a place (#58)', () => {
    const back = { place: 'wd:Q244952', row: 'wd:Q128910' };
    const html = render('it', { ...selected(SMG), back });
    expect(html).toMatch(new RegExp(`</h2><button type="button" class="polity-clear event-head" data-testid="event-back">${catalogues.it['event.back']}</button><h3`));
    expect(render('en', selected(SMG))).not.toContain('data-testid="event-back"');
    expect(render('en', { ...selected({ id: 'wd:Q244952', names: SMG.title }, 'place'), back })).not.toContain('data-testid="event-back"');
  });

  it('offers Back to the polity on an event or a place its related list opened (#58 PR 3)', () => {
    const milan = { e: 'wd:Q153529', agg: false, rowId: 'geo:11e481d4b5e5f4ae', name: { n: 'Duchy of Milan', nIt: 'Ducato di Milano' }, detail: null };
    const back = { polity: milan, list: 'events' as const, row: 'wd:Q128910' };
    for (const lang of ['en', 'it'] as const) {
      const label = catalogues[lang]['event.back.polity'].replace("'", '&#x27;'); // React escapes the apostrophe
      expect(render(lang, { ...selected(SMG), back })).toMatch(new RegExp(`</h2><button type="button" class="polity-clear event-head" data-testid="event-back">${label}</button><h3`));
      expect(render(lang, { ...selected({ id: 'wd:Q244952', names: SMG.title }, 'place'), back: { ...back, list: 'places', row: 'wd:Q244952' } })).toContain(`data-testid="event-back">${label}</button>`);
    }
  });

  it('Back to a polity focuses the row while the date is in the saved row, else none (#58 PR 3)', () => {
    const polity = { detail: { years: { start: 1422, last: 1528 } } };
    expect(backRow({ polity, row: 'wd:Q5116973#P571' }, 1500)).toBe('wd:Q5116973#P571');
    expect(backRow({ polity, row: 'wd:Q5116973#P571' }, 1528.9)).toBe('wd:Q5116973#P571');
    expect(backRow({ polity, row: 'wd:Q5116973#P571' }, 1530)).toBeNull();
    expect(backRow({ polity, row: 'wd:Q5116973#P571' }, 1380)).toBeNull();
    expect(backRow({ polity: { detail: null }, row: 'wd:Q5116973#P571' }, 1500)).toBeNull();
  });

  it('makes "Where" a button that opens the place once it is named; the point until then (#58)', () => {
    const onOpen = vi.fn();
    const named = markup('it', <WhereText point="45° N, 9° E" named={{ id: 'wd:Q244952', names: SMG.title as Record<string, string> }} onOpen={onOpen} />);
    expect(named).toBe('<button type="button" class="event-related-button" data-testid="event-place-button" data-id="wd:Q244952"><span data-testid="event-place"><span dir="auto" data-testid="event-place-text">chiesa di Santa Maria delle Grazie</span></span></button>');
    expect(markup('en', <WhereText point="45° N, 9° E" named={undefined} onOpen={onOpen} />)).toBe('45° N, 9° E');
    expect(markup('en', <WhereText point="45° N, 9° E" named={{ id: 'wd:Q244952', names: null }} onOpen={onOpen} />)).toContain('data-testid="event-place-missing"');
  });

  it('shows the loading text, the load failure with Retry, and the unknown-ID note with the ID as text', () => {
    expect(render('en', { pending: { id: SMG.id, via: 'link', redirect: true } })).toContain(catalogues.en['event.loading']);
    const failed = render('en', { failed: { id: SMG.id, via: 'link', redirect: true } });
    expect(failed).toContain(catalogues.en['event.failed']);
    expect(failed).toContain('data-testid="event-retry"');
    const unknown = render('en', { unresolved: 'wd:Q244952#P999' });
    expect(unknown).toContain('<code><span dir="auto">wd:Q244952#P999</span></code>');
    expect(render('en', {})).toBe('');
  });
});

describe('an earthquake\'s magnitude and deaths (#120)', () => {
  // The Meiō earthquake of 1498 as its detail shard carries it: the stand-in chunk record plus the values of
  // NOAA 7383, which the pipeline merges into it (pipeline/tests/test_noaa.py). Chunks omit `earthquake`.
  const MEIO = recordIn('events/1450-1500.json', 'wd:Q4549898');
  const quake = (earthquake: unknown) => ({ ...MEIO, earthquake });
  const line = (lang: Lang, record: Rec) => render(lang, selected(record)).match(/data-testid="event-earthquake">([^<]*)</)?.[1];

  it('shows "Magnitude 8.3 · 5,000 deaths" under its row label, after "Where"', () => {
    const html = render('en', selected(quake({ magnitude: 8.3, deaths: 5000 })));
    expect(html).toContain(`<dt>${catalogues.en['event.earthquake']}</dt><dd data-testid="event-earthquake">Magnitude 8.3 · 5,000 deaths</dd>`);
    expect(html.indexOf('data-testid="event-where"')).toBeLessThan(html.indexOf('data-testid="event-earthquake"'));
  });

  it('writes the numbers for Italian: "Magnitudo 8,3 · 5000 morti", 31.000 grouped', () => {
    expect(line('it', quake({ magnitude: 8.3, deaths: 5000 }))).toBe('Magnitudo 8,3 · 5000 morti');
    expect(line('it', quake({ magnitude: 7.9, deaths: 31000 }))).toBe('Magnitudo 7,9 · 31.000 morti');
    expect(line('en', quake({ magnitude: 7.9, deaths: 31000 }))).toBe('Magnitude 7.9 · 31,000 deaths');
    expect(render('it', selected(quake({}))).includes(`<dt>${catalogues.it['event.earthquake']}</dt>`)).toBe(true);
  });

  it('says "unknown" for a missing value: NOAA 653 has a magnitude only; {} has neither', () => {
    expect(line('en', quake({ magnitude: 7.5 }))).toBe('Magnitude 7.5 · deaths unknown');
    expect(line('it', quake({ magnitude: 7.5 }))).toBe('Magnitudo 7,5 · numero di morti sconosciuto');
    expect(line('en', quake({}))).toBe('Magnitude unknown · deaths unknown');
    expect(line('it', quake({ deaths: 1 }))).toBe('Magnitudo sconosciuta · 1 morto');
  });

  it('uses the plural forms, zero included', () => {
    expect(line('en', quake({ magnitude: 6, deaths: 0 }))).toBe('Magnitude 6 · no deaths');
    expect(line('en', quake({ magnitude: 6, deaths: 1 }))).toBe('Magnitude 6 · 1 death');
    expect(line('it', quake({ magnitude: 6, deaths: 0 }))).toBe('Magnitudo 6 · nessun morto');
  });

  it('treats a value that is not a finite number as unknown, never NaN', () => {
    expect(line('en', quake({ magnitude: '8.3', deaths: -1 }))).toBe('Magnitude unknown · deaths unknown');
    expect(line('en', quake({ magnitude: Number.NaN, deaths: Number.POSITIVE_INFINITY }))).toBe('Magnitude unknown · deaths unknown');
  });

  it('shows no row for a record without the field (a Wikidata-only quake) or with a non-object', () => {
    expect(render('en', selected(MEIO))).not.toContain('event-earthquake');
    expect(render('en', selected(quake('8.3')))).not.toContain('event-earthquake');
    expect(render('en', selected(quake(null)))).not.toContain('event-earthquake');
  });
});

describe('names and related events (#57 PR 2)', () => {
  const SUPPER = recordIn('events/1450-1500.json', 'wd:Q128910#P571');
  const smgNames = SMG.title as Record<string, string>;
  const withLinks = (record: Rec, related: { id: string; chunks: string[] }[] = []) => ({
    selected: { id: record.id, kind: 'event' as const, detail: { ...asDetail(record), relatedEvents: related } as DetailShard },
  });

  it('shows the people, polities and related events while they load, and the point until the place is named', () => {
    const record = { ...SUPPER, placeId: 'wd:Q244952', personIds: ['wd:Q762'], entityIds: ['wd:Q153529'] };
    const html = render('en', withLinks(record, [{ id: 'wd:Q244952#P571', chunks: ['long-1000-1500'] }]));
    expect(html).toContain(`<dt>${catalogues.en['event.people']}</dt><dd><span data-testid="event-people-loading">${catalogues.en['event.names.loading']}</span></dd>`);
    expect(html).toContain(`<dt>${catalogues.en['event.polities']}</dt><dd><span data-testid="event-polities-loading">`);
    expect(html).toMatch(/data-testid="event-where">\d+\.\d+° N, \d+\.\d+° E</);
    expect(html).toContain(`>${catalogues.en['event.related']}</h4>`);
    expect(html).toContain(`data-testid="event-related-loading">${catalogues.en['event.related.loading']}<`);
  });

  it('leaves out the people, polities and related events when the record has none', () => {
    const html = render('en', withLinks({ ...SUPPER, personIds: [], entityIds: [] }));
    for (const key of ['event.people', 'event.polities', 'event.related'] as const) expect(html).not.toContain(`>${catalogues.en[key]}<`);
    expect(html).not.toContain('event-related');
  });

  it('names through SourceText, says "name not available" for a missing name, and counts the rest (en, it)', () => {
    const names = [{ id: 'wd:Q244952', names: smgNames }, { id: 'wd:Q1', names: null }];
    const en = markup('en', <NameItems names={names} more={3} testId="event-polities" />);
    expect(en).toContain('<li><span data-testid="event-name"><span dir="auto" data-testid="event-name-text">Santa Maria delle Grazie</span></span></li>');
    expect(en).toContain(`<span class="event-name-missing" data-testid="event-name-missing">${catalogues.en['event.name.missing']}</span>`);
    expect(en).toContain('data-testid="event-polities-more">and 3 more</li>');
    expect(en).not.toContain('wd:Q1');
    const it = markup('it', <NameItems names={names} more={1} testId="event-people" />);
    expect(it).toContain('>chiesa di Santa Maria delle Grazie</span>');
    expect(it).toContain(catalogues.it['event.name.missing']);
    expect(it).toContain('data-testid="event-people-more">e un altro</li>');
    expect(markup('it', <NameItems names={[]} more={4} testId="x" />)).toContain('>e altri 4</li>');
    expect(markup('en', <NameItems names={null} more={0} testId="x" />)).toBe(`<span data-testid="x-loading">${catalogues.en['event.names.loading']}</span>`);
  });

  it('makes each shown name a button that opens its record when asked to; a missing name stays text (#151)', () => {
    const names = [{ id: 'test:person-a', names: { en: 'Synthetic Person' } }, { id: 'test:person-b', names: null }];
    const onOpen = vi.fn();
    const html = markup('en', <NameItems names={names} more={0} testId="event-people" onOpen={onOpen} />);
    expect(html.match(/<button /g)).toHaveLength(1);
    expect(html).toContain('<button type="button" class="event-related-button" data-testid="event-people-button" data-id="test:person-a"><span data-testid="event-name"><span dir="auto" data-testid="event-name-text">Synthetic Person</span></span></button>');
    expect(html).toContain(`<li><span class="event-name-missing" data-testid="event-name-missing">${catalogues.en['event.name.missing']}</span></li>`);
    expect(markup('en', <NameItems names={names} more={0} testId="event-polities" />)).not.toContain('<button');
  });

  it('shows related events as buttons with the looked-up title, its fallback marker and date, or "untitled"', () => {
    const enOnly = recordIn('events/1100-1400.json', 'wd:Q4187393#P571') as Rec & { title: Record<string, string>; interval: { start: number; end?: number }; precisionYears: number };
    const events = [
      { id: enOnly.id, title: enOnly.title.en, titleLang: 'en', fallback: true, interval: enOnly.interval, precisionYears: enOnly.precisionYears, personIds: [], placeId: null },
      { id: SMG.id, title: null, titleLang: null, fallback: false, interval: SMG.interval as { start: number }, precisionYears: SMG.precisionYears as number, personIds: [], placeId: 'wd:Q244952' },
    ];
    const html = markup('it', <RelatedItems events={events} onSelect={vi.fn()} onRetry={vi.fn()} />);
    expect(html.match(/<button type="button" class="event-related-button"/g)).toHaveLength(2);
    expect(html).toContain(`<span dir="auto" lang="en">${enOnly.title.en}</span><span class="lang-marker" aria-hidden="true">EN</span>`);
    expect(html).toContain(`${catalogues.it['event.untitled']}<span class="event-note">XV secolo</span>`);
    expect(html).not.toContain(`>${SMG.id}<`);
  });

  it('shows "could not be loaded" with Retry when the lookup failed', () => {
    const html = markup('en', <RelatedItems events={null} onSelect={vi.fn()} onRetry={vi.fn()} />);
    expect(html).toContain(`data-testid="event-related-failed">${catalogues.en['event.related.failed']}<`);
    expect(html).toContain(`data-testid="event-related-retry">${catalogues.en['event.related.retry']}</button>`);
    expect(html).not.toContain('event-related-button');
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

describe('places that share a point (#123)', () => {
  const CHAPEL: Rec = { id: 'wd:Q429192', names: { en: 'Royal Chapel of Granada', it: 'Cappella Reale di Granada' }, placeType: 'religious-building', point: { type: 'Point', coordinates: [-3.598, 37.176] } };
  const ids = [CHAPEL.id, 'wd:Q5419362'];

  it('says "1 of 2 places at this point" under the name and offers "Next place here", in both languages', () => {
    const en = render('en', { ...selected(CHAPEL, 'place'), stack: { ids, index: 0 } });
    expect(en).toContain(`data-testid="place-stack-count">${catalogues.en['place.stack.count'].replace('{index}', '1').replace('{count}', '2')}<`);
    expect(en).toContain('1 of 2 places at this point');
    expect(en).toMatch(/<p id="([^"]+)" data-testid="place-stack-count">1 of 2 places at this point<\/p><button type="button" class="polity-clear" data-testid="place-stack-next" aria-describedby="\1" data-id="wd:Q5419362">Next place here<\/button>/);
    expect(en.indexOf('data-testid="event-title"')).toBeLessThan(en.indexOf('data-testid="place-stack"'));
    const it = render('it', { ...selected(CHAPEL, 'place'), stack: { ids, index: 0 } });
    expect(it).toContain('1 di 2 luoghi in questo punto');
    expect(it).toContain('>Luogo successivo qui</button>');
  });

  it('wraps: the last place of the stack offers the first', () => {
    const last = { ...CHAPEL, id: 'wd:Q5419362' };
    const html = render('en', { ...selected(last, 'place'), stack: { ids, index: 1 } });
    expect(html).toContain('2 of 2 places at this point');
    expect(html).toMatch(/data-testid="place-stack-next" aria-describedby="[^"]+" data-id="wd:Q429192"/);
  });

  it('shows nothing for a place alone at its point, with no stack, or with a stack of another place', () => {
    for (const stack of [null, { ids: [CHAPEL.id], index: 0 }, { ids: ['wd:Q1', 'wd:Q2'], index: 0 }]) {
      expect(render('en', { ...selected(CHAPEL, 'place'), stack })).not.toContain('place-stack');
    }
    // An event never shows it.
    expect(render('en', { ...selected(SMG), stack: { ids: [SMG.id, 'wd:Q2'], index: 0 } })).not.toContain('place-stack');
  });

  it('follows the drawn year: drops the places the date hides, and the line when fewer than 2 are left', () => {
    // The chapel from 1506, the cathedral from 1501, and a third place until 1505, all at one point.
    const stack = { ids: [CHAPEL.id, 'wd:Q5419362', 'wd:Q9'], index: 1, spans: [[1506, Infinity], [1501, Infinity], [1400, 1505]] as [number, number][] };
    const cathedral = { ...CHAPEL, id: 'wd:Q5419362' };
    expect(render('en', { ...selected(cathedral, 'place'), stack }, null)).toContain('2 of 3 places at this point');
    // 1503: the chapel is hidden; the cathedral is 1 of 2, and the button offers the third place.
    const at1503 = render('en', { ...selected(cathedral, 'place'), stack }, 1503);
    expect(at1503).toContain('1 of 2 places at this point');
    expect(at1503).toMatch(/data-testid="place-stack-next" aria-describedby="[^"]+" data-id="wd:Q9"/);
    // 1510: the third place has ended; the cathedral is 2 of 2, and the button offers the chapel.
    const at1510 = render('en', { ...selected(cathedral, 'place'), stack }, 1510);
    expect(at1510).toContain('2 of 2 places at this point');
    expect(at1510).toMatch(/data-id="wd:Q429192"/);
    // 1505 hides the chapel and the third place: no line, no button.
    expect(render('en', { ...selected(cathedral, 'place'), stack }, 1505)).not.toContain('place-stack');
  });

  it('"Next place here" on a stack the date filtered loads the full stack again, at the next place\'s index (L2)', () => {
    const full = { ids: ['wd:Q1', 'wd:Q2', 'wd:Q3'], index: 2, spans: [[1400, 1600], [1550, 1600], [1400, 1600]] as [number, number][] };
    // In 1500 wd:Q2 is hidden: the shown stack is [Q1, Q3] with Q3 at 1, and the next is Q1.
    const shown = { ids: ['wd:Q1', 'wd:Q3'], index: 1, spans: [[1400, 1600], [1400, 1600]] as [number, number][] };
    expect(nextInStack(shown, full)).toEqual({ id: 'wd:Q1', extra: { stack: { ...full, index: 0 }, focusStack: true } });
    // From Q1 the next shown is Q3, at index 2 of the full stack.
    expect(nextInStack({ ...shown, index: 0 }, full).extra.stack).toEqual({ ...full, index: 2 });
  });

  it('moves focus to the title when "Next place here" had it and its line went, leaving focus on the page (L1, #78)', () => {
    const body = {} as Element;
    const other = {} as Element;
    expect(refocusAfterLine(false, true, body, body)).toBe(true);
    expect(refocusAfterLine(false, true, null, body)).toBe(true);
    // The reader had moved on, the button never had focus, or the line is still there: no move.
    expect(refocusAfterLine(false, true, other, body)).toBe(false);
    expect(refocusAfterLine(false, false, body, body)).toBe(false);
    expect(refocusAfterLine(true, true, body, body)).toBe(false);
  });

  it('"Next place here" links the next place by ID, wrapping, as a panel selection that keeps focus on the button', () => {
    expect(nextInStack({ ids: ['wd:Q1', 'wd:Q429192', 'wd:Q5419362'], index: 1 })).toEqual({ id: 'wd:Q5419362', extra: { stack: { ids: ['wd:Q1', 'wd:Q429192', 'wd:Q5419362'], index: 2 }, focusStack: true } });
    expect(nextInStack({ ids: ['wd:Q1', 'wd:Q429192', 'wd:Q5419362'], index: 2 })).toMatchObject({ id: 'wd:Q1', extra: { stack: { index: 0 } } });
  });
});
