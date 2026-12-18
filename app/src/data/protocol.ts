/**
 * Messages between the page and the engine worker (#56, design 3.7 "Latest reply only"). The worker
 * never sends a whole `HistoricalEvent` to the page: a marker carries only what the map draws.
 */
import type { AreaOfInterest, Bbox, ChunkStatus } from '@diorama/engine';
import type { Domain, Region, Verification } from '@diorama/schema';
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
  /**
   * The macro-region under the map centre, from `regionAt` (#148, #154). Sent only below the engine's
   * `REGION_AREA_BELOW_ZOOM` and only once the region grid has loaded; null or absent otherwise. The app
   * never guesses it.
   */
  region?: Region | null;
  /**
   * "Verified only" (#156, design 3.3): only `reviewed` and `cross-checked` events become markers, halos
   * and list rows. Sent only when true; absent is off, so a page without the filter sends what it did before.
   */
  verified?: boolean;
}

/**
 * A related event to look up (#57): its ID and the keys of the chunks that hold it, from a detail's
 * `relatedEvents`. `spatial` marks an entry of a polity's `spatialEvents` (#125): an event inside the
 * polity's borders in the row's years, which the data does not link to it.
 */
export interface LookupItem {
  id: string;
  chunks: readonly string[];
  spatial?: true;
}

/**
 * One page of a place's history (#58, Q2 of 12-10): the chunks its items name, nearest the date `near`
 * first, and of those the `take` from position `skip`. Each item is looked up in the page of its nearest
 * chunk only, so a page reads at most `take` chunks and no item shows twice.
 */
export interface LookupWindow {
  near: number;
  skip: number;
  take: number;
}

/**
 * A polity's related events (#58 PR 3, Q3 of 12-12): only the selected row's years `[start, end)`. The
 * worker reads at most `chunks` of the chunks that overlap those years, nearest the year `near` first,
 * keeps the events whose interval overlaps them, and answers the `rows` nearest `near`. The answer counts
 * the rest apart: `more`, in the years but past a cap, and `elsewhere`, in other periods. Linked items
 * come before `spatial` ones (#125) for both caps, and `elsewhere` counts linked items only.
 */
export interface LookupWithin {
  start: number;
  end: number;
  near: number;
  chunks: number;
  rows: number;
}

/**
 * Which map a query is for (#158): `a` is the main map, `b` the second map of compare mode. The worker
 * keeps the newest query of each pane, and each pane numbers its own queries. A message without `pane` is
 * pane `a`, so a page with one map sends and receives exactly the messages it did before.
 */
export type Pane = 'a' | 'b';

/** Every pane, in the order the worker answers them. */
export const PANES: readonly Pane[] = ['a', 'b'];

/**
 * The pane a message names: a missing `pane` is `a`. Any other value is not a pane, and the message is
 * dropped, so a malformed message can never write into another pane's slot or onto an object's prototype.
 */
export function paneOf(value: unknown): Pane | null {
  if (value === undefined || value === 'a') return 'a';
  return value === 'b' ? 'b' : null;
}

export type ToWorker =
  | { type: 'init'; dataRoot: string; limitBytes: number; holdNeighbours?: boolean } // cacheLimitBytes() runs on the page: WorkerNavigator has no maxTouchPoints
  /** The first map is shown (#240): the neighbour chunks of the focus window may load. Only after an `init` with `holdNeighbours`. */
  | { type: 'neighbours' }
  /** `pane` is set only for pane `b` (#158). */
  | { type: 'query'; seq: number; query: EventQuery; pane?: Pane }
  /**
   * The pane's map has closed (#158): the worker forgets its newest query and answers it no more. Pane `b`
   * sends it when compare mode closes.
   */
  | { type: 'release'; pane: Pane }
  /**
   * Retry on the panel's load notice (#59, design 2): reloads only the failed chunks, or the index when it
   * failed, and answers the newest query again.
   */
  | { type: 'retry' }
  /**
   * Titles and dates of related events (#57). Lookups have their own `seq`, apart from queries, so they
   * never move the query gate. `reload` fetches the chunks again past the HTTP cache, as Retry does.
   */
  | { type: 'lookup'; seq: number; items: readonly LookupItem[]; lang: Lang; reload?: boolean; window?: LookupWindow; within?: LookupWithin };

export interface MarkerOut {
  id: string;
  lon: number;
  lat: number;
  /** Events this marker hides (PRD-EVT-04): the rest of its cell, and every cell past the 14-marker limit that folds into it (#115). */
  hidden: number;
  /** `pickLabel(event.title, lang)?.text`; null only when no label exists. Never a QID. */
  title: string | null;
  /** The language actually shown. */
  titleLang: string | null;
  /** True when `titleLang` is not the reader's language. */
  fallback: boolean;
  /**
   * The event's place, or null (#58 M1): a place's square wins a click only over the dots of its own
   * events, so another event drawn on that square stays clickable as its own dot.
   */
  placeId: string | null;
}

/**
 * One row of the "here" or "meanwhile" list (#154, design 2 "Meanwhile", 3.7): what the panel shows (the
 * picked title, the date at its precision, the region, the domain and the verification mark) and where a
 * pick moves the map. Never a whole `HistoricalEvent`.
 */
export interface RowOut {
  id: string;
  lon: number;
  lat: number;
  /** `pickLabel(event.title, lang)?.text`; null only when no label exists. Never a QID. */
  title: string | null;
  titleLang: string | null;
  fallback: boolean;
  /** As the record has it: a missing `end` is "ongoing as of the snapshot" (design 3.3). */
  interval: { start: number; end?: number };
  precisionYears: number;
  region: Region;
  domain: Domain;
  verification: Verification;
}

/**
 * One related event as the panel shows it (#57): the title picked as a marker's is, and the date. Never
 * a whole `HistoricalEvent`.
 */
export interface LookupOut {
  id: string;
  /** `pickLabel(event.title, lang)?.text`; null only when no label exists. Never a QID. */
  title: string | null;
  titleLang: string | null;
  fallback: boolean;
  /** As the record has it: a missing `end` is "ongoing as of the snapshot" (design 3.3). */
  interval: { start: number; end?: number };
  precisionYears: number;
  /** The event's people as IDs (#58 Q2), so a place view names them without loading the event's shard. */
  personIds: readonly string[];
  /** The event's place, or null (#58 PR 3): a polity's places are those of its events (Q1 of 12-12). */
  placeId: string | null;
  /** Found from a `spatial` item (#125): inside the polity's borders, not linked to it by the data. */
  spatial?: true;
}

/**
 * A lookup's answer: the events found, and `more`, how many items lie in later pages of its window (0
 * without one). With `within` (#58 PR 3), `more` counts the items in the row's years not listed (past the
 * chunk or row cap) and `elsewhere` those in other periods.
 */
export interface LookupAnswer {
  events: LookupOut[];
  more: number;
  elsewhere?: number;
}

export interface LoadOut {
  index: 'loading' | 'loaded' | 'failed';
  ready: boolean;
  failed: boolean;
  /**
   * Pane `a`: the cache limit dropped events from the focus chunks (design 3.7, "Cache"). Pane `b` (#158):
   * also set when its date lags pane `a`'s, so it was answered from chunks loaded for another focus window.
   * That is a date lag, not the cache limit: compare mode must not show the cache notice for it.
   */
  partial: boolean;
  neighboursSkipped: boolean;
  chunks: readonly ChunkStatus[];
  /**
   * How many `retry` messages the worker had handled when it posted this reply (#59); absent means 0.
   * A Retry does not change the query's `seq`, so the page tells a reply posted before its Retry by this count.
   */
  retries?: number;
}

export type FromWorker =
  /**
   * `area`, `here` and `meanwhile` are the engine's lists (#149, #154): at most `LIST_ROWS` rows each.
   * `area` is null only below zoom 3 when the query gave no region. `pane` echoes the query's, and is set
   * only for pane `b` (#158).
   */
  | { type: 'reply'; seq: number; query: EventQuery; focus: Interval; markers: MarkerOut[]; load: LoadOut; area: AreaOfInterest | null; here: RowOut[]; meanwhile: RowOut[]; pane?: Pane }
  | { type: 'error'; seq: number; message: string; pane?: Pane }
  /** The answer to the lookup `seq`, in the order asked. An ID none of its chunks holds is left out. */
  | { type: 'lookup'; seq: number; events: LookupOut[]; more: number; elsewhere?: number }
  /** The lookup `seq` failed: the index or a chunk did not load. */
  | { type: 'lookupError'; seq: number; message: string };

export type Reply = Extract<FromWorker, { type: 'reply' }>;
