import { describe, expect, it, vi } from 'vitest';
import type { FetchJson } from '@diorama/engine';
import { shardKey } from '@diorama/schema';
import { checkShard, createDetailLoader, DetailFormatError } from './details';
import { standin } from './standins';

/**
 * #57, design 3.5: the detail loader. The event record is Santa Maria delle Grazie's inception as the
 * stand-in chunk re-encodes it from the committed fixtures; the shard around it is built here.
 */

const SMG = 'wd:Q244952#P571';
const record = (standin('events/long-1000-1500.json') as { records: { id: string }[] }).records.find((r) => r.id === SMG)!;
const detail = { id: SMG, kind: 'event', record, relationships: [], relatedEvents: [] };
const shard = (records: unknown[]) => ({ schemaVersion: 1, kind: 'DetailShard', records });

function fake(answers: Record<string, () => unknown>) {
  const calls: { path: string; reload: boolean }[] = [];
  const fetchJson: FetchJson = async (path, _signal, options) => {
    calls.push({ path, reload: options?.reload ?? false });
    const answer = answers[path];
    if (!answer) throw new Error(`${path}: HTTP 404`);
    return answer();
  };
  return { fetchJson, calls };
}

/** Santa Maria delle Grazie as `details/a4.json` holds it on the fixture build. */
const PLACE_DETAIL = {
  id: 'wd:Q244952',
  kind: 'place',
  record: {
    id: 'wd:Q244952',
    names: { en: 'Santa Maria delle Grazie' },
    point: { type: 'Point', coordinates: [9.1711111111111, 45.465833333333] },
    placeType: 'religious-building',
    interval: { start: 1401 },
    eventIds: ['wd:Q128910', 'wd:Q244952#P571'],
  },
  relationships: [],
  relatedEvents: [{ id: 'wd:Q128910', chunks: ['1050-1500'] }],
};

describe('the detail loader', () => {
  it('loads the shard named by shardKey and returns the record', async () => {
    expect(shardKey(SMG)).toBe('d6');
    const { fetchJson, calls } = fake({ 'details/d6.json': () => shard([detail]) });
    const loader = createDetailLoader(fetchJson);
    await expect(loader.getDetail(SMG)).resolves.toEqual(detail);
    expect(calls).toEqual([{ path: 'details/d6.json', reload: false }]);
  });

  it('returns null for an ID its shard does not hold (unknown ID)', async () => {
    const { fetchJson } = fake({ 'details/d6.json': () => shard([detail]), [`details/${shardKey('wd:Q244952#P999')}.json`]: () => shard([]) });
    await expect(createDetailLoader(fetchJson).getDetail('wd:Q244952#P999')).resolves.toBeNull();
  });

  it('caches a shard: one fetch serves every ID in it', async () => {
    const { fetchJson, calls } = fake({ 'details/d6.json': () => shard([detail]) });
    const loader = createDetailLoader(fetchJson);
    await Promise.all([loader.getDetail(SMG), loader.getDetail(SMG)]);
    await loader.getDetail(SMG);
    expect(calls).toHaveLength(1);
  });

  it('rejects on a 404, a network error and bad JSON, and fetches again on the next call', async () => {
    let fail: Error | null = new Error('details/d6.json: HTTP 404');
    const { fetchJson, calls } = fake({
      'details/d6.json': () => {
        if (fail) throw fail;
        return shard([detail]);
      },
    });
    const loader = createDetailLoader(fetchJson);
    await expect(loader.getDetail(SMG)).rejects.toThrow('HTTP 404');
    fail = new SyntaxError('Unexpected token < in JSON');
    await expect(loader.getDetail(SMG)).rejects.toThrow(SyntaxError);
    fail = null;
    await expect(loader.getDetail(SMG, { reload: true })).resolves.toEqual(detail);
    expect(calls.map((c) => c.reload)).toEqual([false, false, true]);
  });

  it('treats a wrong envelope or a record the panel cannot read as a failed load, never as unknown or a throw in render', async () => {
    const bad: unknown[] = [
      null,
      [],
      { schemaVersion: 1, kind: 'HistoricalEvent', records: [] },
      { schemaVersion: 2, kind: 'DetailShard', records: [] },
      { schemaVersion: 1, kind: 'DetailShard', records: {} },
      shard([{ ...detail, kind: 'painting' }]),
      shard([{ ...detail, record: { ...record, id: 'wd:Q1' } }]),
      shard([{ ...detail, relatedEvents: undefined }]),
      shard([{ ...detail, record: { ...record, title: 'Santa Maria delle Grazie' } }]),
      shard([{ ...detail, record: { ...record, interval: { start: '1401' } } }]),
      shard([{ ...detail, record: { ...record, sources: [{ locator: 'Q244952' }] } }]),
      shard([{ ...detail, record: { ...record, sources: [{ sourceId: 'src:wikidata', locator: 244952 }] } }]),
      shard([{ ...detail, record: { ...record, title: { en: ['Santa Maria delle Grazie'] } } }]),
      shard([{ ...detail, record: { ...record, uncertainty: '5' } }]),
      shard([{ ...detail, record: { ...record, calendarNote: 1 } }]),
      shard([{ ...detail, record: { ...record, description: { en: 7 } } }]),
      shard([{ ...detail, record: { ...record, geometry: { coordinates: [9.17, 45.47] } } }]),
      shard([{ ...detail, record: { ...record, geometry: { type: 'Point', coordinates: [9.17] } } }]),
      shard([{ ...detail, record: { ...record, geometry: { type: 'Point', coordinates: [9.17, '45.47'] } } }]),
      shard([{ ...detail, record: { ...record, geometry: { type: 'Point', coordinates: [9.17, Number.NaN] } } }]),
      shard([{ id: 'wd:Q244952', kind: 'place', record: { id: 'wd:Q244952' }, relationships: [], relatedEvents: [] }]),
      shard([{ id: 'wd:Q244952', kind: 'place', record: { id: 'wd:Q244952', names: { en: null } }, relationships: [], relatedEvents: [] }]),
      // The fields the place view reads (#58 PR 2): its point and its type.
      shard([{ ...PLACE_DETAIL, record: { ...PLACE_DETAIL.record, point: undefined } }]),
      shard([{ ...PLACE_DETAIL, record: { ...PLACE_DETAIL.record, point: { type: 'Point', coordinates: [9.17, '45.47'] } } }]),
      shard([{ ...PLACE_DETAIL, record: { ...PLACE_DETAIL.record, point: { type: 'Area', ref: 'wd:Q490' } } }]),
      shard([{ ...PLACE_DETAIL, record: { ...PLACE_DETAIL.record, placeType: 7 } }]),
      // The fields PR 2 reads: the place, the people, the polities and the related events.
      shard([{ ...detail, record: { ...record, placeId: 244952 } }]),
      shard([{ ...detail, record: { ...record, personIds: undefined } }]),
      shard([{ ...detail, record: { ...record, personIds: ['wd:Q762', 762] } }]),
      shard([{ ...detail, record: { ...record, entityIds: 'wd:Q153529' } }]),
      shard([{ ...detail, relatedEvents: [{ id: 'wd:Q128910' }] }]),
      shard([{ ...detail, relatedEvents: [{ id: 'wd:Q128910', chunks: [] }] }]),
      shard([{ ...detail, relatedEvents: [{ id: 'wd:Q128910', chunks: '1450-1500' }] }]),
      shard([{ ...detail, relatedEvents: [{ id: 128910, chunks: ['1450-1500'] }] }]),
      shard([{ ...detail, relatedEvents: ['wd:Q128910'] }]),
    ];
    for (const doc of bad) {
      expect(() => checkShard(doc, 'd6'), JSON.stringify(doc)?.slice(0, 80)).toThrow(DetailFormatError);
      const loader = createDetailLoader(fake({ 'details/d6.json': () => doc }).fetchJson);
      await expect(loader.getDetail(SMG)).rejects.toThrow(DetailFormatError);
    }
  });

  it('accepts related events with their chunk keys, and leaves person and entity names to the panel', () => {
    const related = shard([{ ...detail, relatedEvents: [{ id: 'wd:Q128910', chunks: ['1450-1500'] }] }]);
    expect(checkShard(related, 'd6')).toHaveLength(1);
    // A bad name is "name not available" where it is read (names.ts), so the rest of its shard still loads.
    const person = { id: 'wd:Q762', kind: 'person', record: { id: 'wd:Q762', names: 7 }, relationships: [], relatedEvents: [] };
    expect(checkShard(shard([detail, person]), 'd6')).toHaveLength(2);
  });

  it('loads a person shard whose dates carry a calendarNote', () => {
    const record = { id: 'wd:Q762', names: { en: 'Leonardo da Vinci' }, birth: { value: 1452.3114754098, precisionYears: 0.0027379, calendarNote: 'julian' } };
    const person = { id: 'wd:Q762', kind: 'person', record, relationships: [], relatedEvents: [] };
    expect(checkShard(shard([person]), 'd6')).toHaveLength(1);
  });

  it("reads an entity's optional spatialEvents, and fails a shard whose entries the panel cannot read (#125)", () => {
    const milan = {
      id: 'wd:Q153529', kind: 'entity', record: { id: 'wd:Q153529', names: { en: 'Duchy of Milan' } }, relationships: [], relatedEvents: [],
    };
    const spatial = [{ id: 'wd:Q128910', chunks: ['1050-1500'], years: [{ start: 1490, end: 1500 }] }];
    expect(checkShard(shard([milan]), '8d')).toEqual([milan]); // without the field, as an older build has it
    expect(checkShard(shard([{ ...milan, spatialEvents: spatial }]), '8d')[0]).toMatchObject({ spatialEvents: spatial });
    const bad = [
      [{ id: 'wd:Q128910', chunks: ['1050-1500'] }], // no years
      [{ id: 'wd:Q128910', chunks: ['1050-1500'], years: [] }],
      [{ id: 'wd:Q128910', chunks: ['1050-1500'], years: [{ start: 1490 }] }],
      [{ id: 'wd:Q128910', chunks: [], years: [{ start: 1490, end: 1500 }] }],
      [{ chunks: ['1050-1500'], years: [{ start: 1490, end: 1500 }] }],
      { id: 'wd:Q128910' },
    ];
    for (const spatialEvents of bad) expect(() => checkShard(shard([{ ...milan, spatialEvents }]), '8d')).toThrow(DetailFormatError);
  });

  it('accepts a place with its names, point and type (#58 PR 2)', () => {
    expect(checkShard(shard([PLACE_DETAIL]), 'a4')).toHaveLength(1);
  });

  it('accepts an Area geometry, which the panel shows without a point', async () => {
    const area = shard([{ ...detail, record: { ...record, geometry: { type: 'Area', ref: 'wd:Q153529' } } }]);
    expect(checkShard(area, 'd6')).toHaveLength(1);
  });

  it('rejects a value that is not a record ID before any fetch', async () => {
    const fetchJson = vi.fn<FetchJson>();
    await expect(createDetailLoader(fetchJson).getDetail('wd:Q1 ')).rejects.toThrow(RangeError);
    expect(fetchJson).not.toHaveBeenCalled();
  });
});
