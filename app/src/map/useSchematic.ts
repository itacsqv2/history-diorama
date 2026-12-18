import { useLayoutEffect } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { MODERN_LAND_LAYERS } from './paleoController';

/**
 * The schematic sphere (#201 part B, amended D2): from Earth's formation to 1 Ga no plate model claims continents,
 * so the map draws the sea alone. While `active`, today's land, lakes and rivers are hidden, in a layout effect so
 * the first deep-time frame is already a plain sphere; they come back when the renderer changes.
 */
export function useSchematicSphere(map: MapLibreMap | null, active: boolean): void {
  useLayoutEffect(() => {
    if (!map || !active) return;
    for (const id of MODERN_LAND_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'none');
    return () => {
      for (const id of MODERN_LAND_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'visible');
    };
  }, [map, active]);
}
