import { describe, expect, it } from 'vitest';
import { decodeRegionGrid, regionAt, regionCell, RegionGridFormatError } from './regionGrid';
import { REGION_GRID, REGIONS } from './schemas';

/** #148, design 3.7: decoding `regions.json` and the cell rule of `regionAt`. */

const rows = (row: (j: number) => number[]) => Array.from({ length: 360 }, (_, j) => row(j));
const envelope = (record: Record<string, unknown>) => ({ schemaVersion: 1, kind: 'RegionGrid', records: [record] });
const record = (runs: number[][]) => ({ ...REGION_GRID, regions: [...REGIONS], runs, sources: ['test:region-grid'] });
// One region per column block: columns 0-359 index 7, 360-719 index 0, except row 0 which is all oceania.
const GRID = decodeRegionGrid(envelope(record(rows((j) => (j === 0 ? [9, 720] : [7, 360, 0, 360])))));

describe('decodeRegionGrid', () => {
  it('expands the runs row by row from the north-west corner', () => {
    expect(GRID.cells).toHaveLength(720 * 360);
    expect(GRID.cells[0]).toBe(9);
    expect(GRID.cells[720]).toBe(7);
    expect(GRID.cells[720 + 359]).toBe(7);
    expect(GRID.cells[720 + 360]).toBe(0);
  });

  it('gives the same cells for the same file', () => {
    const doc = envelope(record(rows(() => [3, 100, 4, 620])));
    expect(decodeRegionGrid(doc).cells).toEqual(decodeRegionGrid(structuredClone(doc)).cells);
  });

  it.each([
    ['not an envelope', null],
    ['another kind', { ...envelope(record(rows(() => [0, 720]))), kind: 'Redirect' }],
    ['another version', { ...envelope(record(rows(() => [0, 720]))), schemaVersion: 2 }],
    ['two records', { schemaVersion: 1, kind: 'RegionGrid', records: [record(rows(() => [0, 720])), record(rows(() => [0, 720]))] }],
    ['another cell size', envelope({ ...record(rows(() => [0, 720])), cellDegrees: 1 })],
    ['regions in another order', envelope({ ...record(rows(() => [0, 720])), regions: [...REGIONS].reverse() })],
    ['359 rows', envelope(record(rows(() => [0, 720]).slice(1)))],
    ['an odd run list', envelope(record(rows((j) => (j === 3 ? [0, 720, 1] : [0, 720]))))],
    ['a region index of 10', envelope(record(rows((j) => (j === 3 ? [10, 720] : [0, 720]))))],
    ['a count of 0', envelope(record(rows((j) => (j === 3 ? [1, 0, 0, 720] : [0, 720]))))],
    ['a short row', envelope(record(rows((j) => (j === 3 ? [0, 719] : [0, 720]))))],
    ['a long row', envelope(record(rows((j) => (j === 3 ? [0, 720, 1, 1] : [0, 720]))))],
    ['a fractional count', envelope(record(rows((j) => (j === 3 ? [0, 719.5, 1, 0.5] : [0, 720]))))],
  ])('rejects %s', (_, doc) => {
    expect(() => decodeRegionGrid(doc)).toThrow(RegionGridFormatError);
  });
});

describe('regionAt and regionCell', () => {
  it('reads the cell holding the point', () => {
    expect(regionAt(GRID, -40, 30)).toBe('northern-america');
    expect(regionAt(GRID, 9.19, 45.464)).toBe('europe');
    expect(regionAt(GRID, 0, 89.9)).toBe('oceania');
  });

  it.each([
    [-180, 90, 0, 0],
    [180, 0, 180, 0], // 180 wraps to -180
    [179.999, 0, 180, 719],
    [540.25, 0, 180, 0], // past the antimeridian on the flat map
    [-180.5, 0, 180, 719],
    [0.5, 45, 90, 361], // a cell edge belongs to the cell east and south of it
    [0, -90, 359, 360], // the south pole is in the last row
    [0, 95, 0, 360], // a latitude past the pole is clamped
  ])('puts (%f, %f) in row %i, column %i, as cell_of in Python', (lon, lat, row, column) => {
    expect(regionCell(lon, lat)).toBe(row * 720 + column);
  });

  it('throws RangeError on a point that is not finite', () => {
    expect(() => regionAt(GRID, Number.NaN, 0)).toThrow(RangeError);
    expect(() => regionAt(GRID, 0, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});
