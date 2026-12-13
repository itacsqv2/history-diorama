import { REGION_GRID, REGIONS } from './schemas';
import type { Region } from './types';

/**
 * The macro-region lookup in the browser (#148, design 3.7, AC-19). `regions.json` holds a 0.5° grid whose
 * cells carry the region `pipeline/fetch/regions.py` assigns to the cell centre, so the sea rule is baked
 * in. `regionAt` therefore returns the region of the cell centre, not of the exact point: the two differ
 * only near a border, or at sea where two regions are about equally near.
 *
 * This file is browser-safe. It checks only what decoding needs; `validateDocument` runs the full rules in
 * the pipeline and in tests.
 */

/** A decoded grid: one index into `REGIONS` per cell, row-major from the north-west corner. */
export interface RegionLookup {
  readonly cells: Uint8Array;
}

/** `regions.json` is not a `RegionGrid` envelope this decoder can read. */
export class RegionGridFormatError extends Error {}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Expands the `RegionGrid` envelope `doc`, or throws `RegionGridFormatError`. */
export function decodeRegionGrid(doc: unknown): RegionLookup {
  const fail = (why: string): never => {
    throw new RegionGridFormatError(`regions.json: ${why}`);
  };
  if (!isObject(doc) || doc.kind !== 'RegionGrid' || doc.schemaVersion !== 1 || !Array.isArray(doc.records)) {
    fail('not a RegionGrid envelope');
  }
  const records = (doc as { records: unknown[] }).records;
  if (records.length !== 1 || !isObject(records[0])) fail('a region grid holds exactly one record');
  const r = records[0] as Record<string, unknown>;
  for (const [key, value] of Object.entries(REGION_GRID)) if (r[key] !== value) fail(`${key} is not ${value}`);
  if (!Array.isArray(r.regions) || r.regions.length !== REGIONS.length || r.regions.some((v, i) => v !== REGIONS[i])) {
    fail('regions is not the REGIONS list in its order');
  }
  const { columns, rows } = REGION_GRID;
  if (!Array.isArray(r.runs) || r.runs.length !== rows) fail(`runs does not hold ${rows} rows`);
  const cells = new Uint8Array(columns * rows);
  (r.runs as unknown[]).forEach((row, j) => {
    if (!Array.isArray(row) || row.length % 2 !== 0) fail(`row ${j} is not a list of [regionIndex, count] pairs`);
    let at = 0;
    for (let k = 0; k < (row as unknown[]).length; k += 2) {
      const [index, count] = [(row as unknown[])[k], (row as unknown[])[k + 1]];
      if (!Number.isInteger(index) || (index as number) < 0 || (index as number) >= REGIONS.length) fail(`row ${j}: bad region index`);
      if (!Number.isInteger(count) || (count as number) < 1 || at + (count as number) > columns) fail(`row ${j}: bad run count`);
      cells.fill(index as number, j * columns + at, j * columns + at + (count as number));
      at += count as number;
    }
    if (at !== columns) fail(`row ${j} covers ${at} columns, not ${columns}`);
  });
  return { cells };
}

/**
 * The cell index of a point, row-major from the north-west corner. The longitude wraps into [−180, 180),
 * so a flat-map centre past the antimeridian works; the latitude is clamped to [−90, 90]. A point on a
 * cell edge belongs to the cell east or south of it; the south pole belongs to the last row.
 * `pipeline/publish/regions.py` (`cell_of`) computes the same index. Throws `RangeError` on a value that
 * is not finite.
 */
export function regionCell(lon: number, lat: number): number {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) throw new RangeError(`regionAt needs a finite point: ${lon},${lat}`);
  const { cellDegrees, west, north, columns, rows } = REGION_GRID;
  const x = (((lon - west) % 360) + 360) % 360;
  const column = Math.min(Math.floor(x / cellDegrees), columns - 1);
  const row = Math.min(Math.floor((north - Math.min(Math.max(lat, -90), 90)) / cellDegrees), rows - 1);
  return row * columns + column;
}

/** The macro-region of the cell holding the point (see `regionCell` for the edge rules). */
export function regionAt(grid: RegionLookup, lon: number, lat: number): Region {
  return REGIONS[grid.cells[regionCell(lon, lat)]];
}
