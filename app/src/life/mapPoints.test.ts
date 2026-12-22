import { describe, expect, it, vi } from 'vitest';
import { collectionUrl, getDrawnIds, LifePointsLayer, setDrawnIds, subscribeDrawnIds, pointGeoJson, pointsFor, POINTS_DOT, POINTS_HALO, POINTS_SOURCE, type PointsMap } from './mapPoints';
import { parseLife, type Life } from './life';

const row = (id: string, name: string, stageId: string, place?: unknown) => ({ id, name, rank: 'class', firstMaxMa: 521, firstMinMa: 514.5, stageId, ...(place ? { place } : {}) });
const life: Life = parseLife({
  schemaVersion: 1,
  kind: 'FirstAppearances',
  appearances: [
    row('txn:1', 'Trilobita', 's:3', { collection: '11', rangeMa: [521, 514.5], slices: [[520, 10.5, 20.25], [515, 11, 21]] }),
    row('txn:2', 'Porifera', 's:3'),
    row('txn:3', 'Echinoidea', 's:3', { collection: '12', rangeMa: [520, 515], slices: [[515, -40, -5]] }),
    row('txn:4', 'Other', 's:4', { collection: '13', rangeMa: [500, 490], slices: [[520, 1, 1]] }),
  ],
  extinctions: [],
})!;

describe('pointsFor', () => {
  it('gives a point for each group of the stage that has a position on the slice, in file order', () => {
    expect(pointsFor(life, { id: 's:3' }, 515).map((p) => [p.name, p.lng, p.lat])).toEqual([['Trilobita', 11, 21], ['Echinoidea', -40, -5]]);
  });
  it('leaves out a group with no position on that slice, a group with no place, and the groups of other stages', () => {
    expect(pointsFor(life, { id: 's:3' }, 520).map((p) => p.name)).toEqual(['Trilobita']);
    expect(pointsFor(life, { id: 's:3' }, 400)).toEqual([]);
    expect(pointsFor(life, { id: 's:9' }, 520)).toEqual([]);
  });
  it('picks the position by the slice on screen, never by the age of the stage or of the date', () => {
    // The stage 515 to 521 Ma has a position only on the 515 slice for txn:3: a slice at the stage's own age finds none.
    expect(pointsFor(life, { id: 's:3' }, 518).map((p) => p.name)).toEqual([]);
    // The same group takes the position of whichever slice is drawn.
    expect(pointsFor(life, { id: 's:3' }, 520)[0]).toMatchObject({ lng: 10.5, lat: 20.25 });
    expect(pointsFor(life, { id: 's:3' }, 515)[0]).toMatchObject({ lng: 11, lat: 21 });
  });
  it('carries the collection and its own age range, never the group origin', () => {
    expect(pointsFor(life, { id: 's:3' }, 520)[0]).toMatchObject({ collection: '11', rangeMa: [521, 514.5] });
  });
});

describe('the point data', () => {
  it('is one GeoJSON point for each group, longitude first', () => {
    const json = pointGeoJson(pointsFor(life, { id: 's:3' }, 515));
    expect(json.features).toHaveLength(2);
    expect(json.features[0]).toEqual({ type: 'Feature', properties: { id: 'txn:1', name: 'Trilobita', rank: 'class', collection: '11', max: 521, min: 514.5 }, geometry: { type: 'Point', coordinates: [11, 21] } });
  });
  it('links the PBDB collection page, with the number encoded', () => {
    expect(collectionUrl('231576')).toBe('https://paleobiodb.org/classic/basicCollectionSearch?collection_no=231576');
    expect(collectionUrl('1&x')).toContain('collection_no=1%26x');
  });
});

function fakeMap() {
  const sources = new Map<string, { setData: ReturnType<typeof vi.fn> }>();
  const layers: string[] = [];
  const handlers: Record<string, (e: unknown) => void> = {};
  const canvas = { style: { cursor: '' } };
  const map = {
    addSource: vi.fn((id: string) => sources.set(id, { setData: vi.fn() })),
    getSource: vi.fn((id: string) => sources.get(id)),
    removeSource: vi.fn((id: string) => sources.delete(id)),
    addLayer: vi.fn((l: { id: string }) => layers.push(l.id)),
    getLayer: vi.fn((id: string) => (layers.includes(id) ? {} : undefined)),
    removeLayer: vi.fn((id: string) => layers.splice(layers.indexOf(id), 1)),
    on: vi.fn((type: string, _layer: string, fn: (e: unknown) => void) => void (handlers[type] = fn)),
    off: vi.fn(),
    getCanvas: () => canvas,
  };
  return { map: map as unknown as PointsMap, raw: map, sources, layers, handlers, canvas };
}

describe('the drawn ids', () => {
  it('tell a subscriber which groups are on the map now, and stop after unsubscribe', () => {
    const seen: string[][] = [];
    const off = subscribeDrawnIds(() => seen.push([...getDrawnIds()]));
    setDrawnIds(['txn:1', 'txn:3']);
    setDrawnIds([]);
    off();
    setDrawnIds(['txn:9']);
    expect(seen).toEqual([['txn:1', 'txn:3'], []]);
    setDrawnIds([]);
  });
});

describe('LifePointsLayer', () => {
  it('makes the source and two layers on the first fill, and only refills the source after', () => {
    const f = fakeMap();
    const layer = new LifePointsLayer(f.map, vi.fn());
    layer.set(pointsFor(life, { id: 's:3' }, 520));
    expect(f.layers).toEqual([POINTS_HALO, POINTS_DOT]);
    layer.set(pointsFor(life, { id: 's:3' }, 515));
    expect(f.raw.addSource).toHaveBeenCalledTimes(1);
    expect(f.sources.get(POINTS_SOURCE)!.setData).toHaveBeenCalledTimes(1);
  });
  it('names the layers with the fossil prefix, so the Fossils switch shows and hides them', () => {
    expect(POINTS_DOT.startsWith('fossil-')).toBe(true);
    expect(POINTS_HALO.startsWith('fossil-')).toBe(true);
  });
  it('reports the groups under a click, and ignores features that are not complete', () => {
    const f = fakeMap();
    const hit = vi.fn();
    new LifePointsLayer(f.map, hit).set([]);
    f.handlers.click!({ lngLat: { lng: 3, lat: 4 }, features: [{ properties: { name: 'B', rank: 'class', collection: '9', max: 2, min: 1 } }, { properties: { name: 'bad' } }, { properties: { name: 'A', rank: 'phylum', collection: '9', max: 2, min: 1 } }] });
    expect(hit).toHaveBeenCalledWith([{ name: 'A', rank: 'phylum', collection: '9', max: 2, min: 1 }, { name: 'B', rank: 'class', collection: '9', max: 2, min: 1 }], [3, 4]);
    hit.mockClear();
    f.handlers.click!({ features: [] });
    expect(hit).not.toHaveBeenCalled();
  });
  it('sets the pointer cursor over a point and clears it, and removes everything on dispose', () => {
    const f = fakeMap();
    const layer = new LifePointsLayer(f.map, vi.fn());
    layer.set([]);
    f.handlers.mouseenter!(undefined);
    expect(f.canvas.style.cursor).toBe('pointer');
    f.handlers.mouseleave!(undefined);
    expect(f.canvas.style.cursor).toBe('');
    layer.dispose();
    expect(f.layers).toEqual([]);
    expect(f.sources.size).toBe(0);
    layer.dispose();
    expect(f.raw.removeSource).toHaveBeenCalledTimes(1);
  });
});
