/**
 * The "here" and "meanwhile" lists as the panel shows them (#154, design 2 "Meanwhile", 3.7). The engine
 * client reports each reply it applies here, as it does to `eventLoad.ts`; the map reports the state of
 * the region grid (#148). The panel reads both through `subscribeLists` and `listsSnapshot`. Like
 * `eventLoad.ts`, this module bridges the lazy map chunk and the panel without React.
 *
 * A reply replaces the snapshot only when what the panel shows changes: the area, the language, the
 * "verified only" flag (#156) or a row's ID. Most scrub steps and camera frames therefore notify nobody and re-render nothing.
 *
 * Below zoom 3 without a region grid, the engine answers `area: null` and empty lists. While the grid
 * loads, the panel says "loading", never "empty", since nothing was computed; when it failed, `eventLoad` counts it as a failure (the notice with
 * Retry, the handle mark, the announcer), so a missing region never looks like a gap in history (INV-3).
 */
import type { AreaOfInterest } from '@diorama/engine';
import { HISTORY_START } from '@diorama/time';
import { reportRegionGap } from './eventLoad';
import type { Pane, Reply, RowOut } from './protocol';

/** The region grid's load: `loading` until the first answer, and again during a Retry. */
export type GridState = 'loading' | 'loaded' | 'failed';

export interface ListsView {
  /** False until a reply arrives, and again while events are off or no engine answers. */
  readonly replied: boolean;
  /** Null below zoom 3 when the query had no region (the grid has not loaded). */
  readonly area: AreaOfInterest | null;
  readonly here: readonly RowOut[];
  readonly meanwhile: readonly RowOut[];
  readonly grid: GridState;
  /**
   * Whether the reply shown came from a "verified only" query (#156). Read from the reply, not from the
   * menu, so the empty texts and the filter line always describe the rows on screen.
   */
  readonly verified: boolean;
  /**
   * Whether the reply shown was for a date before 3400 BCE (#272). The engine gives no area there, by design, so
   * a null area is no gap in the region grid and must not raise the region notice.
   */
  readonly deep: boolean;
  /** The map the lists follow while two are open (#158); null with one map, where the area line names none. */
  readonly pane: Pane | null;
}

const NOTHING: ListsView = { replied: false, area: null, here: [], meanwhile: [], grid: 'loading', verified: false, deep: false, pane: null };

let view: ListsView = NOTHING;
let key = '';
let source: object | null = null;
let shown = true;
const listeners = new Set<() => void>();

const ids = (rows: readonly RowOut[]) => rows.map((r) => r.id).join('\n');
const areaKey = (area: AreaOfInterest | null) => (area === null ? '-' : area.kind === 'view' ? 'view' : `region:${area.region}`);

function publish(next: ListsView): void {
  view = next;
  reportRegionGap(!next.replied || next.area !== null || next.deep ? 'none' : next.grid === 'failed' ? 'failed' : 'loading');
  for (const l of [...listeners]) l();
}

/** The engine client applied `reply`. A reply that changes nothing the panel shows notifies nobody. */
export function reportLists(from: object, reply: Reply): void {
  if (!shown) return;
  source = from;
  const verified = reply.query.verified === true;
  const deep = reply.query.t < HISTORY_START;
  const nextKey = `${reply.query.lang}|${verified ? 'v' : '-'}|${deep ? 'd' : '-'}|${areaKey(reply.area)}|${ids(reply.here)}|${ids(reply.meanwhile)}`;
  if (view.replied && nextKey === key) return;
  key = nextKey;
  publish({ replied: true, area: reply.area, here: reply.here, meanwhile: reply.meanwhile, grid: view.grid, verified, deep, pane: view.pane });
}

/** The client stopped: the lists say nothing about events it no longer has. */
export function withdrawLists(from: object): void {
  if (from !== source) return;
  source = null;
  key = '';
  publish({ ...NOTHING, grid: view.grid, pane: view.pane });
}

/** Compare mode (#158): the lists follow `pane` from now on, or the only map (null). `client.ts` then reports that map's reply. */
export function nameListsPane(pane: Pane | null): void {
  if (pane === view.pane) return;
  publish({ ...view, pane });
}

/** The map reports the region grid's load (#148): `loading`, `loaded` or `failed`. */
export function reportRegionGrid(grid: GridState): void {
  if (grid === view.grid) return;
  publish({ ...view, grid });
}

/**
 * The reader turned events off or on (#62). Off, the lists are emptied: the map sends no query, so they
 * would only go stale. On, they stay empty until the next reply.
 */
export function setListsShown(on: boolean): void {
  if (on === shown) return;
  shown = on;
  key = '';
  publish({ ...NOTHING, grid: view.grid, pane: view.pane });
}

export function listsSnapshot(): ListsView {
  return view;
}

/** For `useSyncExternalStore`: `listener` runs whenever the snapshot changes. */
export function subscribeLists(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
