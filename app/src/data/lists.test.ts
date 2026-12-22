import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadStatus, reportReply, withdrawLoad } from './eventLoad';
import { listsSnapshot, reportLists, reportRegionGrid, setListsShown, subscribeLists, withdrawLists } from './lists';
import type { EventQuery, Reply, RowOut } from './protocol';

/** #154: the lists store between the engine client and the panel. */

const QUERY: EventQuery = { t: 1500, span: 200, bbox: [-180, -85, 180, 85], zoom: 1, cap: null, lang: 'en', region: 'europe' };
const LOAD = { index: 'loaded', ready: true, failed: false, partial: false, neighboursSkipped: false, chunks: [] } as const;
const row = (id: string, extra: Partial<RowOut> = {}): RowOut => ({
  id, lon: 9, lat: 45, title: id, titleLang: 'en', fallback: false, interval: { start: 1500 }, precisionYears: 1,
  region: 'europe', domain: 'art', verification: 'unreviewed', ...extra,
});
const reply = (extra: Partial<Reply> = {}): Reply => ({
  type: 'reply', seq: 1, query: QUERY, focus: { start: 1495, end: 1505 }, markers: [], load: LOAD,
  area: { kind: 'region', region: 'europe' }, here: [row('wd:Q1')], meanwhile: [row('wd:Q2', { region: 'east-asia' })], ...extra,
});

describe('the lists store (#154)', () => {
  const client = {};
  const source = { retry: () => true };
  afterEach(() => {
    setListsShown(true);
    withdrawLists(client);
    withdrawLoad(source);
    reportRegionGrid('loading');
  });

  it('keeps the rows and the area of the reply', () => {
    reportLists(client, reply());
    const v = listsSnapshot();
    expect(v.replied).toBe(true);
    expect(v.area).toEqual({ kind: 'region', region: 'europe' });
    expect(v.here.map((r) => r.id)).toEqual(['wd:Q1']);
    expect(v.meanwhile.map((r) => r.id)).toEqual(['wd:Q2']);
  });

  it('notifies nobody when a reply changes nothing the panel shows: most scrub steps re-render nothing', () => {
    reportLists(client, reply());
    const listener = vi.fn();
    const stop = subscribeLists(listener);
    const before = listsSnapshot();
    reportLists(client, reply({ seq: 2, focus: { start: 1496, end: 1506 } }));
    expect(listener).not.toHaveBeenCalled();
    expect(listsSnapshot()).toBe(before);
    reportLists(client, reply({ seq: 3, here: [row('wd:Q3')] }));
    expect(listener).toHaveBeenCalledTimes(1);
    reportLists(client, reply({ seq: 4, here: [row('wd:Q3')], area: { kind: 'view' } }));
    expect(listener).toHaveBeenCalledTimes(2);
    reportLists(client, reply({ seq: 5, here: [row('wd:Q3')], area: { kind: 'view' }, query: { ...QUERY, lang: 'it' } }));
    expect(listener).toHaveBeenCalledTimes(3);
    stop();
  });

  it('empties the lists while events are off, and ignores replies then (#62)', () => {
    reportLists(client, reply());
    setListsShown(false);
    expect(listsSnapshot().replied).toBe(false);
    reportLists(client, reply({ seq: 2 }));
    expect(listsSnapshot().here).toEqual([]);
    setListsShown(true);
    reportLists(client, reply({ seq: 3 }));
    expect(listsSnapshot().here).toHaveLength(1);
  });

  it('empties the lists when the client stops, but not for another client', () => {
    reportLists(client, reply());
    withdrawLists({});
    expect(listsSnapshot().replied).toBe(true);
    withdrawLists(client);
    expect(listsSnapshot().replied).toBe(false);
  });

  it('counts a failed grid as a failure only while the reply has no area: below zoom 3, never a guess (INV-3)', () => {
    reportReply(source, reply());
    expect(loadStatus()).toBe('shown');
    reportRegionGrid('failed');
    reportLists(client, reply({ area: { kind: 'view' } }));
    expect(listsSnapshot().grid).toBe('failed');
    expect(loadStatus()).toBe('shown');
    reportLists(client, reply({ seq: 2, area: null, here: [], meanwhile: [] }));
    expect(loadStatus()).toBe('failed');
    reportRegionGrid('loading');
    expect(loadStatus()).toBe('shown');
  });

  it('never says empty below zoom 3 while the grid loads: nothing was computed yet (INV-3)', () => {
    // No marker, no area, both lists empty: what the engine answers before the grid arrives.
    const early = reply({ area: null, here: [], meanwhile: [] });
    reportReply(source, early);
    reportLists(client, early);
    expect(listsSnapshot().grid).toBe('loading');
    expect(loadStatus()).toBe('loading');
    // The grid failed: the notice with Retry, still never the empty text.
    reportRegionGrid('failed');
    expect(loadStatus()).toBe('failed');
    // Retry reloads it; while it loads, the status is loading again.
    reportRegionGrid('loading');
    expect(loadStatus()).toBe('loading');
    // The grid loaded and the next reply has a region with nothing in it: now the window is empty.
    reportRegionGrid('loaded');
    const done = reply({ seq: 2, here: [], meanwhile: [] });
    reportReply(source, done);
    reportLists(client, done);
    expect(loadStatus()).toBe('empty');
  });

  it('never counts a missing area before 3400 BCE as a gap in the region grid, a failed one included (#272)', () => {
    const deep = reply({ query: { ...QUERY, t: 2000 - 270e6 }, area: null, here: [], meanwhile: [] });
    reportRegionGrid('failed');
    reportReply(source, deep);
    reportLists(client, deep);
    expect(listsSnapshot().deep).toBe(true);
    expect(loadStatus()).not.toBe('failed');
    // One year later than the first event's date the area is expected again, and a failed grid counts again.
    const first = reply({ seq: 2, query: { ...QUERY, t: 1 - 3400 }, area: null, here: [], meanwhile: [] });
    reportReply(source, first);
    reportLists(client, first);
    expect(listsSnapshot().deep).toBe(false);
    expect(loadStatus()).toBe('failed');
    const justBefore = reply({ seq: 3, query: { ...QUERY, t: 1 - 3400 - 1e-6 }, area: null, here: [], meanwhile: [] });
    reportReply(source, justBefore);
    reportLists(client, justBefore);
    expect(listsSnapshot().deep).toBe(true);
    expect(loadStatus()).not.toBe('failed');
  });
});
