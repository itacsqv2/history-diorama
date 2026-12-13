/** Map-side geometry for the engine: bbox splitting and the density grid. No DOM, no MapLibre. */

/** `[west, south, east, north]` in degrees. West may be greater than east when the view crosses the antimeridian. */
export type Bbox = readonly [west: number, south: number, east: number, north: number];

/** MapLibre draws the world on a 512 px tile at zoom 0. */
export const TILE_PX = 512;

/** One marker at most per cell of this size (design 2, "Zooming in"; PRD-EVT-04). */
export const CELL_PX = 128;

/** Mercator stops at this latitude, as MapLibre does (about 85.05°). */
const MAX_LAT = 85.0511287798066;

/**
 * Split a view at the antimeridian into boxes with -180 <= west <= east <= 180.
 * Longitudes outside -180..180, as MapLibre reports for wrapped world copies, are wrapped first.
 * A view 360° wide or more is the whole world.
 */
export function splitBbox([w, s, e, n]: Bbox): Bbox[] {
  if (e - w >= 360) return [[-180, s, 180, n]];
  const west = wrapLon(w);
  const east = wrapLon(e);
  if (west <= east) return [[west, s, east, n]];
  return [
    [west, s, 180, n],
    [-180, s, east, n],
  ];
}

/**
 * Wrap a longitude into -180..180. 180 stays 180, so a box ending on the antimeridian does not flip.
 * A longitude already in range is returned as it is: the modulo arithmetic would move 9.19 to
 * 9.190000000000055 and drop an event lying exactly on that edge (#149 review).
 */
export function wrapLon(lon: number): number {
  if (lon >= -180 && lon <= 180) return lon;
  const x = ((((lon + 180) % 360) + 360) % 360) - 180;
  return x === -180 && lon > 0 ? 180 : x;
}

/** Web Mercator y in degree units: 0 at the equator, ±180 at the latitude limit, the same scale as longitude. */
export function mercatorY(lat: number): number {
  const c = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
  return (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (c * Math.PI) / 360));
}

/** Zoom above which the grid stops getting finer, so cell numbers stay exact integers. */
const MAX_GRID_ZOOM = 24;

/** Cells across the world at a map zoom: 4 at zoom 0, doubling with each zoom level. */
export function cellsAcross(zoom: number): number {
  return Math.floor(2 ** Math.min(MAX_GRID_ZOOM, Math.max(0, zoom)) * (TILE_PX / CELL_PX));
}

/**
 * The density cell of a point, as one number. The grid is fixed to the world, not the screen,
 * so panning never moves an event into another cell. `lon` is in -180..180 (schema range).
 * 180° is the same meridian as -180°, so it goes to column 0 whatever float rounding gives.
 */
export function cellOf(lon: number, mercY: number, across: number): number {
  const size = 360 / across;
  const cx = lon >= 180 ? 0 : Math.min(across - 1, Math.floor((lon + 180) / size));
  const cy = Math.min(across - 1, Math.max(0, Math.floor((180 - mercY) / size)));
  return cy * across + cx;
}
