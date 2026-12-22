import { describe, expect, it } from 'vitest';
import type { RegionCell } from '../../data/regionDensity';
import type { RegionLink, RegionPin } from '../../data/regionLinks';
import { arcPath, bandPaths, barsOf, eventsBetween, linksInWindow, mergeCells, pairCounts, pinsInWindow, sharedCap, spreadPins, verifiedLinks, verifiedPins } from './bandGeometry';

const cell = (start: number, years: number, certain: number, estimate: number): RegionCell => ({ start, years, certain, estimate });

describe('mergeCells', () => {
  it('places cells linearly on the window and clips the ones it cuts, with their in-window share of the counts', () => {
    // Window 1500..1600 over 100 px: 1 px a year. The cell 1595..1605 is half in, the cell 1490..1500 is out.
    const got = mergeCells([cell(1490, 10, 5, 5), cell(1500, 10, 4, 6), cell(1595, 10, 2, 2)], 1500, 1600, 100);
    expect(got).toHaveLength(2);
    expect(got[0]).toMatchObject({ x0: 0, x1: 10, years: 10, certain: 4, estimate: 6 });
    expect(got[1]).toMatchObject({ x0: 95, x1: 100, years: 5, certain: 1, estimate: 1 });
  });

  it('merges cells whose left edges fall in one pixel, so a wide window draws at most a bar per pixel', () => {
    const cells = Array.from({ length: 50 }, (_, i) => cell(1500 + i, 1, 1, 0));
    const got = mergeCells(cells, 1500, 1550, 5);
    expect(got.length).toBeLessThanOrEqual(5);
    expect(got.reduce((a, m) => a + m.certain, 0)).toBeCloseTo(50);
  });

  it('draws nothing for an empty window or no width', () => {
    expect(mergeCells([cell(1500, 5, 1, 1)], 1600, 1600, 100)).toEqual([]);
    expect(mergeCells([cell(1500, 5, 1, 1)], 1500, 1600, 0)).toEqual([]);
  });
});

describe('bars and the shared scale', () => {
  const quiet = mergeCells([cell(1500, 10, 1, 0)], 1500, 1600, 100);
  const busy = mergeCells([cell(1500, 10, 40, 40)], 1500, 1600, 100);

  it('scales every strip against one cap, so a quiet region stays short next to a busy one', () => {
    const cap = sharedCap([quiet, busy]);
    const [q] = barsOf(quiet, cap, 24);
    const [b] = barsOf(busy, cap, 24);
    expect(b.certain + b.estimate).toBeCloseTo(24);
    expect(q.certain + q.estimate).toBeLessThan(b.certain + b.estimate);
  });

  it('splits a bar into its certain and estimate parts by their shares', () => {
    const [bar] = barsOf(busy, sharedCap([busy]), 24);
    expect(bar.certain).toBeCloseTo(12);
    expect(bar.estimate).toBeCloseTo(12);
  });

  it('clamps a tall bar at the full height and gives no bars without events or a cap', () => {
    const spike = mergeCells([cell(1500, 1, 1000, 0), ...Array.from({ length: 30 }, (_, i) => cell(1510 + i * 2, 1, 1, 0))], 1500, 1600, 100);
    const heights = barsOf(spike, sharedCap([spike]), 24).map((b) => b.certain + b.estimate);
    expect(Math.max(...heights)).toBeCloseTo(24);
    expect(sharedCap([[]])).toBe(0);
    expect(barsOf(quiet, 0, 24)).toEqual([]);
  });

  it('draws the certain part at the bottom of a bar and the estimate part on top, leaving a gap between wide bars', () => {
    const paths = bandPaths([{ x: 10, w: 8, certain: 6, estimate: 4 }], 27);
    expect(paths.certain).toBe('M10 21h7v6h-7z');
    expect(paths.estimate).toBe('M10 17h7v4h-7z');
    expect(bandPaths([{ x: 0, w: 2, certain: 0, estimate: 3 }], 27)).toEqual({ certain: '', estimate: 'M0 24h2v3h-2z' });
  });
});

describe('eventsBetween', () => {
  it('counts the events of the cells in the range, a cut cell by its in-range share', () => {
    const cells = [cell(1500, 10, 10, 0), cell(1510, 10, 0, 20)];
    expect(eventsBetween(cells, 1505, 1515)).toEqual({ certain: 5, estimate: 10 });
    expect(eventsBetween(cells, 1600, 1700)).toEqual({ certain: 0, estimate: 0 });
  });
});

const pin = (id: string, t: number): RegionPin => ({ id, t, lon: 1, lat: 2, title: { en: id }, precisionYears: 1, verified: true, certain: true });
const link = (a: number, b: number, t: number, certain = false, n = 1): RegionLink => ({ a, b, t, certain, n });

describe('pinsInWindow', () => {
  it('takes the first three pins, best first, that start inside the window, edges included', () => {
    const pins = [pin('far', 900), pin('a', 1500), pin('b', 1450), pin('c', 1550), pin('d', 1501), pin('e', 1460)];
    expect(pinsInWindow(pins, 1450, 1550).map((p) => p.id)).toEqual(['a', 'b', 'c']);
    expect(pinsInWindow(pins, 1450, 1550, 5).map((p) => p.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('gives none when no pin is inside the window', () => {
    expect(pinsInWindow([pin('far', 900)], 1450, 1550)).toEqual([]);
  });
});

describe('linksInWindow', () => {
  const links = [link(0, 9, 1550), link(0, 1, 1500), link(2, 3, 1600), link(0, 5, 1451), link(1, 2, 1700)];

  it('keeps the links inside the window, in date order', () => {
    expect(linksInWindow(links, 1450, 1600, 1525).map((l) => l.t)).toEqual([1451, 1500, 1550, 1600]);
  });

  it('keeps only the cap nearest the date when there are more, still in date order', () => {
    expect(linksInWindow(links, 1450, 1700, 1500, 2).map((l) => l.t)).toEqual([1451, 1500]); // 1451 is 49 years off, 1550 is 50
  });
});

describe('pairCounts', () => {
  it('counts the links of each pair of regions once per pair, in the order the pairs appear', () => {
    const got = [...pairCounts([link(0, 9, 1), link(1, 2, 2), link(0, 9, 3)]).values()];
    expect(got).toEqual([{ a: 0, b: 9, count: 2 }, { a: 1, b: 2, count: 1 }]);
  });

  it('adds up the pairs a folded row stands for', () => {
    const got = [...pairCounts([link(0, 9, 1, true, 3), link(0, 9, 2, false, 2)]).values()];
    expect(got).toEqual([{ a: 0, b: 9, count: 5 }]);
  });
});

describe('arcPath', () => {
  it('is a cubic curve from one row centre to another that bulges sideways, and left for a negative bulge', () => {
    expect(arcPath(100, 10, 60, 14)).toBe('M100 10C114 10 114 60 100 60');
    expect(arcPath(100, 10, 60, -14)).toBe('M100 10C86 10 86 60 100 60');
  });
});

describe('spreadPins', () => {
  it('leaves pins that are far enough apart where they are', () => {
    expect(spreadPins([20, 80, 150], 24, 12, 200)).toEqual([20, 80, 150]);
  });

  it('pushes pins dated close together to the gap, keeping their order', () => {
    expect(spreadPins([100, 101, 102], 24, 12, 300)).toEqual([100, 124, 148]);
  });

  it('keeps the last pin inside the strip by moving the crowd left, never past the left edge', () => {
    expect(spreadPins([190, 195, 199], 24, 12, 200)).toEqual([152, 176, 200]);
    expect(spreadPins([5, 6, 7], 24, 12, 200)).toEqual([12, 36, 60]);
  });

  it('clamps one pin to the edges and gives none for none', () => {
    expect(spreadPins([-10], 24, 12, 200)).toEqual([12]);
    expect(spreadPins([], 24, 12, 200)).toEqual([]);
  });
});

describe('what "verified only" keeps', () => {
  it('keeps the verified pins, in order', () => {
    const pins = [{ ...pin('a', 1), verified: false }, pin('b', 2), { ...pin('c', 3), verified: false }, pin('d', 4)];
    expect(verifiedPins(pins).map((p) => p.id)).toEqual(['b', 'd']);
  });

  it('keeps only the links of two certain events: an arc cannot say that one end is checked', () => {
    const links = [link(0, 1, 1, true), link(0, 2, 2, false), link(1, 2, 3, true)];
    expect(verifiedLinks(links).map((l) => l.t)).toEqual([1, 3]);
  });
});
