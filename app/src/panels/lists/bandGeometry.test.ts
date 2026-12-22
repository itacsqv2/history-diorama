import { describe, expect, it } from 'vitest';
import type { RegionCell } from '../../data/regionDensity';
import { bandPaths, barsOf, eventsBetween, mergeCells, sharedCap } from './bandGeometry';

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
