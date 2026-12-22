import { describe, expect, it } from 'vitest';
import type { TimelineMark } from '../data/timelineMarks';
import { MARK_PX, placeMarks } from './marks';

const mark = (id: string, t: number, current = false): TimelineMark => ({ id, t, label: id, current, onActivate: () => {} });
/** One year is one pixel. */
const x = (t: number) => t;

describe('placing the marks on the axis (#298)', () => {
  it('draws only the marks inside the window, in pixel order', () => {
    const placed = placeMarks([mark('c', 300), mark('out-left', -5), mark('a', 50), mark('out-right', 1001), mark('edge', 988)], x, 1000);
    expect(placed.map((p) => p.mark.id)).toEqual(['a', 'c', 'edge']);
    expect(placed.map((p) => p.x)).toEqual([50, 300, 988]);
  });

  it('does not draw a mark whose 24 px button would overhang the axis, so no button moves off its year or overlaps another', () => {
    const placed = placeMarks([mark('l11', 11), mark('l12', 12), mark('r988', 988), mark('r989', 989)], x, 1000);
    expect(placed.map((p) => p.mark.id)).toEqual(['l12', 'r988']);
    // A mark at 5 px next to one at 20 px: clamping after the spacing check would have drawn both, 15 px apart.
    expect(placeMarks([mark('a', 5), mark('b', 20)], x, 1000).map((p) => p.mark.id)).toEqual(['b']);
  });

  it('draws nothing while the axis has no width', () => {
    expect(placeMarks([mark('a', 5)], x, 0)).toEqual([]);
  });

  it('drops a mark closer than 24 px to one kept, so every button keeps its size and spacing', () => {
    const placed = placeMarks([mark('a', 100), mark('b', 110), mark('c', 123), mark('d', 124)], x, 1000);
    expect(placed.map((p) => p.mark.id)).toEqual(['a', 'd']);
    for (let i = 1; i < placed.length; i++) expect(placed[i]!.x - placed[i - 1]!.x).toBeGreaterThanOrEqual(MARK_PX);
  });

  it('keeps exactly 24 px apart', () => {
    expect(placeMarks([mark('a', 100), mark('b', 124)], x, 1000)).toHaveLength(2);
  });

  it('always keeps the current mark, even when an earlier one stands next to it', () => {
    const placed = placeMarks([mark('a', 100), mark('b', 110, true), mark('c', 200)], x, 1000);
    expect(placed.map((p) => p.mark.id)).toEqual(['b', 'c']);
  });

  it('thins a long run of crowded marks to the spacing and leaves the others alone', () => {
    const run = Array.from({ length: 9 }, (_, i) => mark(`s${i}`, 500 + i * 3));
    const placed = placeMarks(run, x, 1000);
    expect(placed.length).toBeGreaterThanOrEqual(1);
    for (let i = 1; i < placed.length; i++) expect(placed[i]!.x - placed[i - 1]!.x).toBeGreaterThanOrEqual(MARK_PX);
  });

  it('costs next to nothing per frame: 12 marks placed 2,000 times take well under a second', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => mark(`s${i}`, 100 + i * 37, i === 5));
    const start = performance.now();
    for (let i = 0; i < 2000; i++) placeMarks(twelve, x, 1000);
    // About 0.2 ms for the lot on a free machine; the bound keeps a loaded one from failing it.
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
