import { useEffect, useLayoutEffect, useRef } from 'react';
import type { Layers, MapLayerId } from '../state/layers';
import { EVENT_LAYER_ORDER } from './events';
import { FAILED_LAYER } from './failures';
import { FLOW_PREFIX } from './flows';
import { FOSSIL_PREFIX } from './fossils';
import { ROAD_PREFIX } from './roads';
import { PLACE_LAYER_ORDER } from './places';
import { REFERENCE_PREFIX } from './reference';
import { setShownLayers } from './shown';
import { POLITY_LAYERS } from './style';

/**
 * Which reader layer (#62) a MapLibre layer belongs to, or null for one no toggle hides (the sea, the
 * land edge, lakes and rivers, the selected item's ring).
 *
 * Borders are every polity layer of every archive (`polity-fill@1500`, ...), the "no polity recorded"
 * stipple and the "not loaded" hatch: hiding the polities alone would leave the stipple, and land would
 * read as unrecorded. The selected polity's outline is drawn by the polity line layers, so it goes too.
 */
export function layerGroup(id: string): MapLayerId | null {
  if (id === 'land-unrecorded' || id === FAILED_LAYER) return 'borders';
  if (Object.values(POLITY_LAYERS).some((base) => id.startsWith(`${base}@`))) return 'borders';
  if (EVENT_LAYER_ORDER.includes(id)) return 'events';
  if (PLACE_LAYER_ORDER.includes(id)) return 'places';
  if (id.startsWith(REFERENCE_PREFIX)) return 'reference';
  if (id.startsWith(FOSSIL_PREFIX)) return 'life';
  if (id.startsWith(FLOW_PREFIX)) return 'flows';
  if (id.startsWith(ROAD_PREFIX)) return 'roads';
  return null;
}

/** The part of the MapLibre map the toggles use, so tests can pass a fake. */
export interface VisibilityMap {
  getLayersOrder(): string[];
  getLayoutProperty(id: string, name: string): unknown;
  setLayoutProperty(id: string, name: string, value: unknown): unknown;
  on(type: string, listener: () => void): unknown;
  off(type: string, listener: () => void): unknown;
  once(type: string, listener: () => void): unknown;
  triggerRepaint(): void;
}

/**
 * Brings the `visibility` of every layer on the map in line with `layers`. A hidden layer is `none`, so
 * MapLibre draws nothing and requests no tile for a source only hidden layers use. Layers already right
 * are left alone, so this costs a pass over the layer list when nothing changed.
 */
export function applyVisibility(map: VisibilityMap, layers: Layers): void {
  for (const id of map.getLayersOrder()) {
    const group = layerGroup(id);
    if (!group) continue;
    const want = layers[group] ? 'visible' : 'none';
    // A layer with no `visibility` set is visible.
    const now = map.getLayoutProperty(id, 'visibility') ?? 'visible';
    if (now !== want) map.setLayoutProperty(id, 'visibility', want);
  }
}

/**
 * Keeps the map's layers shown or hidden as the reader chose, in a layout effect, so the change is set
 * before the browser paints. Code that adds layers later (an era crossing, the place squares at zoom 11,
 * the modern reference at zoom 10) adds them through `withVisibility` (`shown.ts`); a `styledata` pass catches any
 * other. Once the map has drawn a frame with these layers, `onDrawn` is told: the OpenStreetMap credit
 * waits for it (#62 review L1). `lead` is false for the right map of compare mode (#158), whose layers are its own. The camera and the date are never touched (INV-1).
 */
export function useLayerVisibility(map: VisibilityMap | null, layers: Layers, onDrawn?: (layers: Layers) => void, lead = true): void {
  const drawn = useRef(onDrawn);
  const own = useRef(layers);
  useLayoutEffect(() => {
    own.current = layers;
    if (lead) setShownLayers(layers);
    drawn.current = onDrawn;
  });
  useEffect(() => {
    if (!map) return;
    const apply = () => applyVisibility(map, own.current);
    map.on('styledata', apply);
    return () => {
      map.off('styledata', apply);
    };
  }, [map]);
  useLayoutEffect(() => {
    if (!map) return;
    applyVisibility(map, layers);
    let live = true;
    map.once('render', () => live && drawn.current?.(layers));
    map.triggerRepaint();
    return () => {
      live = false;
    };
  }, [map, layers]);
}
