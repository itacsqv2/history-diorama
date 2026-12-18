import type { LayerSpecification, SourceSpecification } from 'maplibre-gl';
import { PRESENT } from '@diorama/time';
import { DATA_ROOT } from './eras';
import { REFERENCE_SLOT } from './style';

/**
 * The paleogeography slices (#201, design 2 "Deep time", 3.5). `paleo/index.json` lists one GeoJSON slice per
 * model and age: where today's coastlines sat, moved by a plate model (#200). The date picks the nearest
 * slice. A slice swap follows the era crossing (`crossing.ts`, #11): the next slice loads hidden, the old one
 * stays until it is loaded, and both change opacity in one turn, so no frame is empty.
 */
export const PALEO_INDEX_URL = `${DATA_ROOT}paleo/index.json`;

export interface Slice {
  ageMa: number;
  model: string;
  /** Path under `/data/`, such as `paleo/muller2019/5.json`. */
  path: string;
}

export interface PaleoModel {
  id: string;
  name: string;
  version: string;
  /** The youngest age the model covers, in Ma. */
  fromMa: number;
}

export interface PaleoIndex {
  /** Sorted by age, youngest first. */
  slices: readonly Slice[];
  models: ReadonlyMap<string, PaleoModel>;
  handoverMa: number;
}

const isPath = (v: unknown): v is string => typeof v === 'string' && /^[\w./-]+$/.test(v) && !v.startsWith('/') && !v.split('/').includes('..');
const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';

/** The index if `doc` has the documented shape, else null. */
export function parsePaleoIndex(doc: unknown): PaleoIndex | null {
  if (typeof doc !== 'object' || doc === null) return null;
  const { slices, models, handoverMa } = doc as Record<string, unknown>;
  if (!Array.isArray(slices) || !Array.isArray(models) || typeof handoverMa !== 'number') return null;
  const byId = new Map<string, PaleoModel>();
  for (const m of models as unknown[]) {
    if (typeof m !== 'object' || m === null) return null;
    const { id, name, version, fromMa } = m as Record<string, unknown>;
    if (!isText(id) || !isText(name) || !isText(version) || typeof fromMa !== 'number') return null;
    byId.set(id, { id, name, version, fromMa });
  }
  const out: Slice[] = [];
  for (const s of slices as unknown[]) {
    if (typeof s !== 'object' || s === null) return null;
    const { ageMa, model, path } = s as Record<string, unknown>;
    if (typeof ageMa !== 'number' || !Number.isFinite(ageMa) || ageMa < 0 || !isText(model) || !byId.has(model) || !isPath(path)) return null;
    out.push({ ageMa, model, path });
  }
  out.sort((a, b) => a.ageMa - b.ageMa);
  return { slices: out, models: byId, handoverMa };
}

export async function loadPaleoIndex(url: string = PALEO_INDEX_URL, fetchFn: typeof fetch = fetch): Promise<PaleoIndex> {
  const response = await fetchFn(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const index = parsePaleoIndex(await response.json());
  if (!index) throw new Error(`${url}: not a paleogeography index`);
  return index;
}

/** The age in millions of years before `PRESENT` of the astronomical year `t`. */
export function ageMaAt(t: number): number {
  return (PRESENT - t) / 1e6;
}

/**
 * The slice nearest the date; the older one on a tie. Between the models there is no slice for 251 to 259 Ma:
 * 251 to 254 Ma shows Müller 250 and 255 to 259 Ma shows Merdith 260 (255 is a tie, so the older slice wins; owner decision, design 3.5). Null for
 * an index without slices or a date that is not a number.
 */
export function sliceAt(index: PaleoIndex, t: number): Slice | null {
  const age = ageMaAt(t);
  if (Number.isNaN(age)) return null;
  let best: Slice | null = null;
  for (const s of index.slices) {
    if (!best || Math.abs(s.ageMa - age) < Math.abs(best.ageMa - age) || (Math.abs(s.ageMa - age) === Math.abs(best.ageMa - age) && s.ageMa > best.ageMa)) best = s;
  }
  return best;
}

/** What the map should hold at a date. */
export interface WantedSlices {
  target: Slice | null;
  /** The slices on either side of the target, loaded hidden once the target is shown. */
  prefetch: Slice[];
}

export function wantedSlices(index: PaleoIndex, t: number): WantedSlices {
  const target = sliceAt(index, t);
  if (!target) return { target: null, prefetch: [] };
  const i = index.slices.indexOf(target);
  return { target, prefetch: [index.slices[i - 1], index.slices[i + 1]].filter((s): s is Slice => s !== undefined) };
}

/** A short key that changes exactly when `wanted` asks the map for something different. */
export function wantedSlicesKey(w: WantedSlices): string {
  return [w.target?.path ?? '-', ...w.prefetch.map((s) => s.path)].join(' ');
}

export const PALEO_LAND = '#ddd6c1';
export const PALEO_EDGE = '#9aa9a8';

export interface SliceIds {
  source: string;
  fill: string;
  line: string;
}

/**
 * The ids of a slice's source and layers. `generation` is 0 for a slice added the first time and counts up each time
 * a slice is loaded again after a failure, so a late error event from the old source never marks the new one.
 */
export function sliceIds(slice: Slice, generation = 0): SliceIds {
  const key = `${slice.model}-${slice.ageMa}${generation > 0 ? `~${generation}` : ''}`;
  return { source: `paleo@${key}`, fill: `paleo-fill@${key}`, line: `paleo-line@${key}` };
}

/** The layers of a hidden slice: opacity 0 until the swap. */
export function sliceLayers(ids: SliceIds): LayerSpecification[] {
  return [
    { id: ids.fill, type: 'fill', source: ids.source, paint: { 'fill-color': PALEO_LAND, 'fill-opacity': 0 } },
    { id: ids.line, type: 'line', source: ids.source, paint: { 'line-color': PALEO_EDGE, 'line-width': 0.6, 'line-opacity': 0 } },
  ];
}

/** What the reader must be told: nothing, or that the slice on screen is not the one of the date. */
export type PaleoLoad = { kind: 'ok' } | { kind: 'stale'; shown: Slice } | { kind: 'none' };

type SwapEvent = 'render' | 'idle' | 'error';

/** The part of MapLibre's `Map` the swap uses. */
export interface SliceMap {
  addSource(id: string, source: SourceSpecification): unknown;
  removeSource(id: string): unknown;
  getSource(id: string): unknown;
  addLayer(layer: LayerSpecification, before?: string): unknown;
  removeLayer(id: string): unknown;
  getLayer(id: string): unknown;
  setPaintProperty(id: string, name: string, value: unknown): unknown;
  isSourceLoaded(id: string): boolean;
  on(type: SwapEvent, listener: (e?: unknown) => void): unknown;
  off(type: SwapEvent, listener: (e?: unknown) => void): unknown;
  triggerRepaint(): void;
}

export interface SwapHooks {
  /** The slice on screen changed (null: none is drawn). */
  onShown?(slice: Slice | null): void;
  onLoad?(load: PaleoLoad): void;
  /** Called before the visible swap, for the perf samples. */
  onSwap?(slice: Slice, waitMs: number): void;
}

interface Slot {
  slice: Slice;
  ids: SliceIds;
  shown: boolean;
  failed: boolean;
}

/** The slices on one map. All map changes go through `apply` and the render event. */
export class SliceSwap {
  private readonly slots = new Map<string, Slot>();
  private readonly generations = new Map<string, number>();
  private wanted: WantedSlices = { target: null, prefetch: [] };
  private waitingSince: number | null = null;
  private idleSeen = false;
  private load: PaleoLoad = { kind: 'ok' };
  private loadKey = '{"kind":"ok"}';

  private readonly map: SliceMap;
  private readonly origin: string;
  private readonly hooks: SwapHooks;
  private readonly now: () => number;

  constructor(map: SliceMap, origin: string, hooks: SwapHooks = {}, now: () => number = () => performance.now()) {
    this.map = map;
    this.origin = origin;
    this.hooks = hooks;
    this.now = now;
    map.on('render', this.onRender);
    map.on('idle', this.onIdle);
    map.on('error', this.onError);
  }

  shownSlice(): Slice | null {
    for (const s of this.slots.values()) if (s.shown) return s.slice;
    return null;
  }

  private shownSlot(): Slot | null {
    for (const s of this.slots.values()) if (s.shown) return s;
    return null;
  }

  apply(wanted: WantedSlices): void {
    this.wanted = wanted;
    const { target } = wanted;
    if (!target) {
      // The date is outside the slices: nothing is drawn, at once.
      const had = this.shownSlot();
      for (const s of [...this.slots.values()]) this.remove(s);
      this.waitingSince = null;
      if (had) this.hooks.onShown?.(null);
    } else {
      let slot = this.slots.get(target.path);
      // A hidden slice that failed loads again on each date change.
      if (slot?.failed && !slot.shown) {
        this.remove(slot);
        slot = this.add(target, true);
      }
      slot ??= this.add(target);
      if (slot.shown) this.waitingSince = null;
      else {
        this.waitingSince ??= this.now();
        this.map.triggerRepaint();
      }
    }
    this.prune();
    this.report();
  }

  /** Retry: the failed target loads again. */
  retry(): void {
    const { target } = this.wanted;
    const slot = target && this.slots.get(target.path);
    if (target && slot && slot.failed && !slot.shown) {
      this.remove(slot);
      this.add(target, true);
      this.waitingSince = this.now();
      this.map.triggerRepaint();
    }
    this.report();
  }

  dispose(): void {
    this.map.off('render', this.onRender);
    this.map.off('idle', this.onIdle);
    this.map.off('error', this.onError);
    for (const s of [...this.slots.values()]) this.remove(s);
  }

  private add(slice: Slice, reload = false): Slot {
    const generation = reload ? (this.generations.get(slice.path) ?? 0) + 1 : (this.generations.get(slice.path) ?? 0);
    this.generations.set(slice.path, generation);
    const ids = sliceIds(slice, generation);
    const slot: Slot = { slice, ids, shown: false, failed: false };
    this.slots.set(slice.path, slot);
    this.map.addSource(ids.source, { type: 'geojson', data: `${this.origin}${DATA_ROOT}${slice.path}` });
    const before = this.map.getLayer(REFERENCE_SLOT) ? REFERENCE_SLOT : undefined;
    for (const layer of sliceLayers(ids)) this.map.addLayer(layer, before);
    return slot;
  }

  private remove(slot: Slot): void {
    for (const id of [slot.ids.line, slot.ids.fill]) if (this.map.getLayer(id)) this.map.removeLayer(id);
    if (this.map.getSource(slot.ids.source)) this.map.removeSource(slot.ids.source);
    this.slots.delete(slot.slice.path);
  }

  /** Adds the neighbours once the target is shown and the map has been idle; drops every other hidden slice. */
  private prune(): void {
    const { target, prefetch } = this.wanted;
    const settled = this.idleSeen && target !== null && this.slots.get(target.path)?.shown === true;
    const ahead = settled ? prefetch : [];
    for (const p of ahead) if (!this.slots.has(p.path)) this.add(p);
    const keep = new Set([target?.path, ...ahead.map((p) => p.path)]);
    for (const s of [...this.slots.values()]) if (!s.shown && !keep.has(s.slice.path)) this.remove(s);
  }

  private report(): void {
    const { target } = this.wanted;
    const shown = this.shownSlot();
    const next = target ? this.slots.get(target.path) : undefined;
    let load: PaleoLoad = { kind: 'ok' };
    if (next && !next.shown && next.failed) load = shown ? { kind: 'stale', shown: shown.slice } : { kind: 'none' };
    const key = JSON.stringify(load);
    if (key === this.loadKey) return;
    this.load = load;
    this.loadKey = key;
    this.hooks.onLoad?.(load);
  }

  loadState(): PaleoLoad {
    return this.load;
  }

  /** On a rendered frame: if the target is loaded and hidden, swap it in. Both opacities change in this turn. */
  private readonly onRender = (): void => {
    const { target } = this.wanted;
    if (!target) return;
    const next = this.slots.get(target.path);
    if (!next || next.shown || next.failed || !this.map.isSourceLoaded(next.ids.source)) return;
    const old = this.shownSlot();
    if (old) {
      this.map.setPaintProperty(old.ids.fill, 'fill-opacity', 0);
      this.map.setPaintProperty(old.ids.line, 'line-opacity', 0);
      old.shown = false;
    }
    this.map.setPaintProperty(next.ids.fill, 'fill-opacity', 1);
    this.map.setPaintProperty(next.ids.line, 'line-opacity', 1);
    next.shown = true;
    this.hooks.onSwap?.(next.slice, this.waitingSince === null ? 0 : this.now() - this.waitingSince);
    this.waitingSince = null;
    this.hooks.onShown?.(next.slice);
    this.prune();
    this.report();
  };

  private readonly onIdle = (): void => {
    this.idleSeen = true;
    this.prune();
  };

  private readonly onError = (e?: unknown): void => {
    const id = (e as { sourceId?: unknown } | undefined)?.sourceId;
    if (typeof id !== 'string') return;
    for (const s of this.slots.values()) {
      if (s.ids.source !== id || s.failed) continue;
      s.failed = true;
      this.report();
    }
  };
}
