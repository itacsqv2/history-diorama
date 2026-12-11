import { describe, expect, it } from 'vitest';
import type { DetailShard } from '@diorama/schema';
import { standin } from '../data/standins';
import { DOT_RADIUS, EVENT_LAYERS, ITEM_LAYER, ITEM_SOURCE } from './events';
import { DOT_SLOP_PX, dotReach, hitAt, ItemRing, nearestDot, ringData, ringLayer, ringPoint, type DotHit, type PixelBox, type RingMap } from './items';

/**
 * #57 PR 3: a click, a tap or Enter on an event marker, and the ring at the selected event. The records
 * are the stand-in re-encodings of the committed Wikidata fixtures.
 */

type Rec = Record<string, unknown> & { id: string; geometry: unknown };
const SMG = (standin('events/long-1000-1500.json') as { records: Rec[] }).records.find((r) => r.id === 'wd:Q244952#P571')!;
const asDetail = (record: Rec, kind: 'event' | 'place' = 'event') =>
  ({ id: record.id, kind, record, relationships: [], relatedEvents: [] }) as unknown as DetailShard;

/** Dots at canvas pixels around a click at (100, 100); `boxes` records what the hit test asked for. */
function dots(list: DotHit[]) {
  const boxes: PixelBox[] = [];
  const dotsIn = (box: PixelBox) => {
    boxes.push(box);
    const [[x0, y0], [x1, y1]] = box;
    return list.filter((d) => d.x >= x0 && d.x <= x1 && d.y >= y0 && d.y <= y1);
  };
  return { boxes, dotsIn };
}

describe('the marker hit test', () => {
  it('reaches the dot radius plus 4 px with a mouse, plus 12 px with a finger', () => {
    expect(dotReach(false)).toBe(DOT_RADIUS + DOT_SLOP_PX.mouse);
    expect(dotReach(true)).toBe(DOT_RADIUS + DOT_SLOP_PX.touch);
    expect([DOT_SLOP_PX.mouse, DOT_SLOP_PX.touch]).toEqual([4, 12]);
  });

  it('tests the dots first: a dot in reach is the event, whatever polity lies under it', () => {
    const { boxes, dotsIn } = dots([{ id: SMG.id, x: 103, y: 104, rank: 0 }]);
    expect(hitAt([100, 100], false, dotsIn)).toEqual({ kind: 'event', dot: { id: SMG.id, x: 103, y: 104, rank: 0 } });
    const r = dotReach(false);
    expect(boxes).toEqual([[[100 - r, 100 - r], [100 + r, 100 + r]]]);
  });

  it('falls through to the polity test when no dot is in reach, or none is drawn', () => {
    expect(hitAt([100, 100], false, dots([]).dotsIn)).toEqual({ kind: 'polity' });
    // In the box's corner but beyond the reach as a distance: 7 px each way is 9.9 px away.
    expect(hitAt([100, 100], false, dots([{ id: SMG.id, x: 107, y: 107, rank: 0 }]).dotsIn)).toEqual({ kind: 'polity' });
  });

  it('gives a finger the touch slop: a dot 12 px away is missed by a mouse and reached by a tap', () => {
    const at12 = dots([{ id: SMG.id, x: 112, y: 100, rank: 0 }]);
    expect(hitAt([100, 100], false, at12.dotsIn)).toEqual({ kind: 'polity' });
    expect(hitAt([100, 100], true, at12.dotsIn)).toMatchObject({ kind: 'event', dot: { id: SMG.id } });
    // Beyond the touch reach too.
    expect(hitAt([100, 100], true, dots([{ id: SMG.id, x: 100, y: 100 + dotReach(true) + 0.5, rank: 0 }]).dotsIn)).toEqual({ kind: 'polity' });
  });

  it('picks the nearest dot; at the same distance the better-ranked one, whatever order the map lists them in', () => {
    const near = { id: 'wd:Q128910', x: 103, y: 100, rank: 4 };
    const far = { id: SMG.id, x: 94, y: 100, rank: 0 };
    expect(nearestDot([100, 100], [far, near], dotReach(true))).toBe(near);
    // MapLibre lists the topmost drawn dot first; the rank decides, not that order.
    const twin = { id: 'wd:Q546297', x: 97, y: 100, rank: 2 };
    expect(nearestDot([100, 100], [near, twin], dotReach(false))).toBe(twin);
    expect(nearestDot([100, 100], [twin, near], dotReach(false))).toBe(twin);
    expect(nearestDot([100, 100], [], 20)).toBeNull();
  });
});

describe('the ring at the selected event', () => {
  it("marks the event's own point from its detail record", () => {
    expect(ringPoint(asDetail(SMG))).toEqual([9.1711111111111, 45.465833333333]);
    expect(ringData(ringPoint(asDetail(SMG))).features).toEqual([
      { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [9.1711111111111, 45.465833333333] } },
    ]);
  });

  it('draws no ring for an Area event, a place, or no selection', () => {
    const area = { ...SMG, geometry: { type: 'Area', ref: 'wd:Q153529' } };
    expect(ringPoint(asDetail(area))).toBeNull();
    expect(ringPoint(asDetail(SMG, 'place'))).toBeNull();
    expect(ringPoint(null)).toBeNull();
    expect(ringData(null).features).toEqual([]);
  });

  it('is an open circle on its own source', () => {
    const layer = ringLayer();
    expect(layer).toMatchObject({ id: ITEM_LAYER, type: 'circle', source: ITEM_SOURCE });
    const paint = (layer as { paint: Record<string, unknown> }).paint;
    expect(paint['circle-radius']).toBeGreaterThan(DOT_RADIUS + 1.5); // outside the dot and its stroke
    expect(paint['circle-color']).toBe('rgba(0, 0, 0, 0)');
  });

  it('adds its source and layer, sets data only when the point changes, and removes them', () => {
    const layers: string[] = [EVENT_LAYERS.halo, EVENT_LAYERS.dot];
    const sources = new Map<string, unknown[]>();
    const map: RingMap = {
      addSource: (id) => void sources.set(id, []),
      getSource: (id) => (sources.has(id) ? { setData: (d: unknown) => sources.get(id)!.push(d) } : undefined),
      removeSource: (id) => void sources.delete(id),
      addLayer: (l) => void layers.push(l.id),
      getLayer: (id) => (layers.includes(id) ? { id } : undefined),
      removeLayer: (id) => void layers.splice(layers.indexOf(id), 1),
    };
    const ring = new ItemRing(map);
    expect(layers).toEqual([EVENT_LAYERS.halo, EVENT_LAYERS.dot, ITEM_LAYER]); // on top, above the dots
    const point = ringPoint(asDetail(SMG));
    ring.set(point);
    ring.set(point ? [point[0], point[1]] : null); // the same point again
    expect(sources.get(ITEM_SOURCE)).toEqual([ringData(point)]);
    ring.set(null);
    expect(sources.get(ITEM_SOURCE)).toHaveLength(2);
    ring.dispose();
    expect(layers).not.toContain(ITEM_LAYER);
    expect(sources.has(ITEM_SOURCE)).toBe(false);
  });
});
