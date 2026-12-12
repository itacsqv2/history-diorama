import { describe, expect, it, vi } from 'vitest';
import type { DetailShard, EventChunkIndex, HistoricalEvent } from '@diorama/schema';
import { nearestInYears, withinPage } from '../../data/host';
import type { LookupAnswer, LookupItem, LookupOut } from '../../data/protocol';
import { EMPTY_ITEM, ItemContext, type ItemStore } from '../event/store';
import { NAME_LIMIT } from '../event/names';
import { catalogues, markup } from '../testing';
import {
  EventsFound,
  loadRelated,
  PlaceItems,
  RELATED_CHUNKS,
  RELATED_ROWS,
  RelatedLists,
  relatedPlaces,
  relatedRequest,
  Status,
  withinYears,
  type RelatedDeps,
} from './related';

/**
 * #58 PR 3: a polity's related events and places. The records are those of the fixture build: the
 * Duchy of Milan (`details/8d.json`), whose three events all lie outside its 1497–1501 row, and the
 * Principality of Wallachia, whose 1500 rows name a place each. Chunk keys and intervals are those of
 * the data-2026-12-11 full build, where wd:Q30 lists events in 10 chunks.
 */

const MILAN = {
  id: 'wd:Q153529',
  kind: 'entity',
  record: { id: 'wd:Q153529', names: { en: 'Duchy of Milan', it: 'Ducato di Milano' }, type: 'polity' },
  relationships: [],
  relatedEvents: [
    { id: 'wd:Q746443#P571', chunks: ['1050-1500'] },
    { id: 'wd:Q1355145', chunks: ['1050-1500'] },
    { id: 'wd:Q1429256', chunks: ['1500-1585'] },
  ],
} as unknown as DetailShard;

const MILAN_ROW = { start: 1497, last: 1501 };

const row = (id: string, title: string, start: number, end: number, placeId: string | null): LookupOut => ({
  id,
  title,
  titleLang: 'en',
  fallback: false,
  interval: { start, end },
  precisionYears: 1,
  personIds: [],
  placeId,
});

const URECHESTI = row('wd:Q3915396#P571', 'Urechești', 1500, 1501, 'wd:Q3915396');
const VADASTRITA = row('wd:Q1109955#P571', 'Vădăstrița', 1501, 1502, 'wd:Q1109955');
const PLOIESTI = row('wd:Q179585#P571', 'Ploiești', 1503, 1504, 'wd:Q179585');
const COGNAC = row('wd:Q1429256', 'War of the League of Cognac', 1526, 1531, null);

/** A detail loader and a lookup that record their calls. */
function deps(detail: DetailShard | null | Error, answer: LookupAnswer | Error = { events: [], more: 0 }) {
  const getDetail = vi.fn((_id: string, _options?: { reload?: boolean }) => (detail instanceof Error ? Promise.reject(detail) : Promise.resolve(detail)));
  const lookup = vi.fn((_items: readonly LookupItem[], _lang: string, _options: unknown) => (answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)));
  return { getDetail, lookup, deps: { getDetail, lookup } as RelatedDeps };
}

const ITEM_STORE: ItemStore = { state: EMPTY_ITEM, link: () => {}, retry: () => {}, clear: () => {}, replace: () => {}, date: () => 1500 };

describe('related lists (#58 PR 3): nothing loads before a disclosure opens', () => {
  it('asks for nothing until a list is opened', () => {
    expect(relatedRequest(false, MILAN.id, MILAN_ROW, 'en', 0)).toBeNull();
    expect(relatedRequest(true, MILAN.id, MILAN_ROW, 'en', 0)).toEqual({ e: MILAN.id, start: 1497, last: 1501, lang: 'en', attempt: 0 });
  });

  it('renders two closed disclosures with aria-expanded and aria-controls, and calls no loader', () => {
    const d = deps(MILAN);
    for (const lang of ['en', 'it'] as const) {
      const html = markup(lang, <ItemContext value={ITEM_STORE}><RelatedLists e={MILAN.id} years={MILAN_ROW} deps={d.deps} /></ItemContext>);
      expect(html.match(/aria-expanded="false"/g)).toHaveLength(2);
      expect(html.match(/aria-controls="[^"]+"/g)).toHaveLength(2);
      expect(html).toContain(`>${catalogues[lang]['polity.related.events']}</button>`);
      expect(html).toContain(`>${catalogues[lang]['polity.related.places']}</button>`);
      // The regions exist, for aria-controls, hidden and empty.
      expect(html).toMatch(/<div id="[^"]+" hidden="" data-testid="polity-events"><\/div>/);
      expect(html).toMatch(/<div id="[^"]+" hidden="" data-testid="polity-places"><\/div>/);
    }
    expect(d.getDetail).not.toHaveBeenCalled();
    expect(d.lookup).not.toHaveBeenCalled();
  });
});

describe('related lists (#58 PR 3): the lookup is limited to the row years', () => {
  it('bounds the lookup to the row as [start, last + 1), with the date held inside it', () => {
    expect(withinYears(MILAN_ROW, 1500)).toEqual({ start: 1497, end: 1502, near: 1500, chunks: RELATED_CHUNKS, rows: RELATED_ROWS });
    expect(withinYears(MILAN_ROW, 1650).near).toBe(1502);
    expect(withinYears(MILAN_ROW, 1200).near).toBe(1497);
    expect(withinYears(MILAN_ROW, Number.NaN).near).toBe(1497);
    expect([RELATED_CHUNKS, RELATED_ROWS]).toEqual([4, 50]);
  });

  it("loads the entity's shard, then one lookup of its related events within the row", async () => {
    const d = deps(MILAN, { events: [], more: 3 });
    const within = withinYears(MILAN_ROW, 1500);
    await expect(loadRelated(MILAN.id, within, 'en', d.deps)).resolves.toEqual({ kind: 'found', events: [], more: 3 });
    expect(d.getDetail).toHaveBeenCalledWith('wd:Q153529', { reload: false });
    expect(d.lookup).toHaveBeenCalledTimes(1);
    const [items, lang, options] = d.lookup.mock.calls[0];
    expect(items).toEqual(MILAN.relatedEvents);
    expect(lang).toBe('en');
    expect(options).toMatchObject({ reload: false, within: { start: 1497, end: 1502, near: 1500, chunks: 4, rows: 50 } });
  });

  it('Retry reloads the shard and the chunks past the HTTP cache', async () => {
    const d = deps(MILAN);
    await loadRelated(MILAN.id, withinYears(MILAN_ROW, 1500), 'it', d.deps, { reload: true });
    expect(d.getDetail).toHaveBeenCalledWith('wd:Q153529', { reload: true });
    expect(d.lookup.mock.calls[0][2]).toMatchObject({ reload: true });
  });

  it('sorts the rows oldest first', async () => {
    const d = deps(MILAN, { events: [PLOIESTI, URECHESTI, VADASTRITA], more: 0 });
    const found = await loadRelated(MILAN.id, withinYears({ start: 1422, last: 1528 }, 1500), 'en', d.deps);
    expect(found).toMatchObject({ kind: 'found', events: [URECHESTI, VADASTRITA, PLOIESTI] });
  });
});

/** The chunk keys and intervals of the data-2026-12-11 build that list wd:Q30's events. */
const Q30_CHUNKS = (
  [
    ['1500-1790', 1500, 1790], ['1790-1800', 1790, 1800], ['1800-1855', 1800, 1855], ['1855-1901', 1855, 1901], ['1901-1938', 1901, 1938],
    ['1938-1971', 1938, 1971], ['1971-2006', 1971, 2006], ['2006-2030', 2006, 2030], ['long-1500-1800', 1500, 1800], ['long-1800-2025', 1800, 2025],
  ] as const
).map(([key, start, end]) => ({ key, path: `events/${key}.json`, interval: { start, end } })) as unknown as EventChunkIndex[];

describe('related lists (#58 PR 3): the caps and "N more in other periods"', () => {
  it('reads at most 4 of the chunks that overlap the row, nearest the date first', () => {
    const items: LookupItem[] = Q30_CHUNKS.map((c, i) => ({ id: `wd:Q${i + 1}`, chunks: [c.key] }));
    // A row of 1776-2024 overlaps all 10 chunks; at 1945 the nearest are 1938-1971, then the long
    // 1800-2025 chunk that holds the date too, then 1901-1938 and 1971-2006, 7 and 26 years off.
    const page = withinPage(items, Q30_CHUNKS, { start: 1776, end: 2025, near: 1945, chunks: 4, rows: 50 });
    expect(page.items.flatMap((i) => i.chunks)).toEqual(['1901-1938', '1938-1971', '1971-2006', 'long-1800-2025']);
    expect(page.more).toBe(6);
  });

  it('never reads a chunk outside the row years, and counts its items as other periods', () => {
    const items: LookupItem[] = [
      { id: 'wd:Q1', chunks: ['1790-1800'] },
      { id: 'wd:Q2', chunks: ['1500-1790', 'long-1500-1800'] },
      { id: 'wd:Q3', chunks: ['1855-1901'] },
    ];
    const page = withinPage(items, Q30_CHUNKS, { start: 1790, end: 1800, near: 1795, chunks: 4, rows: 50 });
    expect(page).toEqual({ items: [{ id: 'wd:Q1', chunks: ['1790-1800'] }, { id: 'wd:Q2', chunks: ['long-1500-1800'] }], more: 1 });
  });

  it('keeps the 50 events nearest the date inside the row; the rest, and those outside it, are counted', () => {
    const inside = Array.from({ length: 60 }, (_, i) => ({ id: `wd:Q${100 + i}`, interval: { start: 1800 + i, end: 1801 + i } }));
    const outside = [{ id: 'wd:Q1', interval: { start: 1700, end: 1701 } }];
    const kept = nearestInYears([...inside, ...outside] as unknown as HistoricalEvent[], { start: 1790, end: 1900, near: 1800, chunks: 4, rows: 50 });
    expect(kept.events).toHaveLength(50);
    expect(kept.events.map((e) => e.id)).toEqual(inside.slice(0, 50).map((e) => e.id));
    expect(kept.more).toBe(11);
  });

  it('says "N more in other periods" under the rows, in English and Italian', () => {
    const found = { kind: 'found' as const, events: [COGNAC], more: 2 };
    const en = markup('en', <EventsFound found={found} years={{ start: 1526, last: 1531 }} onOpen={() => {}} />);
    expect(en).toContain('data-testid="polity-events-more">2 more in other periods</p>');
    const it1 = markup('it', <EventsFound found={{ ...found, more: 1 }} years={{ start: 1526, last: 1531 }} onOpen={() => {}} />);
    expect(it1).toContain('data-testid="polity-events-more">un altro in altri periodi</p>');
    const it3 = markup('it', <EventsFound found={{ ...found, more: 3 }} years={{ start: 1526, last: 1531 }} onOpen={() => {}} />);
    expect(it3).toContain('data-testid="polity-events-more">altri 3 in altri periodi</p>');
  });

  it('shows each row as a button in the place history format', () => {
    const html = markup('en', <EventsFound found={{ kind: 'found', events: [URECHESTI, COGNAC], more: 0 }} years={{ start: 1422, last: 1528 }} onOpen={() => {}} />);
    expect(html).toContain('<button type="button" class="event-related-button" data-testid="polity-event-row" data-id="wd:Q3915396#P571"><span class="event-note" data-testid="polity-event-when">1500</span>');
    expect(html).toContain('data-id="wd:Q1429256"><span class="event-note" data-testid="polity-event-when">1526 – 1530</span>');
    expect(html).not.toContain('polity-events-more');
  });
});

describe('related lists (#58 PR 3): the places of these events', () => {
  it('are the distinct placeIds of the rows, by their earliest event, then ID', () => {
    const again = row('wd:Q3915396#P9', 'Urechești, later', 1510, 1511, 'wd:Q3915396');
    expect(relatedPlaces([PLOIESTI, again, COGNAC, VADASTRITA, URECHESTI])).toEqual({ shown: ['wd:Q3915396', 'wd:Q1109955', 'wd:Q179585'], more: 0 });
    // The same start: by ID.
    const twin = row('wd:Q1#P571', 'twin', 1500, 1501, 'wd:Q1');
    expect(relatedPlaces([URECHESTI, twin]).shown).toEqual(['wd:Q1', 'wd:Q3915396']);
  });

  it(`names at most ${NAME_LIMIT} and counts the rest`, () => {
    const many = Array.from({ length: 20 }, (_, i) => row(`wd:Q${i + 1}#P571`, `t${i}`, 1500 + i, 1501 + i, `wd:Q${i + 1}`));
    expect(relatedPlaces(many)).toEqual({ shown: many.slice(0, NAME_LIMIT).map((e) => e.placeId), more: 8 });
  });

  it('shows each named place as a button that selects it, a missing name as text, then "and N more"', () => {
    const onOpen = vi.fn();
    const html = markup('it', <PlaceItems names={[{ id: 'wd:Q3915396', names: { en: 'Urechești', it: 'Urechești' } }, { id: 'wd:Q1109955', names: null }]} more={2} onOpen={onOpen} />);
    expect(html).toContain('data-testid="polity-place-row" data-id="wd:Q3915396"><span><span dir="auto">Urechești</span></span></button>');
    expect(html).toContain(`data-testid="polity-place-missing">${catalogues.it['event.name.missing']}</span>`);
    expect(html).not.toContain('wd:Q1109955');
    expect(html).toContain('data-testid="polity-places-more">e altri 2</li>');
  });
});

describe('related lists (#58 PR 3): missing detail, failure and empty states', () => {
  it('an entity without a detail record has no lists, and no lookup runs', async () => {
    const d = deps(null);
    await expect(loadRelated('wd:Q1', withinYears(MILAN_ROW, 1500), 'en', d.deps)).resolves.toEqual({ kind: 'missing' });
    expect(d.lookup).not.toHaveBeenCalled();
    const notEntity = deps({ ...MILAN, kind: 'place' } as unknown as DetailShard);
    await expect(loadRelated(MILAN.id, withinYears(MILAN_ROW, 1500), 'en', notEntity.deps)).resolves.toEqual({ kind: 'missing' });
    for (const lang of ['en', 'it'] as const) {
      const html = markup(lang, <Status related={{ kind: 'missing' }} retry={() => {}} testId="polity-events">{() => 'rows'}</Status>);
      expect(html).toContain(catalogues[lang]['polity.related.missing']);
      expect(html).not.toContain('rows');
    }
  });

  it('an entity with no related events at all answers an empty list without a lookup', async () => {
    const d = deps({ ...MILAN, relatedEvents: [] } as unknown as DetailShard);
    await expect(loadRelated(MILAN.id, withinYears(MILAN_ROW, 1500), 'en', d.deps)).resolves.toEqual({ kind: 'found', events: [], more: 0 });
    expect(d.lookup).not.toHaveBeenCalled();
  });

  it('rejects when the shard or the lookup fails, so the panel offers Retry', async () => {
    await expect(loadRelated(MILAN.id, withinYears(MILAN_ROW, 1500), 'en', deps(new Error('shard 404')).deps)).rejects.toThrow('shard 404');
    await expect(loadRelated(MILAN.id, withinYears(MILAN_ROW, 1500), 'en', deps(MILAN, new Error('chunk 500')).deps)).rejects.toThrow('chunk 500');
    for (const lang of ['en', 'it'] as const) {
      const html = markup(lang, <Status related={null} retry={() => {}} testId="polity-events">{() => 'rows'}</Status>);
      expect(html).toContain(`data-testid="polity-events-failed">${catalogues[lang]['polity.related.failed']}</p>`);
      expect(html).toContain(`data-testid="polity-events-retry">${catalogues[lang]['polity.related.retry']}</button>`);
    }
  });

  it('shows loading while the lookup runs', () => {
    expect(markup('en', <Status related={undefined} retry={() => {}} testId="polity-places">{() => 'rows'}</Status>)).toContain(catalogues.en['polity.related.loading']);
  });

  it('the Duchy of Milan at 1500: no event in its 1497–1501 row, three in other periods', () => {
    const found = { kind: 'found' as const, events: [], more: 3 };
    expect(markup('en', <EventsFound found={found} years={MILAN_ROW} onOpen={() => {}} />)).toContain(
      '<p data-testid="polity-events-empty">No related events in the data for 1497 – 1501.</p><p class="event-note" data-testid="polity-events-more">3 more in other periods</p>',
    );
    expect(markup('it', <EventsFound found={found} years={MILAN_ROW} onOpen={() => {}} />)).toContain('Nessun evento collegato nei dati per 1497 – 1501.');
  });
});
