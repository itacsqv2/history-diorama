import { describe, expect, it, vi } from 'vitest';
import type { DetailShard } from '@diorama/schema';
import type { LookupOut } from '../../data/protocol';
import { EMPTY_ITEM, ItemContext, type ItemStore } from '../event/store';
import { HistoryItems } from '../place/PlaceDetails';
import { catalogues, markup } from '../testing';
import { LifeDate, PersonDetails, usableDate } from './PersonDetails';

/**
 * #151: the person view (PRD-TRU-01, PRD-TRU-02). The people are synthetic `test:` records; their dates
 * use the precisions the fixture build holds (a day is 1/365.25 of a year, design 3.2), and the app
 * writes them in the proleptic Gregorian calendar the pipeline converts to.
 */

const DAY = 0.002737907006988508;

const person = (record: Record<string, unknown>) =>
  ({ id: record.id, kind: 'person', record, relationships: [], relatedEvents: [{ id: 'test:event-a', chunks: ['1450-1500'] }] }) as unknown as Extract<DetailShard, { kind: 'person' }>;

const BY_DAY = person({
  id: 'test:person-day',
  names: { en: 'Synthetic Person', it: 'Persona Sintetica' },
  birth: { value: 1452.311475409836, precisionYears: DAY },
  death: { value: 1519.358904109589, precisionYears: DAY },
  deathPlaceId: 'test:place-a',
});
const BY_DECADE = person({ id: 'test:person-decade', names: { en: 'Decade Person' }, birth: { value: 1360, precisionYears: 10 }, death: { value: 1430, precisionYears: 1 } });
const NO_BIRTH = person({ id: 'test:person-no-birth', names: { en: 'No Birth' }, death: { value: 1500, precisionYears: 100 } });
const WIKIDATA = person({ id: 'wd:Q762', names: { en: 'A Wikidata Person' }, death: { value: 1519, precisionYears: 1 } });

function render(lang: 'en' | 'it', detail: Extract<DetailShard, { kind: 'person' }>): string {
  const store: ItemStore = { state: EMPTY_ITEM, link: vi.fn(), retry: vi.fn(), clear: vi.fn(), replace: vi.fn(), date: () => 1500 };
  return markup(
    lang,
    <ItemContext value={store}>
      <PersonDetails detail={detail} />
    </ItemContext>,
  );
}

describe('the person view', () => {
  it('shows birth and death at the day, with no precision note, in both languages (PRD-TRU-02)', () => {
    const en = render('en', BY_DAY);
    expect(en).toContain(`<dt>${catalogues.en['person.born']}</dt><dd data-testid="person-born"><span data-testid="person-born-text">24 April 1452</span></dd>`);
    expect(en).toContain(`<dt>${catalogues.en['person.died']}</dt><dd data-testid="person-died"><span data-testid="person-died-text">12 May 1519</span>`);
    expect(en).not.toContain('person-born-note');
    const it = render('it', BY_DAY);
    expect(it).toContain('data-testid="person-born-text">24 aprile 1452<');
    expect(it).toContain(`<dt>${catalogues.it['person.died']}</dt>`);
  });

  it('writes a coarser date at its precision, with the note (PRD-TRU-02)', () => {
    const en = render('en', BY_DECADE);
    expect(en).toContain('data-testid="person-born-text">1360s<');
    expect(en).toContain('data-testid="person-born-note">dated only to the decade<');
    expect(en).toContain('data-testid="person-died-text">1430<');
    const it = render('it', BY_DECADE);
    expect(it).toContain('data-testid="person-born-text">1360–1369<');
    expect(render('en', NO_BIRTH)).toContain('data-testid="person-died-text">15th century<');
  });

  it('says "not in the data" for a missing or unusable date, never a made-up one', () => {
    expect(render('en', NO_BIRTH)).toContain(`data-testid="person-born-missing">${catalogues.en['person.date.missing']}<`);
    expect(render('it', NO_BIRTH)).toContain(`>${catalogues.it['person.date.missing']}<`);
    for (const bad of [null, undefined, 'x', {}, { value: 1500 }, { value: Number.NaN, precisionYears: 1 }, { value: 1500, precisionYears: 0 }, { value: 1500, precisionYears: -1 }]) {
      expect(usableDate(bad)).toBeNull();
    }
    expect(usableDate({ value: 1500, precisionYears: 1 })).toEqual({ value: 1500, precisionYears: 1 });
  });

  it('lists the events with the place history block, under its own test IDs, and loads them first', () => {
    const en = render('en', BY_DAY);
    expect(en).toContain(`>${catalogues.en['person.events']}</h4>`);
    expect(en).toContain(`data-testid="person-events-loading">${catalogues.en['place.history.loading']}<`);
    expect(en).not.toContain('place-history');
  });

  it('cites the Wikidata item with a checked link, and the src:wikidata record (PRD-TRU-01)', () => {
    const en = render('en', WIKIDATA);
    expect(en).toContain(`>${catalogues.en['person.sources']}</h4><ul class="event-sources" data-testid="person-sources">`);
    expect(en).toContain('<a href="https://www.wikidata.org/wiki/Q762" target="_blank" rel="noopener noreferrer"><span><span dir="auto">Q762</span></span></a>');
    expect(en).toContain('<span lang="en">src:wikidata</span>'); // sources.json has not loaded in a first render
    expect(render('it', WIKIDATA)).toContain(`>${catalogues.it['person.sources']}</h4>`);
    // A record ID that is not a QID gets the source line with no link.
    const synthetic = render('en', BY_DAY);
    expect(synthetic).toContain('data-testid="person-sources"><li><span lang="en">src:wikidata</span></li></ul>');
    expect(synthetic).not.toContain('wikidata.org');
  });

  it('puts the sources first, right under the name and above the dates and the events, so they sit above the phone sheet\'s fold (PRD-TRU-01)', () => {
    for (const lang of ['en', 'it'] as const) {
      const html = render(lang, WIKIDATA);
      const at = (s: string) => html.indexOf(s);
      expect(at('data-testid="person-sources"')).toBeGreaterThanOrEqual(0);
      expect(at('data-testid="person-sources"')).toBeLessThan(at('data-testid="person-born"'));
      expect(at('data-testid="person-born"')).toBeLessThan(at(`>${catalogues[lang]['person.events']}</h4>`));
    }
  });
});

/** #291: a portrait, in the detail record as the pipeline writes it (the file named by the QID, both sizes, the credit). */
const PORTRAIT = {
  file: 'media/Q762.webp', width: 253, height: 320, author: 'Attributed to Francesco Melzi', license: 'LicenseRef-PublicDomain',
  licenseName: 'Public domain', licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
  page: 'https://commons.wikimedia.org/wiki/File:Francesco_Melzi_-_Portrait_of_Leonardo.png', title: 'Francesco Melzi - Portrait of Leonardo.png',
  large: { file: 'media/Q762.960.webp', width: 759, height: 960 }, role: 'p18',
};

describe('the portrait of a person (#291)', () => {
  const with_ = person({ id: 'wd:Q762', names: { en: 'Leonardo da Vinci', it: 'Leonardo da Vinci' }, death: { value: 1519, precisionYears: 1 }, photo: PORTRAIT });

  it('shows the portrait with its credit under the sources and the dates, in both languages', () => {
    for (const lang of ['en', 'it'] as const) {
      const html = render(lang, with_);
      expect(html).toContain('data-testid="event-photo"');
      expect(html).toContain('src="/data/media/Q762.webp"');
      expect(html).toContain(lang === 'en' ? 'alt="Picture of Leonardo da Vinci"' : 'alt="Immagine di Leonardo da Vinci"');
      expect(html).toContain(lang === 'en' ? 'Author: ' : 'Autore: ');
      expect(html).toContain('Attributed to Francesco Melzi');
      expect(html).toContain('href="https://creativecommons.org/publicdomain/mark/1.0/"');
      expect(html).toContain('href="https://commons.wikimedia.org/wiki/File:Francesco_Melzi_-_Portrait_of_Leonardo.png"');
      const at = (s: string) => html.indexOf(s);
      expect(at('data-testid="person-sources"')).toBeLessThan(at('data-testid="person-died"'));
      expect(at('data-testid="person-died"')).toBeLessThan(at('data-testid="event-photo"'));
    }
  });

  it('shows no figure and no empty box for a person with no portrait', () => {
    expect(render('en', WIKIDATA)).not.toContain('event-photo');
  });

  it('draws nothing for a portrait whose file is not named by the person (the panel checks the record)', () => {
    const wrong = person({ id: 'wd:Q762', names: { en: 'L' }, photo: { ...PORTRAIT, file: 'media/Q1.webp' } });
    expect(render('en', wrong)).not.toContain('event-photo');
  });
});

describe('a life date', () => {
  it('names its place as a button that opens it, or "name not available"; nothing with no place', () => {
    const onOpen = vi.fn();
    const date = { value: 1519.358904109589, precisionYears: DAY };
    const named = markup('it', <LifeDate date={date} testId="person-died" place={{ id: 'test:place-a', names: { en: 'Synthetic Manor', it: 'Maniero Sintetico' } }} onOpen={onOpen} />);
    expect(named).toContain('<span class="event-note" data-testid="person-died-place">Luogo: <button type="button" class="event-related-button" data-testid="person-died-place-button" data-id="test:place-a"><span><span dir="auto">Maniero Sintetico</span></span></button></span>');
    const missing = markup('en', <LifeDate date={date} testId="person-died" place={{ id: 'test:place-a', names: null }} onOpen={onOpen} />);
    expect(missing).toContain(`Place: <span class="event-name-missing">${catalogues.en['event.name.missing']}</span>`);
    expect(missing).not.toContain('<button');
    expect(missing).not.toContain('test:place-a');
    expect(markup('en', <LifeDate date={date} testId="person-died" place={undefined} onOpen={onOpen} />)).not.toContain('person-died-place');
  });
});

describe('the calendar note of a life date', () => {
  const place = undefined;
  const julian = { value: 1452.311475409836, precisionYears: DAY, calendarNote: 'julian' };
  const born = (lang: 'en' | 'it', date: unknown) => markup(lang, <LifeDate date={date} testId="person-born" place={place} onOpen={vi.fn()} />);

  it('shows the Julian note in English and Italian, beside the date it belongs to', () => {
    expect(born('en', julian)).toContain(`<span class="event-note" data-testid="person-born-calendar">${catalogues.en['event.calendar.julian']}</span>`);
    expect(born('it', julian)).toContain(`<span class="event-note" data-testid="person-born-calendar">${catalogues.it['event.calendar.julian']}</span>`);
    expect(catalogues.en['event.calendar.julian']).not.toBe(catalogues.it['event.calendar.julian']);
  });

  it('shows no note without the field, for an unknown note, or for a date it cannot write', () => {
    expect(born('en', { ...julian, calendarNote: undefined })).not.toContain('person-born-calendar');
    expect(born('en', { ...julian, calendarNote: 'mayan' })).not.toContain('person-born-calendar');
    expect(born('en', { ...julian, calendarNote: 1 })).not.toContain('person-born-calendar');
    expect(born('en', { ...julian, precisionYears: 0 })).toContain(`data-testid="person-born-missing">${catalogues.en['person.date.missing']}<`);
    expect(born('en', { ...julian, precisionYears: 0 })).not.toContain('person-born-calendar');
    expect(usableDate(julian)).toEqual(julian);
  });
});

describe('the events block', () => {
  const row: LookupOut = { id: 'test:event-a', title: 'Synthetic Event', titleLang: 'en', fallback: false, interval: { start: 1490, end: 1500 }, precisionYears: 10, personIds: ['test:person-day'], placeId: null };
  const history = (events: LookupOut[] | undefined, extra: Partial<{ more: number; failed: boolean }> = {}) => ({ events, loading: false, failed: false, more: 0, loadMore: vi.fn(), retry: vi.fn(), ...extra });

  it('offers "Load more" with the count, and Retry after a failed page, under the person\'s test IDs', () => {
    const more = markup('en', <HistoryItems history={history([row], { more: 3 })} onOpen={vi.fn()} testId="person-events" emptyKey="person.history.empty" />);
    expect(more).toContain('data-testid="person-events-more">Load more (3 more items)</button>');
    expect(more).not.toContain('place-history');
    const failed = markup('it', <HistoryItems history={history([row], { failed: true })} onOpen={vi.fn()} testId="person-events" emptyKey="person.history.empty" />);
    expect(failed).toContain(`data-testid="person-events-failed">${catalogues.it['place.history.failed']}<`);
    expect(failed).toContain(`data-testid="person-events-retry">${catalogues.it['place.history.retry']}</button>`);
    expect(failed).not.toContain('person-events-more');
  });

  it('shows rows and the person\'s "No dated items" under its own test IDs; the place view keeps its own', () => {
    const rows = markup('en', <HistoryItems history={history([row])} onOpen={vi.fn()} testId="person-events" emptyKey="person.history.empty" />);
    expect(rows).toContain('data-testid="person-events-row" data-id="test:event-a"><span class="event-note" data-testid="person-events-when">1490s</span>');
    const empty = markup('it', <HistoryItems history={history([])} onOpen={vi.fn()} testId="person-events" emptyKey="person.history.empty" />);
    expect(empty).toContain(`data-testid="person-events-empty">${catalogues.it['person.history.empty']}<`);
    const place = markup('en', <HistoryItems history={history([])} onOpen={vi.fn()} />);
    expect(place).toContain(`data-testid="place-history-empty">${catalogues.en['place.history.empty']}<`);
  });
});
