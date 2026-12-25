import { createContext, useEffect, useState } from 'react';
import { hashValue } from './hash';
import { changesOnly, urlWriter } from './writer';

/**
 * The map layers the reader turns on and off (#62, design 3.8), and the "verified only" filter (#156): the
 * `layers` part of the view state, kept in the hash as `l`.
 *
 * - `l` lists only the layers that differ from the default: `-<id>` turns a layer off, `<id>` turns on a
 *   layer whose default is off. Every map layer is on by default except `life` (the fossils, #203), `flows` (the voyages and monastic foundations, #270) and `roads` (the Roman roads, #270 PR 3), and
 *   `verified` is off, so a default view writes no `l`, and a link made before a layer existed still opens with that layer at its default.
 * - An ID this version does not know is ignored, so a link from a later version still opens.
 * - A malformed value (bad syntax, an empty entry, an ID named twice) is invalid as a whole: the page
 *   shows the default and removes `l`, as it removes a malformed `sel`.
 */

/** The toggles that show or hide MapLibre layers (`map/visibility.ts`). */
export const MAP_LAYER_IDS = ['borders', 'events', 'places', 'reference', 'life', 'flows', 'roads'] as const;
export type MapLayerId = (typeof MAP_LAYER_IDS)[number];

/**
 * Every entry of the menu and of `l`: the map layers, then `verified` (#156, design 3.3), which hides no
 * MapLibre layer but keeps only `reviewed` and `cross-checked` events on the map and in both lists.
 */
export const LAYER_IDS = [...MAP_LAYER_IDS, 'verified'] as const;
export type LayerId = (typeof LAYER_IDS)[number];
export type Layers = Readonly<Record<LayerId, boolean>>;

export const DEFAULT_LAYERS: Layers = { borders: true, events: true, places: true, reference: true, life: false, flows: false, roads: false, verified: false };

/**
 * Whether the borders are on, for the panels (#62 review S1). With borders hidden the map loads no polity
 * tile, so a polity's facts and a place's "In {polity}" cannot be read: the panels say the borders are
 * hidden instead of waiting or saying "none".
 */
export const BordersContext = createContext(true);

/** One entry: an optional `-` and an ID in the shape of the known ones. */
const ENTRY = /^-?[a-z][a-z0-9-]{0,31}$/;
/** More entries than any version will have layers is not a real link. */
const MAX_ENTRIES = 32;

/** The layers in `value`, or null when it is invalid. A null value (no `l`) is the default. */
export function parseLayers(value: string | null): Layers | null {
  if (value === null) return DEFAULT_LAYERS;
  const entries = value.split(',');
  if (entries.length > MAX_ENTRIES || !entries.every((e) => ENTRY.test(e))) return null;
  const ids = entries.map((e) => e.replace(/^-/, ''));
  if (new Set(ids).size !== ids.length) return null;
  const layers: Record<LayerId, boolean> = { ...DEFAULT_LAYERS };
  for (const entry of entries) {
    const id = entry.replace(/^-/, '');
    if ((LAYER_IDS as readonly string[]).includes(id)) layers[id as LayerId] = !entry.startsWith('-');
  }
  return layers;
}

/** `l` for `layers`: the layers that differ from the default, in `LAYER_IDS` order, or null when none do. */
export function encodeLayers(layers: Layers): string | null {
  const entries = LAYER_IDS.filter((id) => layers[id] !== DEFAULT_LAYERS[id]).map((id) => (layers[id] ? id : `-${id}`));
  return entries.length ? entries.join(',') : null;
}

/**
 * Whether the attribution credits the modern reference (ODbL): while the view shows it and the reader has
 * it on or the map still draws it. The credit appears with the request, before the first frame that draws
 * the reference, and leaves only once the map has drawn a frame without it (#62 review L1).
 */
export function referenceCredited(requested: Layers, drawn: Layers, shown: boolean): boolean {
  return shown && (requested.reference || drawn.reference);
}

export function sameLayers(a: Layers, b: Layers): boolean {
  return LAYER_IDS.every((id) => a[id] === b[id]);
}

/**
 * What the hash changing from `oldHash` to `hash` does to the layers (on load, `oldHash` is empty):
 * - `l` unchanged: nothing (`layers` null), so an edit of `t` alone never touches the layers;
 * - a valid `l`, or none: its layers;
 * - an invalid `l`: the default, and `l` is removed (`remove`).
 */
export function layersEdit(oldHash: string, hash: string): { layers: Layers | null; remove: boolean } {
  const value = hashValue(hash, 'l');
  if (oldHash !== '' && value === hashValue(oldHash, 'l')) return { layers: null, remove: false };
  const layers = parseLayers(value);
  return layers ? { layers, remove: false } : { layers: DEFAULT_LAYERS, remove: true };
}

/**
 * The layers on screen, from the hash on load and on each hand edit, written back as `l` when the reader
 * toggles one. Only `l` is ever written here, so a toggle never moves the map or the date (INV-1).
 */
export function useLayers(): [Layers, (id: LayerId, on: boolean) => void] {
  const [opened] = useState(() => layersEdit('', window.location.hash));
  const [layers, setLayers] = useState<Layers>(opened.layers ?? DEFAULT_LAYERS);
  const [write] = useState(() => changesOnly(encodeLayers(opened.layers ?? DEFAULT_LAYERS), (l: string | null) => urlWriter.set({ l })));
  useEffect(() => {
    if (opened.remove) urlWriter.set({ l: null });
  }, [opened]);
  useEffect(() => write(encodeLayers(layers)), [write, layers]);
  useEffect(() => {
    const onHash = (e: HashChangeEvent) => {
      const next = layersEdit(new URL(e.oldURL).hash, window.location.hash);
      if (next.layers) {
        const value = next.layers;
        setLayers((now) => (sameLayers(now, value) ? now : value));
      }
      if (next.remove) urlWriter.set({ l: null });
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const toggle = (id: LayerId, on: boolean) => setLayers((now) => (now[id] === on ? now : { ...now, [id]: on }));
  return [layers, toggle];
}
