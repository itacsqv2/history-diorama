import { describe, expect, it, vi } from 'vitest';
import type { DetailShard, EventChunkIndex, HistoricalEvent } from '@diorama/schema';
import { nearestInYears, withinPage } from '../../data/host';
import type { LookupAnswer, LookupItem, LookupOut } from '../../data/protocol';
import { EMPTY_ITEM, ItemContext, type ItemStore } from '../event/store';
import { NAME_LIMIT } from '../event/names';
import { EMPTY, PolityContext, type PolityStore } from './store';
import { catalogues, markup } from '../testing';
import {
  createRelatedRunner,
  EventsFound,
  loadRelated,
  PlaceItems,
  RELATED_CHUNKS,
  RELATED_ROWS,
  RelatedLists,
  relatedPlaces,
  relatedRequest,
  rowHolds,
  Status,
  withinYears,
  type RelatedDeps,
} from './related';
import { relatedItems, relatedOrder } from './items';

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
const POLITY_STORE = { state: EMPTY } as unknown as PolityStore;

describe('related lists (#58 PR 3): nothing loads before a disclosure opens', () => {
  it('asks for nothing until a list is opened', () => {
    expect(relatedRequest(false, MILAN.id, MILAN_ROW, 'en', 0)).toBeNull();
    expect(relatedRequest(true, MILAN.id, MILAN_ROW, 'en', 0)).toEqual({ e: MILAN.id, start: 1497, last: 1501, lang: 'en', attempt: 0 });
  });

  it('holds the lookup while the date lies outside the row: Back after the date moved never looks up the stale row', () => {
    expect(relatedRequest(true, MILAN.id, MILAN_ROW, 'en', 0, 1500.5)).not.toBeNull();
    expect(relatedRequest(true, MILAN.id, MILAN_ROW, 'en', 0, 1497)).not.toBeNull();
    expect(relatedRequest(true, MILAN.id, MILAN_ROW, 'en', 0, 1501.99)).not.toBeNull();
    expect(relatedRequest(true, MILAN.id, MILAN_ROW, 'en', 0, 1502)).toBeNull();
    expect(relatedRequest(true, MILAN.id, MILAN_ROW, 'en', 0, 1496.5)).toBeNull();
    expect(rowHolds({ start: -509, last: -28 }, -27.5)).toBe(true); // floor(-27.5) is -28
    expect(rowHolds({ start: -509, last: -28 }, -27)).toBe(false);
    expect(rowHolds(MILAN_ROW, Number.NaN)).toBe(true);
  });

  it('renders two closed disclosures with aria-expanded and aria-controls, and calls no loader', () => {
    const d = deps(MILAN);
    for (const lang of ['en', 'it'] as const) {
      const html = markup(lang, <PolityContext value={POLITY_STORE}><ItemContext value={ITEM_STORE}><RelatedLists e={MILAN.id} years={MILAN_ROW} deps={d.deps} /></ItemContext></PolityContext>);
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

describe('related lists (#58 PR 3): Back to the polity', () => {
  it('opens the list Back names again, and only for the same entity', () => {
    const milan = { e: MILAN.id, agg: false, rowId: 'geo:11e481d4b5e5f4ae', name: { n: 'Duchy of Milan' }, detail: null };
    const polity = (e: string) => ({ state: { ...EMPTY, selected: { ...milan, e }, reopen: { list: 'places', row: 'wd:Q5116973' } } }) as unknown as PolityStore;
    const html = markup('en', <PolityContext value={polity(MILAN.id)}><ItemContext value={ITEM_STORE}><RelatedLists e={MILAN.id} years={MILAN_ROW} deps={deps(MILAN).deps} /></ItemContext></PolityContext>);
    expect(html).toMatch(/aria-expanded="false"[^>]*data-testid="polity-events-toggle"/);
    expect(html).toMatch(/aria-expanded="true"[^>]*data-testid="polity-places-toggle"/);
    expect(html).toContain(`data-testid="polity-places-loading">${catalogues.en['polity.related.loading']}`);
    const other = markup('en', <PolityContext value={polity('wd:Q1')}><ItemContext value={ITEM_STORE}><RelatedLists e={MILAN.id} years={MILAN_ROW} deps={deps(MILAN).deps} /></ItemContext></PolityContext>);
    expect(other.match(/aria-expanded="false"/g)).toHaveLength(2);
  });
});

describe('related lists (#58 PR 3): the lookup is limited to the row years', () => {
  it('bounds the lookup to the row as [start, last + 1), with the date held inside it', () => {
    expect(withinYears(MILAN_ROW, 1500)).toEqual({ start: 1497, end: 1502, near: 1500, chunks: RELATED_CHUNKS, rows: RELATED_ROWS });
    expect(withinYears(MILAN_ROW, 1650).near).toBe(1501); // held to the row's last year
    expect(withinYears(MILAN_ROW, 1200).near).toBe(1497);
    expect(withinYears(MILAN_ROW, Number.NaN).near).toBe(1497);
    expect([RELATED_CHUNKS, RELATED_ROWS]).toEqual([4, 50]);
  });

  it("loads the entity's shard, then one lookup of its related events within the row", async () => {
    const d = deps(MILAN, { events: [], more: 0, elsewhere: 3 });
    const within = withinYears(MILAN_ROW, 1500);
    await expect(loadRelated(MILAN.id, within, 'en', d.deps)).resolves.toEqual({ kind: 'found', events: [], more: 0, elsewhere: 3 });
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

describe('related lists (#58 PR 3): the caps, "N more in this period" and "N in other periods"', () => {
  it('reads at most 4 of the chunks that overlap the row, nearest the date first; the others count in this period', () => {
    const items: LookupItem[] = Q30_CHUNKS.map((c, i) => ({ id: `wd:Q${i + 1}`, chunks: [c.key] }));
    // A row of 1776-2024 overlaps all 10 chunks; at 1945 the nearest are 1938-1971, then the long
    // 1800-2025 chunk that holds the date too, then 1901-1938 and 1971-2006, 7 and 26 years off.
    const page = withinPage(items, Q30_CHUNKS, { start: 1776, end: 2025, near: 1945, chunks: 4, rows: 50 });
    expect(page.items.flatMap((i) => i.chunks)).toEqual(['1901-1938', '1938-1971', '1971-2006', 'long-1800-2025']);
    expect([page.inPeriod, page.elsewhere]).toEqual([6, 0]);
  });

  it('never reads a chunk outside the row years, and counts its items in other periods', () => {
    const items: LookupItem[] = [
      { id: 'wd:Q1', chunks: ['1790-1800'] },
      { id: 'wd:Q2', chunks: ['1500-1790', 'long-1500-1800'] },
      { id: 'wd:Q3', chunks: ['1855-1901'] },
    ];
    const page = withinPage(items, Q30_CHUNKS, { start: 1790, end: 1800, near: 1795, chunks: 4, rows: 50 });
    expect(page).toEqual({ items: [{ id: 'wd:Q1', chunks: ['1790-1800'] }, { id: 'wd:Q2', chunks: ['long-1500-1800'] }], inPeriod: 0, elsewhere: 1 });
  });

  it('counts both at once: an overlapping chunk past the cap in this period, a chunk outside the row elsewhere', () => {
    const items: LookupItem[] = [
      { id: 'wd:Q1', chunks: ['1800-1855'] },
      { id: 'wd:Q2', chunks: ['1855-1901'] },
      { id: 'wd:Q3', chunks: ['2006-2030'] },
    ];
    const page = withinPage(items, Q30_CHUNKS, { start: 1800, end: 1901, near: 1850, chunks: 1, rows: 50 });
    expect(page).toEqual({ items: [{ id: 'wd:Q1', chunks: ['1800-1855'] }], inPeriod: 1, elsewhere: 1 });
  });

  it('keeps the 50 events nearest the date inside the row; past the cap in this period, outside it elsewhere', () => {
    const inside = Array.from({ length: 60 }, (_, i) => ({ id: `wd:Q${100 + i}`, interval: { start: 1800 + i, end: 1801 + i } }));
    const outside = [{ id: 'wd:Q1', interval: { start: 1700, end: 1701 } }];
    const kept = nearestInYears([...inside, ...outside] as unknown as HistoricalEvent[], { start: 1790, end: 1900, near: 1800, chunks: 4, rows: 50 });
    expect(kept.events).toHaveLength(50);
    expect(kept.events.map((e) => e.id)).toEqual(inside.slice(0, 50).map((e) => e.id));
    expect([kept.inPeriod, kept.elsewhere]).toEqual([10, 1]);
  });

  it('ranks an event that holds the date before one that ended exactly at it', () => {
    const ended = { id: 'wd:Q1', interval: { start: 1799, end: 1800 } };
    const holds = { id: 'wd:Q2', interval: { start: 1800, end: 1801 } };
    const kept = nearestInYears([ended, holds] as unknown as HistoricalEvent[], { start: 1790, end: 1900, near: 1800, chunks: 4, rows: 1 });
    expect(kept.events.map((e) => e.id)).toEqual(['wd:Q2']);
  });

  it('works before the common era (BCE years are negative, astronomical)', () => {
    // The data-2026-12-11 build's first chunks: m3399-0 and long-m3399-0, both [-3399, 0).
    const bce = [
      { key: 'm3399-0', path: 'events/m3399-0.json', interval: { start: -3399, end: 0 } },
      { key: 'long-m3399-0', path: 'events/long-m3399-0.json', interval: { start: -3399, end: 0 } },
      { key: '0-1000', path: 'events/0-1000.json', interval: { start: 0, end: 1000 } },
    ] as unknown as EventChunkIndex[];
    const within = withinYears({ start: -509, last: -28 }, -300);
    expect(within).toEqual({ start: -509, end: -27, near: -300, chunks: 4, rows: 50 });
    expect(withinYears({ start: -509, last: -28 }, -1000).near).toBe(-509);
    expect(withinYears({ start: -509, last: -28 }, 100).near).toBe(-28);
    const page = withinPage([{ id: 'wd:Q1', chunks: ['m3399-0'] }, { id: 'wd:Q2', chunks: ['0-1000'] }], bce, within);
    expect(page).toEqual({ items: [{ id: 'wd:Q1', chunks: ['m3399-0'] }], inPeriod: 0, elsewhere: 1 });
    const events = [
      { id: 'wd:Q3', interval: { start: -44, end: -43 } },
      { id: 'wd:Q4', interval: { start: -300, end: -299 } },
      { id: 'wd:Q5', interval: { start: -27, end: -26 } }, // the year after the row's last
    ] as unknown as HistoricalEvent[];
    const kept = nearestInYears(events, { ...within, rows: 1 });
    expect(kept.events.map((e) => e.id)).toEqual(['wd:Q4']);
    expect([kept.inPeriod, kept.elsewhere]).toEqual([1, 1]);
  });

  it('Wallachia at 1500 reads "9 more in this period" and "72 in other periods", in English and Italian', () => {
    const found = { kind: 'found' as const, events: [URECHESTI], more: 9, elsewhere: 72 };
    const en = markup('en', <EventsFound found={found} years={{ start: 1422, last: 1528 }} onOpen={() => {}} />);
    expect(en).toContain('data-testid="polity-events-more">9 more in this period</p><p class="event-note" data-testid="polity-events-elsewhere">72 in other periods</p>');
    const it = markup('it', <EventsFound found={found} years={{ start: 1422, last: 1528 }} onOpen={() => {}} />);
    expect(it).toContain('data-testid="polity-events-more">9 altri in questo periodo</p><p class="event-note" data-testid="polity-events-elsewhere">72 in altri periodi</p>');
    const one = markup('it', <EventsFound found={{ ...found, more: 1, elsewhere: 1 }} years={{ start: 1422, last: 1528 }} onOpen={() => {}} />);
    expect(one).toContain('>1 altro in questo periodo</p>');
    expect(one).toContain('>1 in altri periodi</p>');
  });

  it('shows each count only when it is above 0', () => {
    const years = { start: 1422, last: 1528 };
    const onlyHere = markup('en', <EventsFound found={{ kind: 'found', events: [URECHESTI], more: 7, elsewhere: 0 }} years={years} onOpen={() => {}} />);
    expect(onlyHere).toContain('polity-events-more');
    expect(onlyHere).not.toContain('polity-events-elsewhere');
    const onlyElsewhere = markup('en', <EventsFound found={{ kind: 'found', events: [URECHESTI], more: 0, elsewhere: 72 }} years={years} onOpen={() => {}} />);
    expect(onlyElsewhere).not.toContain('polity-events-more');
    expect(onlyElsewhere).toContain('polity-events-elsewhere');
    const neither = markup('it', <EventsFound found={{ kind: 'found', events: [URECHESTI], more: 0, elsewhere: 0 }} years={years} onOpen={() => {}} />);
    expect(neither).not.toMatch(/polity-events-(more|elsewhere)/);
  });

  it('shows each row as a button in the place history format', () => {
    const html = markup('en', <EventsFound found={{ kind: 'found', events: [URECHESTI, COGNAC], more: 0, elsewhere: 0 }} years={{ start: 1422, last: 1528 }} onOpen={() => {}} />);
    expect(html).toContain('<button type="button" class="event-related-button" data-testid="polity-event-row" data-id="wd:Q3915396#P571"><span class="event-note" data-testid="polity-event-when">1500</span>');
    expect(html).toContain('data-id="wd:Q1429256"><span class="event-note" data-testid="polity-event-when">1526 – 1530</span>');
  });
});

/** A promise to settle by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('related lists (#58 PR 3): a newer request aborts the older one and drops its answer', () => {
  /** Each lookup waits for the test, and records its signal. */
  function slowDeps() {
    const calls: { signal?: AbortSignal; answer: ReturnType<typeof deferred<LookupAnswer>> }[] = [];
    const lookup = vi.fn((_items: readonly LookupItem[], _lang: string, options: { signal?: AbortSignal }) => {
      const answer = deferred<LookupAnswer>();
      calls.push({ signal: options.signal, answer });
      return answer.promise;
    });
    return { calls, deps: { getDetail: () => Promise.resolve(MILAN), lookup } as unknown as RelatedDeps };
  }
  const base = { e: MILAN.id, start: 1497, last: 1501, lang: 'en' as const, attempt: 0 };
  const changes = [
    ['a new row', { ...base, start: 1492, last: 1496 }],
    ['a new language', { ...base, lang: 'it' as const }],
    ['Retry', { ...base, attempt: 1 }],
  ] as const;

  for (const [what, next] of changes) {
    it(`on ${what}`, async () => {
      const { calls, deps } = slowDeps();
      const settle = vi.fn();
      const runner = createRelatedRunner(deps, settle);
      runner.run(base, 1500);
      await flush();
      runner.run(next, 1500);
      await flush();
      expect(calls).toHaveLength(2);
      expect(calls[0].signal?.aborted).toBe(true);
      expect(calls[1].signal?.aborted).toBe(false);
      calls[0].answer.resolve({ events: [COGNAC], more: 0, elsewhere: 0 });
      await flush();
      expect(settle).not.toHaveBeenCalled(); // the old answer is dropped
      calls[1].answer.resolve({ events: [], more: 0, elsewhere: 3 });
      await flush();
      expect(settle).toHaveBeenCalledTimes(1);
      expect(settle).toHaveBeenCalledWith(next, { kind: 'found', events: [], more: 0, elsewhere: 3 });
    });
  }

  it('drops a failure of the older request too, and stop() drops the one in flight', async () => {
    const { calls, deps } = slowDeps();
    const settle = vi.fn();
    const runner = createRelatedRunner(deps, settle);
    runner.run(base, 1500);
    await flush();
    runner.run({ ...base, attempt: 1 }, 1500);
    await flush();
    calls[0].answer.reject(new Error('chunk 500'));
    runner.stop();
    calls[1].answer.resolve({ events: [], more: 0 });
    await flush();
    expect(settle).not.toHaveBeenCalled();
  });

  it('passes the reload of Retry and the year at the moment of the request', async () => {
    const { calls, deps } = slowDeps();
    const runner = createRelatedRunner(deps, () => {});
    runner.run({ ...base, attempt: 2 }, 1650);
    await flush();
    expect((deps.lookup as ReturnType<typeof vi.fn>).mock.calls[0][2]).toMatchObject({ reload: true, within: { start: 1497, end: 1502, near: 1501 } });
    expect(calls).toHaveLength(1);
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
    await expect(loadRelated(MILAN.id, withinYears(MILAN_ROW, 1500), 'en', d.deps)).resolves.toEqual({ kind: 'found', events: [], more: 0, elsewhere: 0 });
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
    const found = { kind: 'found' as const, events: [], more: 0, elsewhere: 3 };
    expect(markup('en', <EventsFound found={found} years={MILAN_ROW} onOpen={() => {}} />)).toContain(
      '<p data-testid="polity-events-empty">No related events in the data for 1497 – 1501.</p><p class="event-note" data-testid="polity-events-elsewhere">3 in other periods</p>',
    );
    expect(markup('it', <EventsFound found={found} years={MILAN_ROW} onOpen={() => {}} />)).toContain('Nessun evento collegato nei dati per 1497 – 1501.');
  });
});

/** #125: Milan's detail as the fixture build writes it, with The Last Supper and Santa Maria's inception by space and time. */
const LAST_SUPPER = { id: 'wd:Q128910', chunks: ['1050-1500'], years: [{ start: 1497, end: 1500 }] };
const SMG = { id: 'wd:Q244952#P571', chunks: ['long-1000-1500', 'long-1500-1800'], years: [{ start: 1402, end: 1450 }, { start: 1453, end: 1501 }] };
const MILAN_SPATIAL = {
  ...MILAN,
  spatialEvents: [
    { id: 'wd:Q1355145', chunks: ['1050-1500'], years: [{ start: 1497, end: 1498 }] }, // also linked: listed once, as linked
    LAST_SUPPER,
    { id: 'wd:Q2', chunks: ['1050-1500'], years: [{ start: 1450, end: 1497 }] }, // ends where the row starts
    SMG,
  ],
} as unknown as Extract<DetailShard, { kind: 'entity' }>;

const spatialRow = (r: LookupOut): LookupOut => ({ ...r, spatial: true });
const SUPPER_ROW = spatialRow(row('wd:Q128910', 'The Last Supper', 1490, 1500, 'wd:Q244952'));
const SMG_ROW = spatialRow(row('wd:Q244952#P571', 'Santa Maria delle Grazie', 1401, 1501, 'wd:Q244952'));

describe('related lists (#125): events inside the borders, after the linked ones', () => {
  it("asks for the linked events, then the spatial ones whose years overlap the row's, each once", () => {
    expect(relatedItems(MILAN_SPATIAL, { start: 1497, end: 1502 })).toEqual([
      ...MILAN.relatedEvents,
      { id: LAST_SUPPER.id, chunks: LAST_SUPPER.chunks, spatial: true },
      { id: SMG.id, chunks: SMG.chunks, spatial: true },
    ]);
    // Between Santa Maria's two ranges: only the linked events.
    expect(relatedItems(MILAN_SPATIAL, { start: 1450, end: 1453 })).toEqual([...MILAN.relatedEvents, { id: 'wd:Q2', chunks: ['1050-1500'], spatial: true }]);
    // A detail without the field, as an older build or a polity without a match has it.
    expect(relatedItems(MILAN as Extract<DetailShard, { kind: 'entity' }>, { start: 1497, end: 1502 })).toEqual(MILAN.relatedEvents);
  });

  it('loads one lookup with both kinds and lists the linked rows first, then the spatial ones, each oldest first', async () => {
    const d = deps(MILAN_SPATIAL, { events: [SUPPER_ROW, PLOIESTI, SMG_ROW, URECHESTI], more: 0, elsewhere: 3 });
    const found = await loadRelated(MILAN.id, withinYears(MILAN_ROW, 1500), 'en', d.deps);
    expect(found).toEqual({ kind: 'found', events: [URECHESTI, PLOIESTI, SMG_ROW, SUPPER_ROW], more: 0, elsewhere: 3 });
    expect(d.lookup).toHaveBeenCalledTimes(1);
    expect(d.lookup.mock.calls[0][0].filter((i) => i.spatial).map((i) => i.id)).toEqual([LAST_SUPPER.id, SMG.id]);
    expect(relatedOrder([SMG_ROW, COGNAC])).toEqual([COGNAC, SMG_ROW]);
  });

  it('shows the note under the heading only when a spatial row is listed, in English and Italian', () => {
    const years = MILAN_ROW;
    for (const lang of ['en', 'it'] as const) {
      const text = catalogues[lang]['polity.related.spatial'].replaceAll("'", '&#x27;'); // as React escapes it
      const note = `<p class="event-note" data-testid="polity-events-spatial">${text}</p>`;
      const html = markup(lang, <EventsFound found={{ kind: 'found', events: [URECHESTI, SUPPER_ROW], more: 0, elsewhere: 0 }} years={years} onOpen={() => {}} />);
      expect(html.startsWith(`<div>${note}<ul`)).toBe(true);
      const linked = markup(lang, <EventsFound found={{ kind: 'found', events: [URECHESTI], more: 0, elsewhere: 0 }} years={years} onOpen={() => {}} />);
      expect(linked).not.toContain('polity-events-spatial');
      const none = markup(lang, <EventsFound found={{ kind: 'found', events: [], more: 2, elsewhere: 3 }} years={years} onOpen={() => {}} />);
      expect(none).not.toContain('polity-events-spatial');
    }
    expect(catalogues.en['polity.related.spatial']).toBe("Includes events located inside this polity's borders in these years.");
    expect(catalogues.it['polity.related.spatial']).toBe('Include eventi situati entro i confini di questa entità politica in questi anni.');
  });

  it('puts spatial rows after linked ones in a list of their own, under a sub-heading, in English and Italian', () => {
    const years = MILAN_ROW;
    const lists = (html: string) => html.match(/<ul class="event-related-list">.*?<\/ul>/g)?.map((ul) => [...ul.matchAll(/data-id="([^"]+)"/g)].map((m) => m[1])) ?? [];
    for (const lang of ['en', 'it'] as const) {
      const heading = `<h5 class="event-sources-heading" data-testid="polity-events-spatial-heading">${catalogues[lang]['polity.related.spatial.heading']}</h5>`;
      // Mixed: the note, the linked list, the sub-heading, then the spatial list.
      const mixed = markup(lang, <EventsFound found={{ kind: 'found', events: [URECHESTI, PLOIESTI, SMG_ROW, SUPPER_ROW], more: 0, elsewhere: 0 }} years={years} onOpen={() => {}} />);
      expect(lists(mixed)).toEqual([[URECHESTI.id, PLOIESTI.id], [SMG_ROW.id, SUPPER_ROW.id]]);
      expect(mixed).toContain(`</ul>${heading}<ul`);
      expect(mixed).toContain('polity-events-spatial"');
      // All linked: one list, no note, no sub-heading.
      const linked = markup(lang, <EventsFound found={{ kind: 'found', events: [URECHESTI, PLOIESTI], more: 0, elsewhere: 0 }} years={years} onOpen={() => {}} />);
      expect(lists(linked)).toEqual([[URECHESTI.id, PLOIESTI.id]]);
      expect(linked).not.toMatch(/polity-events-spatial/);
      // All spatial: the note stays, one list, no sub-heading.
      const spatial = markup(lang, <EventsFound found={{ kind: 'found', events: [SMG_ROW, SUPPER_ROW], more: 0, elsewhere: 0 }} years={years} onOpen={() => {}} />);
      expect(lists(spatial)).toEqual([[SMG_ROW.id, SUPPER_ROW.id]]);
      expect(spatial).toContain('data-testid="polity-events-spatial"');
      expect(spatial).not.toContain('polity-events-spatial-heading');
    }
    expect(catalogues.en['polity.related.spatial.heading']).toBe('Located inside these borders');
    expect(catalogues.it['polity.related.spatial.heading']).toBe('Avvenuti entro questi confini');
  });

  it('keeps the #124 caps: 4 chunks, the linked chunks first; 50 rows, the linked rows first', () => {
    // Five spatial items in the chunks nearest 1945, one linked item in the farthest chunk the row overlaps.
    const near = ['1938-1971', 'long-1800-2025', '1901-1938', '1971-2006', '1855-1901'];
    const items: LookupItem[] = [
      ...near.map((k, i) => ({ id: `wd:Q${i + 1}`, chunks: [k], spatial: true as const })),
      { id: 'wd:Q99', chunks: ['1790-1800'] },
    ];
    const page = withinPage(items, Q30_CHUNKS, { start: 1776, end: 2025, near: 1945, chunks: 4, rows: 50 });
    expect(page.items.map((i) => i.id)).toEqual(['wd:Q1', 'wd:Q2', 'wd:Q3', 'wd:Q99']);
    expect(page.items.find((i) => i.id === 'wd:Q99')).toEqual({ id: 'wd:Q99', chunks: ['1790-1800'] });
    expect(page.items.filter((i) => i.spatial)).toHaveLength(3);
    expect([page.inPeriod, page.elsewhere]).toEqual([2, 0]);

    // 60 spatial events nearer the date than 5 linked ones: the 5 linked rows are kept, then 45 spatial.
    const spatial = Array.from({ length: 60 }, (_, i) => ({ id: `wd:Q${100 + i}`, interval: { start: 1800 + i, end: 1801 + i } }));
    const linked = Array.from({ length: 5 }, (_, i) => ({ id: `wd:Q${10 + i}`, interval: { start: 1890 + i, end: 1891 + i } }));
    const kept = nearestInYears([...spatial, ...linked] as unknown as HistoricalEvent[], { start: 1790, end: 1900, near: 1800, chunks: 4, rows: RELATED_ROWS }, new Set(spatial.map((e) => e.id)));
    expect(kept.events).toHaveLength(50);
    expect(kept.events.slice(0, 5).map((e) => e.id)).toEqual(linked.map((e) => e.id));
    expect(kept.events.slice(5).map((e) => e.id)).toEqual(spatial.slice(0, 45).map((e) => e.id));
    expect([kept.inPeriod, kept.elsewhere]).toEqual([15, 0]);
  });
});
