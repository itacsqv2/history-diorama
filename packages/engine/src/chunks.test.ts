import { describe, expect, it } from 'vitest';
import type { EventChunkIndex, HistoricalEvent } from '@diorama/schema';
import { validateDocument } from '@diorama/schema/validate';
import { EVENT_BYTES, relevanceBand } from './cache';
import {
  CHUNK_INDEX_PATH, ChunkFormatError, ChunkLoader, checkChunk, checkChunkIndex, loadChunkIndex, selectChunks, type FetchJson,
} from './chunks';
import { focusWindow } from './engine';
import { point } from './fixtures';

// ---------------------------------------------------------------------------------------------------
// Synthetic data built to the #48 contracts (design 3.5). Real chunks come from #53.

const MILAN = { lon: 9.19, lat: 45.46 };
const WORLD = [-180, -85, 180, 85] as const;
/** Three eras, as in `polities/index.json` (astronomical years). */
const ERAS = [{ start: 1000, end: 1500 }, { start: 1500, end: 1800 }, { start: 1800, end: 2025 }];
const eraOf = (year: number) => ERAS.find((e) => year >= e.start && year < e.end) ?? ERAS[ERAS.length - 1];

interface Data {
  index: EventChunkIndex[];
  files: Map<string, unknown>;
}

/**
 * Regular chunks every 50 years from 1000 to 2050 (the last after 2025, filed in the last era), one
 * long-items chunk per era, and an event spanning 1494 to 1559 written to every chunk it overlaps.
 * `perChunk(start)` sets how many events a regular chunk holds; their scores spread over all three bands.
 */
function makeData(perChunk: (start: number) => number = () => 6): Data {
  const index: EventChunkIndex[] = [];
  const files = new Map<string, unknown>();
  const add = (key: string, interval: { start: number; end: number }, long: boolean, era: { start: number; end: number }, records: HistoricalEvent[]) => {
    const path = `events/${key}.json`;
    index.push({ key, interval, long, era, count: records.length, gzBytes: 100 + records.length * 300, path });
    files.set(path, { schemaVersion: 1, kind: 'HistoricalEvent', records });
  };
  const spanning = point({ id: 'span-1494-1559', ...MILAN, start: 1494, end: 1559, score: 0.9 });
  for (let start = 1000; start < 2050; start += 50) {
    const end = start + 50;
    const n = perChunk(start);
    const records = Array.from({ length: n }, (_, k) =>
      point({ id: `c${start}-${k}`, ...MILAN, start: start + (k % 50), score: Math.round(((k + 0.5) / n) * 1000) / 1000 }),
    );
    if (spanning.interval.start < end && start < (spanning.interval.end ?? Infinity)) records.push(spanning);
    add(`c${start}`, { start, end }, false, eraOf(start), records);
  }
  for (const era of ERAS) {
    add(`long-${era.start}`, era, true, era, [point({ id: `long-${era.start}`, ...MILAN, start: era.start, end: era.end, precisionYears: 100, score: 0.8 })]);
  }
  files.set(CHUNK_INDEX_PATH, { schemaVersion: 1, kind: 'EventChunkIndex', records: index });
  return { index, files };
}

/** A fake server: records every request, can hold responses, fail paths, and notices aborts. */
class FakeServer {
  readonly calls: string[] = [];
  readonly aborted: string[] = [];
  readonly fail = new Set<string>();
  /** Paths requested with `reload` (bypassing the HTTP cache). */
  readonly reloads: string[] = [];
  manual = false;
  /** Answer aborted requests anyway, as a server or cache that ignores the abort would. */
  ignoreAbort = false;
  /** What a stale HTTP cache serves for a path, unless the request asks for `reload`. */
  readonly stale = new Map<string, unknown>();
  private held: { path: string; answer: () => void }[] = [];

  readonly files: Map<string, unknown>;

  constructor(files: Map<string, unknown>) {
    this.files = files;
  }

  fetchJson: FetchJson = (path, signal, options) => {
    this.calls.push(path);
    if (options?.reload) this.reloads.push(path);
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => {
        this.aborted.push(path);
        if (!this.ignoreAbort) reject(new DOMException('aborted', 'AbortError'));
      });
      const answer = () => {
        if (this.fail.has(path) || !this.files.has(path)) reject(new Error(`404 ${path}`));
        else resolve(structuredClone(!options?.reload && this.stale.has(path) ? this.stale.get(path) : this.files.get(path)));
      };
      if (this.manual) this.held.push({ path, answer });
      else queueMicrotask(answer);
    });
  };

  /** Answers every held request in request order, or newest first. An answer to a rejected request does nothing. */
  releaseAll(newestFirst = false): void {
    const held = newestFirst ? [...this.held].reverse() : this.held;
    this.held = [];
    for (const { answer } of held) answer();
  }

  /** Answers the held requests for one path. */
  release(path: string): void {
    const mine = this.held.filter((h) => h.path === path);
    this.held = this.held.filter((h) => h.path !== path);
    for (const { answer } of mine) answer();
  }

  count(path: string): number {
    return this.calls.filter((p) => p === path).length;
  }
}

function setup(limitBytes = 48 * 1024 * 1024, data = makeData()) {
  const server = new FakeServer(data.files);
  let changes = 0;
  const loader = new ChunkLoader({ index: data.index, fetchJson: server.fetchJson, limitBytes, onChange: () => changes++ });
  return { data, server, loader, changes: () => changes };
}

const keys = (cs: readonly { key: string }[]) => cs.map((c) => c.key);
const paths = (ks: string[]) => ks.map((k) => `events/${k}.json`);

// ---------------------------------------------------------------------------------------------------

describe('synthetic fixtures', () => {
  it('match the #48 schemas: the index and every chunk', () => {
    const { index, files } = makeData();
    expect(validateDocument({ schemaVersion: 1, kind: 'EventChunkIndex', records: index })).toEqual([]);
    for (const doc of files.values()) expect(validateDocument(doc)).toEqual([]);
  });
});

describe('chunk selection (design 3.7, AC-23)', () => {
  const { index } = makeData();

  it('takes the chunks overlapping the focus window, one neighbour each side, and the era long-items chunk', () => {
    const sel = selectChunks(index, { start: 1610, end: 1620 });
    expect(keys(sel.focus)).toEqual(['c1600']);
    expect(keys(sel.neighbours)).toEqual(['c1550', 'c1650']);
    expect(keys(sel.long)).toEqual(['long-1500']);
  });

  it('takes both eras and both long-items chunks when the focus window crosses an era boundary', () => {
    const sel = selectChunks(index, focusWindow(1500, 400));
    expect(keys(sel.focus)).toEqual(['c1450', 'c1500']);
    expect(keys(sel.neighbours)).toEqual(['c1400', 'c1550']);
    expect(keys(sel.long)).toEqual(['long-1000', 'long-1500']);
  });

  it('treats era boundaries as half-open: a focus window ending at 1500 stays in the earlier era', () => {
    expect(keys(selectChunks(index, { start: 1480, end: 1500 }).long)).toEqual(['long-1000']);
    expect(keys(selectChunks(index, { start: 1480, end: 1500 }).focus)).toEqual(['c1450']);
    expect(keys(selectChunks(index, { start: 1500, end: 1520 }).long)).toEqual(['long-1500']);
  });

  it('uses the last era after 2025, where the pipeline files later events (design 3.5)', () => {
    const sel = selectChunks(index, focusWindow(2040, 20));
    expect(keys(sel.focus)).toEqual(['c2000']);
    expect(keys(sel.neighbours)).toEqual(['c1950']);
    expect(keys(sel.long)).toEqual(['long-1800']);
  });

  it('takes no chunk before the first era or chunk, and only the first chunk as a neighbour', () => {
    const sel = selectChunks(index, focusWindow(-500, 200));
    expect(sel.focus).toEqual([]);
    expect(sel.long).toEqual([]);
    expect(keys(sel.neighbours)).toEqual(['c1000']);
  });

  it('takes the nearest chunk on each side when the focus window falls in a gap', () => {
    const gappy = index.filter((c) => c.key !== 'c1500');
    const sel = selectChunks(gappy, { start: 1510, end: 1520 });
    expect(sel.focus).toEqual([]);
    expect(keys(sel.neighbours)).toEqual(['c1450', 'c1550']);
  });

  it('loads only chunks near the needle for a 5,000-year window (AC-23)', async () => {
    const { loader, server } = setup();
    // The focus window of a 5,000-year window at 1500 is 1375 to 1625.
    const view = loader.setFocus(1500, 5000);
    await loader.idle();
    const expected = ['c1350', 'c1400', 'c1450', 'c1500', 'c1550', 'c1600', 'long-1000', 'long-1500', 'c1300', 'c1650'];
    expect(keys(view.chunks)).toEqual(expected);
    expect([...server.calls].sort()).toEqual(paths(expected).sort());
    expect(server.calls.length).toBeLessThan(makeData().index.length / 2);
  });
});

describe('chunk index contract', () => {
  const good = () => ({ schemaVersion: 1, kind: 'EventChunkIndex', records: structuredClone(makeData().index) });

  it('accepts the published shape and loads it from events/index.json', async () => {
    const doc = good();
    expect(checkChunkIndex(doc)).toHaveLength(24);
    const asked: string[] = [];
    const entries = await loadChunkIndex(async (p) => (asked.push(p), doc), new AbortController().signal);
    expect(asked).toEqual([CHUNK_INDEX_PATH]);
    expect(entries).toEqual(doc.records);
  });

  it.each([
    ['another kind', (d: ReturnType<typeof good>) => void (d.kind = 'HistoricalEvent')],
    ['another schema version', (d: ReturnType<typeof good>) => void (d.schemaVersion = 2)],
    ['a key that is not a slug', (d: ReturnType<typeof good>) => void (d.records[0].key = 'C 1000')],
    ['a path outside events/', (d: ReturnType<typeof good>) => void (d.records[0].path = 'events/../secret.json')],
    ['an interval with start after end', (d: ReturnType<typeof good>) => void (d.records[0].interval = { start: 1100, end: 1000 })],
    ['an era with an infinite end', (d: ReturnType<typeof good>) => void (d.records[0].era = { start: 1000, end: Infinity })],
    ['a count of 0', (d: ReturnType<typeof good>) => void (d.records[0].count = 0)],
    ['a count above 1,500', (d: ReturnType<typeof good>) => void (d.records[0].count = 1501)],
    ['gzBytes above 300,000', (d: ReturnType<typeof good>) => void (d.records[0].gzBytes = 300_001)],
    ['a missing long flag', (d: ReturnType<typeof good>) => void delete (d.records[0] as Partial<EventChunkIndex>).long],
    ['a repeated key', (d: ReturnType<typeof good>) => void (d.records[1].key = d.records[0].key)],
    ['a repeated path', (d: ReturnType<typeof good>) => void (d.records[1].path = d.records[0].path)],
  ])('rejects %s', (_, spoil) => {
    const doc = good();
    spoil(doc);
    expect(() => checkChunkIndex(doc)).toThrow(ChunkFormatError);
  });
});

describe('chunk contract (schema rejection of bad chunks)', () => {
  const { index, files } = makeData();
  const entry = index.find((c) => c.key === 'c1500') as EventChunkIndex;
  type Doc = { schemaVersion: unknown; kind: unknown; records: Record<string, unknown>[] };
  const good = () => structuredClone(files.get(entry.path)) as Doc;

  it('accepts a published chunk', () => {
    expect(checkChunk(good(), entry)).toHaveLength(entry.count);
  });

  it.each([
    ['not an envelope', (d: Doc) => void (d.records = null as never)],
    ['another kind', (d: Doc) => void (d.kind = 'HistoricalPlace')],
    ['another schema version', (d: Doc) => void (d.schemaVersion = 2)],
    ['fewer events than the index counts', (d: Doc) => void d.records.pop()],
    ['an ID that is not a string', (d: Doc) => void (d.records[0].id = 42)],
    ['a bad ID', (d: Doc) => void (d.records[0].id = 'Q42')],
    ['a zero precision', (d: Doc) => void (d.records[0].precisionYears = 0)],
    ['minZoom above 24', (d: Doc) => void (d.records[0].minZoom = 25)],
    ['a negative minZoom', (d: Doc) => void (d.records[0].minZoom = -1)],
    ['a score above 1', (d: Doc) => void (d.records[0].relevance = { score: 2, signals: {} })],
    ['an area ref that is not a record ID', (d: Doc) => void (d.records[0].geometry = { type: 'Area', ref: 'Q38' })],
    ['the same ID twice (duplicate-id)', (d: Doc) => void (d.records[1].id = d.records[0].id)],
    ['a bidirectional override in a title (forbidden-character)', (d: Doc) => void (d.records[0].title = { en: 'a\u202Eb' })],
    ['an interval ending before it starts', (d: Doc) => void (d.records[0].interval = { start: 1500, end: 1400 })],
    ['a non-finite start', (d: Doc) => void (d.records[0].interval = { start: Number.NaN, end: 1400 })],
    ['a precision that is not a number', (d: Doc) => void (d.records[0].precisionYears = '1')],
    ['a missing minZoom', (d: Doc) => void delete d.records[0].minZoom],
    ['a score that is not a number', (d: Doc) => void (d.records[0].relevance = { score: '0.5', signals: {} })],
    ['an ongoing event with a string end', (d: Doc) => void (d.records[0].interval = { start: 1500, end: '1600' })],
    ['a longitude of 200', (d: Doc) => void (d.records[0].geometry = { type: 'Point', coordinates: [200, 45] })],
    ['a point with three numbers', (d: Doc) => void (d.records[0].geometry = { type: 'Point', coordinates: [9, 45, 0] })],
    ['a missing verification (#156)', (d: Doc) => void delete d.records[0].verification],
    ['an unknown verification (#156)', (d: Doc) => void (d.records[0].verification = 'verified')],
    ['a line geometry', (d: Doc) => void (d.records[0].geometry = { type: 'LineString', coordinates: [[9, 45], [10, 46]] })],
  ])('rejects %s', (_, spoil) => {
    const doc = good();
    spoil(doc);
    expect(() => checkChunk(doc, entry)).toThrow(ChunkFormatError);
  });

  it('accepts an area geometry reference', () => {
    const doc = good();
    doc.records[0].geometry = { type: 'Area', ref: 'wd:Q38' };
    expect(() => checkChunk(doc, entry)).not.toThrow();
  });

  it('reports a bad chunk as a failed, invalid load and keeps the good ones (AC-24)', async () => {
    const data = makeData();
    const bad = structuredClone(data.files.get('events/c1500.json')) as Doc;
    bad.records[0].geometry = { type: 'Point', coordinates: [200, 45] };
    data.files.set('events/c1500.json', bad);
    const { loader } = setup(undefined, data);
    loader.setFocus(1525, 200);
    await loader.idle();
    const view = loader.view();
    expect(view.chunks.find((c) => c.key === 'c1500')).toMatchObject({ state: 'failed', reason: 'invalid' });
    expect(view.chunks.find((c) => c.key === 'long-1500')).toMatchObject({ state: 'loaded' });
    expect(view).toMatchObject({ failed: true, ready: false });
    expect(view.engine.size).toBe(1);
  });
});

describe('loader feeds the engine', () => {
  it('shows an event spanning 1494 to 1559 at needle 1550 with a 20-year window (AC-23)', async () => {
    const { loader } = setup();
    loader.setFocus(1550, 20);
    await loader.idle();
    const view = loader.view();
    expect(view).toMatchObject({ ready: true, failed: false, partial: false });
    const ids = view.engine.query({ t: 1550, span: 20, bbox: WORLD, zoom: 6 }).markers.map((m) => m.event.id);
    expect(ids).toContain('test:span-1494-1559');
  });

  it('deduplicates an event written to several chunks', async () => {
    const { loader } = setup();
    // The focus window 1549 to 1551 overlaps c1500 and c1550, which both hold the spanning event.
    loader.setFocus(1550, 40);
    await loader.idle();
    const view = loader.view();
    expect(keys(view.chunks.filter((c) => c.role === 'focus'))).toEqual(['c1500', 'c1550']);
    // 6 + 6 own events, the spanning event once, and the era's long item.
    expect(view.engine.size).toBe(14);
  });

  it('builds the engine from focus and long-items chunks only, and reuses it while they do not change', async () => {
    const { loader } = setup();
    loader.setFocus(1610, 20);
    await loader.idle();
    const a = loader.view();
    expect(a.engine.size).toBe(7);
    expect(loader.view().engine).toBe(a.engine);
    expect(loader.setFocus(1611, 20).engine).toBe(a.engine);
  });

  it('reports each chunk as loading, then loaded', async () => {
    const { loader, server, changes } = setup();
    server.manual = true;
    const before = loader.setFocus(1610, 20);
    expect(before.chunks.map((c) => [c.key, c.role, c.state])).toEqual([
      ['c1600', 'focus', 'loading'],
      ['long-1500', 'long', 'loading'],
      ['c1550', 'neighbour', 'loading'],
      ['c1650', 'neighbour', 'loading'],
    ]);
    expect(before).toMatchObject({ ready: false, failed: false });
    expect(before.engine.size).toBe(0);
    server.releaseAll();
    await loader.idle();
    expect(loader.view().chunks.every((c) => c.state === 'loaded')).toBe(true);
    expect(changes()).toBe(4);
  });

  it('starts required chunks before neighbours', () => {
    const { loader, server } = setup();
    server.manual = true;
    loader.setFocus(1610, 20);
    expect(server.calls).toEqual(paths(['c1600', 'long-1500', 'c1550', 'c1650']));
  });
});

describe('holding the neighbours back (#240)', () => {
  it('loads only the focus and long-items chunks until the neighbours are released, then loads the neighbours once', async () => {
    const server = new FakeServer(makeData().files);
    const loader = new ChunkLoader({ index: makeData().index, fetchJson: server.fetchJson, limitBytes: 48 * 1024 * 1024, holdNeighbours: true });
    loader.setFocus(1610, 20);
    await loader.idle();
    expect(server.calls).toEqual(paths(['c1600', 'long-1500']));
    expect(loader.view()).toMatchObject({ ready: true, failed: false });
    loader.releaseNeighbours();
    await loader.idle();
    expect(server.calls).toEqual(paths(['c1600', 'long-1500', 'c1550', 'c1650']));
    loader.releaseNeighbours(); // a second release does nothing
    loader.setFocus(1611, 20);
    await loader.idle();
    expect(server.calls).toHaveLength(4);
  });

  it('a focus that moves while the neighbours are held does not load neighbours either', async () => {
    const server = new FakeServer(makeData().files);
    const loader = new ChunkLoader({ index: makeData().index, fetchJson: server.fetchJson, limitBytes: 48 * 1024 * 1024, holdNeighbours: true });
    loader.setFocus(1610, 20);
    loader.setFocus(1660, 20);
    await loader.idle();
    expect(new Set(server.calls)).toEqual(new Set(paths(['c1600', 'long-1500', 'c1650'])));
  });
});

describe('no double fetch', () => {
  it('fetches a chunk once while it is loading, and never again while it is cached', async () => {
    const { loader, server } = setup();
    server.manual = true;
    loader.setFocus(1610, 20);
    loader.setFocus(1612, 20);
    loader.setFocus(1610, 20);
    server.releaseAll();
    await loader.idle();
    server.manual = false;
    loader.setFocus(1660, 20);
    await loader.idle();
    loader.setFocus(1610, 20);
    await loader.idle();
    for (const path of new Set(server.calls)) expect(server.count(path), path).toBe(1);
    // c1550, c1600, c1650 and long-1500, then c1700 for the second view.
    expect(server.calls).toHaveLength(5);
  });
});

describe('cancellation', () => {
  it('aborts loads the focus window no longer wants, without marking them failed', async () => {
    const { loader, server } = setup();
    server.manual = true;
    loader.setFocus(1610, 20);
    loader.setFocus(1910, 20);
    expect(server.aborted.sort()).toEqual(paths(['c1550', 'c1600', 'c1650', 'long-1500']).sort());
    server.releaseAll();
    await loader.idle();
    const view = loader.view();
    expect(keys(view.chunks)).toEqual(['c1900', 'long-1800', 'c1850', 'c1950']);
    expect(view.chunks.every((c) => c.state === 'loaded')).toBe(true);
    // A server that answers anyway does not get the aborted chunks into the cache.
    expect(loader.cachedKeys.sort()).toEqual(['c1850', 'c1900', 'c1950', 'long-1800']);
  });

  it('keeps a load the new focus window still wants', () => {
    const { loader, server } = setup();
    server.manual = true;
    loader.setFocus(1610, 20);
    loader.setFocus(1660, 20);
    // c1600, c1650 and long-1500 stay wanted, as focus, neighbour or long items; only c1550 goes.
    expect(server.aborted).toEqual(['events/c1550.json']);
  });

  it('fetches an aborted chunk again when it is wanted again', async () => {
    const { loader, server } = setup();
    server.manual = true;
    loader.setFocus(1610, 20);
    loader.setFocus(1910, 20);
    server.manual = false;
    loader.setFocus(1610, 20);
    await loader.idle();
    expect(server.count('events/c1600.json')).toBe(2);
    expect(loader.view().ready).toBe(true);
  });

  it('abortAll stops every load', () => {
    const { loader, server } = setup();
    server.manual = true;
    loader.setFocus(1610, 20);
    loader.abortAll();
    expect(server.aborted).toHaveLength(4);
  });
});

describe('failures and retry (design 2, AC-24)', () => {
  it('marks a failed focus chunk, does not fetch it again on its own, and retry reloads only the failed chunk', async () => {
    const { loader, server } = setup();
    server.fail.add('events/c1600.json');
    loader.setFocus(1610, 20);
    await loader.idle();
    let view = loader.view();
    expect(view.chunks.find((c) => c.key === 'c1600')).toMatchObject({ state: 'failed', reason: 'fetch' });
    expect(view).toMatchObject({ failed: true, ready: false });

    // Moving away and back does not retry by itself.
    loader.setFocus(1660, 20);
    await loader.idle();
    loader.setFocus(1610, 20);
    await loader.idle();
    expect(server.count('events/c1600.json')).toBe(1);

    server.fail.clear();
    const callsBefore = server.calls.length;
    loader.retry();
    await loader.idle();
    view = loader.view();
    expect(server.calls.slice(callsBefore)).toEqual(['events/c1600.json']);
    expect(view).toMatchObject({ failed: false, ready: true });
    expect(view.engine.size).toBe(7);
  });

  it('a failed neighbour is reported but does not fail the view', async () => {
    const { loader, server } = setup();
    server.fail.add('events/c1650.json');
    loader.setFocus(1610, 20);
    await loader.idle();
    const view = loader.view();
    expect(view.chunks.find((c) => c.key === 'c1650')).toMatchObject({ role: 'neighbour', state: 'failed' });
    expect(view).toMatchObject({ failed: false, ready: true });
  });

  it('a failed retry stays failed', async () => {
    const { loader, server } = setup();
    server.fail.add('events/c1600.json');
    loader.setFocus(1610, 20);
    await loader.idle();
    loader.retry();
    await loader.idle();
    expect(server.count('events/c1600.json')).toBe(2);
    expect(loader.view().failed).toBe(true);
  });
});

describe('cache bound and eviction (design 3.7)', () => {
  /** Each regular chunk holds 6 events plus maybe the spanning one; long-items chunks hold 1. */
  const sizeOf = (keys: string[]) => {
    const { index } = makeData();
    return keys.reduce((n, k) => n + (index.find((c) => c.key === k)?.count ?? 0) * EVENT_BYTES, 0);
  };

  it('evicts the least recently used chunks outside the wanted set and stays under the limit', async () => {
    // Room for about two views: 4 chunks each of 6 or 1 events.
    const limit = 30 * EVENT_BYTES;
    const { loader } = setup(limit);
    for (const t of [1110, 1310, 1710, 1910]) {
      loader.setFocus(t, 20);
      await loader.idle();
      expect(loader.cachedBytes).toBeLessThanOrEqual(limit);
      expect(loader.view().ready).toBe(true);
    }
    const cached = loader.cachedKeys;
    // The current view's chunks are all cached and most recent; the oldest views are gone.
    expect(cached.slice(-4).sort()).toEqual(['c1850', 'c1900', 'c1950', 'long-1800']);
    expect(cached).not.toContain('c1100');
    expect(cached).not.toContain('c1300');
  });

  it('skips neighbour prefetch when the required set fits but not with its neighbours (step 2)', async () => {
    const limit = sizeOf(['c1600', 'long-1500']);
    const { loader, server } = setup(limit);
    const view = loader.setFocus(1610, 20);
    await loader.idle();
    expect(view.neighboursSkipped).toBe(true);
    expect(keys(view.chunks)).toEqual(['c1600', 'long-1500']);
    expect(server.calls).toEqual(paths(['c1600', 'long-1500']));
    expect(loader.view()).toMatchObject({ ready: true, partial: false });
  });

  it('drops the lowest band, marks the view partial and does not throw with a 1 MB limit (AC-28)', async () => {
    const limit = 1024 * 1024;
    // 1,500 events per chunk: one focus chunk alone is 3 MB decoded.
    const { loader } = setup(limit, makeData(() => 1500));
    expect(() => loader.setFocus(1525, 200)).not.toThrow();
    await loader.idle();
    const view = loader.view();
    expect(view.partial).toBe(true);
    expect(view.neighboursSkipped).toBe(true);
    expect(view.ready).toBe(true);
    expect(loader.cachedBytes).toBeLessThanOrEqual(limit);
    const focus = view.chunks.find((c) => c.key === 'c1500');
    expect(focus).toMatchObject({ state: 'loaded', complete: false });
    // 512 events fit. The long item stays, so the focus chunk keeps its 511 best: all from the top band.
    expect(view.engine.size).toBe(512);
    const shown = view.engine.query({ t: 1525, span: 200, bbox: WORLD, zoom: 24 }).markers;
    expect(shown.every((m) => relevanceBand(m.event.relevance.score) === 2)).toBe(true);
  });

  it('loads a trimmed chunk again in full when a later focus window fits', async () => {
    const limit = 1024 * 1024;
    // c1500 and c1550 hold 400 events each: together over the 512 that fit, each alone under it.
    const { loader, server } = setup(limit, makeData((s) => (s === 1500 || s === 1550 ? 400 : 6)));
    loader.setFocus(1550, 40);
    await loader.idle();
    expect(loader.view().partial).toBe(true);
    loader.setFocus(1525, 20);
    await loader.idle();
    const view = loader.view();
    expect(view).toMatchObject({ partial: false, ready: true });
    expect(view.chunks.find((c) => c.key === 'c1500')).toMatchObject({ state: 'loaded', complete: true });
    expect(server.count('events/c1500.json')).toBe(2);
    expect(loader.cachedBytes).toBeLessThanOrEqual(limit);
  });
});

describe('input checks', () => {
  it('rejects a needle or window that is not finite', () => {
    const { loader } = setup();
    expect(() => loader.setFocus(Number.NaN, 20)).toThrow(RangeError);
    expect(() => loader.setFocus(1500, 0)).toThrow(RangeError);
  });
});

describe('a chunk newer or older than the index (design 3.7, max-age=300)', () => {
  /** The loader's index is the old build; the server already has a new c1500 with one more event, and the new index. */
  function staleIndex() {
    const old = makeData();
    const fresh = makeData((start) => (start === 1500 ? 7 : 6));
    const server = new FakeServer(fresh.files);
    let changes = 0;
    const loader = new ChunkLoader({ index: old.index, fetchJson: server.fetchJson, limitBytes: 48 * 1024 * 1024, onChange: () => changes++ });
    return { server, loader, fresh, changes: () => changes };
  }

  it('reloads the index once, bypassing the HTTP cache, then loads the chunk against the fresh entry', async () => {
    const { server, loader } = staleIndex();
    loader.setFocus(1525, 200);
    await loader.idle();
    const view = loader.view();
    expect(view.chunks.find((c) => c.key === 'c1500')).toMatchObject({ state: 'loaded', complete: true });
    expect(view).toMatchObject({ failed: false, ready: true });
    expect(server.count(CHUNK_INDEX_PATH)).toBe(1);
    expect(server.reloads).toEqual([CHUNK_INDEX_PATH, 'events/c1500.json']);
    expect(server.count('events/c1500.json')).toBe(2);
    // 7 + 1 spanning event in c1500, and the long item.
    expect(view.engine.size).toBe(9);
  });

  it('marks the chunk failed and invalid when it still breaks the fresh index', async () => {
    const { server, loader, fresh } = staleIndex();
    const bad = structuredClone(fresh.files.get('events/c1500.json')) as { records: { geometry: unknown }[] };
    bad.records[0].geometry = { type: 'Point', coordinates: [200, 45] };
    fresh.files.set('events/c1500.json', bad);
    loader.setFocus(1525, 200);
    await loader.idle();
    expect(loader.view().chunks.find((c) => c.key === 'c1500')).toMatchObject({ state: 'failed', reason: 'invalid' });
    expect(server.count(CHUNK_INDEX_PATH)).toBe(1);
    expect(server.count('events/c1500.json')).toBe(2);
  });

  it('keeps the old index when its reload fails, fetches the chunk once more past the HTTP cache, then marks it failed', async () => {
    const { server, loader } = staleIndex();
    server.fail.add(CHUNK_INDEX_PATH);
    loader.setFocus(1525, 200);
    await loader.idle();
    expect(loader.view().chunks.find((c) => c.key === 'c1500')).toMatchObject({ state: 'failed', reason: 'invalid' });
    expect(loader.view().chunks.find((c) => c.key === 'long-1500')).toMatchObject({ state: 'loaded' });
    expect(server.reloads).toEqual([CHUNK_INDEX_PATH, 'events/c1500.json']);
  });

  it('shares one index reload among chunks that fail together', async () => {
    const old = makeData();
    const fresh = makeData((start) => (start === 1450 || start === 1500 ? 7 : 6));
    const server = new FakeServer(fresh.files);
    const loader = new ChunkLoader({ index: old.index, fetchJson: server.fetchJson, limitBytes: 48 * 1024 * 1024 });
    loader.setFocus(1500, 400);
    await loader.idle();
    expect(server.count(CHUNK_INDEX_PATH)).toBe(1);
    expect(loader.view()).toMatchObject({ failed: false, ready: true });
  });
});

describe('onChange and late answers', () => {
  it('does not fire for an aborted load', async () => {
    const { loader, server, changes } = setup();
    server.manual = true;
    loader.setFocus(1610, 20);
    loader.setFocus(1910, 20);
    server.releaseAll();
    await loader.idle();
    // Four loads for the 1910 view; none for the four aborted ones.
    expect(changes()).toBe(4);
  });

  it('ignores a late answer to an aborted request that arrives after the new load', async () => {
    const { loader, server, changes } = setup();
    server.manual = true;
    server.ignoreAbort = true;
    loader.setFocus(1610, 20);
    loader.setFocus(1910, 20);
    loader.setFocus(1610, 20);
    // The new loads answer first, then the old ones, which the server did not stop.
    server.releaseAll(true);
    await loader.idle();
    const engine = loader.view().engine;
    await new Promise((r) => setTimeout(r, 0));
    expect(loader.view().engine).toBe(engine);
    expect(loader.view()).toMatchObject({ ready: true, failed: false });
    expect(server.count('events/c1600.json')).toBe(2);
    // One change for each load of the last view; none for the 8 aborted loads of the first two.
    expect(changes()).toBe(4);
  });
});

describe('empty views (N1)', () => {
  it('is ready with an empty engine before any focus and where no chunk exists', async () => {
    const { loader } = setup();
    expect(loader.view()).toMatchObject({ ready: true, failed: false, partial: false });
    expect(loader.view().engine.size).toBe(0);
    loader.setFocus(-500, 200);
    await loader.idle();
    const view = loader.view();
    expect(view).toMatchObject({ ready: true, failed: false });
    expect(view.engine.size).toBe(0);
    expect(keys(view.chunks)).toEqual(['c1000']);
  });
});

describe('two over-limit sets in a row (design 3.7, step 3)', () => {
  it('reloads a chunk trimmed for one required set when the next set needs it, and trims it as a fresh loader would', async () => {
    const limit = 1024 * 1024;
    const sizes = (s: number) => (s === 1500 || s === 1550 ? 400 : s === 1600 ? 200 : 6);
    const { loader, server } = setup(limit, makeData(sizes));
    // c1500 + c1550 + long: only the top band fits.
    loader.setFocus(1550, 40);
    await loader.idle();
    expect(loader.view().partial).toBe(true);
    // c1550 + c1600 + long: dropping the lowest band is enough.
    loader.setFocus(1600, 40);
    await loader.idle();
    const after = loader.view();

    const fresh = setup(limit, makeData(sizes)).loader;
    fresh.setFocus(1600, 40);
    await fresh.idle();
    const ids = (v: typeof after) => v.engine.query({ t: 1600, span: 40, bbox: WORLD, zoom: 24 }).markers.length;
    expect(after.partial).toBe(true);
    expect(after.engine.size).toBe(fresh.view().engine.size);
    expect(ids(after)).toBe(ids(fresh.view()));
    expect(after.engine.size).toBeGreaterThan(300);
    expect(server.count('events/c1550.json')).toBe(2);
    expect(loader.cachedBytes).toBeLessThanOrEqual(limit);
  });
});

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('index reloads (review R2, R3)', () => {
  it('skips a second index reload for a load that started before the index was reloaded, and refetches only the chunk', async () => {
    const old = makeData();
    const fresh = makeData((start) => (start === 1500 || start === 1550 ? 7 : 6));
    // The loader already knows the new c1550 entry, but a stale HTTP cache still serves the old c1550.
    const loaderIndex = old.index.map((c) => (c.key === 'c1550' ? (fresh.index.find((f) => f.key === 'c1550') as EventChunkIndex) : c));
    const server = new FakeServer(fresh.files);
    server.stale.set('events/c1550.json', old.files.get('events/c1550.json'));
    server.manual = true;
    const loader = new ChunkLoader({ index: loaderIndex, fetchJson: server.fetchJson, limitBytes: 48 * 1024 * 1024 });
    loader.setFocus(1550, 40);

    server.release('events/c1500.json'); // stale index entry: invalid, so the index is reloaded
    await tick();
    server.release(CHUNK_INDEX_PATH);
    await tick();
    server.release('events/c1550.json'); // started before the reload: invalid, but the index is already fresh
    await tick();
    server.releaseAll();
    await loader.idle();
    server.releaseAll();
    await loader.idle();

    expect(server.count(CHUNK_INDEX_PATH)).toBe(1);
    expect(server.count('events/c1550.json')).toBe(2);
    expect(server.reloads).toEqual([CHUNK_INDEX_PATH, 'events/c1500.json', 'events/c1550.json']);
    expect(loader.view()).toMatchObject({ ready: true, failed: false });
  });

  it('abortAll aborts the index reload, and a reload answer landing afterwards starts no loads', async () => {
    const old = makeData();
    const fresh = makeData((start) => (start === 1500 ? 7 : 6));
    const server = new FakeServer(fresh.files);
    server.manual = true;
    server.ignoreAbort = true;
    const loader = new ChunkLoader({ index: old.index, fetchJson: server.fetchJson, limitBytes: 48 * 1024 * 1024 });
    loader.setFocus(1525, 200);
    server.release('events/c1500.json');
    await tick();
    expect(server.calls).toContain(CHUNK_INDEX_PATH);
    loader.abortAll();
    expect(server.aborted).toContain(CHUNK_INDEX_PATH);
    const calls = server.calls.length;
    server.releaseAll();
    await tick();
    await loader.idle();
    expect(server.calls.length).toBe(calls);
    // The old index stays: c1500 is not refetched against a new entry.
    expect(server.count('events/c1500.json')).toBe(1);
  });
});
