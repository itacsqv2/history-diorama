import type { LayerSpecification } from 'maplibre-gl';
import { DEFAULT_LAYERS, type Layers, type MapLayerId } from '../state/layers';

/**
 * The layers the reader has on (#62), as `visibility.ts` last applied them to the map. Apart from
 * `visibility.ts`, which imports the modules that add layers, so those modules can import this one. In compare mode
 * (#158) only the left map writes it; the toggles are the same for both, and each map's own `styledata` pass corrects
 * a layer added while the right map still lags the date.
 */
let current: Layers = DEFAULT_LAYERS;

export function setShownLayers(layers: Layers): void {
  current = layers;
}

/**
 * `layer` as it must be added while `group` is on or off (#62 review L2): hidden from its first frame, so
 * MapLibre requests no tile for it. A shown layer is returned unchanged.
 */
export function withVisibility<L extends LayerSpecification>(layer: L, group: MapLayerId): L {
  if (current[group]) return layer;
  return { ...layer, layout: { ...layer.layout, visibility: 'none' } };
}
