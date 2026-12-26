import { afterEach, describe, expect, it, vi } from 'vitest';
import { EngineClient, testCacheLimit, type WorkerLike } from './client';
import { loadStatus } from './eventLoad';
import { LOOKUP_TIMEOUT_MS, LookupTimeoutError } from './lookup';
import { listsSnapshot } from './lists';
import type { EventQuery, FromWorker, Pane, Reply, ToWorker } from './protocol';

const QUERY: EventQuery = { t: 1500, span: 200, bbox: [-180, -85, 180, 85], zoom: 0, cap: null, lang: 'en' };

class FakeWorker implements WorkerLike {
  readonly sent: ToWorker[] = [];
  terminated = false;
  onmessage: ((e: MessageEvent<FromWorker>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  postMessage(message: ToWorker): void {
    this.sent.push(message);
  }
  terminate(): void {
    this.terminated = true;
  }
  /** Delivers a message from the worker. */
  reply(message: FromWorker): void {
    this.onmessage?.(new MessageEvent('message', { data: message }));
  }
}

/** What a failed worker sends. Node 24 has no global `ErrorEvent`; Node 25 does. */
const errorEvent = (message = ''): ErrorEvent => Object.assign(new Event('error'), { message }) as ErrorEvent;

const reply = (seq: number, t = QUERY.t): Reply => ({
  type: 'reply',
  seq,
  query: { ...QUERY, t },
  focus: { start: t - 5, end: t + 5 },
  area: null,
  here: [],
  meanwhile: [],
  markers: [],
  load: { index: 'loaded', ready: true, failed: false, partial: false, neighboursSkipped: false, chunks: [] },
});

function setup() {
  const worker = new FakeWorker();
  const applied: Reply[] = [];
  const client = new EngineClient({ worker, dataRoot: '/data/', limitBytes: 1024, onReply: (r) => applied.push(r) });
  return { worker, client, applied };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('EngineClient (#56): numbered queries and the stale-reply gate (design 3.7)', () => {
  it('asks the worker to hold the neighbour chunks back, and releases them on request (#240)', () => {
    const worker = new FakeWorker();
    const client = new EngineClient({ worker, dataRoot: '/data/', limitBytes: 1024, holdNeighbours: true, onReply: () => undefined });
    client.releaseNeighbours();
    expect(worker.sent).toEqual([
      { type: 'init', dataRoot: '/data/', limitBytes: 1024, holdNeighbours: true },
      { type: 'neighbours' },
    ]);
  });

  it('sends init first, then numbers each query from 1', () => {
    const { worker, client } = setup();
    expect(client.query(QUERY)).toBe(1);
    expect(client.query({ ...QUERY, t: 1510 })).toBe(2);
    expect(worker.sent).toEqual([
      { type: 'init', dataRoot: '/data/', limitBytes: 1024 },
      { type: 'query', seq: 1, query: QUERY },
      { type: 'query', seq: 2, query: { ...QUERY, t: 1510 } },
    ]);
    expect(client.sent).toBe(2);
  });

  it('ignores a reply older than the last one applied', () => {
    const { worker, client, applied } = setup();
    client.query(QUERY);
    client.query(QUERY);
    worker.reply(reply(2, 1520));
    worker.reply(reply(1, 1510));
    expect(applied.map((r) => r.seq)).toEqual([2]);
    expect(client.lastApplied).toBe(2);
  });

  it('applies a reply with the same seq: a settled load answered the same query again', () => {
    const { worker, client, applied } = setup();
    client.query(QUERY);
    worker.reply(reply(1));
    worker.reply({ ...reply(1), markers: [{ id: 'wd:Q273348', lon: 14, lat: 42, hidden: 0, title: 'Italian Wars', titleLang: 'en', fallback: false, placeId: null }] });
    expect(applied.map((r) => r.markers.length)).toEqual([0, 1]);
  });

  it('logs an error reply for the newest query and keeps the last applied reply', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { worker, client, applied } = setup();
    client.query(QUERY);
    worker.reply(reply(1));
    client.query(QUERY);
    worker.reply({ type: 'error', seq: 2, message: 'Query zoom must be finite' });
    expect(applied.map((r) => r.seq)).toEqual([1]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Query zoom must be finite'));
  });

  it('marks the worker failed and logs when it errors, without throwing on the page', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { worker, client } = setup();
    expect(() => worker.onerror?.(errorEvent('boom'))).not.toThrow();
    expect(client.workerFailed).toBe(true);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('terminates the worker on dispose, and applies nothing after it', () => {
    const { worker, client, applied } = setup();
    client.query(QUERY);
    client.dispose();
    expect(worker.terminated).toBe(true);
    worker.reply(reply(1));
    expect(applied).toEqual([]);
  });
});

describe('EngineClient (#57 PR 2): lookups under their own numbers', () => {
  const ITEM = { id: 'wd:Q273348', chunks: ['1500-1550'] };
  const OUT = { id: 'wd:Q273348', title: 'Italian Wars', titleLang: 'en', fallback: false, interval: { start: 1494, end: 1560 }, precisionYears: 1, personIds: [], placeId: null };

  it('numbers lookups from 1 apart from queries, and settles each with the answer of its own seq', async () => {
    const { worker, client, applied } = setup();
    client.query(QUERY);
    client.query(QUERY);
    const first = client.lookup([ITEM], 'it');
    const second = client.lookup([ITEM], 'en', { reload: true });
    expect(worker.sent.slice(3)).toEqual([
      { type: 'lookup', seq: 1, items: [ITEM], lang: 'it', reload: false },
      { type: 'lookup', seq: 2, items: [ITEM], lang: 'en', reload: true },
    ]);
    // Answers in either order go to their own lookup, and never move the query gate.
    worker.reply({ type: 'lookup', seq: 2, events: [], more: 0 });
    worker.reply({ type: 'lookup', seq: 1, events: [OUT], more: 0 });
    await expect(first).resolves.toEqual({ events: [OUT], more: 0 });
    await expect(second).resolves.toEqual({ events: [], more: 0 });
    expect(client.lastApplied).toBe(0);
    expect(applied).toEqual([]);
    // The query gate is unchanged: a query reply with seq 1 still applies.
    worker.reply(reply(1));
    expect(applied).toHaveLength(1);
  });

  it('rejects a lookup the worker answers with an error, and ignores an answer to no lookup', async () => {
    const { worker, client } = setup();
    const pending = client.lookup([ITEM], 'en');
    worker.reply({ type: 'lookup', seq: 9, events: [OUT], more: 0 });
    worker.reply({ type: 'lookupError', seq: 1, message: 'events/1500-1550.json: HTTP 500' });
    await expect(pending).rejects.toThrow('event lookup 1 failed: events/1500-1550.json: HTTP 500');
  });

  it('rejects pending and new lookups once the worker failed, and pending ones on dispose', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failed = setup();
    const pending = failed.client.lookup([ITEM], 'en');
    failed.worker.onerror?.(errorEvent('boom'));
    await expect(pending).rejects.toThrow('worker failed');
    await expect(failed.client.lookup([ITEM], 'en')).rejects.toThrow('worker failed');

    const disposed = setup();
    const waiting = disposed.client.lookup([ITEM], 'en');
    disposed.client.dispose();
    await expect(waiting).rejects.toThrow('stopped');
  });

  it(`fails a lookup closed when the worker has not answered within ${LOOKUP_TIMEOUT_MS} ms, and drops its seq`, async () => {
    vi.useFakeTimers();
    try {
      const { worker, client } = setup();
      const pending = client.lookup([ITEM], 'en');
      const settled = vi.fn();
      pending.catch(settled);
      await vi.advanceTimersByTimeAsync(LOOKUP_TIMEOUT_MS - 1);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).rejects.toBeInstanceOf(LookupTimeoutError);
      expect(client.pendingLookups).toBe(0);
      expect(() => worker.reply({ type: 'lookup', seq: 1, events: [OUT], more: 0 })).not.toThrow(); // a late answer settles nothing
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops an aborted lookup: its timer stops, its seq goes, and its answer is ignored', async () => {
    vi.useFakeTimers();
    try {
      const { worker, client } = setup();
      const controller = new AbortController();
      const pending = client.lookup([ITEM], 'en', { signal: controller.signal });
      expect(client.pendingLookups).toBe(1);
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(client.pendingLookups).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      worker.reply({ type: 'lookup', seq: 1, events: [OUT], more: 0 });
      await expect(client.lookup([ITEM], 'en', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
      expect(worker.sent.filter((m) => m.type === 'lookup')).toHaveLength(1); // the pre-aborted one is never sent
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears the timer when the answer comes in time', async () => {
    vi.useFakeTimers();
    try {
      const { worker, client } = setup();
      const pending = client.lookup([ITEM], 'en');
      worker.reply({ type: 'lookup', seq: 1, events: [OUT], more: 0 });
      await expect(pending).resolves.toEqual({ events: [OUT], more: 0 });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('EngineClient (#59): the panel\'s load state and Retry', () => {
  it('reports each reply it applies to the load state, and withdraws it when disposed', () => {
    const { worker, client } = setup();
    client.query(QUERY);
    const failed = reply(1);
    worker.reply({ ...failed, load: { ...failed.load, ready: false, failed: true, chunks: [{ key: '1500-1585', role: 'focus', state: 'failed', reason: 'fetch' }] } });
    expect(loadStatus()).toBe('failed');
    client.dispose();
    expect(loadStatus()).toBe('none');
  });

  it('sends retry to the worker, and nothing once the worker failed', () => {
    const { worker, client } = setup();
    expect(client.retry()).toBe(true);
    expect(worker.sent.at(-1)).toEqual({ type: 'retry' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    worker.onerror?.(errorEvent());
    const count = worker.sent.length;
    expect(client.retry()).toBe(false);
    expect(worker.sent.length).toBe(count);
    client.dispose();
  });

  it('reports a failed load when the worker fails, so the panel never says loading for ever (L1)', () => {
    const { worker, client } = setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    worker.onerror?.(errorEvent());
    expect(loadStatus()).toBe('failed');
    client.dispose();
    expect(loadStatus()).toBe('none');
  });
});

describe('the test-only cache limit (#59, AC-28)', () => {
  it('counts only under browser automation, and only for a positive finite number', () => {
    expect(testCacheLimit({ webdriver: true }, { __dioramaCacheLimit: 1024 * 1024 })).toBe(1024 * 1024);
    expect(testCacheLimit({ webdriver: false }, { __dioramaCacheLimit: 1024 * 1024 })).toBeNull();
    expect(testCacheLimit({}, { __dioramaCacheLimit: 1024 * 1024 })).toBeNull();
    expect(testCacheLimit({ webdriver: true }, {})).toBeNull();
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(testCacheLimit({ webdriver: true }, { __dioramaCacheLimit: bad })).toBeNull();
  });
});

describe('EngineClient (#158): one gate per pane on one worker', () => {
  const replyB = (seq: number, t = QUERY.t): Reply => ({ ...reply(seq, t), pane: 'b' as Pane });

  it('sends pane a queries exactly as before, and tags only pane b, each pane numbering its own', () => {
    const { worker, client } = setup();
    expect(client.query(QUERY)).toBe(1);
    expect(client.query(QUERY, 'b')).toBe(1);
    expect(client.query(QUERY, 'a')).toBe(2);
    expect(worker.sent.slice(1)).toEqual([
      { type: 'query', seq: 1, query: QUERY },
      { type: 'query', seq: 1, query: QUERY, pane: 'b' },
      { type: 'query', seq: 2, query: QUERY },
    ]);
    expect([client.sent, client.sentFor('a'), client.sentFor('b')]).toEqual([2, 2, 1]);
  });

  it('gates each pane on its own seq: a newer reply in one pane never drops the other', () => {
    const { worker, client, applied } = setup();
    for (let i = 0; i < 5; i++) client.query(QUERY);
    client.query(QUERY, 'b');
    worker.reply(replyB(1));
    worker.reply(reply(5));
    expect(applied.map((r) => r.seq)).toEqual([5]);
    expect([client.lastApplied, client.appliedFor('a'), client.appliedFor('b')]).toEqual([5, 5, 1]);
  });

  it('drops a stale reply within its own pane only', () => {
    const { worker, client } = setup();
    client.query(QUERY, 'b');
    client.query(QUERY, 'b');
    client.query(QUERY);
    worker.reply(replyB(2, 1520));
    worker.reply(replyB(1, 1510));
    expect(client.appliedFor('b')).toBe(2);
    worker.reply(reply(1));
    expect(client.appliedFor('a')).toBe(1);
  });

  it('calls onReply for pane a only while no right map is open', () => {
    const { worker, client, applied } = setup();
    client.query(QUERY);
    client.query(QUERY, 'b');
    worker.reply(replyB(1));
    expect(applied).toEqual([]);
    worker.reply(reply(1));
    expect(applied.map((r) => r.seq)).toEqual([1]);
  });

  it('feeds the panel only from pane a until the lists follow pane b: a pane b reply moves neither the load state nor the lists', () => {
    const { worker, client } = setup();
    client.query(QUERY);
    client.query(QUERY, 'b');
    worker.reply(reply(1));
    expect(loadStatus()).not.toBe('failed');
    const lists = listsSnapshot();
    const failed = replyB(1);
    worker.reply({
      ...failed,
      load: { ...failed.load, ready: false, failed: true, chunks: [{ key: '1500-1585', role: 'focus', state: 'failed', reason: 'fetch' }] },
      area: { kind: 'view' },
    });
    expect(loadStatus()).not.toBe('failed');
    expect(listsSnapshot()).toBe(lists);
    client.dispose();
  });

  it('hands pane b\'s replies to the right map while it is open, and to nobody after its release', () => {
    const { worker, client, applied } = setup();
    const right: Reply[] = [];
    client.openRight((r) => right.push(r));
    client.query(QUERY, 'b');
    worker.reply(replyB(1));
    expect([right.length, applied.length]).toEqual([1, 0]);
    client.release('b');
    client.query(QUERY, 'b');
    worker.reply(replyB(2));
    expect(right).toHaveLength(1);
  });

  it('showLists moves the lists to the other map with the reply it already has, and names it', () => {
    const { worker, client } = setup();
    client.query(QUERY);
    client.query(QUERY, 'b');
    worker.reply({ ...reply(1), area: { kind: 'view' } });
    worker.reply({ ...replyB(1), area: { kind: 'region', region: 'europe' } });
    expect(listsSnapshot()).toMatchObject({ area: { kind: 'view' }, pane: null });
    client.showLists('a', true);
    expect(listsSnapshot()).toMatchObject({ area: { kind: 'view' }, pane: 'a' });
    client.showLists('b', true);
    expect(listsSnapshot()).toMatchObject({ area: { kind: 'region', region: 'europe' }, pane: 'b' });
    // The left map's replies no longer move the lists; the right one's do.
    client.query(QUERY);
    worker.reply(reply(2));
    expect(listsSnapshot().area).toEqual({ kind: 'region', region: 'europe' });
    client.showLists('a', false);
    expect(listsSnapshot()).toMatchObject({ area: null, pane: null, replied: true });
    client.dispose();
  });

  it('leaves the lists loading, never with the other map\'s rows, while the map they follow has no reply', () => {
    const { worker, client } = setup();
    client.query(QUERY);
    worker.reply({ ...reply(1), area: { kind: 'view' } });
    client.showLists('b', true);
    expect(listsSnapshot()).toMatchObject({ replied: false, area: null, pane: 'b' });
    client.query(QUERY, 'b');
    worker.reply({ ...replyB(1), area: { kind: 'view' } });
    expect(listsSnapshot()).toMatchObject({ replied: true, area: { kind: 'view' } });
    client.dispose();
    expect(listsSnapshot()).toMatchObject({ replied: false, pane: null });
  });

  it('logs a pane b error under pane b and leaves pane a applied', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { worker, client, applied } = setup();
    client.query(QUERY);
    client.query(QUERY, 'b');
    worker.reply(reply(1));
    worker.reply({ type: 'error', seq: 1, message: 'Query zoom must be finite', pane: 'b' });
    expect(applied.map((r) => r.seq)).toEqual([1]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('of pane b'));
    expect(client.appliedFor('b')).toBe(0);
  });

  it('release tells the worker and drops the replies to queries sent before it; a later query opens the pane again', () => {
    const { worker, client } = setup();
    client.query(QUERY, 'b');
    client.query(QUERY, 'b');
    client.release('b');
    expect(worker.sent.at(-1)).toEqual({ type: 'release', pane: 'b' });
    worker.reply(replyB(2));
    expect(client.appliedFor('b')).toBe(0);
    expect(client.query(QUERY, 'b')).toBe(3);
    worker.reply(replyB(3));
    expect(client.appliedFor('b')).toBe(3);
  });

  it('throws on a query or release for no valid pane, sending nothing and writing onto no prototype', () => {
    const { worker, client } = setup();
    const sent = worker.sent.length;
    for (const pane of ['__proto__', 'constructor', 'c', '', null]) {
      expect(() => client.query(QUERY, pane as unknown as Pane)).toThrow(RangeError);
      expect(() => client.release(pane as unknown as Pane)).toThrow(RangeError);
    }
    expect(worker.sent.length).toBe(sent);
    expect([client.sentFor('a'), client.sentFor('b')]).toEqual([0, 0]);
    expect(({} as Record<string, unknown>).seq).toBeUndefined();
    expect(({} as Record<string, unknown>).released).toBeUndefined();
  });

  it('drops a reply that names no valid pane, and never writes onto a prototype', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { worker, client, applied } = setup();
    client.query(QUERY);
    for (const pane of ['__proto__', 'constructor', 'c', '', null]) {
      worker.reply({ ...reply(1), pane } as unknown as FromWorker);
      worker.reply({ type: 'error', seq: 1, message: 'boom', pane } as unknown as FromWorker);
    }
    expect(applied).toEqual([]);
    expect(error).not.toHaveBeenCalled();
    expect([client.appliedFor('a'), client.appliedFor('b')]).toEqual([0, 0]);
    expect(({} as Record<string, unknown>).applied).toBeUndefined();
  });
});
