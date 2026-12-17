/** Spatiotemporal engine (design 3.7): pure query core, no DOM and no MapLibre. */
export {
  SpatiotemporalEngine, BALANCE_BELOW_ZOOM, DOMAIN_SHARE_PERCENT, FOCUS_FRACTION, LIST_MIN_DOMAINS, LIST_REGION_CAP, LIST_ROWS, MAX_MARKERS,
  MIN_MARKERS, REGION_AREA_BELOW_ZOOM, REGION_SHARE_PERCENT, VERIFIED_STATUSES, focusWindow,
} from './engine';
export type { AreaOfInterest, Cap, ListRow, Marker, QueryResult, Region, ViewQuery } from './engine';
export type { Bbox } from './view';
export {
  CHUNK_INDEX_PATH, ChunkFormatError, ChunkLoader, checkChunk, checkChunkIndex, loadChunkIndex, selectChunks,
} from './chunks';
export type { ChunkLoaderOptions, ChunkRole, ChunkSelection, ChunkState, ChunkStatus, ChunkView, FetchJson } from './chunks';
export { DESKTOP_CACHE_BYTES, EVENT_BYTES, SMALL_CACHE_BYTES, cacheLimitBytes, relevanceBand } from './cache';
export type { DeviceHints } from './cache';
