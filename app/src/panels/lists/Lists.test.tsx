import { afterEach, describe, expect, it } from 'vitest';
import { reportReply, setEventsShown, withdrawLoad } from '../../data/eventLoad';
import { reportLists, reportRegionGrid, setListsShown, withdrawLists, type ListsView } from '../../data/lists';
import type { EventQuery, LoadOut, Reply, RowOut } from '../../data/protocol';
import { ItemContext, type ItemStore } from '../event/store';
import { catalogues, markup } from '../testing';
import { areaText, byRegion, HandleArea, HereSection, ListSections, listShows, MeanwhileSection, Row } from './Lists';
import { MeanwhileJump } from './MeanwhileJump';

/**
 * #154: the "here" and "meanwhile" sections. `react-dom/server` runs no effect and no click, so a click,
 * the map's move and focus are proven in the browser (`app/e2e/lists.spec.ts`).
 */

const view = (extra: Partial<ListsView> = {}): ListsView => ({ replied: true, area: { kind: 'region', region: 'europe' }, here: [], meanwhile: [], grid: 'loaded', verified: false, deep: false, pane: null, ...extra });
const row = (id: string, extra: Partial<RowOut> = {}): RowOut => ({
  id, lon: 9, lat: 45, title: `Title ${id}`, titleLang: 'en', fallback: false, interval: { start: 1498 }, precisionYears: 1,
  region: 'europe', domain: 'art', verification: 'reviewed', ...extra,
});

describe('listShows: what a list says besides its rows', () => {
  it('shows the rows whatever the status, also during a failure or a partial load', () => {
    for (const status of ['failed', 'partial', 'shown', 'loading'] as const) expect(listShows('here', status, view({ here: [row('a')] }), true)).toBe('rows');
  });

  it('says events are off before anything else (#62, D3)', () => {
    expect(listShows('here', 'shown', view({ here: [row('a')] }), false)).toBe('off');
  });

  it('leaves the failure, the shared empty text and the partial note to the notice under "Here" (INV-3)', () => {
    for (const status of ['failed', 'empty', 'partial', 'none'] as const) expect(listShows('meanwhile', status, view(), true)).toBe('none');
  });

  it('says loading while data loads, or below zoom 3 while the grid loads; never a guessed region', () => {
    expect(listShows('here', 'loading', view(), true)).toBe('loading');
    expect(listShows('here', 'shown', view({ area: null, grid: 'loading' }), true)).toBe('loading');
    expect(listShows('here', 'shown', view({ area: null, grid: 'failed' }), true)).toBe('none');
  });

  it('says a list is empty only when everything loaded and something else in the window shows', () => {
    expect(listShows('meanwhile', 'shown', view({ here: [row('a')] }), true)).toBe('empty');
  });
});

describe('areaText: the area line', () => {
  for (const lang of ['en', 'it'] as const) {
    const c = catalogues[lang];
    const t = (k: keyof typeof c, vars?: { area: string }) => c[k].replace('{area}', vars?.area ?? '{area}');
    it(`names the region below zoom 3 and the screen from zoom 3 (${lang})`, () => {
      expect(areaText('here', { kind: 'region', region: 'northern-america' }, t)).toBe(c['region.northern-america']);
      expect(areaText('meanwhile', { kind: 'region', region: 'northern-america' }, t)).toBe(c['lists.area.otherRegions']);
      // With two maps (#158) the line names the one the lists follow.
      expect(areaText('here', { kind: 'view' }, t, 'b')).toBe(c['lists.area.right'].replace('{area}', c['lists.area.view']));
      expect(areaText('here', { kind: 'view' }, t, 'a')).toBe(c['lists.area.left'].replace('{area}', c['lists.area.view']));
      expect(areaText('here', { kind: 'view' }, t)).toBe(c['lists.area.view']);
      expect(areaText('meanwhile', { kind: 'view' }, t)).toBe(c['lists.area.offView']);
      expect(areaText('here', null, t)).toBeNull();
    });
  }
});

const QUERY: EventQuery = { t: 1500, span: 200, bbox: [-180, -85, 180, 85], zoom: 1, cap: null, lang: 'en', region: 'europe' };
const LOAD: LoadOut = { index: 'loaded', ready: true, failed: false, partial: false, neighboursSkipped: false, chunks: [] };
const reply = (extra: Partial<Reply> = {}): Reply => ({
  type: 'reply', seq: 1, query: QUERY, focus: { start: 1495, end: 1505 }, markers: [], load: LOAD,
  area: { kind: 'region', region: 'europe' }, here: [], meanwhile: [], ...extra,
});
const ITEMS = { link: () => {} } as unknown as ItemStore;

describe('the list sections (#154)', () => {
  const client = {};
  afterEach(() => {
    withdrawLists(client);
    withdrawLoad(client as never);
    reportRegionGrid('loading');
    setEventsShown(true);
  });
  const show = (lang: 'en' | 'it', r: Reply, eventsOn = true) => {
    reportReply(client as never, r);
    reportLists(client, r);
    return markup(lang, <ItemContext value={ITEMS}><HandleArea eventsOn={eventsOn} /><ListSections eventsOn={eventsOn} /></ItemContext>);
  };

  for (const lang of ['en', 'it'] as const) {
    const c = catalogues[lang];

    it(`shows each row's title, date, region, domain and verification word, and the area on the handle (${lang}, TRU-02, TRU-04)`, () => {
      const html = show(lang, reply({ here: [row('wd:Q1')], meanwhile: [row('wd:Q2', { region: 'east-asia', domain: 'war', verification: 'unreviewed', precisionYears: 100, interval: { start: 1400, end: 1500 } })] }));
      expect(html).toContain(`data-testid="panel-area">${c['region.europe']}</span>`);
      expect(html).toContain(`data-testid="list-here-area">${c['region.europe']}</p>`);
      expect(html).toContain(`data-testid="list-meanwhile-area">${c['lists.area.otherRegions']}</p>`);
      expect(html).toContain('Title wd:Q1');
      expect(html).toContain('data-testid="list-row-when">1498</span>');
      expect(html).toContain(`data-testid="list-row-region">${c['region.east-asia']}</span>`);
      expect(html).toContain(`data-testid="list-row-domain">${c['domain.war']}</span>`);
      expect(html).toContain(`${c['lists.verification.unreviewed']}</span>`);
      expect(html).toContain(`${c['lists.verification.reviewed']}</span>`);
      expect(html).toContain('verification-mark verification-reviewed');
      // A century-precise row reads as its century, never as a year (TRU-02, design 2 "Zooming in").
      expect(html).not.toContain('list-row-when">1400</span>');
    });

    it(`marks a fallback title with its language (${lang}, design 3.10)`, () => {
      const html = show(lang, reply({ here: [row('wd:Q1', { title: 'Hello', titleLang: 'zh', fallback: true })] }));
      expect(html).toContain('lang="zh"');
    });

    it(`says "untitled", never an ID, for a row with no label (${lang})`, () => {
      const html = show(lang, reply({ here: [row('wd:Q9', { title: null, titleLang: null })] }));
      expect(html).toContain(c['event.untitled']);
      expect(html).not.toContain('>wd:Q9<');
    });

    it(`marks "Meanwhile" partial and shows one notice with Retry on a failure (${lang})`, () => {
      const html = show(lang, reply({ load: { ...LOAD, index: 'failed', ready: false, failed: true }, meanwhile: [row('wd:Q2')] }));
      expect(html).toContain(`data-testid="list-meanwhile-partial">${c['lists.partial']}</span>`);
      expect(html.split('events-notice-retry').length - 1).toBe(1);
      expect(html).toContain('data-testid="list-row"');
    });

    it(`says loading below zoom 3 while the grid loads, never empty, even with no marker (${lang}, INV-3)`, () => {
      const html = show(lang, reply({ area: null }));
      expect(html).toContain(`data-testid="list-here-loading">${c['lists.loading']}</p>`);
      expect(html).toContain(`data-testid="list-meanwhile-loading">${c['lists.loading']}</p>`);
      expect(html).not.toContain(c['events.empty']);
      expect(html).not.toContain('list-here-empty');
      expect(html).not.toContain('panel-area');
    });

    it(`says loading below zoom 3 while the grid loads with markers drawn, and the shared empty text when nothing shows (${lang})`, () => {
      let html = show(lang, reply({ area: null, markers: [{ id: 'wd:Q1', lon: 0, lat: 0, hidden: 0, title: 'x', titleLang: 'en', fallback: false, placeId: null }] }));
      expect(html).toContain(`data-testid="list-here-loading">${c['lists.loading']}</p>`);
      expect(html).not.toContain('panel-area');
      html = show(lang, reply({ seq: 2 }));
      expect(html).toContain(c['events.empty']);
      expect(html).not.toContain('list-here-empty');
    });

    it(`says a list is empty in its own words when the other one has rows (${lang})`, () => {
      const html = show(lang, reply({ here: [row('wd:Q1')] }));
      expect(html).toContain(`data-testid="list-meanwhile-empty">${c['lists.meanwhile.empty']}</p>`);
    });

    it(`says "verified only" under each heading and on the handle, from the reply (${lang}, #156)`, () => {
      let html = show(lang, reply({ query: { ...QUERY, verified: true }, here: [row('wd:Q1')], meanwhile: [row('wd:Q2', { verification: 'cross-checked' })] }));
      expect(html).toContain(`data-testid="list-here-verified">${c['lists.verifiedOnly']}</p>`);
      expect(html).toContain(`data-testid="list-meanwhile-verified">${c['lists.verifiedOnly']}</p>`);
      expect(html).toContain(`data-testid="panel-area">${c['region.europe']} · ${c['lists.verifiedOnly']}</span>`);
      html = show(lang, reply({ seq: 2, here: [row('wd:Q1')] }));
      expect(html).not.toContain('list-here-verified');
      expect(html).toContain(`data-testid="panel-area">${c['region.europe']}</span>`);
    });

    it(`says the filter, not the data, left a list or the window empty, and how to undo it (${lang}, #156, INV-3)`, () => {
      const verified = { ...QUERY, verified: true };
      let html = show(lang, reply({ query: verified, here: [row('wd:Q1')] }));
      expect(html).toContain(`data-testid="list-meanwhile-empty">${c['lists.meanwhile.emptyVerified']}</p>`);
      html = show(lang, reply({ seq: 2, query: verified, meanwhile: [row('wd:Q2')] }));
      expect(html).toContain(`data-testid="list-here-empty">${c['lists.here.emptyVerified']}</p>`);
      html = show(lang, reply({ seq: 3, query: verified }));
      expect(html).toContain(`data-testid="events-empty">${c['events.emptyVerified']}</p>`);
      expect(html).not.toContain(c['events.empty']);
    });

    it(`keeps a failure, "Partial", loading and events off ahead of the filter's empty text (${lang}, #156)`, () => {
      const verified = { ...QUERY, verified: true };
      let html = show(lang, reply({ query: verified, load: { ...LOAD, index: 'failed', ready: false, failed: true } }));
      expect(html).toContain('events-notice-retry');
      expect(html).not.toContain(c['events.emptyVerified']);
      html = show(lang, reply({ seq: 2, query: verified, load: { ...LOAD, partial: true } }));
      expect(html).toContain(`data-testid="events-partial">${c['events.partial']}</p>`);
      expect(html).not.toContain(c['events.emptyVerified']);
      html = show(lang, reply({ seq: 3, query: verified, area: null }));
      expect(html).toContain(`data-testid="list-here-loading">${c['lists.loading']}</p>`);
      expect(html).not.toContain(c['events.emptyVerified']);
      // Events off, as the shell turns them off (#62): the load and the lists say nothing about events.
      setEventsShown(false);
      setListsShown(false);
      try {
        html = show(lang, reply({ seq: 4, query: verified }), false);
        expect(html).toContain(`data-testid="list-here-off">${c['lists.eventsOff']}</p>`);
        expect(html).not.toContain('list-here-verified');
        expect(html).not.toContain(c['events.emptyVerified']);
      } finally {
        setListsShown(true);
      }
    });

    it(`says events are off, and no area, while events are turned off (${lang}, D3)`, () => {
      const html = show(lang, reply({ here: [row('wd:Q1')] }), false);
      expect(html).toContain(`data-testid="list-here-off">${c['lists.eventsOff']}</p>`);
      expect(html).toContain(`data-testid="list-meanwhile-off">${c['lists.eventsOff']}</p>`);
      expect(html).not.toContain('panel-area');
    });
  }
});

describe('the list sections re-render only for what they show (#154)', () => {
  // The shell re-renders on every date change and passes only `eventsOn`. Without a DOM in Vitest, this
  // checks the mechanism: the sections are memoised with React's default shallow compare, so the same
  // `eventsOn` skips them. The browser proves the behaviour (lists.spec, budget.spec's panel-open scrub).
  it('wraps ListSections, Row and HandleArea in memo with the default compare', () => {
    for (const c of [ListSections, HereSection, MeanwhileSection, Row, HandleArea] as unknown as { $$typeof: symbol; compare: unknown }[]) {
      expect(c.$$typeof).toBe(Symbol.for('react.memo'));
      expect(c.compare).toBeNull();
    }
  });
});

describe('"Meanwhile" by region and its header (owner\'s request)', () => {
  const client = {};
  afterEach(() => {
    withdrawLists(client);
    withdrawLoad(client as never);
  });

  it('groups rows by region, the groups in the order of their first row, keeping the rows\' order', () => {
    const rows = [row('a', { region: 'east-asia' }), row('b', { region: 'south-asia' }), row('c', { region: 'east-asia' }), row('d', { region: 'oceania' })];
    expect(byRegion(rows).map(([region, group]) => [region, group.map((r) => r.id)])).toEqual([
      ['east-asia', ['a', 'c']],
      ['south-asia', ['b']],
      ['oceania', ['d']],
    ]);
    expect(byRegion([])).toEqual([]);
  });

  for (const lang of ['en', 'it'] as const) {
    const c = catalogues[lang];
    it(`shows each region's name and count over its rows, and the header's count and date (${lang})`, () => {
      const r = reply({ meanwhile: [row('wd:Q2', { region: 'east-asia' }), row('wd:Q3', { region: 'south-asia' }), row('wd:Q4', { region: 'east-asia' })] });
      reportReply(client as never, r);
      reportLists(client, r);
      const html = markup(lang, <ItemContext value={ITEMS}><MeanwhileJump t={1500} span={200} /><ListSections eventsOn /></ItemContext>);
      const two = lang === 'en' ? '2 events' : '2 eventi';
      const one = lang === 'en' ? '1 event' : '1 evento';
      const three = lang === 'en' ? '3 events' : '3 eventi';
      expect(html).toContain(`<span>${c['region.east-asia']}</span><span class="list-group-count" data-testid="list-group-count">${two}</span>`);
      expect(html).toContain(`<span>${c['region.south-asia']}</span><span class="list-group-count" data-testid="list-group-count">${one}</span>`);
      expect(html.indexOf('wd:Q4')).toBeLessThan(html.indexOf('wd:Q3'));
      expect(html).toContain(`data-testid="meanwhile-jump-count">${three}</span>`);
      expect(html).toContain('data-testid="meanwhile-jump-when">1500</span>');
      expect(html).toContain(`<span class="panel-jump-label">${c['panel.meanwhile']}</span>`);
      // Its name says where it goes: a hidden "Go to" before the visible words (2.5.3).
      expect(html).toContain(`<span class="visually-hidden">${lang === 'en' ? 'Go to' : 'Vai a'} </span><span class="panel-jump-label">`);
      // "Meanwhile" comes before "Here".
      expect(html.indexOf('list-meanwhile-heading')).toBeLessThan(html.indexOf('list-here-heading'));
    });

    it(`shows no count while "Meanwhile" has no row (${lang})`, () => {
      const r = reply({ here: [row('wd:Q1')] });
      reportReply(client as never, r);
      reportLists(client, r);
      const html = markup(lang, <ItemContext value={ITEMS}><MeanwhileJump t={1500} span={200} /></ItemContext>);
      expect(html).not.toContain('meanwhile-jump-count');
      expect(html).toContain('data-testid="meanwhile-jump-when">1500</span>');
    });
  }
});
