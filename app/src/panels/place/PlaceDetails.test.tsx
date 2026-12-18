import { describe, expect, it, vi } from 'vitest';
import type { DetailShard } from '@diorama/schema';
import type { PolityHere } from '../../data/polityAt';
import type { LookupOut } from '../../data/protocol';
import { EMPTY_ITEM, ItemContext, type ItemStore } from '../event/store';
import { BordersContext } from '../../state/layers';
import { PolityContext, type PolityStore } from '../polity/store';
import { catalogues, markup } from '../testing';
import { HISTORY_CHUNKS, historyNeedle, historyPeople, keepPeople, sortHistory } from './history';
import { HistoryItems, PLACE_TYPES, PlaceDetails, PolityLine, placeQid } from './PlaceDetails';

/**
 * #58 PR 2: the place view. The place is Santa Maria delle Grazie as `details/a4.json` holds it on the
 * fixture build; the rows are what the worker `lookup` answers for its two events there.
 */

const PLACE = {
  id: 'wd:Q244952',
  kind: 'place',
  record: {
    id: 'wd:Q244952',
    names: { en: 'Santa Maria delle Grazie', fr: 'église Santa Maria delle Grazie de Milan', it: 'chiesa di Santa Maria delle Grazie' },
    point: { type: 'Point', coordinates: [9.1711111111111, 45.465833333333] },
    placeType: 'religious-building',
    interval: { start: 1401 },
    eventIds: ['wd:Q128910', 'wd:Q244952#P571'],
  },
  relationships: [],
  relatedEvents: [{ id: 'wd:Q128910', chunks: ['1050-1500'] }, { id: 'wd:Q244952#P571', chunks: ['long-1000-1500', 'long-1500-1800'] }],
} as unknown as Extract<DetailShard, { kind: 'place' }>;

const SUPPER: LookupOut = { id: 'wd:Q128910', title: 'The Last Supper', titleLang: 'en', fallback: false, interval: { start: 1490, end: 1500 }, precisionYears: 10, personIds: ['wd:Q762'], placeId: 'wd:Q244952' };
const BUILT: LookupOut = {
  id: 'wd:Q244952#P571',
  title: 'Santa Maria delle Grazie',
  titleLang: 'en',
  fallback: false,
  interval: { start: 1401, end: 1501 },
  precisionYears: 100,
  personIds: ['wd:Q7793', 'wd:Q1394214', 'wd:Q3903340', 'wd:Q31033707'],
  placeId: 'wd:Q244952',
};

const MILAN: PolityHere = {
  kind: 'polity',
  selected: {
    e: 'wd:Q153529',
    agg: false,
    rowId: 'geo:11e481d4b5e5f4ae',
    name: { n: 'Duchy of Milan', nIt: 'Ducato di Milano' },
    detail: null,
  },
};

function renderPlace(lang: 'en' | 'it', detail: typeof PLACE = PLACE): string {
  const store: ItemStore = { state: EMPTY_ITEM, link: vi.fn(), retry: vi.fn(), clear: vi.fn(), replace: vi.fn(), date: () => 1500 };
  const polity = { select: vi.fn(), focusMap: { current: null }, state: {} } as unknown as PolityStore;
  return markup(
    lang,
    <PolityContext value={polity}>
      <ItemContext value={store}>
        <PlaceDetails detail={detail} focusRow={null} focusRequest={0} focusTitle={vi.fn()} />
      </ItemContext>
    </PolityContext>,
  );
}

const history = (events: LookupOut[] | undefined, extra: Partial<{ loading: boolean; failed: boolean; more: number }> = {}) => ({
  events,
  loading: false,
  failed: false,
  more: 0,
  loadMore: vi.fn(),
  retry: vi.fn(),
  ...extra,
});

const PHOTO = {
  file: 'media/Q244952.webp', width: 320, height: 210, author: 'Old Pionear', license: 'CC-BY-SA-4.0', licenseName: 'CC BY-SA 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/', page: 'https://commons.wikimedia.org/wiki/File:Grazie.jpg', title: 'Grazie.jpg',
};
const withPhoto = (photo: unknown, id = 'wd:Q244952') => ({ ...PLACE, id, record: { ...PLACE.record, id, photo } }) as unknown as typeof PLACE;

describe('the place photo (#130)', () => {
  it.each(['en', 'it'] as const)('comes after the Wikidata sources and before the facts, in %s, with the place name as its alt text', (lang) => {
    const html = renderPlace(lang, withPhoto(PHOTO));
    expect(html).toContain('<img src="/data/media/Q244952.webp"');
    expect(html).toContain(`alt="${catalogues[lang]['photo.alt'].replace('{name}', lang === 'it' ? 'chiesa di Santa Maria delle Grazie' : 'Santa Maria delle Grazie')}"`);
    // On a phone the sources stay on screen without a scroll (#209, #167): the photo is below them.
    expect(html.indexOf('data-testid="place-sources"')).toBeLessThan(html.indexOf('data-testid="event-photo"'));
    expect(html.indexOf('data-testid="event-photo"')).toBeLessThan(html.indexOf('data-testid="place-type"'));
  });

  it('shows no photo and no empty box without one, or when the file or licence do not fit the record', () => {
    for (const bad of [undefined, { ...PHOTO, file: 'media/Q1.webp' }, { ...PHOTO, license: 'CC-BY-NC-4.0' },
      { ...PHOTO, licenseUrl: 'https://creativecommons.org/licenses/by-nc/4.0/' }]) {
      const html = renderPlace('en', withPhoto(bad));
      expect(html).not.toContain('event-photo');
      expect(html).not.toContain('<img');
    }
  });
});

describe('the place view', () => {
  it('shows the type, the history loading and the Wikidata source; never the place\'s own interval (Q4)', () => {
    const en = renderPlace('en');
    expect(en).toContain(`<dt>${catalogues.en['place.type']}</dt><dd data-testid="place-type">${catalogues.en['place.type.religious-building']}</dd>`);
    expect(en).toContain(`>${catalogues.en['place.history']}</h4>`);
    expect(en).toContain(`data-testid="place-history-loading">${catalogues.en['place.history.loading']}<`);
    expect(en).toContain('<a href="https://www.wikidata.org/wiki/Q244952" target="_blank" rel="noopener noreferrer"><span><span dir="auto">Q244952</span></span></a>');
    expect(en).toContain('<span lang="en">src:wikidata</span>'); // sources.json has not loaded in a first render
    expect(en).not.toContain('1401');
    const it = renderPlace('it');
    expect(it).toContain(`data-testid="place-type">${catalogues.it['place.type.religious-building']}<`);
    expect(it).toContain(`>${catalogues.it['place.sources']}</h4>`);
  });

  it('has a word for every place type the pipeline gives, in both languages; an unknown type shows as is', () => {
    expect(PLACE_TYPES).toHaveLength(8);
    for (const slug of PLACE_TYPES) {
      expect(catalogues.en[`place.type.${slug}`]).toBeTruthy();
      expect(catalogues.it[`place.type.${slug}`]).toBeTruthy();
    }
    const odd = { ...PLACE, record: { ...PLACE.record, placeType: 'lighthouse' } } as typeof PLACE;
    const store = { state: EMPTY_ITEM, link: vi.fn(), retry: vi.fn(), clear: vi.fn(), replace: vi.fn(), date: () => 1500 } as ItemStore;
    const html = markup(
      'it',
      <PolityContext value={{ select: vi.fn() } as unknown as PolityStore}>
        <ItemContext value={store}>
          <PlaceDetails detail={odd} focusRow={null} focusRequest={0} focusTitle={vi.fn()} />
        </ItemContext>
      </PolityContext>,
    );
    // Through SourceText: the English slug carries its language and the marker for an Italian reader.
    expect(html).toContain('data-testid="place-type"><span><span dir="auto" lang="en">lighthouse</span><span class="lang-marker" aria-hidden="true">EN</span>');
  });

  it('links only a checked QID', () => {
    expect(placeQid('wd:Q244952')).toBe('Q244952');
    for (const bad of ['wd:Q0', 'Q244952', 'wd:Q244952#P571', 'wd:Q1 ', 'javascript:alert(1)']) expect(placeQid(bad)).toBeNull();
  });
});

describe('"In {polity}" (Q4)', () => {
  it('is a button naming the polity drawn under the place, in the reader\'s language', () => {
    const it = markup('it', <PolityLine here={MILAN} onSelect={vi.fn()} />);
    expect(it).toBe('<button type="button" class="event-related-button" data-testid="place-polity-button" data-id="wd:Q153529">In <span data-testid="polity-name-text">Ducato di Milano</span></button>');
    expect(markup('en', <PolityLine here={MILAN} onSelect={vi.fn()} />)).toContain('>Duchy of Milan</span>');
  });

  it('says "not on the map now" off screen, names no polity where none is drawn, and waits for the first answer', () => {
    expect(markup('en', <PolityLine here={{ kind: 'off' }} onSelect={vi.fn()} />)).toBe(`<span data-testid="place-polity-off">${catalogues.en['place.polity.off']}</span>`);
    expect(markup('it', <PolityLine here={{ kind: 'none' }} onSelect={vi.fn()} />)).toBe(`<span data-testid="place-polity-none">${catalogues.it['place.polity.none']}</span>`);
    expect(markup('en', <PolityLine here={undefined} onSelect={vi.fn()} />)).toBe('');
  });

  it('says the borders are hidden, not "none" or "not on the map", while they are off (#62 review S1)', () => {
    for (const lang of ['en', 'it'] as const) {
      for (const here of [MILAN, { kind: 'none' } as const, { kind: 'off' } as const, undefined]) {
        const html = markup(lang, <BordersContext value={false}><PolityLine here={here} onSelect={vi.fn()} /></BordersContext>);
        expect(html).toBe(`<span data-testid="place-polity-hidden">${catalogues[lang]['layers.bordersHidden']}</span>`);
      }
    }
  });
});

describe('the history', () => {
  it('lists the rows oldest first as buttons, each with its date at the source\'s precision and its title (en, it)', () => {
    const rows = sortHistory([SUPPER, BUILT]);
    expect(rows.map((r) => r.id)).toEqual(['wd:Q244952#P571', 'wd:Q128910']);
    const en = markup('en', <HistoryItems history={history(rows)} onOpen={vi.fn()} />);
    expect(en.match(/data-testid="place-history-row"/g)).toHaveLength(2);
    expect(en).toContain('data-id="wd:Q244952#P571"><span class="event-note" data-testid="place-history-when">15th century</span><span><span dir="auto">Santa Maria delle Grazie</span></span></button>');
    expect(en).toContain('data-id="wd:Q128910"><span class="event-note" data-testid="place-history-when">1490s</span><span><span dir="auto">The Last Supper</span></span></button>');
    const it = markup('it', <HistoryItems history={history(rows)} onOpen={vi.fn()} />);
    expect(it).toContain('data-testid="place-history-when">XV secolo</span>');
    expect(it).toContain('data-testid="place-history-when">1490–1499</span>');
    // Markup in a title is text (AC-25).
    const probe = markup('en', <HistoryItems history={history([{ ...SUPPER, title: 'a <b>b</b>' }])} onOpen={vi.fn()} />);
    expect(probe).toContain('a &lt;b&gt;b&lt;/b&gt;');
    expect(probe).not.toContain('<b>');
  });

  it('sorts by start, then end with an open end last, then ID', () => {
    const at = (id: string, start: number, end?: number): LookupOut => ({ ...SUPPER, id, interval: end === undefined ? { start } : { start, end } });
    expect(sortHistory([at('wd:Q3', 1500), at('wd:Q2', 1500, 1600), at('wd:Q1', 1500, 1600), at('wd:Q4', 1400, 1401)]).map((e) => e.id)).toEqual(['wd:Q4', 'wd:Q1', 'wd:Q2', 'wd:Q3']);
  });

  it('says "No dated items" for an empty history, "could not be loaded" with Retry, and "Load more" with the count', () => {
    expect(markup('en', <HistoryItems history={history([])} onOpen={vi.fn()} />)).toContain(`data-testid="place-history-empty">${catalogues.en['place.history.empty']}<`);
    expect(catalogues.en['place.history.empty']).toBe('No dated items in the data for this place');
    const failed = markup('it', <HistoryItems history={history(undefined, { failed: true })} onOpen={vi.fn()} />);
    expect(failed).toContain(`data-testid="place-history-failed">${catalogues.it['place.history.failed']}<`);
    expect(failed).toContain('data-testid="place-history-retry"');
    expect(failed).not.toContain('place-history-empty');
    const more = markup('en', <HistoryItems history={history([SUPPER], { more: 3 })} onOpen={vi.fn()} />);
    expect(more).toContain('data-testid="place-history-more">Load more (3 more items)</button>');
    expect(markup('it', <HistoryItems history={history([SUPPER], { more: 1 })} onOpen={vi.fn()} />)).toContain('Carica altri (ancora un elemento)');
    // A later page that failed keeps the rows already shown, and offers Retry, not "Load more".
    const later = markup('en', <HistoryItems history={history([SUPPER], { failed: true, more: 3 })} onOpen={vi.fn()} />);
    expect(later).toContain('data-testid="place-history-row"');
    expect(later).toContain('data-testid="place-history-retry"');
    expect(later).not.toContain('place-history-more');
    expect(HISTORY_CHUNKS).toBe(6);
  });

  it('names at most 12 people of the rows, each once, in row order, then counts the rest', () => {
    expect(historyPeople(sortHistory([SUPPER, BUILT]))).toEqual({ shown: [...BUILT.personIds, 'wd:Q762'], more: 0 });
    const many = Array.from({ length: 15 }, (_, i) => `wd:Q${i + 1}`);
    expect(historyPeople([{ ...SUPPER, personIds: many }, { ...BUILT, personIds: ['wd:Q1', 'wd:Q99'] }])).toEqual({ shown: many.slice(0, 12), more: 4 });
  });

  it('never names more than 12 people per selection: names once shown stay as "Load more" adds rows (m5)', () => {
    const first = keepPeople([], [BUILT, SUPPER]);
    expect(first).toEqual({ shown: [...BUILT.personIds, 'wd:Q762'], more: 0 });
    // A later page brings an older row with 10 new people: they join only up to 12, after the ones shown.
    const older = { ...SUPPER, id: 'wd:Q1', interval: { start: 1300 }, personIds: Array.from({ length: 10 }, (_, i) => `wd:Q${100 + i}`) };
    const next = keepPeople(first.shown, sortHistory([older, BUILT, SUPPER]));
    expect(next.shown.slice(0, 5)).toEqual(first.shown);
    expect(next.shown).toHaveLength(12);
    expect(next.more).toBe(3);
    // Another page changes nothing once 12 are named: no new person shard loads.
    expect(keepPeople(next.shown, [{ ...older, personIds: ['wd:Q999'] }, BUILT, SUPPER]).shown).toEqual(next.shown);
  });

  it('pages from the timeline date, or from year 0 when the store gives no date', () => {
    expect(historyNeedle(1500)).toBe(1500);
    expect(historyNeedle(-3000.5)).toBe(-3000.5);
    expect(historyNeedle(Number.NaN)).toBe(0);
    expect(historyNeedle(Infinity)).toBe(0);
  });
});
