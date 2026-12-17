import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { FetchJson } from '@diorama/engine';
import { shardKey } from '@diorama/schema';
import { describe, expect, it } from 'vitest';
import { checkShard, createDetailLoader } from '../src/data/details';
import { createRedirectLoader } from '../src/data/redirects';
import { restoreItem } from '../src/data/restore';
import { servesFullData } from './full-data';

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

/** The app's redirect map loader over the built `redirects.json` (#69). */
const redirectMap = createRedirectLoader(fetchJson);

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
    const smg = await restoreItem('wd:Q244952#P571', {}, { loader, redirectMap });
    expect(smg).toMatchObject({ kind: 'event', id: 'wd:Q244952#P571' });
    // A non-place item yields one event, wd:<QID> (#50, pipeline/events/records.py): The Last Supper is wd:Q128910.
    const supper = await restoreItem('wd:Q128910', {}, { loader, redirectMap });
    expect(supper).toMatchObject({ kind: 'event', id: 'wd:Q128910' });
    if (smg.kind !== 'event') return;
    const record = smg.detail.record as { precisionYears: number; sources: { sourceId: string; locator?: string }[] };
    expect(record.precisionYears).toBe(100);
    expect(record.sources).toContainEqual({ sourceId: 'src:wikidata', locator: 'Q244952' });
  });

  it('opens the place and a person (#151), and drops an ID not in the data', async () => {
    const loader = createDetailLoader(fetchJson);
    await expect(restoreItem('wd:Q244952', {}, { loader, redirectMap })).resolves.toMatchObject({ kind: 'place' });
    await expect(restoreItem('wd:Q244952#P999', {}, { loader, redirectMap })).resolves.toEqual({ kind: 'unknown' });
    const person = readdirSync(join(DATA, 'details'))
      .flatMap((n) => (JSON.parse(readFileSync(join(DATA, 'details', n), 'utf8')) as { records: { id: string; kind: string }[] }).records)
      .find((d) => d.kind === 'person');
    expect(person, 'the fixture build publishes people').toBeDefined();
    await expect(restoreItem(person!.id, {}, { loader, redirectMap })).resolves.toMatchObject({ kind: 'person', id: person!.id });
  }, 30_000);

  it('opens a merged event ID at its target through the built redirect map (#69, #57 PR 4)', async () => {
    const loader = createDetailLoader(fetchJson);
    const map = await redirectMap();
    if (servesFullData(DATA)) {
      // The Wikidata merges below exist only in the synthetic fixtures. The full build carries the NOAA merges:
      // the map is not empty, a published target opens, and the unpublished ones stay under a cap (#190).
      const pairs = Object.entries(map);
      expect(pairs.length).toBeGreaterThan(0);
      const shards = new Map<string, Set<string>>();
      const published = (to: string): boolean => {
        const key = shardKey(to);
        if (!shards.has(key)) {
          const doc = JSON.parse(readFileSync(join(DATA, 'details', `${key}.json`), 'utf8')) as { records: { id: string }[] };
          shards.set(key, new Set(doc.records.map((r) => r.id)));
        }
        return shards.get(key)!.has(to);
      };
      // #190: the build keeps redirects to events the cap drops. 36 of 112 on data-2026-12-11; this fails if it grows.
      const unpublished = pairs.filter(([, to]) => !published(to));
      console.log(`[event-detail-data] redirect targets not published: ${unpublished.length} of ${pairs.length}`);
      expect(unpublished.length).toBeLessThanOrEqual(36);
      const [from, to] = pairs.find(([, t]) => published(t))!;
      await expect(restoreItem(from, {}, { loader, redirectMap })).resolves.toMatchObject({ kind: 'event', id: to });
      return;
    }
    expect(map).toMatchObject({ 'wd:Q19701754': 'wd:Q12560', 'wd:Q25487388': 'wd:Q273348' });
    await expect(restoreItem('wd:Q25487388', {}, { loader, redirectMap })).resolves.toMatchObject({ kind: 'event', id: 'wd:Q273348' });
  }, 60_000);

  it('never publishes a test: record: the AC-25 probe exists only in tests (Q4)', () => {
    const leaks = jsonFiles(DATA).filter((file) => /"test:/.test(readFileSync(file, 'utf8')));
    expect(leaks.map((f) => relative(DATA, f))).toEqual([]);
  }, 30_000);

  it('publishes nothing of the excluded living person: no record, and no event lists them in personIds (B6, #151)', () => {
    const EXCLUDED = 'wd:Q468883';
    const records = readdirSync(join(DATA, 'details')).flatMap(
      (n) => (JSON.parse(readFileSync(join(DATA, 'details', n), 'utf8')) as { records: { id: string; kind: string; record: { personIds?: string[] } }[] }).records,
    );
    const events = records.filter((d) => d.kind === 'event');
    expect(events.length).toBeGreaterThan(0);
    expect(events.some((d) => (d.record.personIds ?? []).length > 0)).toBe(true); // the check reads real person lists
    expect(records.filter((d) => d.id === EXCLUDED).map((d) => d.id)).toEqual([]);
    expect(events.filter((d) => (d.record.personIds ?? []).includes(EXCLUDED)).map((d) => d.id)).toEqual([]);
  }, 30_000);
});
