import type { Region } from '@diorama/schema';

/**
 * A point well inside each macro-region, where a tap on its band takes the map (#272, PR 3). Each point must read as its
 * own region on the 0.5 degree grid (`regionAt`): `app/test/region-centres.test.ts` checks that. At zoom 2 or below the
 * lists then take that region as "Here".
 */
export const REGION_CENTRES: Readonly<Record<Region, readonly [number, number]>> = {
  europe: [15, 50],
  'west-asia-north-africa': [38, 27],
  'sub-saharan-africa': [22, 2],
  'central-asia': [65, 43],
  'south-asia': [78, 22],
  'east-asia': [112, 35],
  'southeast-asia': [105, 14],
  'northern-america': [-100, 40],
  'latin-america-caribbean': [-60, -12],
  oceania: [135, -25],
};

/** The zoom a tap on a band keeps the map at, or below: the lists name the region of the centre only below zoom 3. */
export const REGION_TAP_ZOOM = 2.4;
