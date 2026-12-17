import type { FilterSpecification, LayerSpecification, SourceSpecification } from 'maplibre-gl';
import type { Lang } from '../state/lang';
import type { Era, EraIndex } from './eras';
import { LOADED, tileKey, type BorderLoad, type TileKey } from './failures';
import { withVisibility } from './shown';
import { filterYear } from './timing';
import {
  EVENT_LABEL_LAYER,
  labelFilter,
  labelText,
  POLITY_FILL_BEFORE,
  polityIds,
  polityLayers,
  politySources,
  polityTileUrl,
  PMTILES_SCHEME,
  SHOWN_OPACITY,
  timeFilter,
  type PolityIds,
} from './style';

/**
 * The era crossing (design 3.6, "Rendering"; issue #11).
 *
 * One archive is shown at a time: the one whose era holds the date. Near an era boundary the next
 * archive is already on the map, hidden at opacity 0, so MapLibre loads and parses its tiles. When the
 * date enters another era, the old archive stays shown, frozen at its last year, until the new one
 * reports every visible tile loaded. Then all their layers swap opacity in the same frame. The reader
 * may see the old borders for a moment, never an empty map or the two eras at once (INV-4, INV-9).
 *
 * Failures (#12, `failures.ts`): an archive whose header, TileJSON or label file failed never swaps
 * in; the next date change or Retry loads it again, and until then the reader is told that the borders
 * drawn are not those of the date. An archive with some failed tiles swaps in as usual, and those tiles
 * are reported so the map hatches them. Retry loads a fresh copy of that archive beside it and swaps it
 * in like a crossing.
 */

/** The neighbour archive loads when the date is this fraction of the window from its era. */
export const PREFETCH_FRACTION = 0.1;

/** An archive and the year its layers should be filtered to. */
export interface EraYear {
  era: Era;
  year: number;
}

/** What the map should hold at a date. */
export interface Wanted {
  /** The archive to show; null when the date is in no era with rows. */
  target: EraYear | null;
  /** Hidden archives to load ahead, with the year they will most likely show first. */
  prefetch: EraYear[];
}

/**
 * The archives wanted at date `t` with window `span`: the era that holds `t`, and each adjacent era
 * within `PREFETCH_FRACTION × span` of `t`. A prefetched era is filtered to its year nearest `t`, so
 * a crossing that lands there needs no new filter. Eras without rows have no archive.
 */
export function wantedAt(index: EraIndex, changeYears: readonly number[], t: number, span: number): Wanted {
  const { eras } = index;
  const year = Math.floor(t);
  const i = eras.findIndex((e) => e.start <= year && year < e.end);
  const era = i >= 0 ? eras[i] : null;
  const target = era?.tiles ? { era, year: filterYear(changeYears, t, era.start) } : null;
  let adjacent: number[];
  if (i >= 0) adjacent = [i - 1, i + 1];
  else if (eras.length > 0 && year < eras[0].start) adjacent = [0];
  else adjacent = [eras.length - 1];
  const reach = PREFETCH_FRACTION * span;
  const prefetch: EraYear[] = [];
  for (const k of adjacent) {
    const e = eras[k];
    if (!e?.tiles) continue;
    const ahead = e.start > t;
    if ((ahead ? e.start - t : t - e.end) > reach) continue;
    prefetch.push({ era: e, year: ahead ? e.start : filterYear(changeYears, e.end - 1, e.start) });
  }
  return { target, prefetch };
}

/** A short key that changes exactly when `wanted` asks the map for something different. */
export function wantedKey(w: Wanted): string {
  const part = (x: EraYear) => `${x.era.start}:${x.year}`;
  return [w.target ? part(w.target) : '-', ...w.prefetch.map(part)].join(' ');
}

type CrossingEvent = 'render' | 'idle' | 'error' | 'sourcedata';

/** The part of MapLibre's `Map` the crossing uses. */
export interface CrossingMap {
  addSource(id: string, source: SourceSpecification): unknown;
  removeSource(id: string): unknown;
  getSource(id: string): unknown;
  addLayer(layer: LayerSpecification, before?: string): unknown;
  removeLayer(id: string): unknown;
  getLayer(id: string): unknown;
  moveLayer(id: string, before?: string): unknown;
  setFilter(id: string, filter: FilterSpecification): unknown;
  setPaintProperty(id: string, name: string, value: unknown): unknown;
  setLayoutProperty(id: string, name: string, value: unknown): unknown;
  isSourceLoaded(id: string): boolean;
  on(type: CrossingEvent, listener: (e?: unknown) => void): unknown;
  off(type: CrossingEvent, listener: (e?: unknown) => void): unknown;
  triggerRepaint(): void;
}

export interface CrossingHooks {
  /** Called before any change the reader can see: a filter on the shown archive, or a swap. */
  onVisibleChange?(): void;
  /** The shown archive's filter changed (for the scrub-step perf sample). */
  onFilter?(): void;
  /** The archives swapped; `waitMs` is the time from the date entering the era to the swap. */
  onSwap?(era: Era, waitMs: number): void;
  /**
   * A failed archive is about to load again from `url` (its PMTiles URL, without `pmtiles://`). The
   * `pmtiles` protocol keeps a failed header for good, keyed by URL, so this must replace that entry.
   */
  onRetry?(url: string): void;
  /** What the reader must be told about the borders changed (`failures.ts`). */
  onLoad?(load: BorderLoad): void;
  /**
   * The tiles MapLibre holds for `sourceId` now, or null if it cannot say. A failed tile it no longer
   * holds is out of view; MapLibre asks for it afresh when it comes back, so its mark can go.
   */
  heldTiles?(sourceId: string): TileKey[] | null;
}

interface Slot {
  era: Era;
  ids: PolityIds;
  year: number;
  lang: Lang;
  shown: boolean;
  /** The header, TileJSON or label file of this archive failed to load. */
  failed: boolean;
  /**
   * This archive replaces one whose failure the reader was told about: until it is shown, the reader
   * is still told the borders are not those of the date, so the notice does not flicker on each retry.
   */
  retried: boolean;
  /** Tiles that failed, by `tileKey`. */
  marks: Map<string, TileKey>;
}

/** A MapLibre tile, as its `error` and `sourcedata` events carry it. */
function canonical(tile: unknown): TileKey | null {
  const c = (tile as { tileID?: { canonical?: Partial<TileKey> } } | undefined)?.tileID?.canonical;
  return c && typeof c.z === 'number' && typeof c.x === 'number' && typeof c.y === 'number' ? { z: c.z, x: c.x, y: c.y } : null;
}

const LAYER_KEYS = ['fill', 'line', 'agg', 'label'] as const;

/** The archives on one map, keyed by era start. All map changes go through `apply` and the render event. */
export class EraCrossing {
  private readonly slots = new Map<number, Slot>();
  private wanted: Wanted = { target: null, prefetch: [] };
  /** When the target archive became wanted while hidden; null when it is shown. */
  private waitingSince: number | null = null;
  private idleSeen = false;
  /**
   * The shown archive while Retry loads a fresh copy of the same era (#12). It stays drawn, outside
   * `slots`, until the copy swaps in; then it goes.
   */
  private outgoing: Slot | null = null;
  private generation = 0;
  private load: BorderLoad = LOADED;
  private loadKey = JSON.stringify(LOADED);
  private lang: Lang;
  private readonly map: CrossingMap;
  private readonly layer: string;
  private readonly origin: string;
  private readonly hooks: CrossingHooks;
  private readonly now: () => number;

  constructor(map: CrossingMap, layer: string, origin: string, lang: Lang, hooks: CrossingHooks = {}, now: () => number = () => performance.now()) {
    this.map = map;
    this.layer = layer;
    this.origin = origin;
    this.lang = lang;
    this.hooks = hooks;
    this.now = now;
    map.on('render', this.onRender);
    map.on('idle', this.onIdle);
    map.on('error', this.onError);
    map.on('sourcedata', this.onSourceData);
  }

  /** The era whose archive is shown, if any. */
  shownEra(): Era | null {
    return this.shownSlot()?.era ?? null;
  }

  /** Every archive on the map: the slots, and the outgoing copy during a Retry. */
  private all(): Slot[] {
    return this.outgoing ? [...this.slots.values(), this.outgoing] : [...this.slots.values()];
  }

  /** Makes the map hold what `wanted` asks for. Swaps happen later, on a rendered frame. */
  apply(wanted: Wanted): void {
    this.wanted = wanted;
    const { target } = wanted;
    if (!target) {
      // No archive holds the date: nothing is drawn, at once. That is the truth, not a gap.
      const shown = this.shownSlot();
      if (shown) {
        this.hooks.onVisibleChange?.();
        this.remove(shown);
      }
      this.waitingSince = null;
    } else {
      let slot = this.slots.get(target.era.start);
      const out = this.outgoing?.era.start === target.era.start ? this.outgoing : null;
      if (!slot && out) {
        // Back in the era of a Retry whose copy was dropped: the drawn archive is the target again.
        this.outgoing = null;
        this.slots.set(out.era.start, out);
        slot = out;
      } else if (out && out.year !== target.year) {
        // The drawn archive of a Retry follows the date like the copy, never frozen at an old year (INV-3).
        this.hooks.onVisibleChange?.();
        this.setYear(out, target.year);
        this.hooks.onFilter?.();
      }
      // A hidden archive that failed is loaded again on each date change, so the crossing retries it.
      if (slot && slot.failed && !slot.shown) slot = this.reload(target);
      if (!slot) {
        slot = this.add(target);
      } else if (slot.year !== target.year) {
        if (slot.shown) this.hooks.onVisibleChange?.();
        this.setYear(slot, target.year);
        if (slot.shown) this.hooks.onFilter?.();
      }
      if (slot.shown) {
        this.waitingSince = null;
      } else {
        this.waitingSince ??= this.now();
        this.map.triggerRepaint(); // a loaded archive swaps on the next frame
      }
    }
    this.prune();
    this.report();
  }

  /**
   * Retry (design 3.6, "Retry"). A failed target archive is removed and added again. When the shown
   * archive is the target and has failed tiles, a fresh copy of it loads hidden beside it, under new
   * IDs, and swaps in like a crossing: the borders never blank, and the hatch stays until the swap.
   * MapLibre cannot reload a failed tile in place: `setUrl` leaves it waiting for good (6.21).
   */
  retry(): void {
    const { target } = this.wanted;
    const next = target && this.slots.get(target.era.start);
    if (target && next && next.failed && !next.shown) this.reload(target);
    const shown = this.shownSlot();
    if (target && shown && !this.outgoing && shown.era.start === target.era.start && shown.marks.size > 0) {
      this.slots.delete(shown.era.start);
      this.outgoing = shown;
      this.hooks.onRetry?.(polityTileUrl(shown.era.tiles!, this.origin).slice(PMTILES_SCHEME.length));
      this.add(target, ++this.generation);
      this.map.triggerRepaint();
    }
    this.report();
  }

  /** What the reader is currently told about the borders. */
  loadState(): BorderLoad {
    return this.load;
  }

  /** Replaces a failed hidden archive with a fresh one, after replacing its cached header. */
  private reload(target: EraYear): Slot {
    const old = this.slots.get(target.era.start);
    if (old) this.remove(old);
    this.hooks.onRetry?.(polityTileUrl(target.era.tiles!, this.origin).slice(PMTILES_SCHEME.length));
    // Beside the outgoing copy of the same era, the new one needs IDs of its own.
    const slot = this.add(target, this.outgoing?.era.start === target.era.start ? ++this.generation : 0);
    slot.retried = this.load.kind === 'stale' || this.load.kind === 'none';
    return slot;
  }

  /** The load state, from the target and the shown archive. Calls `onLoad` when it changed. */
  private report(): void {
    const { target } = this.wanted;
    const shown = this.shownSlot();
    const next = target ? this.slots.get(target.era.start) : undefined;
    const tiles = shown ? [...shown.marks.values()] : [];
    // A fresh copy of the shown era that failed is no stale state: the borders drawn are of the date.
    const sameEra = shown !== undefined && next !== undefined && shown.era.start === next.era.start && shown.year === next.year;
    let load: BorderLoad;
    if (next && !next.shown && (next.failed || next.retried) && !sameEra) load = shown ? { kind: 'stale', shownYear: shown.year, tiles } : { kind: 'none' };
    else load = tiles.length > 0 ? { kind: 'tiles', tiles } : LOADED;
    const key = JSON.stringify(load);
    if (key === this.loadKey) return;
    this.load = load;
    this.loadKey = key;
    this.hooks.onLoad?.(load);
  }

  /**
   * Adds the prefetched archives once the target is shown and the map has been idle once, so prefetch
   * never delays the first map or a crossing (design 3.9, "Critical data"). Then removes every hidden
   * archive that is neither the target nor prefetched. The shown one stays until a swap replaces it.
   */
  private prune(): void {
    const { target, prefetch } = this.wanted;
    const settled = this.idleSeen && target !== null && this.slots.get(target.era.start)?.shown === true;
    const ahead = settled ? prefetch : [];
    for (const p of ahead) if (!this.slots.has(p.era.start)) this.add(p);
    const keep = new Set([target?.era.start, ...ahead.map((p) => p.era.start)]);
    for (const s of [...this.slots.values()]) if (!s.shown && !keep.has(s.era.start)) this.remove(s);
  }

  /** Label text follows the language on every archive, shown or hidden. */
  setLang(lang: Lang): void {
    this.lang = lang;
    for (const s of this.all()) {
      if (s.lang === lang) continue;
      this.map.setLayoutProperty(s.ids.label, 'text-field', labelText(lang));
      s.lang = lang;
    }
  }

  /** Stops listening and removes every archive, so a new crossing can start on the same map. */
  dispose(): void {
    this.map.off('render', this.onRender);
    this.map.off('idle', this.onIdle);
    this.map.off('error', this.onError);
    this.map.off('sourcedata', this.onSourceData);
    for (const s of this.all()) this.remove(s);
  }

  private shownSlot(): Slot | undefined {
    return this.all().find((s) => s.shown);
  }

  /** Adds an archive, hidden. */
  private add({ era, year }: EraYear, generation = 0): Slot {
    const ids = polityIds(era.start, generation);
    const archive = { tiles: era.tiles!, labels: era.labels, layer: this.layer };
    for (const [id, source] of Object.entries(politySources(archive, this.origin, ids))) this.map.addSource(id, source);
    const { below, above } = polityLayers(archive, year, this.lang, ids, false);
    for (const l of below) this.map.addLayer(withVisibility(l, 'borders'), POLITY_FILL_BEFORE);
    // Under the shown labels: a hidden symbol still takes part in label collision, and the layer on
    // top places first, so hidden names never push shown ones off the map.
    const under = this.shownSlot()?.ids.label;
    for (const l of above) this.map.addLayer(withVisibility(l, 'borders'), under);
    const slot: Slot = { era, ids, year, lang: this.lang, shown: false, failed: false, retried: false, marks: new Map() };
    this.slots.set(era.start, slot);
    return slot;
  }

  private remove(slot: Slot): void {
    for (const k of LAYER_KEYS) if (this.map.getLayer(slot.ids[k])) this.map.removeLayer(slot.ids[k]);
    for (const id of [slot.ids.source, slot.ids.labels]) if (this.map.getSource(id)) this.map.removeSource(id);
    if (slot === this.outgoing) this.outgoing = null;
    else this.slots.delete(slot.era.start);
  }

  private setYear(slot: Slot, year: number): void {
    this.map.setFilter(slot.ids.fill, timeFilter(year, 0));
    this.map.setFilter(slot.ids.line, timeFilter(year, 0));
    this.map.setFilter(slot.ids.agg, timeFilter(year, 1));
    this.map.setFilter(slot.ids.label, labelFilter(year));
    slot.year = year;
  }

  private setShown(slot: Slot, shown: boolean): void {
    for (const k of LAYER_KEYS) {
      const [name, value] = SHOWN_OPACITY[k];
      this.map.setPaintProperty(slot.ids[k], name, shown ? value : 0);
    }
    slot.shown = shown;
  }

  /**
   * After each frame. MapLibre updates its sources before it draws, so by this event a new filter
   * or source has already marked its tiles as loading: `isSourceLoaded` cannot report the old state.
   */
  private readonly onRender = (): void => {
    const { target } = this.wanted;
    if (!target) return;
    const next = this.slots.get(target.era.start);
    if (!next || next.shown || next.year !== target.year) return;
    // MapLibre reports a source whose header or label file failed as loaded. Swapping it in would show
    // stipple for recorded polities (INV-3), so the old borders stay until a date change retries it.
    if (next.failed) return;
    if (!this.map.isSourceLoaded(next.ids.source) || !this.map.isSourceLoaded(next.ids.labels)) return;
    const old = this.shownSlot();
    this.hooks.onVisibleChange?.();
    // One synchronous turn, so MapLibre draws both opacity changes in the same frame.
    this.setShown(next, true);
    if (old) this.setShown(old, false);
    if (this.outgoing) this.remove(this.outgoing); // the copy Retry replaced
    for (const s of this.slots.values()) if (s !== next) this.map.moveLayer(s.ids.label, next.ids.label);
    // The event titles sit just under the shown name (`EventLayer.keepOnTop`). Moving them here, in the same turn,
    // leaves keepOnTop nothing to move on the styledata after the swap, so the swap costs one render, not two
    // (#186). keepOnTop still owns the order on every other style change (prefetch, language, first show).
    if (this.map.getLayer(EVENT_LABEL_LAYER)) this.map.moveLayer(EVENT_LABEL_LAYER, next.ids.label);
    const waited = this.waitingSince === null ? 0 : this.now() - this.waitingSince;
    this.waitingSince = null;
    this.hooks.onSwap?.(next.era, waited);
    this.prune();
    this.report();
  };

  /**
   * The first idle with an archive shown is the first map (design 3.9): prefetch may start after it.
   * At every idle, marks go for failed tiles MapLibre no longer holds (`heldTiles`).
   */
  private readonly onIdle = (): void => {
    let dropped = false;
    for (const s of this.all()) {
      if (s.marks.size === 0) continue;
      const held = this.hooks.heldTiles?.(s.ids.source);
      if (!held) continue;
      const keep = new Set(held.map(tileKey));
      for (const k of s.marks.keys()) if (!keep.has(k)) dropped = s.marks.delete(k) || dropped;
    }
    if (dropped) this.report();
    if (this.idleSeen || !this.shownSlot()) return;
    this.idleSeen = true;
    this.prune();
  };

  /**
   * A failed archive is one whose header, TileJSON or label file did not load: MapLibre fires that
   * error with no `tile`. It reports such a source as loaded with nothing in it, so the crossing must
   * not swap it in. A single failed tile (`ErrorEvent(err, {tile})`) does not mark the archive: the
   * rest of it is good, so it swaps in, and the tile is marked so the map hatches it (#12).
   */
  private readonly onError = (e?: unknown): void => {
    const { sourceId, error, tile } = (e ?? {}) as { sourceId?: unknown; error?: unknown; tile?: unknown };
    // A listener replaces MapLibre's own console report, so keep it. This is the app's only report.
    console.error(error ?? e);
    if (typeof sourceId !== 'string') return;
    for (const s of this.all()) {
      if (s.ids.source !== sourceId && s.ids.labels !== sourceId) continue;
      const key = s.ids.source === sourceId ? canonical(tile) : null;
      if (tile === undefined) s.failed = true;
      else if (key) s.marks.set(tileKey(key), key);
    }
    this.report();
  };

  /** A tile that loads clears its mark (MapLibre fires `sourcedata` with the tile). */
  private readonly onSourceData = (e?: unknown): void => {
    const { sourceId, tile } = (e ?? {}) as { sourceId?: unknown; tile?: unknown };
    const key = canonical(tile);
    if (typeof sourceId !== 'string' || !key) return;
    for (const s of this.all()) if (s.ids.source === sourceId && s.marks.delete(tileKey(key))) this.report();
  };
}
