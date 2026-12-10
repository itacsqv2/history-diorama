/** Spatiotemporal engine (design 3.7): pure query core, no DOM and no MapLibre. */
export { SpatiotemporalEngine, FOCUS_FRACTION, MIN_MARKERS, byRank, dedupe, focusWindow } from './engine';
export type { Marker, QueryResult, ViewQuery } from './engine';
export { CELL_PX, TILE_PX, cellOf, cellsAcross, mercatorY, splitBbox, wrapLon } from './view';
export type { Bbox } from './view';
