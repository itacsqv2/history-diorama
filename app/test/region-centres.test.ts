import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeRegionGrid, regionAt, REGIONS } from '@diorama/schema';
import { describe, expect, it } from 'vitest';
import { REGION_CENTRES } from '../src/data/regionCentres';

/** #272: a tap on a region's band takes the map to its point, which must read as that region on the published grid. */
const grid = decodeRegionGrid(JSON.parse(readFileSync(join(import.meta.dirname, '..', 'public', 'data', 'regions.json'), 'utf8')));

describe('REGION_CENTRES', () => {
  it('has a point for each of the ten regions and no other', () => {
    expect(Object.keys(REGION_CENTRES).sort()).toEqual([...REGIONS].sort());
  });

  it.each(REGIONS)('%s: its point is in that region on the grid', (region) => {
    const [lon, lat] = REGION_CENTRES[region];
    expect(regionAt(grid, lon, lat)).toBe(region);
  });
});
