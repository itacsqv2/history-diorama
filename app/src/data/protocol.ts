/**
 * Messages between the page and the engine worker (#56, design 3.7 "Latest reply only"). The worker
 * never sends a whole `HistoricalEvent` to the page: a marker carries only what the map draws.
 */
import type { Bbox, ChunkStatus } from '@diorama/engine';
import type { Interval, Lang } from '@diorama/time';

/** The globe hemisphere facing the camera: centre and angular radius, in degrees. */
export type Cap = { lon: number; lat: number; radius: number };

export interface EventQuery {
  t: number;
  span: number;
  bbox: Bbox;
  zoom: number;
  /** On the globe, the part facing the camera; null on the flat map. */
  cap: Cap | null;
  lang: Lang;
}

export type ToWorker =
  | { type: 'init'; dataRoot: string; limitBytes: number } // cacheLimitBytes() runs on the page: WorkerNavigator has no maxTouchPoints
  | { type: 'query'; seq: number; query: EventQuery };

export interface MarkerOut {
  id: string;
  lon: number;
  lat: number;
  /** Events this marker hides in its cell (PRD-EVT-04). */
  hidden: number;
  /** `pickLabel(event.title, lang)?.text`; null only when no label exists. Never a QID. */
  title: string | null;
  /** The language actually shown. */
  titleLang: string | null;
  /** True when `titleLang` is not the reader's language. */
  fallback: boolean;
}

export interface LoadOut {
  index: 'loading' | 'loaded' | 'failed';
  ready: boolean;
  failed: boolean;
  partial: boolean;
  neighboursSkipped: boolean;
  chunks: readonly ChunkStatus[];
}

export type FromWorker =
  | { type: 'reply'; seq: number; query: EventQuery; focus: Interval; markers: MarkerOut[]; load: LoadOut }
  | { type: 'error'; seq: number; message: string };

export type Reply = Extract<FromWorker, { type: 'reply' }>;
