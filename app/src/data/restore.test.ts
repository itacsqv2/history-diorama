import { describe, expect, it, vi } from 'vitest';
import type { DetailShard } from '@diorama/schema';
import type { DetailLoader } from './details';
import { loadRedirects } from './redirects';
import { resolveItemId, restoreItem } from './restore';

// The app's loader, `loadRedirects`, would fetch `/data/redirects.json`; here it answers the empty map.
vi.mock('./redirects', () => ({ loadRedirects: vi.fn(async () => ({})) }));

/** #57, AC-12, AC-21: restoring a link's `sel=<id>` through the redirect map and the detail shard. */

const detail = (id: string, kind: DetailShard['kind']) => ({ id, kind, record: { id }, relationships: [], relatedEvents: [] }) as unknown as DetailShard;

function loader(known: Record<string, DetailShard>, fail = false): DetailLoader & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async getDetail(id) {
      asked.push(id);
      if (fail) throw new Error('details: HTTP 500');
      return known[id] ?? null;
    },
  };
}

describe('resolveItemId (Q3: whole ID first, then a property event by its item)', () => {
  const map = { 'wd:Q1001': 'wd:Q244952', 'wd:Q7': 'wd:Q8', 'wd:Q8': 'wd:Q7', 'noaa-eq:7383': 'wd:Q4549898' };
  it('keeps an ID with no redirect', () => {
    expect(resolveItemId('wd:Q244952#P571', map)).toBe('wd:Q244952#P571');
    expect(resolveItemId('noaa-eq:644', map)).toBe('noaa-eq:644');
  });
  it('resolves a merged NOAA ID by its whole ID (#118)', () => {
    expect(resolveItemId('noaa-eq:7383', map)).toBe('wd:Q4549898');
  });
  it('resolves an item, and a property event by its item, keeping the suffix', () => {
    expect(resolveItemId('wd:Q1001', map)).toBe('wd:Q244952');
    expect(resolveItemId('wd:Q1001#P571', map)).toBe('wd:Q244952#P571');
  });
  it('looks the whole ID up first', () => {
    expect(resolveItemId('wd:Q1001#P571', { 'wd:Q1001#P571': 'wd:Q5#P571', 'wd:Q1001': 'wd:Q244952' })).toBe('wd:Q5#P571');
  });
  it('gives null on a cycle', () => {
    expect(resolveItemId('wd:Q7', map)).toBeNull();
    expect(resolveItemId('wd:Q7#P571', map)).toBeNull();
  });
});

describe('restoreItem', () => {
  it('opens an event or a place by the kind of its detail', async () => {
    const l = loader({ 'wd:Q244952#P571': detail('wd:Q244952#P571', 'event'), 'wd:Q244952': detail('wd:Q244952', 'place') });
    await expect(restoreItem('wd:Q244952#P571', {}, { loader: l })).resolves.toMatchObject({ kind: 'event', id: 'wd:Q244952#P571' });
    await expect(restoreItem('wd:Q244952', {}, { loader: l })).resolves.toMatchObject({ kind: 'place', id: 'wd:Q244952' });
  });

  it('turns an entity into a polity link (Q2) and opens a person in the person view (#151)', async () => {
    const l = loader({ 'wd:Q153529': detail('wd:Q153529', 'entity'), 'test:person': detail('test:person', 'person') });
    await expect(restoreItem('wd:Q153529', {}, { loader: l })).resolves.toEqual({ kind: 'entity', id: 'wd:Q153529' });
    await expect(restoreItem('test:person', {}, { loader: l })).resolves.toMatchObject({ kind: 'person', id: 'test:person' });
  });

  it("opens a merged item at its target, with the fixture build's pair (#69, #57 PR 4)", async () => {
    // wd:Q25487388 was merged into wd:Q273348, the Italian Wars (AC-23), in the recorded reply.
    const l = loader({ 'wd:Q273348': detail('wd:Q273348', 'event') });
    const found = await restoreItem('wd:Q25487388', {}, { loader: l, redirectMap: async () => ({ 'wd:Q25487388': 'wd:Q273348' }) });
    expect(found).toMatchObject({ kind: 'event', id: 'wd:Q273348' });
    expect(l.asked).toEqual(['wd:Q273348']);
  });

  it('opens a merged NOAA row at the Wikidata earthquake it merged into (#118)', async () => {
    // The fixture build merges NOAA 7383 into the 1498 Meiō earthquake (AC-26).
    const l = loader({ 'wd:Q4549898': detail('wd:Q4549898', 'event') });
    const found = await restoreItem('noaa-eq:7383', {}, { loader: l, redirectMap: async () => ({ 'noaa-eq:7383': 'wd:Q4549898' }) });
    expect(found).toMatchObject({ kind: 'event', id: 'wd:Q4549898' });
    expect(l.asked).toEqual(['wd:Q4549898']);
  });

  it("loads the app's redirect map when no other is given (#69)", async () => {
    vi.mocked(loadRedirects).mockResolvedValueOnce({ 'wd:Q25487388': 'wd:Q273348' });
    const l = loader({ 'wd:Q273348': detail('wd:Q273348', 'event') });
    await expect(restoreItem('wd:Q25487388', {}, { loader: l })).resolves.toMatchObject({ kind: 'event', id: 'wd:Q273348' });
    expect(loadRedirects).toHaveBeenCalled();
  });

  it('drops a merged ID whose target has no record as unknown (#69)', async () => {
    const l = loader({});
    await expect(restoreItem('wd:Q25487388', {}, { loader: l, redirectMap: async () => ({ 'wd:Q25487388': 'wd:Q273348' }) })).resolves.toEqual({ kind: 'unknown' });
    expect(l.asked).toEqual(['wd:Q273348']);
  });

  it('skips the redirect map for an ID from the current data: a miss is unknown, never a failed load (#69)', async () => {
    const redirectMap = vi.fn(async () => ({ 'wd:Q25487388': 'wd:Q273348' }));
    const l = loader({ 'wd:Q273348': detail('wd:Q273348', 'event') });
    await expect(restoreItem('wd:Q25487388', { redirect: false }, { loader: l, redirectMap })).resolves.toEqual({ kind: 'unknown' });
    await expect(restoreItem('wd:Q273348', { redirect: false }, { loader: l, redirectMap })).resolves.toMatchObject({ kind: 'event' });
    expect(redirectMap).not.toHaveBeenCalled();
    expect(l.asked).toEqual(['wd:Q25487388', 'wd:Q273348']);
  });

  it('keeps the property suffix of a merged property event (Q3)', async () => {
    const l = loader({ 'wd:Q273348#P571': detail('wd:Q273348#P571', 'event') });
    const found = await restoreItem('wd:Q25487388#P571', {}, { loader: l, redirectMap: async () => ({ 'wd:Q25487388': 'wd:Q273348' }) });
    expect(found).toMatchObject({ kind: 'event', id: 'wd:Q273348#P571' });
    expect(l.asked).toEqual(['wd:Q273348#P571']);
  });

  it('follows the redirect map, then loads the target', async () => {
    const l = loader({ 'wd:Q244952#P571': detail('wd:Q244952#P571', 'event') });
    const found = await restoreItem('wd:Q1001#P571', {}, { loader: l, redirectMap: async () => ({ 'wd:Q1001': 'wd:Q244952' }) });
    expect(found).toMatchObject({ kind: 'event', id: 'wd:Q244952#P571' });
    expect(l.asked).toEqual(['wd:Q244952#P571']);
  });

  it('drops an ID not in the data, and a broken chain, as unknown (AC-12)', async () => {
    const l = loader({});
    await expect(restoreItem('wd:Q244952#P999', {}, { loader: l })).resolves.toEqual({ kind: 'unknown' });
    await expect(restoreItem('wd:Q7', {}, { loader: l, redirectMap: async () => ({ 'wd:Q7': 'wd:Q8', 'wd:Q8': 'wd:Q7' }) })).resolves.toEqual({ kind: 'unknown' });
    await expect(restoreItem('not an id', {}, { loader: l })).resolves.toEqual({ kind: 'unknown' });
    expect(l.asked).toEqual(['wd:Q244952#P999']);
  });

  it('rejects when the detail fails to load, and passes reload on to the loader', async () => {
    await expect(restoreItem('wd:Q244952#P571', {}, { loader: loader({}, true) })).rejects.toThrow('HTTP 500');
    const getDetail = vi.fn<DetailLoader['getDetail']>(async () => null);
    await restoreItem('wd:Q1', { reload: true }, { loader: { getDetail } });
    expect(getDetail).toHaveBeenCalledWith('wd:Q1', { reload: true });
  });

  it('tries the ID as written when the redirect map fails, and reports a miss as a failed load', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const broken = async () => {
      throw new Error('redirects.json: HTTP 500');
    };
    const l = loader({ 'wd:Q244952#P571': detail('wd:Q244952#P571', 'event') });
    await expect(restoreItem('wd:Q244952#P571', {}, { loader: l, redirectMap: broken })).resolves.toMatchObject({ kind: 'event' });
    await expect(restoreItem('wd:Q1001#P571', {}, { loader: l, redirectMap: broken })).rejects.toThrow('redirect map');
    warn.mockRestore();
  });
});
