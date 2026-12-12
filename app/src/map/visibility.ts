import { useEffect, useLayoutEffect, useRef } from 'react';
import type { LayerId, Layers } from '../state/layers';
import { EVENT_LAYER_ORDER } from './events';
import { FAILED_LAYER } from './failures';
import { PLACE_LAYER_ORDER } from './places';
import { REFERENCE_PREFIX } from './reference';
import { POLITY_LAYERS } from './style';

/**
 * Which reader layer (#62) a MapLibre layer belongs to, or null for one no toggle hides (the sea, the
 * land edge, lakes and rivers, the selected item's ring).
 *
 * Borders are every polity layer of every archive (`polity-fill@1500`, ...), the "no polity recorded"
 * stipple and the "not loaded" hatch: hiding the polities alone would leave the stipple, and land would
 * read as unrecorded. The selected polity's outline is drawn by the polity line layers, so it goes too.
 */
export function layerGroup(id: string): LayerId | null {
  if (id === 'land-unrecorded' || id === FAILED_LAYER) return 'borders';
  if (Object.values(POLITY_LAYERS).some((base) => id.startsWith(`${base}@`))) return 'borders';
  if (EVENT_LAYER_ORDER.includes(id)) return 'events';
  if (PLACE_LAYER_ORDER.includes(id)) return 'places';
  if (id.startsWith(REFERENCE_PREFIX)) return 'reference';
  return null;
}

/** The part of the MapLibre map the toggles use, so tests can pass a fake. */
export interface VisibilityMap {
  getLayersOrder(): string[];
  getLayoutProperty(id: string, name: string): unknown;
  setLayoutProperty(id: string, name: string, value: unknown): unknown;
  on(type: string, listener: () => void): unknown;
  off(type: string, listener: () => void): unknown;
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
 * Keeps the map's layers shown or hidden as the reader chose. Layers added later (an era crossing, the
 * place squares at zoom 11, the modern reference at zoom 10) follow on the `styledata` event their
 * `addLayer` fires, before they are drawn. The camera and the date are never touched (INV-1).
 */
export function useLayerVisibility(map: VisibilityMap | null, layers: Layers): void {
  const current = useRef(layers);
  useLayoutEffect(() => {
    current.current = layers;
  });
  useEffect(() => {
    if (!map) return;
    const apply = () => applyVisibility(map, current.current);
    map.on('styledata', apply);
    return () => {
      map.off('styledata', apply);
    };
  }, [map]);
  useEffect(() => {
    if (map) applyVisibility(map, layers);
  }, [map, layers]);
}
