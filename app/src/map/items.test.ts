import { describe, expect, it } from 'vitest';
import type { DetailShard } from '@diorama/schema';
import { standin } from '../data/standins';
import { DOT_RADIUS, EVENT_LAYERS, ITEM_LAYER, ITEM_SOURCE } from './events';
import { DOT_SLOP_PX, dotReach, hitAt, ItemRing, nearestDot, nearestSquare, nearestStack, stackPick, RING_RADIUS, ringData, ringLayer, ringPoint, SQUARE_SLOP_PX, squareReach, type DotHit, type PixelBox, type RingMap, type SquareHit } from './items';
import { SQUARE_HALF_PX } from './places';

/**
 * #57 PR 3: a click, a tap or Enter on an event marker, and the ring at the selected event. The records
 * are the stand-in re-encodings of the committed Wikidata fixtures.
 */

type Rec = Record<string, unknown> & { id: string; geometry?: unknown };
const SMG = (standin('events/long-1000-1500.json') as { records: Rec[] }).records.find((r) => r.id === 'wd:Q244952#P571')!;
/** Santa Maria delle Grazie as its place record has it on the fixture build. */
const PLACE: Rec = { id: 'wd:Q244952', names: { en: 'Santa Maria delle Grazie' }, placeType: 'religious-building', point: { type: 'Point', coordinates: [9.1711111111111, 45.465833333333] } };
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

  it("marks a place at its own point, with the wider ring (#58)", () => {
    expect(ringPoint(asDetail(PLACE, 'place'))).toEqual([9.1711111111111, 45.465833333333]);
    expect(ringData([9.17, 45.46], true).features[0]!.properties).toEqual({ place: true });
    // A place record without a usable point gets no ring, like an event placed by an Area.
    expect(ringPoint(asDetail({ ...PLACE, point: { type: 'Point', coordinates: [9.17, Number.NaN] } }, 'place'))).toBeNull();
    expect(ringPoint(asDetail({ ...PLACE, point: undefined }, 'place'))).toBeNull();
  });

  it('draws no ring for an Area event, a person, an entity, or no selection', () => {
    const area = { ...SMG, geometry: { type: 'Area', ref: 'wd:Q153529' } };
    expect(ringPoint(asDetail(area))).toBeNull();
    expect(ringPoint({ ...asDetail(PLACE, 'place'), kind: 'person' } as unknown as DetailShard)).toBeNull();
    expect(ringPoint({ ...asDetail(PLACE, 'place'), kind: 'entity' } as unknown as DetailShard)).toBeNull();
    expect(ringPoint(null)).toBeNull();
    expect(ringData(null).features).toEqual([]);
  });

  it('is an open circle on its own source', () => {
    const layer = ringLayer();
    expect(layer).toMatchObject({ id: ITEM_LAYER, type: 'circle', source: ITEM_SOURCE });
    const paint = (layer as { paint: Record<string, unknown> }).paint;
    expect(paint['circle-radius']).toEqual(['case', ['has', 'place'], RING_RADIUS.place, RING_RADIUS.event]);
    expect(RING_RADIUS.event).toBeGreaterThan(DOT_RADIUS + 1.5); // outside the dot and its stroke
    expect(RING_RADIUS.place).toBeGreaterThan(SQUARE_HALF_PX * Math.SQRT2 + 1); // outside the square's corners and halo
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
    // The same point as a place: the wider ring, so new data.
    ring.set(point, true);
    expect(sources.get(ITEM_SOURCE)).toEqual([ringData(point), ringData(point, true)]);
    ring.set(null);
    expect(sources.get(ITEM_SOURCE)).toHaveLength(3);
    ring.dispose();
    expect(layers).not.toContain(ITEM_LAYER);
    expect(sources.has(ITEM_SOURCE)).toBe(false);
  });
});

/** Squares at canvas pixels around a click at (100, 100); `boxes` records what the hit test asked for. */
/** The interval of a square with no bounds: open on both sides. */
const OPEN = [-Infinity, Infinity] as const;

function squares(list: SquareHit[]) {
  const boxes: PixelBox[] = [];
  const squaresIn = (box: PixelBox) => {
    boxes.push(box);
    const [[x0, y0], [x1, y1]] = box;
    return list.filter((q) => q.x >= x0 && q.x <= x1 && q.y >= y0 && q.y <= y1);
  };
  return { boxes, squaresIn };
}

describe('the hit order: a square over its own dots, then dots, then polity (#58 PR 2, Q1, M1)', () => {
  const SQUARE = { id: 'wd:Q244952', x: 102, y: 101 };
  /** The Last Supper, whose place is the church (`placeId` on the fixture build). */
  const SUPPER_DOT = { id: 'wd:Q128910', x: 100, y: 100, rank: 0, placeId: 'wd:Q244952' };
  /** Viceroyalty of Peru (1542) and Lima on the fixture build: the same point, and no `placeId` on the event. */
  const LIMA = { id: 'wd:Q2868', x: 100, y: 100 };
  const PERU_DOT = { id: 'wd:Q211435', x: 100, y: 100, rank: 0 };

  it('reaches the square within its half-size plus 4 px with a mouse, plus 12 px with a finger', () => {
    expect(SQUARE_SLOP_PX).toEqual({ mouse: 4, touch: 12 });
    expect(squareReach(false)).toBe(SQUARE_HALF_PX + 4);
    expect(squareReach(true)).toBe(SQUARE_HALF_PX + 12);
  });

  it("picks the place over its own event's dot, even with the dot right under the pointer", () => {
    const s = squares([SQUARE]);
    expect(hitAt([100, 100], false, dots([SUPPER_DOT]).dotsIn, s.squaresIn)).toEqual({ kind: 'place', square: SQUARE, stack: { ids: [SQUARE.id], index: 0, spans: [OPEN] } });
    const r = squareReach(false);
    expect(s.boxes).toEqual([[[100 - r, 100 - r], [100 + r, 100 + r]]]);
  });

  it('measures the square as a box: its corner is in reach, a point just beyond its side is not', () => {
    const r = squareReach(false);
    expect(hitAt([100, 100], false, dots([]).dotsIn, squares([{ id: 'wd:Q1', x: 100 + r, y: 100 + r }]).squaresIn)).toMatchObject({ kind: 'place' });
    expect(hitAt([100, 100], false, dots([]).dotsIn, squares([{ id: 'wd:Q1', x: 100 + r + 0.5, y: 100 }]).squaresIn)).toEqual({ kind: 'polity' });
  });

  it('gives a finger the touch slop on a square: 14 px away is missed by a mouse and reached by a tap', () => {
    const at14 = squares([{ id: 'wd:Q1', x: 114, y: 100 }]);
    expect(hitAt([100, 100], false, dots([]).dotsIn, at14.squaresIn)).toEqual({ kind: 'polity' });
    expect(hitAt([100, 100], true, dots([]).dotsIn, at14.squaresIn)).toMatchObject({ kind: 'place', square: { id: 'wd:Q1' } });
  });

  it('picks the nearest square; at the same distance the lower ID, whatever the order listed', () => {
    const a = { id: 'wd:Q2', x: 103, y: 100 };
    const b = { id: 'wd:Q1', x: 97, y: 100 };
    const near = { id: 'wd:Q9', x: 101, y: 100 };
    expect(nearestSquare([100, 100], [a, near, b], 10)).toBe(near);
    expect(nearestSquare([100, 100], [a, b], 10)).toBe(b);
    expect(nearestSquare([100, 100], [b, a], 10)).toBe(b);
    expect(nearestSquare([100, 100], [], 10)).toBeNull();
  });

  it('lets a dot that is not the square\'s own win at the shared point; the square is reached from its edge (M1)', () => {
    const lima = squares([LIMA]);
    expect(hitAt([100, 100], false, dots([PERU_DOT]).dotsIn, lima.squaresIn)).toEqual({ kind: 'event', dot: PERU_DOT });
    expect(hitAt([100, 100], true, dots([PERU_DOT]).dotsIn, lima.squaresIn)).toEqual({ kind: 'event', dot: PERU_DOT });
    // A dot of another place's event is foreign too.
    const other = { ...PERU_DOT, placeId: 'wd:Q1' };
    expect(hitAt([100, 100], false, dots([other]).dotsIn, lima.squaresIn)).toEqual({ kind: 'event', dot: other });
    // From the square's edge, past the dot's reach and within the square's, the place: 9 px by mouse, 17 by touch.
    expect(9).toBeGreaterThan(dotReach(false));
    expect(9).toBeLessThanOrEqual(squareReach(false));
    expect(hitAt([109, 100], false, dots([PERU_DOT]).dotsIn, lima.squaresIn)).toEqual({ kind: 'place', square: LIMA, stack: { ids: [LIMA.id], index: 0, spans: [OPEN] } });
    expect(17).toBeGreaterThan(dotReach(true));
    expect(17).toBeLessThanOrEqual(squareReach(true));
    expect(hitAt([100, 117], true, dots([PERU_DOT]).dotsIn, lima.squaresIn)).toEqual({ kind: 'place', square: LIMA, stack: { ids: [LIMA.id], index: 0, spans: [OPEN] } });
  });

  it('lets the dot #105 picks win unless it is the square\'s own event (D1)', () => {
    // The foreign dot is nearer than the own one: it wins, as in #105.
    const near = dots([{ ...SUPPER_DOT, x: 106, y: 100 }, { ...PERU_DOT, x: 101, y: 100 }]);
    expect(hitAt([100, 100], false, near.dotsIn, squares([SQUARE]).squaresIn)).toMatchObject({ kind: 'event', dot: { id: 'wd:Q211435' } });
    // Own dot alone: the place.
    expect(hitAt([100, 100], false, dots([SUPPER_DOT]).dotsIn, squares([SQUARE]).squaresIn)).toEqual({ kind: 'place', square: SQUARE, stack: { ids: [SQUARE.id], index: 0, spans: [OPEN] } });
  });

  it('gives the place when its own dot is under the pointer and a foreign dot 6 px away (D1)', () => {
    const both = dots([SUPPER_DOT, { ...PERU_DOT, x: 106, y: 100 }]);
    expect(hitAt([100, 100], false, both.dotsIn, squares([SQUARE]).squaresIn)).toEqual({ kind: 'place', square: SQUARE, stack: { ids: [SQUARE.id], index: 0, spans: [OPEN] } });
    expect(hitAt([100, 100], true, both.dotsIn, squares([SQUARE]).squaresIn)).toEqual({ kind: 'place', square: SQUARE, stack: { ids: [SQUARE.id], index: 0, spans: [OPEN] } });
  });

  it("breaks an exact tie towards the foreign dot: at Lima's point, Peru beats Lima's own dot (D1)", () => {
    const limaOwn = { id: 'wd:Q2868#P571', x: 100, y: 100, rank: 0, placeId: LIMA.id };
    const tie = dots([limaOwn, { ...PERU_DOT, rank: 5 }]);
    expect(hitAt([100, 100], false, tie.dotsIn, squares([LIMA]).squaresIn)).toMatchObject({ kind: 'event', dot: { id: 'wd:Q211435' } });
    expect(hitAt([100, 100], true, tie.dotsIn, squares([LIMA]).squaresIn)).toMatchObject({ kind: 'event', dot: { id: 'wd:Q211435' } });
  });

  it('keeps a lone place as today: a repeat on its point picks it again (#123)', () => {
    const s = squares([SQUARE]);
    expect(hitAt([100, 100], false, dots([]).dotsIn, s.squaresIn, SQUARE.id)).toEqual({ kind: 'place', square: SQUARE, stack: { ids: [SQUARE.id], index: 0, spans: [OPEN] } });
  });

  it('with no square in reach, answers exactly as before: the dot test, then the polity (condition d)', () => {
    const far = squares([{ id: 'wd:Q244952', x: 100 + squareReach(true) + 1, y: 100 }]);
    const cases: { dots: DotHit[]; touch: boolean }[] = [
      { dots: [SUPPER_DOT], touch: false },
      { dots: [{ id: SMG.id, x: 112, y: 100, rank: 0 }], touch: false },
      { dots: [{ id: SMG.id, x: 112, y: 100, rank: 0 }], touch: true },
      { dots: [{ id: SMG.id, x: 107, y: 107, rank: 0 }], touch: false },
      { dots: [{ id: 'wd:Q1', x: 103, y: 100, rank: 4 }, { id: 'wd:Q2', x: 97, y: 100, rank: 2 }], touch: false },
      { dots: [], touch: false },
      { dots: [], touch: true },
    ];
    for (const c of cases) {
      const before = hitAt([100, 100], c.touch, dots(c.dots).dotsIn);
      expect(hitAt([100, 100], c.touch, dots(c.dots).dotsIn, far.squaresIn)).toEqual(before);
      expect(hitAt([100, 100], c.touch, dots(c.dots).dotsIn, squares([]).squaresIn)).toEqual(before);
    }
  });
});

describe('places that share a point take turns (#123)', () => {
  /** Royal Chapel of Granada and Granada Cathedral on the fixture build: one point, the chapel the lower ID. */
  const CHAPEL = { id: 'wd:Q429192', x: 100, y: 100 };
  const CATHEDRAL = { id: 'wd:Q5419362', x: 100, y: 100 };
  /** Five places at one point, as at the Metropolitan Museum of Art on the full build, listed out of order. */
  const FIVE = ['wd:Q5', 'wd:Q1', 'wd:Q4', 'wd:Q2', 'wd:Q3'].map((id) => ({ id, x: 100, y: 100 }));
  const pick = (list: SquareHit[], current?: string | null, touch = false, dotList: DotHit[] = []) => hitAt([100, 100], touch, dots(dotList).dotsIn, squares(list).squaresIn, current);
  const placeId = (h: ReturnType<typeof hitAt>) => (h.kind === 'place' ? h.square.id : null);

  it('stacks every square with the nearest centre, by ID, each place once', () => {
    expect(nearestStack([100, 100], [CATHEDRAL, CHAPEL, CHAPEL], 10).map((s) => s.id)).toEqual([CHAPEL.id, CATHEDRAL.id]);
    expect(nearestStack([100, 100], FIVE, 10).map((s) => s.id)).toEqual(['wd:Q1', 'wd:Q2', 'wd:Q3', 'wd:Q4', 'wd:Q5']);
    expect(nearestStack([100, 100], [], 10)).toEqual([]);
    // The first is what nearestSquare answers, so the first click is the one of #58.
    expect(nearestStack([100, 100], FIVE, 10)[0]).toEqual(nearestSquare([100, 100], FIVE, 10));
  });

  it('does not stack squares 1 px apart, nor two at the same distance on either side', () => {
    expect(nearestStack([100, 100], [CHAPEL, { ...CATHEDRAL, x: 101 }], 10).map((s) => s.id)).toEqual([CHAPEL.id]);
    expect(nearestStack([100, 100], [{ ...CATHEDRAL, x: 103 }, { ...CHAPEL, x: 97 }], 10).map((s) => s.id)).toEqual([CHAPEL.id]);
  });

  it('picks the first by ID, then the next on each repeat, and wraps (two places)', () => {
    for (const touch of [false, true]) {
      const first = pick([CATHEDRAL, CHAPEL], undefined, touch);
      expect(first).toEqual({ kind: 'place', square: CHAPEL, stack: { ids: [CHAPEL.id, CATHEDRAL.id], index: 0, spans: [OPEN, OPEN] } });
      const second = pick([CATHEDRAL, CHAPEL], CHAPEL.id, touch);
      expect(second).toEqual({ kind: 'place', square: CATHEDRAL, stack: { ids: [CHAPEL.id, CATHEDRAL.id], index: 1, spans: [OPEN, OPEN] } });
      expect(placeId(pick([CATHEDRAL, CHAPEL], CATHEDRAL.id, touch))).toBe(CHAPEL.id);
    }
  });

  it('cycles through five places in ID order whatever order the map lists them, and wraps', () => {
    let current: string | undefined;
    const seen: string[] = [];
    for (let i = 0; i < 6; i++) {
      const h = pick(FIVE, current);
      if (h.kind !== 'place') throw new Error('expected a place');
      expect(h.stack.index).toBe(i % 5);
      expect(h.stack.ids).toEqual(['wd:Q1', 'wd:Q2', 'wd:Q3', 'wd:Q4', 'wd:Q5']);
      current = h.square.id;
      seen.push(current);
    }
    expect(seen).toEqual(['wd:Q1', 'wd:Q2', 'wd:Q3', 'wd:Q4', 'wd:Q5', 'wd:Q1']);
  });

  it('starts from the first when the current item is not in the stack', () => {
    expect(placeId(pick(FIVE, 'wd:Q244952'))).toBe('wd:Q1');
    expect(placeId(pick(FIVE, 'wd:Q128910'))).toBe('wd:Q1');
    expect(placeId(pick(FIVE, null))).toBe('wd:Q1');
    expect(stackPick(['wd:Q1'], 'wd:Q1')).toBe(0);
    expect(stackPick(['wd:Q1', 'wd:Q2'], 'wd:Q9')).toBe(0);
  });

  it("counts a dot of any place in the stack as its own: the stack's pick wins over it", () => {
    // The cathedral's own event, right under the pointer: the chapel would make it foreign before #123.
    const cathedralEvent = { id: 'wd:Q5419362#P571', x: 100, y: 100, rank: 0, placeId: CATHEDRAL.id };
    const chapelEvent = { id: 'wd:Q429192#P571', x: 101, y: 100, rank: 0, placeId: CHAPEL.id };
    for (const touch of [false, true]) {
      expect(placeId(pick([CHAPEL, CATHEDRAL], undefined, touch, [cathedralEvent]))).toBe(CHAPEL.id);
      expect(placeId(pick([CHAPEL, CATHEDRAL], CHAPEL.id, touch, [cathedralEvent]))).toBe(CATHEDRAL.id);
      expect(placeId(pick([CHAPEL, CATHEDRAL], undefined, touch, [chapelEvent, cathedralEvent]))).toBe(CHAPEL.id);
      expect(placeId(pick([CHAPEL, CATHEDRAL], CHAPEL.id, touch, [chapelEvent]))).toBe(CATHEDRAL.id);
      for (let i = 0; i < 5; i++) {
        const own = { id: `${FIVE[i].id}#P571`, x: 100, y: 100, rank: 0, placeId: FIVE[i].id };
        expect(placeId(pick(FIVE, undefined, touch, [own]))).toBe('wd:Q1');
        expect(placeId(pick(FIVE, 'wd:Q3', touch, [own]))).toBe('wd:Q4');
      }
    }
  });

  it('still gives an exact tie to a foreign dot, and a nearer foreign dot still wins', () => {
    const own = { id: 'wd:Q5419362#P571', x: 100, y: 100, rank: 0, placeId: CATHEDRAL.id };
    const foreign = { id: 'wd:Q211435', x: 100, y: 100, rank: 5 };
    expect(pick([CHAPEL, CATHEDRAL], CHAPEL.id, false, [own, foreign])).toEqual({ kind: 'event', dot: foreign });
    expect(pick([CHAPEL, CATHEDRAL], CHAPEL.id, true, [own, foreign])).toEqual({ kind: 'event', dot: foreign });
    const nearer = { ...foreign, x: 101 };
    expect(pick([CHAPEL, CATHEDRAL], undefined, false, [{ ...own, x: 104 }, nearer])).toEqual({ kind: 'event', dot: nearer });
  });
});

describe('the stack carries each place\'s interval (#123)', () => {
  it('reads f and t from the squares, missing bounds open, in ID order', () => {
    const list = [{ id: 'wd:Q5419362', x: 100, y: 100, f: 1501 }, { id: 'wd:Q429192', x: 100, y: 100, f: 1506, t: 1900 }];
    const h = hitAt([100, 100], false, () => [], squares(list).squaresIn);
    expect(h).toMatchObject({ kind: 'place', stack: { ids: ['wd:Q429192', 'wd:Q5419362'], spans: [[1506, 1900], [1501, Infinity]] } });
  });
});
