import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { LABEL_LANGUAGES, type DetailShard } from '@diorama/schema';
import type { DetailLoader } from '../../data/details';
import { standin } from '../../data/standins';
import { NAME_LIMIT, answerFor, limited, loadName, loadNames, namesOf } from './names';

/**
 * #57 PR 2: the place, people and polities of an event, named from their own detail shards. The names
 * are real: Santa Maria delle Grazie's labels as the stand-in chunk re-encodes them from the committed
 * Wikidata fixtures, and Angola's from its recorded `wbgetentities` reply, as in #87. The person case on
 * the real build is `app/test/names-data.test.ts`.
 */

const SMG_PLACE = 'wd:Q244952';
const ANGOLA = 'wd:Q916';
const RELATION_ONLY = 'wd:Q1'; // any ID its shard has no record for, as the 12 relation-only polities (#58)

const smgNames = (standin('events/long-1000-1500.json') as { records: { id: string; title: Record<string, string> }[] }).records.find(
  (r) => r.id === `${SMG_PLACE}#P571`,
)!.title;

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const angolaNames = Object.fromEntries(
  Object.entries(
    (JSON.parse(readFileSync(join(root, 'pipeline', 'tests', 'data', 'wbgetentities-Q916.json'), 'utf8')) as {
      entities: { Q916: { labels: Record<string, { value: string }> } };
    }).entities.Q916.labels,
  )
    .filter(([lang]) => (LABEL_LANGUAGES as readonly string[]).includes(lang))
    .map(([lang, l]) => [lang, l.value]),
);

const detail = (id: string, kind: DetailShard['kind'], record: Record<string, unknown>) =>
  ({ id, kind, record: { id, ...record }, relationships: [], relatedEvents: [] }) as unknown as DetailShard;

const PLACE = detail(SMG_PLACE, 'place', { names: smgNames });
const ENTITY = detail(ANGOLA, 'entity', { names: angolaNames });

/** A loader that answers from `records`; an ID listed in `failing` rejects as a failed shard does. */
function loader(records: DetailShard[], failing: string[] = []): DetailLoader & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async getDetail(id) {
      calls.push(id);
      if (failing.includes(id)) throw new Error(`details/xx.json: HTTP 500`);
      return records.find((d) => d.id === id) ?? null;
    },
  };
}

describe('names of other records (#57 PR 2)', () => {
  it('names a place and an entity from their details', async () => {
    expect(smgNames.en).toBe('Santa Maria delle Grazie');
    const l = loader([PLACE, ENTITY]);
    await expect(loadName(SMG_PLACE, l)).resolves.toEqual({ id: SMG_PLACE, names: smgNames });
    await expect(loadName(ANGOLA, l)).resolves.toEqual({ id: ANGOLA, names: angolaNames });
  });

  it('gives "name not available" (null) for an ID with no detail, and the others stay', async () => {
    const names = await loadNames([SMG_PLACE, RELATION_ONLY, ANGOLA], loader([PLACE, ENTITY]));
    expect(names).toEqual([
      { id: SMG_PLACE, names: smgNames },
      { id: RELATION_ONLY, names: null },
      { id: ANGOLA, names: angolaNames },
    ]);
  });

  it('gives null for a name whose shard fails, never rejects, and the others stay', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const names = await loadNames([SMG_PLACE, ANGOLA], loader([PLACE, ENTITY], [ANGOLA]));
    expect(names).toEqual([
      { id: SMG_PLACE, names: smgNames },
      { id: ANGOLA, names: null },
    ]);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('gives null for names it cannot show, never a throw: the loader checks only the envelope of these kinds', () => {
    const bad: unknown[] = [undefined, null, 'Angola', ['Angola'], {}, { en: 7 }, { en: '' }, { en: null }, { en: 'Angola', it: ['Angola'] }];
    for (const kind of ['person', 'entity', 'place'] as const) {
      for (const names of bad) expect(namesOf(detail(ANGOLA, kind, { names })), `${kind} ${JSON.stringify(names)}`).toBeNull();
    }
  });

  it('never names an event or a missing detail', () => {
    expect(namesOf(null)).toBeNull();
    expect(namesOf(detail(`${SMG_PLACE}#P571`, 'event', { title: smgNames, names: smgNames }))).toBeNull();
  });

  it(`looks up at most ${NAME_LIMIT} IDs and counts the rest as "and N more"`, () => {
    const ids = Array.from({ length: 15 }, (_, i) => `wd:Q${i + 1}`);
    expect(limited(ids)).toEqual({ shown: ids.slice(0, 12), more: 3 });
    expect(limited(ids.slice(0, 12))).toEqual({ shown: ids.slice(0, 12), more: 0 });
    expect(limited([])).toEqual({ shown: [], more: 0 });
  });

  it('shows an answer only for the key it was made for: a newer key drops the old answer', () => {
    const names = [{ id: SMG_PLACE, names: smgNames }];
    expect(answerFor({ key: 'wd:Q244952', value: names }, 'wd:Q244952')).toBe(names);
    expect(answerFor({ key: 'wd:Q244952', value: names }, 'wd:Q916')).toBeUndefined();
    expect(answerFor(null, 'wd:Q244952')).toBeUndefined();
    // Related-event requests are objects: a new request with equal fields is still a newer request.
    const old = { items: [], lang: 'en', attempt: 0 };
    expect(answerFor({ key: old, value: null }, old)).toBeNull(); // a failed answer for this request
    expect(answerFor({ key: old, value: null }, { ...old })).toBeUndefined();
  });
});
