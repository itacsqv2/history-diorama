import { useLayoutEffect } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { RendererId } from './renderers';

/** The modern land and water layers that the paleogeography and schematic renderers hide: today's geography is not theirs. */
export const MODERN_LAND_LAYERS = ['land-edge', 'lakes', 'rivers'] as const;

/** True where today's land, lakes and rivers must not show: the reconstruction (#201 part A) and the plain sphere (part B). */
export function hidesModernLand(renderer: RendererId): boolean {
  return renderer === 'paleogeography' || renderer === 'schematic';
}

export interface LandMap {
  getLayer(id: string): unknown;
  setLayoutProperty(id: string, name: string, value: unknown): unknown;
}

/** Writes the visibility of the modern land layers for `renderer`. The only writer of these layers. */
export function applyModernLand(map: LandMap, renderer: RendererId): void {
  const value = hidesModernLand(renderer) ? 'none' : 'visible';
  for (const id of MODERN_LAND_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', value);
}

/**
 * Keeps the modern land in step with the renderer. One effect owns these layers, so the result depends on the
 * renderer alone and not on which hook ran last. It is a layout effect: the first deep-time frame is already
 * free of today's land.
 */
export function useModernLand(map: MapLibreMap | null, renderer: RendererId): void {
  useLayoutEffect(() => {
    if (map) applyModernLand(map, renderer);
  }, [map, renderer]);
}
