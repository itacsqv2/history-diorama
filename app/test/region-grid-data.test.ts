import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeRegionGrid, regionAt, regionCell } from '@diorama/schema';
import { validateDocument } from '@diorama/schema/validate';
import { describe, expect, it } from 'vitest';

/**
 * #148, AC-19: `regionAt` in the browser equals `pipeline/fetch/regions.py`, defined as the region that
 * `regions.py` assigns to the centre of the grid cell holding the point. A point near a border, or at sea
 * where two regions are about equally near, may differ from `region_of` at the exact point: the lead's
 * floor is 495 of the 501 sample points.
 */

// `npm run data:fixtures` (run by verify before Vitest) writes the pipeline's output here. The test reads
// whatever grid is there, the fixture's or, after `npm run data`, the snapshot's; both pass the table.
const DATA = join(import.meta.dirname, '..', 'public', 'data');
const TABLE = join(import.meta.dirname, '..', '..', 'packages', 'schema', 'fixtures', 'region-grid-points.json');
const EXACT_FLOOR = 495;

type Point = { name?: string; lon: number; lat: number; cell: number; cellRegion: string; exactRegion: string };
const table = JSON.parse(readFileSync(TABLE, 'utf8')) as { sample: Point[]; named: Point[] };

function published(): unknown {
  const file = join(DATA, 'regions.json');
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`${file} is missing or not JSON: run \`npm run data:fixtures\` first`);
  }
}

describe('regions.json from the pipeline (#148)', () => {
  const doc = published();
  const grid = decodeRegionGrid(doc);

  it('passes the TypeScript validator', () => {
    expect(validateDocument(doc)).toEqual([]);
  });

  it('gives the cell-centre region of regions.py for every sample and named point', () => {
    expect(table.sample).toHaveLength(501);
    for (const p of [...table.sample, ...table.named]) {
      expect(regionCell(p.lon, p.lat), `${p.lon},${p.lat}`).toBe(p.cell);
      expect(regionAt(grid, p.lon, p.lat), `${p.lon},${p.lat}`).toBe(p.cellRegion);
    }
  });

  it('puts the mid-Atlantic centre in the nearest region (AC-19)', () => {
    expect(table.sample.at(-1)).toMatchObject({ lon: -40, lat: 30 });
    expect(regionAt(grid, -40, 30)).toBe('northern-america');
  });

  it(`equals region_of at the exact point for at least ${EXACT_FLOOR} of the 501 sample points`, () => {
    const same = table.sample.filter((p) => regionAt(grid, p.lon, p.lat) === p.exactRegion).length;
    console.log(`regionAt equals region_of at the exact point for ${same} of ${table.sample.length} sample points`);
    expect(same).toBeGreaterThanOrEqual(EXACT_FLOOR);
  });

  it('decodes to the same cells twice', () => {
    expect(decodeRegionGrid(published()).cells).toEqual(grid.cells);
  });
});
