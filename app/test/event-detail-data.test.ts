import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { FetchJson } from '@diorama/engine';
import { describe, expect, it } from 'vitest';
import { checkShard, createDetailLoader } from '../src/data/details';
import { restoreItem } from '../src/data/restore';

// `npm run data:fixtures` (run by verify before Vitest) writes the pipeline's output here.
const DATA = join(import.meta.dirname, '..', 'public', 'data');

/** The app's detail loader over the built files, as the browser fetches them. */
const fetchJson: FetchJson = async (path) => {
  const file = join(DATA, path);
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch {
    throw new Error(`${file} is missing or not JSON: run \`npm run data:fixtures\` first`);
  }
};

function jsonFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return jsonFiles(path);
    return name.endsWith('.json') ? [path] : [];
  });
}

describe('the event panel on the real fixture details (#57)', () => {
  it('reads every published shard: the app\'s checks accept all 256', async () => {
    const names = readdirSync(join(DATA, 'details')).filter((n) => n.endsWith('.json'));
    expect(names).toHaveLength(256);
    for (const name of names) expect(() => checkShard(JSON.parse(readFileSync(join(DATA, 'details', name), 'utf8')), name.slice(0, 2)), name).not.toThrow();
    // 256 files, 3.9 MB: 1 s alone, near 7 s beside the full Vitest run, over the 5 s default.
  }, 30_000);

  it('opens Santa Maria delle Grazie built, and The Last Supper, from their shards alone', async () => {
    const loader = createDetailLoader(fetchJson);
    const smg = await restoreItem('wd:Q244952#P571', {}, { loader });
    expect(smg).toMatchObject({ kind: 'event', id: 'wd:Q244952#P571' });
    // A non-place item yields one event, wd:<QID> (#50, pipeline/events/records.py): The Last Supper is wd:Q128910.
    const supper = await restoreItem('wd:Q128910', {}, { loader });
    expect(supper).toMatchObject({ kind: 'event', id: 'wd:Q128910' });
    if (smg.kind !== 'event') return;
    const record = smg.detail.record as { precisionYears: number; sources: { sourceId: string; locator?: string }[] };
    expect(record.precisionYears).toBe(100);
    expect(record.sources).toContainEqual({ sourceId: 'src:wikidata', locator: 'Q244952' });
  });

  it('opens the place, drops an ID not in the data, and drops a person (Q2)', async () => {
    const loader = createDetailLoader(fetchJson);
    await expect(restoreItem('wd:Q244952', {}, { loader })).resolves.toMatchObject({ kind: 'place' });
    await expect(restoreItem('wd:Q244952#P999', {}, { loader })).resolves.toEqual({ kind: 'unknown' });
    const person = readdirSync(join(DATA, 'details'))
      .flatMap((n) => (JSON.parse(readFileSync(join(DATA, 'details', n), 'utf8')) as { records: { id: string; kind: string }[] }).records)
      .find((d) => d.kind === 'person');
    if (person) await expect(restoreItem(person.id, {}, { loader })).resolves.toEqual({ kind: 'unknown' });
  }, 30_000);

  it('never publishes a test: record: the AC-25 probe exists only in tests (Q4)', () => {
    const leaks = jsonFiles(DATA).filter((file) => /"test:/.test(readFileSync(file, 'utf8')));
    expect(leaks.map((f) => relative(DATA, f))).toEqual([]);
  }, 30_000);
});
