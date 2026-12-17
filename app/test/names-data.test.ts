import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { DESKTOP_CACHE_BYTES, type FetchJson } from '@diorama/engine';
import { shardKey, type DetailShard } from '@diorama/schema';
import { checkShard, createDetailLoader } from '../src/data/details';
import { EngineHost } from '../src/data/host';
import type { FromWorker } from '../src/data/protocol';
import { limited, loadNames } from '../src/panels/event/names';
import { relatedItems, relatedOrder } from '../src/panels/polity/items';
import { servesFullData } from './full-data';

/**
 * #57 PR 2 on the real fixture build (`npm run data:fixtures`, run by verify before Vitest): the names
 * and related events of the AC events come from the pipeline's own detail shards and chunks, through
 * the app's own loader and the worker's own lookup.
 */

const DATA = join(import.meta.dirname, '..', 'public', 'data');
const SUPPER = 'wd:Q128910'; // The Last Supper (AC-6)
const SMG_PLACE = 'wd:Q244952'; // Santa Maria delle Grazie, the place

function read(path: string): unknown {
  const file = join(DATA, path);
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`${file} is missing or not JSON: run \`npm run data:fixtures\` first`);
  }
}

const fsFetch: FetchJson = async (path) => read(path);
const detailOf = (id: string): DetailShard => checkShard(read(`details/${shardKey(id)}.json`), shardKey(id)).find((d) => d.id === id)!;

describe('names on the real build (#57 PR 2)', () => {
  it('names The Last Supper\'s place Santa Maria delle Grazie, and every listed person or polity has a name or none', async () => {
    const supper = detailOf(SUPPER);
    expect(supper.kind).toBe('event');
    const record = supper.record as { placeId?: string; personIds: string[]; entityIds: string[] };
    expect(record.placeId).toBe(SMG_PLACE);
    const loader = createDetailLoader(fsFetch);
    const [place] = await loadNames([SMG_PLACE], loader);
    expect(place.names?.en).toBe('Santa Maria delle Grazie');
    const people = await loadNames(limited(record.personIds).shown, loader);
    const polities = await loadNames(limited(record.entityIds).shown, loader);
    // A person the event lists is always published (#53); a relation-only polity may have no detail (#58).
    for (const p of people) expect(p.names, p.id).not.toBeNull();
    for (const p of polities) if (p.names) expect(Object.values(p.names).every((t) => t !== '')).toBe(true);
  }, 30_000);

  it('records the shard requests and bytes the panel needs for The Last Supper (plan risk 10)', () => {
    const record = detailOf(SUPPER).record as { placeId?: string; personIds: string[]; entityIds: string[] };
    const ids = [SUPPER, ...(record.placeId ? [record.placeId] : []), ...limited(record.personIds).shown, ...limited(record.entityIds).shown];
    const keys = [...new Set(ids.map(shardKey))];
    const bytes = keys.map((k) => statSync(join(DATA, 'details', `${k}.json`)).size);
    const gz = keys.map((k) => gzipSync(readFileSync(join(DATA, 'details', `${k}.json`))).length);
    const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
    console.log(`[names-data] ${SUPPER}: ${ids.length} IDs, ${keys.length} shard requests, ${sum(bytes)} bytes, ${sum(gz)} bytes gzipped`);
    expect(keys.length).toBeLessThanOrEqual(25);
  }, 30_000);
});

describe('related events on the real build (#57 PR 2)', () => {
  it('looks up every related event of The Last Supper and of its place in the real chunks', async () => {
    const posts: FromWorker[] = [];
    const host = new EngineHost({ fetchFor: () => fsFetch, post: (m) => posts.push(structuredClone(m)) });
    host.handle({ type: 'init', dataRoot: '/data/', limitBytes: DESKTOP_CACHE_BYTES });
    let seq = 0;
    for (const id of [SUPPER, SMG_PLACE]) {
      const related = detailOf(id).relatedEvents;
      host.handle({ type: 'lookup', seq: ++seq, items: related, lang: 'en' });
      await expect.poll(() => posts.find((p) => p.type.startsWith('lookup') && p.seq === seq), { timeout: 20_000 }).toBeDefined();
      const answer = posts.find((p) => p.type.startsWith('lookup') && p.seq === seq)!;
      expect(answer.type, id).toBe('lookup');
      if (answer.type !== 'lookup') continue;
      expect(answer.events.map((e) => e.id), id).toEqual(related.map((r) => r.id));
      for (const e of answer.events) expect(e.title, e.id).not.toBeNull();
      console.log(`[names-data] ${id}: ${related.length} related events, ${host.lookupKeys.length} lookup chunks cached`);
    }
    // The place lists its own events, The Last Supper among them.
    expect(detailOf(SMG_PLACE).relatedEvents.map((r) => r.id)).toContain(SUPPER);
  }, 30_000);
});

describe("a polity's events by space and time on the real build (#125)", () => {
  it('lists The Last Supper for the Duchy of Milan at 1500, after its linked events, marked spatial', async () => {
    const milan = detailOf('wd:Q153529');
    if (milan.kind !== 'entity') throw new Error(`wd:Q153529 is a ${milan.kind} detail`);
    const supper = milan.spatialEvents?.find((s) => s.id === SUPPER);
    expect(supper?.years.some((y) => y.start < 1502 && y.end > 1497)).toBe(true);
    // The lookup the panel sends for the 1497-1501 row at 1500 (`withinYears`), through the worker's own host.
    const within = { start: 1497, end: 1502, near: 1500, chunks: 4, rows: 50 };
    const posts: FromWorker[] = [];
    const host = new EngineHost({ fetchFor: () => fsFetch, post: (m) => posts.push(structuredClone(m)) });
    host.handle({ type: 'init', dataRoot: '/data/', limitBytes: DESKTOP_CACHE_BYTES });
    host.handle({ type: 'lookup', seq: 1, items: relatedItems(milan, within), lang: 'en', within });
    await expect.poll(() => posts.find((p) => p.type.startsWith('lookup') && p.seq === 1), { timeout: 20_000 }).toBeDefined();
    const answer = posts.find((p) => p.type.startsWith('lookup') && p.seq === 1)!;
    if (answer.type !== 'lookup') throw new Error(answer.type);
    const rows = relatedOrder(answer.events);
    expect(rows.map((e) => [e.id, e.spatial === true])).toContainEqual([SUPPER, true]);
    // The count depends on which events the fixture subset keeps, so only the fixture build pins it.
    if (!servesFullData(DATA)) expect(answer.elsewhere).toBe(3); // the three linked events, all outside the row
    console.log(`[names-data] wd:Q153529 at 1500: ${rows.map((e) => `${e.id}${e.spatial ? ' (spatial)' : ''}`).join(', ')}`);
  }, 30_000);
});
