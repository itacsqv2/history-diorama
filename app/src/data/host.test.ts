import { DESKTOP_CACHE_BYTES, type Bbox } from '@diorama/engine';
import { describe, expect, it } from 'vitest';
import { chunkDistance, EngineHost, LOOKUP_CHUNKS, pageOf } from './host';
import type { EventQuery, FromWorker, LookupItem, LookupWindow, LookupWithin, MarkerOut, Pane, Reply, ToWorker } from './protocol';
import { STANDINS, standin } from './standins';

/**
 * The worker's logic (#56) on the stand-in chunks of `app/e2e/fixtures/events/`, re-encoded from the
 * committed Wikidata fixtures by `python -m pipeline.standins`.
 */

type Handler = (n: number, signal: AbortSignal) => Promise<unknown>;
interface Call {
  path: string;
  reload: boolean;
}

const WORLD: Bbox = [-180, -85, 180, 85];
/** Central Italy at zoom 5, around the Italian Wars' coordinate (14° E, 42° N). */
const ITALY = { bbox: [12, 40, 16, 44] as Bbox, zoom: 5 };
const query = (t: number, extra: Partial<EventQuery> = {}): EventQuery => ({ t, span: 200, bbox: WORLD, zoom: 0, cap: null, lang: 'en', ...extra });

/** A host on the stand-ins. `handlers` replace the answer for a path; `n` counts that path's requests from 1. */
function setup(handlers: Record<string, Handler> = {}, limitBytes = DESKTOP_CACHE_BYTES, holdNeighbours = false) {
  const calls: Call[] = [];
  const posts: FromWorker[] = [];
  const roots: string[] = [];
  const host = new EngineHost({
    fetchFor: (root) => {
      roots.push(root);
      return async (path, signal, options) => {
        calls.push({ path, reload: options?.reload === true });
        const handler = handlers[path];
        if (handler) return handler(calls.filter((c) => c.path === path).length, signal);
        return standin(path);
      };
    },
    // The worker posts by structured clone: copying here also proves every reply survives it.
    post: (m) => posts.push(structuredClone(m)),
  });
  host.handle(holdNeighbours ? { type: 'init', dataRoot: '/data/', limitBytes, holdNeighbours } : { type: 'init', dataRoot: '/data/', limitBytes });
  let seq = 0;
  const send = (q: EventQuery) => host.handle({ type: 'query', seq: ++seq, query: q });
  // Compare mode (#158): pane `b` numbers its own queries.
  let seqB = 0;
  const sendB = (q: EventQuery) => host.handle({ type: 'query', seq: ++seqB, query: q, pane: 'b' });
  const replies = () => posts.filter((p): p is Reply => p.type === 'reply');
  const last = () => {
    const r = replies().at(-1);
    if (!r) throw new Error('no reply yet');
    return r;
  };
  let lookupSeq = 0;
  const lookup = (items: LookupItem[], lang: 'en' | 'it' = 'en', reload = false, window?: LookupWindow, within?: LookupWithin) => {
    host.handle({ type: 'lookup', seq: ++lookupSeq, items, lang, reload, ...(window ? { window } : {}), ...(within ? { within } : {}) });
    return lookupSeq;
  };
  const answer = (seq: number) => posts.find((p) => (p.type === 'lookup' || p.type === 'lookupError') && p.seq === seq);
  return { host, calls, posts, roots, send, sendB, replies, last, lookup, answer };
}

/** Lets fetches, load callbacks and scheduled drains run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
}

const reject = (why: string): Handler => () => Promise.reject(new Error(why));
const marker = (r: Reply, id: string): MarkerOut | undefined => r.markers.find((m) => m.id === id);

/** The title map of a stand-in event, read from the files, never typed in. */
function titleOf(id: string): Record<string, string> {
  for (const [path, doc] of Object.entries(STANDINS)) {
    if (path === 'events/index.json') continue;
    const hit = (doc as { records: { id: string; title: Record<string, string> }[] }).records.find((r) => r.id === id);
    if (hit) return hit.title;
  }
  throw new Error(`no stand-in event ${id}`);
}

// AC items of the fixture cut (fixtures/raw/fixtures.lock.json, `acItems`).
const ITALIAN_WARS = 'wd:Q273348'; // P580 1494, P582 1559
const EN_ONLY = 'wd:Q4187393#P571'; // of the chain languages only an English label; dated 1130
const MUL_ONLY = 'wd:Q103872#P571'; // no Italian or English label, `mul` and Chinese; dated 1686
// The stand-in dated at 1500 farthest from the world view centre (20° E, 30° N): the far side of the globe.
const FAR_SIDE = 'wd:Q837829#P571';

describe('EngineHost (#56): the worker protocol', () => {
  it('loads the index from the data root it is given', async () => {
    const { roots, calls } = setup();
    await settle();
    expect(roots).toEqual(['/data/']);
    expect(calls[0]).toEqual({ path: 'events/index.json', reload: false });
  });

  it('holds the neighbour chunks back until the page says the first map is shown (#240)', async () => {
    const { host, calls, send } = setup({}, DESKTOP_CACHE_BYTES, true);
    send(query(1500));
    await settle();
    const eventPaths = () => calls.map((c) => c.path).filter((p) => p.startsWith('events/') && p !== 'events/index.json');
    const before = eventPaths();
    expect(before.length).toBeGreaterThan(0);
    host.handle({ type: 'neighbours' });
    await settle();
    const after = eventPaths();
    expect(after.length).toBeGreaterThan(before.length);
    expect(after.slice(0, before.length)).toEqual(before); // the required chunks went first, nothing was fetched twice
    expect(new Set(after).size).toBe(after.length);
  });

  it('answers only the newest of queries posted in one turn (design 3.7, "Latest reply only")', async () => {
    const { send, replies } = setup();
    await settle();
    send(query(1450));
    send(query(1500));
    send(query(1550));
    await settle();
    expect(replies().length).toBeGreaterThan(0);
    expect(new Set(replies().map((r) => r.seq))).toEqual(new Set([3]));
    expect(replies().every((r) => r.query.t === 1550)).toBe(true);
  });

  it('answers the same seq again when a load settles, with the markers it brought', async () => {
    const { send, replies, last } = setup();
    send(query(1500));
    await settle();
    const all = replies();
    expect(all.length).toBeGreaterThan(1);
    expect(all.every((r) => r.seq === 1)).toBe(true);
    expect(all[0].load.ready).toBe(false);
    expect(all[0].markers).toEqual([]);
    expect(last().load).toMatchObject({ index: 'loaded', ready: true, failed: false });
    expect(last().markers.length).toBeGreaterThan(0);
    expect(last().focus).toEqual({ start: 1495, end: 1505 });
  });

  it('reports a failed index with no markers, and throws nothing', async () => {
    const { send, last } = setup({ 'events/index.json': reject('404') });
    send(query(1500));
    await settle();
    expect(last()).toMatchObject({ seq: 1, markers: [], load: { index: 'failed', ready: false, failed: true, chunks: [] } });
  });

  it('reports a failed chunk and keeps the markers of the others', async () => {
    const { send, last } = setup({ 'events/1450-1500.json': reject('503') });
    send(query(1500, ITALY));
    await settle();
    expect(last().load.failed).toBe(true);
    expect(last().load.chunks).toContainEqual({ key: '1450-1500', role: 'focus', state: 'failed', reason: 'fetch' });
    expect(marker(last(), ITALIAN_WARS)).toBeDefined();
  });

  it('reloads the index with reload: true after an invalid chunk, then shows its markers', async () => {
    const { send, last, calls } = setup({
      'events/1500-1550.json': async (n) => {
        const doc = standin('events/1500-1550.json') as { records: unknown[] };
        // The first answer holds one record fewer than the index says: a chunk from another build.
        if (n === 1) doc.records.pop();
        return doc;
      },
    });
    send(query(1500, ITALY));
    await settle();
    expect(calls).toContainEqual({ path: 'events/index.json', reload: true });
    expect(calls.filter((c) => c.path === 'events/1500-1550.json')).toEqual([
      { path: 'events/1500-1550.json', reload: false },
      { path: 'events/1500-1550.json', reload: true },
    ]);
    expect(last().load).toMatchObject({ ready: true, failed: false });
    expect(last().load.chunks).toContainEqual({ key: '1500-1550', role: 'focus', state: 'loaded', complete: true });
    expect(marker(last(), ITALIAN_WARS)).toBeDefined();
  });

  it('does not report a load the new focus window aborted as failed', async () => {
    let aborted = false;
    const hang: Handler = (_n, signal) =>
      new Promise((_resolve, rejectLoad) => {
        signal.addEventListener('abort', () => {
          aborted = true;
          rejectLoad(new DOMException('aborted', 'AbortError'));
        });
      });
    const { send, last } = setup({ 'events/1450-1500.json': hang });
    send(query(1500));
    await settle();
    send(query(1750));
    await settle();
    expect(aborted).toBe(true);
    expect(last().seq).toBe(2);
    expect(last().load.chunks.some((c) => c.state === 'failed')).toBe(false);
    expect(last().load.chunks.map((c) => c.key)).not.toContain('1450-1500');
  });

  it('answers a query the engine rejects with an error, and the next query works', async () => {
    const { send, posts, last } = setup();
    await settle();
    send(query(1500, { zoom: Number.NaN }));
    await settle();
    expect(posts).toContainEqual({ type: 'error', seq: 1, message: expect.stringContaining('zoom') });
    send(query(1500));
    await settle();
    expect(last().seq).toBe(2);
    expect(last().markers.length).toBeGreaterThan(0);
  });

  it('rejects a bad query before the index has loaded too', async () => {
    const { send, posts } = setup({ 'events/index.json': () => new Promise(() => {}) });
    send(query(Number.POSITIVE_INFINITY));
    await settle();
    expect(posts).toEqual([{ type: 'error', seq: 1, message: expect.stringContaining('needle') }]);
  });

  it('passes the globe cap to the engine: the far side of the globe gets no marker', async () => {
    const { send, last } = setup();
    send(query(1500));
    await settle();
    expect(marker(last(), FAR_SIDE)).toBeDefined();
    send(query(1500, { cap: { lon: 20, lat: 30, radius: 90 } }));
    await settle();
    expect(last().seq).toBe(2);
    expect(last().markers.length).toBeGreaterThan(0);
    expect(marker(last(), FAR_SIDE)).toBeUndefined();
  });

  it('never posts a HistoricalEvent: a marker carries only what the map draws, a list row only what the panel shows', async () => {
    const { send, last } = setup();
    send(query(1500, { zoom: 1, region: 'europe' }));
    await settle();
    const r = last();
    for (const m of r.markers) expect(Object.keys(m).sort()).toEqual(['fallback', 'hidden', 'id', 'lat', 'lon', 'placeId', 'title', 'titleLang']);
    const rows = [...r.here, ...r.meanwhile];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(['domain', 'fallback', 'id', 'interval', 'lat', 'lon', 'precisionYears', 'region', 'title', 'titleLang', 'verification']);
    }
    const text = JSON.stringify(r);
    for (const field of ['relevance', 'sources', 'minZoom', 'entityIds', 'personIds', 'geometry', 'description', 'relatedIds']) expect(text).not.toContain(`"${field}"`);
  });
});

describe('EngineHost (#154): the "here" and "meanwhile" lists', () => {
  it('passes the region to the engine below zoom 3: "here" is that region, "meanwhile" the others (AC-19)', async () => {
    const { send, last } = setup();
    send(query(1500, { zoom: 1, region: 'europe' }));
    await settle();
    const r = last();
    expect(r.area).toEqual({ kind: 'region', region: 'europe' });
    expect(r.here.length).toBeGreaterThan(0);
    for (const row of r.here) expect(row.region).toBe('europe');
    expect(r.meanwhile.length).toBeGreaterThan(0);
    for (const row of r.meanwhile) expect(row.region).not.toBe('europe');
  });

  it('answers empty lists and no area below zoom 3 without a region: never a guess', async () => {
    const { send, last } = setup();
    send(query(1500, { zoom: 1 }));
    await settle();
    expect(last().markers.length).toBeGreaterThan(0);
    expect(last().area).toBeNull();
    expect(last().here).toEqual([]);
    expect(last().meanwhile).toEqual([]);
  });

  it('uses the view from zoom 3 and ignores the region', async () => {
    const { send, last } = setup();
    send(query(1500, { ...ITALY, region: 'east-asia' }));
    await settle();
    const r = last();
    expect(r.area).toEqual({ kind: 'view' });
    const [w, s, e, n] = ITALY.bbox;
    for (const row of r.here) expect(row.lon >= w && row.lon <= e && row.lat >= s && row.lat <= n).toBe(true);
    for (const row of r.meanwhile) expect(row.lon >= w && row.lon <= e && row.lat >= s && row.lat <= n).toBe(false);
  });

  it('answers empty lists before the index has loaded', async () => {
    const { send, posts } = setup({ 'events/index.json': () => new Promise(() => {}) });
    send(query(1500, { zoom: 1, region: 'europe' }));
    await settle();
    const r = posts.find((p): p is Reply => p.type === 'reply')!;
    expect(r.area).toEqual({ kind: 'region', region: 'europe' });
    expect(r.here).toEqual([]);
    expect(r.meanwhile).toEqual([]);
  });

  it('picks each row\'s title as a marker\'s, with its fallback, and gives its date, region, domain and verification', async () => {
    const { send, last } = setup();
    send(query(1130, { span: 2000, zoom: 1, region: 'europe', lang: 'it' }));
    await settle();
    const rows = [...last().here, ...last().meanwhile];
    const row = rows.find((x) => x.id === EN_ONLY);
    expect(row, 'the English-only stand-in is listed').toBeDefined();
    expect(row).toMatchObject({ title: titleOf(EN_ONLY).en, titleLang: 'en', fallback: true });
    expect(row!.interval.start).toBeLessThanOrEqual(1131);
    expect(typeof row!.precisionYears).toBe('number');
    expect(['unreviewed', 'cross-checked', 'reviewed', 'disputed']).toContain(row!.verification);
  });
});

describe('EngineHost: "verified only" (#156)', () => {
  /** Every stand-in chunk, with the Italian Wars marked `reviewed`; the stand-ins are otherwise all `unreviewed`. */
  const reviewed: Record<string, Handler> = Object.fromEntries(
    Object.keys(STANDINS).filter((path) => path !== 'events/index.json').map((path) => [path, async () => {
      const doc = standin(path) as { records: { id: string; verification: string }[] };
      for (const r of doc.records) if (r.id === ITALIAN_WARS) r.verification = 'reviewed';
      return doc;
    }]),
  );

  it('passes the flag to the engine: only verified events become markers and rows', async () => {
    const { send, last } = setup(reviewed);
    const q = query(1550, { span: 2000 });
    send(q);
    await settle();
    expect(last().markers.length).toBeGreaterThan(1);
    send({ ...q, verified: true });
    await settle();
    expect(last().query.verified).toBe(true);
    expect(last().markers.map((m) => m.id)).toEqual([ITALIAN_WARS]);
    expect([...last().here, ...last().meanwhile].every((r) => r.verification === 'reviewed')).toBe(true);
  });

  it('treats an absent or false flag as off', async () => {
    const { send, last } = setup(reviewed);
    send(query(1550, { span: 2000 }));
    await settle();
    const all = last().markers.map((m) => m.id);
    expect(all.length).toBeGreaterThan(1);
    send(query(1550, { span: 2000, verified: false }));
    await settle();
    expect(last().markers.map((m) => m.id)).toEqual(all);
  });

  it('applies the flag to each pane on its own query (#158)', async () => {
    const { send, sendB, replies } = setup(reviewed);
    const q = query(1550, { span: 2000 });
    send({ ...q, verified: true });
    sendB(q);
    await settle();
    const pane = (b: boolean) => replies().filter((r) => ('pane' in r) === b).at(-1)!;
    expect(pane(false).query.verified).toBe(true);
    expect(pane(false).markers.map((m) => m.id)).toEqual([ITALIAN_WARS]);
    expect(pane(true).markers.length).toBeGreaterThan(1);
    sendB({ ...q, verified: true });
    await settle();
    expect(pane(true).markers.map((m) => m.id)).toEqual([ITALIAN_WARS]);
    expect([...pane(true).here, ...pane(true).meanwhile].every((r) => r.verification === 'reviewed')).toBe(true);
  });

  it('answers no marker and no row when nothing is verified', async () => {
    const { send, last } = setup();
    send(query(1550, { span: 2000, verified: true }));
    await settle();
    expect(last().markers).toEqual([]);
    expect(last().here).toEqual([]);
    expect(last().meanwhile).toEqual([]);
  });
});

describe('EngineHost (#56): titles with pickLabel (design 3.10)', () => {
  it("shows the reader's own label when there is one", async () => {
    const { send, last } = setup();
    send(query(1550, { ...ITALY, lang: 'it' }));
    await settle();
    expect(marker(last(), ITALIAN_WARS)).toMatchObject({ title: titleOf(ITALIAN_WARS).it, titleLang: 'it', fallback: false });
  });

  it('falls back to English for an Italian reader of an item with only an English label', async () => {
    const { send, last } = setup();
    send(query(1130.5, { lang: 'it' }));
    await settle();
    expect(marker(last(), EN_ONLY)).toEqual(expect.objectContaining({ title: titleOf(EN_ONLY).en, titleLang: 'en', fallback: true }));
  });

  it('falls back to mul for an item with no Italian or English label, in both languages', async () => {
    const { send, last } = setup();
    send(query(1686.5, { lang: 'it' }));
    await settle();
    expect(marker(last(), MUL_ONLY)).toMatchObject({ title: titleOf(MUL_ONLY).mul, titleLang: 'mul', fallback: true });
    send(query(1686.5, { lang: 'en' }));
    await settle();
    expect(marker(last(), MUL_ONLY)).toMatchObject({ title: titleOf(MUL_ONLY).mul, titleLang: 'mul', fallback: true });
  });

  it('gives a null title, never the QID, to an event with no label', async () => {
    const { send, last } = setup({
      'events/1600-1800.json': async () => {
        const doc = standin('events/1600-1800.json') as { records: { id: string; title: Record<string, string> }[] };
        for (const r of doc.records) if (r.id === MUL_ONLY) r.title = {};
        return doc;
      },
    });
    send(query(1686.5));
    await settle();
    expect(marker(last(), MUL_ONLY)).toMatchObject({ title: null, titleLang: null, fallback: false });
  });
});

/** A stand-in event record, read from the files, never typed in. */
function eventOf(id: string): { id: string; title: Record<string, string>; interval: { start: number; end?: number }; precisionYears: number; personIds: string[]; placeId?: string } {
  for (const [path, doc] of Object.entries(STANDINS)) {
    if (path === 'events/index.json') continue;
    const hit = (doc as { records: ReturnType<typeof eventOf>[] }).records.find((r) => r.id === id);
    if (hit) return hit;
  }
  throw new Error(`no stand-in event ${id}`);
}

/** Every stand-in chunk key, in index order. */
const KEYS = (STANDINS['events/index.json'] as { records: { key: string }[] }).records.map((r) => r.key);

describe('EngineHost (#57 PR 2): related events by lookup', () => {
  it('answers each related event with its picked title and date, in the order asked, and never a HistoricalEvent', async () => {
    const { lookup, answer, replies } = setup();
    const seq = lookup([
      { id: ITALIAN_WARS, chunks: ['1450-1500', '1500-1550', '1550-1600'] },
      { id: EN_ONLY, chunks: ['1100-1400'] },
    ], 'it');
    await settle();
    const wars = eventOf(ITALIAN_WARS);
    const enOnly = eventOf(EN_ONLY);
    expect(answer(seq)).toEqual({
      type: 'lookup',
      seq,
      events: [
        { id: ITALIAN_WARS, title: wars.title.it, titleLang: 'it', fallback: false, interval: wars.interval, precisionYears: wars.precisionYears, personIds: wars.personIds, placeId: wars.placeId ?? null },
        { id: EN_ONLY, title: enOnly.title.en, titleLang: 'en', fallback: true, interval: enOnly.interval, precisionYears: enOnly.precisionYears, personIds: enOnly.personIds, placeId: enOnly.placeId ?? null },
      ],
      more: 0,
    });
    const text = JSON.stringify(answer(seq));
    for (const field of ['relevance', 'sources', 'minZoom', 'geometry', 'description', 'earthquake']) expect(text).not.toContain(`"${field}"`);
    // A lookup is no query: it posts no reply and leaves the query slot alone.
    expect(replies()).toEqual([]);
  });

  it('reads the first chunk that holds the event and no other', async () => {
    const { lookup, answer, calls } = setup();
    const seq = lookup([{ id: ITALIAN_WARS, chunks: ['1450-1500', '1500-1550', '1550-1600'] }]);
    await settle();
    expect(answer(seq)?.type).toBe('lookup');
    expect(calls.map((c) => c.path).filter((p) => p !== 'events/index.json')).toEqual(['events/1450-1500.json']);
  });

  it('leaves out an ID none of its chunks holds, and skips a key the index does not list', async () => {
    const { lookup, answer } = setup();
    const seq = lookup([
      { id: 'wd:Q244952#P999', chunks: ['1450-1500'] },
      { id: ITALIAN_WARS, chunks: ['not-a-chunk', '1500-1550'] },
    ]);
    await settle();
    expect(answer(seq)).toMatchObject({ type: 'lookup', events: [{ id: ITALIAN_WARS }] });
  });

  it('keeps its own seq: lookups and queries answer under their own numbers', async () => {
    const { lookup, answer, send, last } = setup();
    await settle();
    send(query(1500));
    const a = lookup([{ id: EN_ONLY, chunks: ['1100-1400'] }]);
    const b = lookup([{ id: ITALIAN_WARS, chunks: ['1500-1550'] }]);
    await settle();
    expect(last().seq).toBe(1);
    expect(answer(a)).toMatchObject({ seq: 1, events: [{ id: EN_ONLY }] });
    expect(answer(b)).toMatchObject({ seq: 2, events: [{ id: ITALIAN_WARS }] });
  });

  it('fails the lookup when a chunk fails, and Retry fetches it again with reload', async () => {
    let failing = true;
    const { lookup, answer, calls } = setup({
      'events/1500-1550.json': async () => {
        if (failing) throw new Error('events/1500-1550.json: HTTP 500');
        return standin('events/1500-1550.json');
      },
    });
    const first = lookup([{ id: ITALIAN_WARS, chunks: ['1500-1550'] }]);
    await settle();
    expect(answer(first)).toEqual({ type: 'lookupError', seq: first, message: 'events/1500-1550.json: HTTP 500' });
    failing = false;
    const retry = lookup([{ id: ITALIAN_WARS, chunks: ['1500-1550'] }], 'en', true);
    await settle();
    expect(answer(retry)).toMatchObject({ type: 'lookup', events: [{ id: ITALIAN_WARS }] });
    expect(calls.filter((c) => c.path === 'events/1500-1550.json').map((c) => c.reload)).toEqual([false, true]);
  });

  it('fails the lookup when a chunk breaks its contract', async () => {
    const { lookup, answer } = setup({ 'events/1500-1550.json': async () => ({ kind: 'HistoricalEvent', schemaVersion: 1, records: [] }) });
    const seq = lookup([{ id: ITALIAN_WARS, chunks: ['1500-1550'] }]);
    await settle();
    expect(answer(seq)?.type).toBe('lookupError');
  });

  it('fails the lookup when the chunk index failed', async () => {
    const { lookup, answer } = setup({ 'events/index.json': reject('events/index.json: HTTP 404') });
    const seq = lookup([{ id: ITALIAN_WARS, chunks: ['1500-1550'] }]);
    await settle();
    expect(answer(seq)).toEqual({ type: 'lookupError', seq, message: 'events/index.json: HTTP 404' });
  });

  it('fetches a failed index again for a lookup with reload, so Retry recovers', async () => {
    let failing = true;
    const { lookup, answer, calls } = setup({
      'events/index.json': async () => {
        if (failing) throw new Error('events/index.json: HTTP 500');
        return standin('events/index.json');
      },
    });
    const first = lookup([{ id: ITALIAN_WARS, chunks: ['1500-1550'] }]);
    await settle();
    expect(answer(first)?.type).toBe('lookupError');
    failing = false;
    // Without reload the failed index stays failed: only Retry fetches it again.
    const again = lookup([{ id: ITALIAN_WARS, chunks: ['1500-1550'] }]);
    await settle();
    expect(answer(again)?.type).toBe('lookupError');
    const retry = lookup([{ id: ITALIAN_WARS, chunks: ['1500-1550'] }], 'en', true);
    await settle();
    expect(answer(retry)).toMatchObject({ type: 'lookup', events: [{ id: ITALIAN_WARS }] });
    expect(calls.filter((c) => c.path === 'events/index.json').map((c) => c.reload)).toEqual([false, true]);
  });

  it(`keeps at most ${LOOKUP_CHUNKS} chunks, least recently used out first`, async () => {
    expect(KEYS.length).toBeGreaterThan(LOOKUP_CHUNKS);
    const { host, lookup, calls } = setup();
    // Every key once, each for an ID it does not hold, so every chunk is read.
    lookup(KEYS.map((key) => ({ id: 'wd:Q244952#P999', chunks: [key] })));
    await settle();
    expect(host.lookupKeys).toEqual(KEYS.slice(-LOOKUP_CHUNKS));
    // A cached chunk is read from the cache and becomes the most recent; an evicted one is fetched again.
    const reads = () => calls.filter((c) => c.path !== 'events/index.json').length;
    const before = reads();
    lookup([{ id: 'wd:Q244952#P999', chunks: [KEYS.at(-LOOKUP_CHUNKS)!] }]);
    await settle();
    expect(reads()).toBe(before);
    expect(host.lookupKeys.at(-1)).toBe(KEYS.at(-LOOKUP_CHUNKS));
    lookup([{ id: 'wd:Q244952#P999', chunks: [KEYS[0]] }]);
    await settle();
    expect(reads()).toBe(before + 1);
    expect(host.lookupKeys).toHaveLength(LOOKUP_CHUNKS);
  });
});

describe('EngineHost (#58 PR 2): a place history page and its people', () => {
  const SMG_BUILT = 'wd:Q244952#P571';

  it("answers each event's personIds, so a place names its people without loading the event's shard (Q2)", async () => {
    // The stand-ins carry no people, so this chunk gives the church the four of the fixture build.
    const people = ['wd:Q7793', 'wd:Q1394214', 'wd:Q3903340', 'wd:Q31033707'];
    const withPeople = async () => {
      const doc = structuredClone(standin('events/long-1000-1500.json')) as { records: { id: string; personIds: string[] }[] };
      doc.records.find((r) => r.id === SMG_BUILT)!.personIds = people;
      return doc;
    };
    const { lookup, answer, calls } = setup({ 'events/long-1000-1500.json': withPeople });
    const seq = lookup([{ id: SMG_BUILT, chunks: ['long-1000-1500', 'long-1500-1800'] }]);
    await settle();
    expect(answer(seq)).toMatchObject({ type: 'lookup', events: [{ id: SMG_BUILT, personIds: people }], more: 0 });
    expect(calls.some((c) => c.path.startsWith('details/'))).toBe(false);
  });

  it('orders the chunks nearest the date first and reads at most `take` of them; `more` counts later items', async () => {
    const { lookup, answer, calls } = setup();
    const items: LookupItem[] = [
      { id: EN_ONLY, chunks: ['1100-1400'] },
      { id: ITALIAN_WARS, chunks: ['1450-1500', '1500-1550', '1550-1600'] },
    ];
    // At 1520 the nearest chunk is 1500-1550: the Italian Wars are on the first page of one chunk.
    const first = lookup(items, 'en', false, { near: 1520, skip: 0, take: 1 });
    await settle();
    expect(answer(first)).toMatchObject({ type: 'lookup', events: [{ id: ITALIAN_WARS }], more: 1 });
    expect(calls.map((c) => c.path).filter((p) => p !== 'events/index.json')).toEqual(['events/1500-1550.json']);
    // "Load more": the next chunks in order are 1450-1500, 1550-1600, then 1100-1400. The wars' item is
    // on page one only; 1100-1400 at position 3 holds the English-only event.
    const second = lookup(items, 'en', false, { near: 1520, skip: 1, take: 3 });
    await settle();
    expect(answer(second)).toMatchObject({ events: [{ id: EN_ONLY }], more: 0 });
  });
});

describe('EngineHost (#58 PR 3): a polity row\'s related events', () => {
  it('reads only chunks that overlap the row years, keeps events inside them and counts the rest as `elsewhere`', async () => {
    const { lookup, answer, calls } = setup();
    const items: LookupItem[] = [
      { id: EN_ONLY, chunks: ['1100-1400'] },
      { id: ITALIAN_WARS, chunks: ['1450-1500', '1500-1550', '1550-1600'] },
    ];
    // The Duchy of Milan's 1497-1501 row: 1100-1400 lies outside it and is never read.
    const seq = lookup(items, 'en', false, undefined, { start: 1497, end: 1502, near: 1500, chunks: 4, rows: 50 });
    await settle();
    expect(answer(seq)).toMatchObject({ type: 'lookup', events: [{ id: ITALIAN_WARS, placeId: null }], more: 0, elsewhere: 1 });
    expect(calls.map((c) => c.path).filter((p) => p !== 'events/index.json')).not.toContain('events/1100-1400.json');
  });

  it('counts an event outside the row years as `elsewhere`, though its chunk overlaps them', async () => {
    const { lookup, answer } = setup();
    // The wars run 1494-1559; a row of 1300-1460 overlaps the 1450-1500 chunk but not the wars.
    const seq = lookup([{ id: ITALIAN_WARS, chunks: ['1450-1500'] }], 'en', false, undefined, { start: 1300, end: 1461, near: 1400, chunks: 4, rows: 50 });
    await settle();
    expect(answer(seq)).toMatchObject({ type: 'lookup', events: [], more: 0, elsewhere: 1 });
  });
});

describe('EngineHost (#125): spatial items of a polity row', () => {
  const MILAN_1500 = { start: 1497, end: 1502, near: 1500, chunks: 4, rows: 50 };

  it('marks the events found from spatial items, and lists them after the linked ones', async () => {
    const { lookup, answer } = setup();
    // The Italian Wars as a spatial item and Santa Maria's inception (1401-1501, long chunk) as a linked one.
    const seq = lookup([
      { id: ITALIAN_WARS, chunks: ['1450-1500'], spatial: true },
      { id: 'wd:Q244952#P571', chunks: ['long-1000-1500'] },
    ], 'en', false, undefined, MILAN_1500);
    await settle();
    const got = answer(seq) as Extract<FromWorker, { type: 'lookup' }>;
    expect(got.events.map((e) => [e.id, e.spatial])).toEqual([['wd:Q244952#P571', undefined], [ITALIAN_WARS, true]]);
    expect(got).toMatchObject({ more: 0, elsewhere: 0 });
  });

  it('never counts a spatial item in other periods', async () => {
    const { lookup, answer } = setup();
    // A row of 1300-1460 overlaps the 1450-1500 chunk but not the wars: linked, it counts elsewhere; spatial, not.
    const row = { start: 1300, end: 1461, near: 1400, chunks: 4, rows: 50 };
    const linked = lookup([{ id: ITALIAN_WARS, chunks: ['1450-1500'] }], 'en', false, undefined, row);
    const spatial = lookup([{ id: ITALIAN_WARS, chunks: ['1450-1500'], spatial: true }], 'en', false, undefined, row);
    await settle();
    expect(answer(linked)).toMatchObject({ events: [], elsewhere: 1 });
    expect(answer(spatial)).toMatchObject({ events: [], elsewhere: 0 });
  });
});

describe('pageOf', () => {
  const index = (keys: [string, number, number][]) =>
    keys.map(([key, start, end]) => ({ key, interval: { start, end } })) as unknown as Parameters<typeof pageOf>[1];
  const IDX = index([['a', 1000, 1100], ['b', 1100, 1200], ['c', 1200, 1300], ['d', 1300, 1400], ['e', 1400, 1500], ['f', 1500, 1600], ['g', 1600, 1700], ['h', 1700, 1800]]);
  const ITEMS: LookupItem[] = 'abcdefgh'.split('').map((k) => ({ id: `wd:${k}`, chunks: [k] }));

  it('takes the 6 chunks nearest the date, inside first (half-open), then by distance and key', () => {
    const page = pageOf(ITEMS, IDX, { near: 1450, skip: 0, take: 6 });
    expect(page.items.map((i) => i.id)).toEqual(['wd:b', 'wd:c', 'wd:d', 'wd:e', 'wd:f', 'wd:g']);
    expect(page.more).toBe(2);
    // 1500 is the start of f and the end of e: f holds it.
    expect(pageOf(ITEMS, IDX, { near: 1500, skip: 0, take: 1 }).items.map((i) => i.id)).toEqual(['wd:f']);
    expect(pageOf(ITEMS, IDX, { near: 1450, skip: 6, take: 6 })).toEqual({ items: [{ id: 'wd:a', chunks: ['a'] }, { id: 'wd:h', chunks: ['h'] }], more: 0 });
  });

  it('measures distance in years before 0 too (half-open, inside first)', () => {
    const bc = index([['p', -3000, -2000], ['q', -2000, -1000], ['r', 0, 1000]]);
    expect(chunkDistance(bc[0]!, -2500)).toBe(-1);
    expect(chunkDistance(bc[0]!, -2000)).toBe(0); // the end is open
    expect(chunkDistance(bc[1]!, -2000)).toBe(-1);
    expect(chunkDistance(bc[2]!, -500)).toBe(500);
    const items: LookupItem[] = ['p', 'q', 'r'].map((k) => ({ id: `wd:${k}`, chunks: [k] }));
    expect(pageOf(items, bc, { near: -2000, skip: 0, take: 2 })).toEqual({ items: [{ id: 'wd:p', chunks: ['p'] }, { id: 'wd:q', chunks: ['q'] }], more: 1 });
    expect(pageOf(items, bc, { near: -2000, skip: 0, take: 1 }).items.map((i) => i.id)).toEqual(['wd:q']);
  });

  it('puts an item in the page of its nearest chunk only, keeping only that page\'s chunks; drops unlisted keys', () => {
    const items: LookupItem[] = [{ id: 'wd:x', chunks: ['a', 'e', 'zz'] }, { id: 'wd:y', chunks: ['zz'] }];
    expect(pageOf(items, IDX, { near: 1450, skip: 0, take: 1 })).toEqual({ items: [{ id: 'wd:x', chunks: ['e'] }], more: 0 });
    expect(pageOf(items, IDX, { near: 1450, skip: 1, take: 6 })).toEqual({ items: [], more: 0 });
  });
});

describe('EngineHost (#59): Retry and the cache limit', () => {
  it('Retry reloads only the failed chunks, then answers with their markers (AC-24)', async () => {
    let failing = true;
    const flaky = (path: string): Handler => async () => {
      if (failing) throw new Error(`${path}: HTTP 500`);
      return standin(path);
    };
    // The Italian Wars (1494–1559) sit in both focus chunks at 1500, so both fail.
    const { send, last, calls, host } = setup({ 'events/1450-1500.json': flaky('events/1450-1500.json'), 'events/1500-1550.json': flaky('events/1500-1550.json') });
    await settle();
    send(query(1500, ITALY));
    await settle();
    expect(last().load).toMatchObject({ failed: true, ready: false });
    expect(last().load.chunks).toContainEqual({ key: '1500-1550', role: 'focus', state: 'failed', reason: 'fetch' });
    expect(last().load.chunks.filter((c) => c.state === 'loaded').length).toBeGreaterThan(0);
    expect(marker(last(), ITALIAN_WARS)).toBeUndefined();
    const before = calls.length;

    failing = false;
    host.handle({ type: 'retry' });
    await settle();
    expect(calls.slice(before).map((c) => c.path).sort()).toEqual(['events/1450-1500.json', 'events/1500-1550.json']);
    // The reply keeps its seq, and counts the Retry the worker handled.
    expect(last().load).toMatchObject({ failed: false, ready: true, retries: 1 });
    expect(marker(last(), ITALIAN_WARS)).toBeDefined();
  });

  it('Retry fetches a failed index again past the HTTP cache, and the markers come', async () => {
    let failing = true;
    const { send, last, calls, host } = setup({
      'events/index.json': async () => {
        if (failing) throw new Error('events/index.json: HTTP 500');
        return standin('events/index.json');
      },
    });
    send(query(1500));
    await settle();
    expect(last().load).toMatchObject({ index: 'failed', failed: true });
    failing = false;
    host.handle({ type: 'retry' });
    await settle();
    expect(calls.filter((c) => c.path === 'events/index.json')).toEqual([
      { path: 'events/index.json', reload: false },
      { path: 'events/index.json', reload: true },
    ]);
    expect(last().load).toMatchObject({ index: 'loaded', ready: true, failed: false });
    expect(last().markers.length).toBeGreaterThan(0);
  });

  it('Retry with nothing failed fetches nothing', async () => {
    const { send, calls, host } = setup();
    await settle();
    send(query(1500));
    await settle();
    const before = calls.length;
    host.handle({ type: 'retry' });
    await settle();
    expect(calls.length).toBe(before);
  });

  it('marks the reply partial under a cache limit too small for the required set, and still answers (AC-28)', async () => {
    // 40 KB holds 20 events at 2 KB each; the required set at 1500 holds more.
    const { send, last } = setup({}, 40 * 1024);
    await settle();
    send(query(1500));
    await settle();
    expect(last().load).toMatchObject({ ready: true, failed: false, partial: true });
  });
});

describe('EngineHost (#158): one query slot per pane', () => {
  const paneOf = (m: FromWorker): Pane => ('pane' in m && m.pane) || 'a';
  const repliesOf = (posts: FromWorker[], pane: Pane) => posts.filter((p): p is Reply => p.type === 'reply' && paneOf(p) === pane);
  /** Eastern China at zoom 5: far from the Italian Wars, so a marker there would be cross-talk. */
  const EAST = { bbox: [100, 20, 125, 45] as Bbox, zoom: 5 };

  it('with one map, posts replies and errors without a `pane` key, as before compare mode existed', async () => {
    const { send, posts } = setup();
    send(query(1500));
    await settle();
    send(query(1500, { zoom: Number.NaN }));
    await settle();
    expect(posts.length).toBeGreaterThan(1);
    for (const p of posts) expect(p).not.toHaveProperty('pane');
  });

  it('keeps the newest query of each pane: a burst in one turn answers only the newest of each', async () => {
    const { send, sendB, posts } = setup();
    await settle();
    send(query(1450));
    sendB(query(1450, EAST));
    send(query(1500, ITALY));
    sendB(query(1500, EAST));
    await settle();
    const a = repliesOf(posts, 'a');
    const b = repliesOf(posts, 'b');
    expect(a.length).toBeGreaterThan(0);
    expect(b.length).toBeGreaterThan(0);
    expect(new Set(a.map((r) => r.seq))).toEqual(new Set([2]));
    expect(new Set(b.map((r) => r.seq))).toEqual(new Set([2]));
    expect(a.every((r) => r.query.bbox.join() === ITALY.bbox.join())).toBe(true);
    expect(b.every((r) => r.query.bbox.join() === EAST.bbox.join())).toBe(true);
  });

  it('answers each pane with its own markers: no cross-talk between the two areas', async () => {
    const one = setup();
    one.send(query(1500, ITALY));
    await settle();
    const alone = one.last().markers.map((m) => m.id);

    const { send, sendB, posts } = setup();
    send(query(1500, ITALY));
    sendB(query(1500, EAST));
    await settle();
    const a = repliesOf(posts, 'a').at(-1)!;
    const b = repliesOf(posts, 'b').at(-1)!;
    expect(a.markers.map((m) => m.id)).toEqual(alone);
    expect(marker(a, ITALIAN_WARS)).toBeDefined();
    expect(marker(b, ITALIAN_WARS)).toBeUndefined();
  });

  it('answers both panes again when a load settles, and fetches each chunk once for both', async () => {
    const one = setup();
    one.send(query(1500));
    await settle();
    const single = one.calls.map((c) => c.path).sort();

    const { send, sendB, posts, calls } = setup();
    send(query(1500));
    sendB(query(1500, EAST));
    await settle();
    const a = repliesOf(posts, 'a');
    const b = repliesOf(posts, 'b');
    expect(a.length).toBeGreaterThan(1);
    expect(b.length).toBeGreaterThan(1);
    expect(a[0].load.ready).toBe(false);
    expect(a.at(-1)!.load.ready).toBe(true);
    expect(b.at(-1)!.load.ready).toBe(true);
    expect(calls.map((c) => c.path).sort()).toEqual(single);
  });

  it('answers pane a before pane b in each drain', async () => {
    const { send, sendB, posts } = setup();
    await settle();
    const before = posts.length;
    sendB(query(1500, EAST));
    send(query(1500));
    await settle();
    expect(posts.slice(before).map(paneOf).slice(0, 2)).toEqual(['a', 'b']);
  });

  it('an error in one pane clears only its slot: the other pane is still answered', async () => {
    const { send, sendB, posts } = setup();
    await settle();
    send(query(1500));
    sendB(query(1500, { zoom: Number.NaN }));
    await settle();
    expect(posts).toContainEqual({ type: 'error', seq: 1, message: expect.stringContaining('zoom'), pane: 'b' });
    expect(posts.filter((p) => p.type === 'error' && paneOf(p) === 'a')).toEqual([]);
    const errors = posts.filter((p) => p.type === 'error').length;
    expect(repliesOf(posts, 'a').at(-1)!.markers.length).toBeGreaterThan(0);
    send(query(1510));
    await settle();
    // Pane b's rejected query is never answered again.
    expect(posts.filter((p) => p.type === 'error').length).toBe(errors);
    expect(repliesOf(posts, 'a').at(-1)!.seq).toBe(2);
  });

  it('an error in pane a clears only its slot: pane b is still answered', async () => {
    const { send, sendB, posts } = setup();
    await settle();
    send(query(1500, { zoom: Number.NaN }));
    sendB(query(1500, EAST));
    await settle();
    expect(posts).toContainEqual({ type: 'error', seq: 1, message: expect.stringContaining('zoom') });
    expect(posts.filter((p) => p.type === 'error' && paneOf(p) === 'b')).toEqual([]);
    expect(repliesOf(posts, 'b').length).toBeGreaterThan(0);
    expect(repliesOf(posts, 'a')).toEqual([]);
  });

  it("treats a query that names pane 'a' as pane a: its reply carries no pane", async () => {
    const { host, posts } = setup();
    host.handle({ type: 'query', seq: 1, query: query(1500), pane: 'a' });
    await settle();
    const replies = posts.filter((p) => p.type === 'reply');
    expect(replies.length).toBeGreaterThan(0);
    for (const r of replies) expect(r).not.toHaveProperty('pane');
  });

  it('drops a query or release that names no valid pane, and never writes onto a prototype', async () => {
    const { host, send, posts } = setup();
    await settle();
    for (const pane of ['__proto__', 'constructor', 'c', '', null]) {
      host.handle({ type: 'query', seq: 9, query: query(1500), pane } as unknown as ToWorker);
      host.handle({ type: 'release', pane } as unknown as ToWorker);
    }
    await settle();
    expect(posts).toEqual([]);
    expect(({} as Record<string, unknown>).seq).toBeUndefined();
    send(query(1500));
    await settle();
    expect(posts.every((p) => p.type === 'reply' && p.seq === 1 && !('pane' in p))).toBe(true);
  });

  it('after release, pane b is answered no more: a query on pane a posts no pane b reply', async () => {
    const { host, send, sendB, posts } = setup();
    send(query(1500));
    sendB(query(1500, EAST));
    await settle();
    host.handle({ type: 'release', pane: 'b' });
    const before = posts.length;
    send(query(1510));
    await settle();
    host.handle({ type: 'retry' });
    await settle();
    const after = posts.slice(before);
    expect(after.length).toBeGreaterThan(0);
    expect(after.map(paneOf).every((p) => p === 'a')).toBe(true);
    sendB(query(1510, EAST));
    await settle();
    expect(repliesOf(posts.slice(before), 'b').length).toBeGreaterThan(0);
  });

  it('only pane a moves the focus window: a pane b slot at another date never aborts or refetches pane a\'s chunks', async () => {
    const one = setup();
    one.send(query(1500, ITALY));
    await settle();
    const alone = one.last();
    const single = one.calls.map((c) => c.path).sort();

    const { send, sendB, posts, calls } = setup();
    send(query(1500, ITALY));
    sendB(query(1300, EAST)); // another focus window, as a stale pane b query would ask
    await settle();
    send(query(1500, ITALY)); // more drains, each answering the stale pane b slot again
    await settle();
    const a = repliesOf(posts, 'a').at(-1)!;
    expect(a.load).toMatchObject({ ready: true, failed: false });
    expect(a.load.chunks.every((c) => c.state === 'loaded')).toBe(true);
    expect(a.markers).toEqual(alone.markers);
    expect(calls.map((c) => c.path).sort()).toEqual(single);
    // Pane b gets what is loaded, marked partial, not failed.
    const b = repliesOf(posts, 'b').at(-1)!;
    expect(b.focus).toEqual({ start: 1295, end: 1305 });
    expect(b.load.partial).toBe(true);
  });

  it("keeps pane a's trimmed chunks under a small cache: a pane b slot at another date evicts nothing", async () => {
    // 40 KB holds 20 events at 2 KB each: at 1500 the required set is trimmed (AC-28). `setFocus` with
    // another required set would drop the trimmed chunks and fetch them again; pane b never calls it.
    const one = setup({}, 40 * 1024);
    one.send(query(1500));
    await settle();
    one.send(query(1500, ITALY));
    await settle();
    const single = one.calls.map((c) => c.path).sort();
    expect(one.last().load.partial).toBe(true);

    const { send, sendB, posts, calls } = setup({}, 40 * 1024);
    send(query(1500));
    sendB(query(1300));
    await settle();
    send(query(1500, ITALY));
    await settle();
    expect(calls.map((c) => c.path).sort()).toEqual(single);
    expect(repliesOf(posts, 'a').at(-1)!.markers).toEqual(one.last().markers);
  });

  it('Retry answers both panes again', async () => {
    const { send, sendB, posts, host } = setup();
    send(query(1500));
    sendB(query(1500, EAST));
    await settle();
    const before = posts.length;
    host.handle({ type: 'retry' });
    await settle();
    const after = posts.slice(before).filter((p): p is Reply => p.type === 'reply');
    expect(after.map(paneOf)).toEqual(['a', 'b']);
    expect(after.every((r) => r.load.retries === 1)).toBe(true);
  });
});
