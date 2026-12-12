/** Spatiotemporal engine (design 3.7): pure query core, no DOM and no MapLibre. */
export {
  SpatiotemporalEngine, BALANCE_BELOW_ZOOM, DOMAIN_SHARE_PERCENT, FOCUS_FRACTION, MAX_MARKERS, MIN_MARKERS, REGION_SHARE_PERCENT, focusWindow,
} from './engine';
export type { Cap, Marker, QueryResult, ViewQuery } from './engine';
export type { Bbox } from './view';
export {
  CHUNK_INDEX_PATH, ChunkFormatError, ChunkLoader, checkChunk, checkChunkIndex, loadChunkIndex, selectChunks,
} from './chunks';
export type { ChunkLoaderOptions, ChunkRole, ChunkSelection, ChunkState, ChunkStatus, ChunkView, FetchJson } from './chunks';
export { DESKTOP_CACHE_BYTES, EVENT_BYTES, SMALL_CACHE_BYTES, cacheLimitBytes, relevanceBand } from './cache';
export type { DeviceHints } from './cache';
