import type { ChunkStatus } from '@diorama/engine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadStatus, nextLoad, NO_LOAD, provideRegionRetry, reportRegionGap, reportReply, reportWorkerFailed, retryEvents, setEventsShown, statusOf, subscribeLoad, withdrawLoad, type LoadSource } from './eventLoad';
import type { LoadOut, Reply } from './protocol';

/** #59: the panel's load state of the map's events (design 2 "Empty, failed and limited states"; AC-24, AC-28). */

const load = (chunks: ChunkStatus[], extra: Partial<LoadOut> = {}): LoadOut => ({
  index: 'loaded',
  ready: chunks.every((c) => c.role === 'neighbour' || c.state === 'loaded'),
  failed: chunks.some((c) => c.role !== 'neighbour' && c.state === 'failed'),
  partial: false,
  neighboursSkipped: false,
  chunks,
  ...extra,
});
const loaded = (key: string, role: ChunkStatus['role'] = 'focus'): ChunkStatus => ({ key, role, state: 'loaded', complete: true });
const failed = (key: string, role: ChunkStatus['role'] = 'focus'): ChunkStatus => ({ key, role, state: 'failed', reason: 'fetch' });
const loading = (key: string, role: ChunkStatus['role'] = 'focus'): ChunkStatus => ({ key, role, state: 'loading' });

const ROW = { id: 'wd:Q1', lon: 0, lat: 0, title: 'x', titleLang: 'en', fallback: false, interval: { start: 1500 }, precisionYears: 1, region: 'europe', domain: 'art', verification: 'unreviewed' } as const;

const reply = (l: LoadOut, markers = 0, rows = 0): Reply => ({
  type: 'reply',
  seq: 1,
  query: { t: 1500, span: 200, bbox: [-180, -85, 180, 85], zoom: 0, cap: null, lang: 'en' },
  focus: { start: 1495, end: 1505 },
  markers: Array.from({ length: markers }, (_, i) => ({ id: `wd:Q${i + 1}`, lon: 0, lat: 0, hidden: 0, title: 'x', titleLang: 'en', fallback: false, placeId: null })),
  load: l,
  area: null,
  here: [],
  meanwhile: Array.from({ length: rows }, (_, i) => ({ ...ROW, id: `wd:Q${100 + i}` })),
});

const status = (...steps: [LoadOut, number][]) => statusOf(steps.reduce((s, [l, m]) => nextLoad(s, l, m), NO_LOAD));

describe('the events load state (#59)', () => {
  it('says failed, not empty, when a required chunk failed and nothing matches (AC-24, INV-3)', () => {
    expect(status([load([loaded('1450-1500'), failed('1500-1550'), loaded('long-1500-1800', 'long')]), 0])).toBe('failed');
    expect(status([load([], { index: 'failed', ready: false, failed: true }), 0])).toBe('failed');
  });

  it('says empty only when every required chunk loaded and nothing matches', () => {
    expect(status([load([loaded('1500-1550'), loaded('long-1500-1800', 'long')]), 0])).toBe('empty');
    expect(status([load([loaded('1500-1550'), loading('long-1500-1800', 'long')]), 0])).toBe('loading');
    expect(status([load([], { index: 'loading', ready: false }), 0])).toBe('loading');
    // A focus window that needs no chunk is ready with an empty engine: the empty state, not a failure.
    expect(status([load([]), 0])).toBe('empty');
    expect(status([load([loaded('1500-1550')]), 3])).toBe('shown');
  });

  it('does not count a failed neighbour: it does not make the view failed (design 3.7)', () => {
    expect(status([load([loaded('1500-1550'), failed('1450-1500', 'neighbour')]), 0])).toBe('empty');
  });

  it('says partial when the cache dropped events, even with nothing to show (AC-28)', () => {
    const trimmed: ChunkStatus = { key: '1500-1550', role: 'focus', state: 'loaded', complete: false };
    expect(status([load([trimmed], { partial: true }), 0])).toBe('partial');
    expect(status([load([trimmed], { partial: true }), 4])).toBe('partial');
  });

  it('keeps a failure while the drag moves the focus window off the failed chunk: no flicker', () => {
    const steps: [LoadOut, number][] = [
      [load([failed('1500-1550'), loaded('long-1500-1800', 'long')]), 0],
      // The needle moved on: the failed chunk is no longer wanted, so the loader's view is not failed.
      [load([loaded('1550-1600'), loaded('long-1500-1800', 'long')]), 5],
      [load([loading('1600-1650'), loaded('long-1500-1800', 'long')]), 0],
      [load([loaded('1600-1650'), loaded('long-1500-1800', 'long')]), 0],
    ];
    let s = NO_LOAD;
    const seen = steps.map(([l, m]) => statusOf((s = nextLoad(s, l, m))));
    expect(seen).toEqual(['failed', 'failed', 'failed', 'failed']);
  });

  it('drops the failure once a reply shows that chunk loaded', () => {
    expect(status([load([failed('1500-1550')]), 0], [load([loading('1500-1550')]), 0], [load([loaded('1500-1550')]), 2])).toBe('shown');
  });
});

describe('the events load store (#59)', () => {
  const sources: LoadSource[] = [];
  const source = (answers = true): LoadSource & { retry: ReturnType<typeof vi.fn> } => {
    const s = { retry: vi.fn(() => answers) };
    sources.push(s);
    return s;
  };
  afterEach(() => {
    setEventsShown(true);
    reportRegionGap('none');
    provideRegionRetry(null);
    for (const s of sources.splice(0)) withdrawLoad(s);
  });

  it('says empty only when there is neither a marker nor a list row (#154): a listed event may have no marker', () => {
    const a = source();
    reportReply(a, reply(load([loaded('1500-1550')]), 0, 1));
    expect(loadStatus()).toBe('shown');
    reportReply(a, reply(load([loaded('1500-1550')]), 0, 0));
    expect(loadStatus()).toBe('empty');
  });

  it('says failed while the lists lack a region because the grid failed, and Retry reloads the grid too (#154, D7)', () => {
    const a = source();
    const grid = vi.fn();
    provideRegionRetry(grid);
    reportReply(a, reply(load([loaded('1500-1550')]), 3));
    expect(loadStatus()).toBe('shown');
    reportRegionGap('failed');
    expect(loadStatus()).toBe('failed');
    retryEvents();
    expect(grid).toHaveBeenCalledTimes(1);
    expect(a.retry).toHaveBeenCalledTimes(1);
    reportRegionGap('none');
    reportReply(a, reply(load([loaded('1500-1550')], { retries: 1 }), 3));
    expect(loadStatus()).toBe('shown');
  });

  it('says loading, not empty, while the region grid loads and nothing shows (#154, INV-3)', () => {
    const a = source();
    reportReply(a, reply(load([loaded('1500-1550')]), 0, 0));
    reportRegionGap('loading');
    expect(loadStatus()).toBe('loading');
    reportRegionGap('none');
    expect(loadStatus()).toBe('empty');
    // Something shows: the markers are complete, and the lists say "Loading" themselves.
    reportReply(a, reply(load([loaded('1500-1550')]), 2, 0));
    reportRegionGap('loading');
    expect(loadStatus()).toBe('shown');
  });

  it('does not reload the grid on Retry when it did not fail', () => {
    const a = source();
    const grid = vi.fn();
    provideRegionRetry(grid);
    reportReply(a, reply(load([failed('1500-1550')])));
    reportRegionGap('loading');
    retryEvents();
    expect(grid).not.toHaveBeenCalled();
    expect(a.retry).toHaveBeenCalledTimes(1);
  });

  it('does not reload the grid on Retry when it was never missing', () => {
    const a = source();
    const grid = vi.fn();
    provideRegionRetry(grid);
    reportReply(a, reply(load([failed('1500-1550')])));
    retryEvents();
    expect(grid).not.toHaveBeenCalled();
    expect(a.retry).toHaveBeenCalledTimes(1);
  });

  it('with events off (#62), shows no stale failure, ignores replies, and Retry sends nothing', () => {
    const a = source();
    reportReply(a, reply(load([failed('1500-1550')])));
    expect(loadStatus()).toBe('failed');
    setEventsShown(false);
    expect(loadStatus()).toBe('none');
    reportReply(a, reply(load([failed('1550-1600')])));
    expect(loadStatus()).toBe('none');
    retryEvents();
    expect(a.retry).not.toHaveBeenCalled();
    // On again: the old failures are forgotten; the next reply decides.
    setEventsShown(true);
    expect(loadStatus()).toBe('loading');
    reportReply(a, reply(load([loaded('1500-1550')]), 3));
    expect(loadStatus()).toBe('shown');
  });

  it('keeps a failed worker failed across events off and on (#62)', () => {
    const a = source(false);
    reportWorkerFailed(a);
    setEventsShown(false);
    expect(loadStatus()).toBe('none');
    setEventsShown(true);
    expect(loadStatus()).toBe('failed');
  });

  it('is none until a client reports, and none again once it stops', () => {
    expect(loadStatus()).toBe('none');
    const a = source();
    reportReply(a, reply(load([loaded('1500-1550')]), 1));
    expect(loadStatus()).toBe('shown');
    withdrawLoad(a);
    expect(loadStatus()).toBe('none');
  });

  it('Retry forgets the failures at once and asks the client; a later failure shows again', () => {
    const a = source();
    const changes = vi.fn();
    const stop = subscribeLoad(changes);
    reportReply(a, reply(load([failed('1500-1550')])));
    expect(loadStatus()).toBe('failed');
    retryEvents();
    expect(a.retry).toHaveBeenCalledTimes(1);
    expect(loadStatus()).toBe('loading');
    reportReply(a, reply(load([loading('1500-1550')], { retries: 1 })));
    expect(loadStatus()).toBe('loading');
    reportReply(a, reply(load([failed('1500-1550')], { retries: 1 })));
    expect(loadStatus()).toBe('failed');
    expect(changes).toHaveBeenCalledTimes(3); // failed, loading, failed: no change is reported twice
    stop();
  });

  it('starts afresh for a new client: the old one\'s failures are not its own', () => {
    const a = source();
    reportReply(a, reply(load([failed('1500-1550')])));
    const b = source();
    reportReply(b, reply(load([loaded('1550-1600')]), 1));
    expect(loadStatus()).toBe('shown');
    withdrawLoad(a); // the old client stopping late changes nothing
    expect(loadStatus()).toBe('shown');
  });

  it('ignores the failures of a reply posted before the worker handled Retry: no flicker back to failed', () => {
    const a = source();
    reportReply(a, reply(load([failed('1500-1550')])));
    retryEvents();
    // The worker posted this before it saw the Retry: its load.retries is still 0.
    reportReply(a, reply(load([failed('1500-1550')])));
    expect(loadStatus()).toBe('loading');
    reportReply(a, reply(load([], { index: 'failed', ready: false, failed: true })));
    expect(loadStatus()).toBe('loading');
    // The answer after the Retry counts again.
    reportReply(a, reply(load([loaded('1500-1550')], { retries: 1 }), 2));
    expect(loadStatus()).toBe('shown');
  });

  it('says failed when the worker failed, and Retry does not leave it loading for ever', () => {
    const a = source(false);
    reportReply(a, reply(load([loading('1500-1550')])));
    reportWorkerFailed(a);
    expect(loadStatus()).toBe('failed');
    retryEvents();
    expect(a.retry).toHaveBeenCalledTimes(1);
    expect(loadStatus()).toBe('failed');
  });
});
