import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkChunk, checkChunkIndex, selectChunks } from '@diorama/engine';
import { shardKey } from '@diorama/schema';
import { validateDocument } from '@diorama/schema/validate';
import { describe, expect, it } from 'vitest';

// `npm run data:fixtures` (run by verify before Vitest) writes the pipeline's output here.
const DATA = join(import.meta.dirname, '..', 'public', 'data');

function read(path: string): unknown {
  const file = join(DATA, path);
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`${file} is missing or not JSON: run \`npm run data:fixtures\` first`);
  }
}

describe('events/ from the pipeline (#53, #48 contracts)', () => {
  it('passes the TypeScript validator, file by file', () => {
    const names = readdirSync(join(DATA, 'events')).filter((n) => n.endsWith('.json'));
    expect(names).toContain('index.json');
    expect(names).toContain('density.json');
    for (const name of names) expect(validateDocument(read(`events/${name}`)), name).toEqual([]);
  });

  it('is accepted by the chunk loader checks, and every era is an era of polities/index.json', () => {
    const index = checkChunkIndex(read('events/index.json'));
    const eras = (read('polities/index.json') as { eras: { start: number; end: number }[] }).eras;
    for (const entry of index) {
      expect(entry.path).toBe(`events/${entry.key}.json`);
      expect(eras.some((e) => e.start === entry.era.start && e.end === entry.era.end), entry.key).toBe(true);
      expect(checkChunk(read(entry.path), entry).length).toBe(entry.count);
    }
  });

  it('holds AC-23, the Italian Wars, in every chunk the loader picks for 1494 to 1559', () => {
    const index = checkChunkIndex(read('events/index.json'));
    const { focus } = selectChunks(index, { start: 1494, end: 1560 });
    expect(focus.length).toBeGreaterThan(0);
    for (const entry of focus) {
      const ids = checkChunk(read(entry.path), entry).map((e) => e.id);
      expect(ids, entry.key).toContain('wd:Q273348');
    }
  });

  it('has a contiguous density histogram', () => {
    const buckets = (read('events/density.json') as { records: { start: number; years: number }[] }).records;
    expect(buckets.length).toBeGreaterThan(0);
    for (let i = 1; i < buckets.length; i++) expect(buckets[i].start).toBe(buckets[i - 1].start + buckets[i - 1].years);
  });
});

describe('NOAA titles from the pipeline (#117)', () => {
  // Every NOAA-only event title, in the chunks and the detail shards, is re-cased with its space runs
  // collapsed: no run of two spaces and at least one lower-case letter. Before #117 they were raw upper case.
  // It reads every chunk and all 256 detail shards, so it gets 30 s, as the details/ test below does.
  it('has no NOAA title with two spaces in a row or all in capitals', () => {
    const titles: [string, string][] = [];
    for (const dir of ['events', 'details']) {
      for (const name of readdirSync(join(DATA, dir)).filter((n) => n.endsWith('.json'))) {
        const doc = read(`${dir}/${name}`) as { records?: { id?: string; title?: Record<string, string>; record?: { title?: Record<string, string> } }[] };
        for (const r of doc.records ?? []) {
          const title = r.title ?? r.record?.title;
          if (r.id?.startsWith('noaa-eq:') && title) for (const text of Object.values(title)) titles.push([r.id, text]);
        }
      }
    }
    expect(titles.length).toBeGreaterThan(0);
    expect(titles.filter(([, text]) => text.includes('  ') || !/\p{Ll}/u.test(text))).toEqual([]);
    expect(titles.filter(([id]) => id === 'noaa-eq:653').map(([, text]) => text)).toEqual(['Japan: Nankaido', 'Japan: Nankaido']);
  }, 30_000);
});

describe('details/ from the pipeline (#53 PR 2, #48 DetailShard)', () => {
  // Reading and validating 256 files takes about half a second alone, but it exceeded Vitest's 5 s
  // default once under load (#56). This test gets 30 s instead, as places-data and names-data do.
  it(
    'has all 256 shards, each valid, with every detail in the shard its ID names',
    () => {
      const names = readdirSync(join(DATA, 'details')).sort();
      expect(names).toEqual(Array.from({ length: 256 }, (_, i) => `${i.toString(16).padStart(2, '0')}.json`));
      for (const name of names) {
        const doc = read(`details/${name}`) as { records: { id: string }[] };
        expect(validateDocument(doc), name).toEqual([]);
        for (const d of doc.records) expect(`${shardKey(d.id)}.json`, d.id).toBe(name);
      }
    },
    30_000,
  );
});
