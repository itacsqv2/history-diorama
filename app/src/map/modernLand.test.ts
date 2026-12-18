import { describe, expect, it } from 'vitest';
import { MODERN_LAND_LAYERS, applyModernLand, hidesModernLand, type LandMap } from './modernLand';
import type { RendererId } from './renderers';

class FakeMap implements LandMap {
  visibility = new Map<string, unknown>();
  getLayer() {
    return {};
  }
  setLayoutProperty(id: string, name: string, value: unknown) {
    this.visibility.set(`${id}/${name}`, value);
  }
  all(): unknown[] {
    return MODERN_LAND_LAYERS.map((id) => this.visibility.get(`${id}/visibility`));
  }
}

describe('the modern land layers', () => {
  it('hide for the reconstruction and the sphere only', () => {
    const ids: RendererId[] = ['political', 'prehistory', 'paleogeography', 'schematic', 'placeholder'];
    expect(ids.filter(hidesModernLand)).toEqual(['paleogeography', 'schematic']);
  });

  it('follow the renderer alone, whatever the order of the steps', () => {
    const map = new FakeMap();
    const seen: unknown[][] = [];
    for (const r of ['paleogeography', 'schematic', 'paleogeography', 'political'] as const) {
      applyModernLand(map, r);
      seen.push(map.all());
    }
    const none = MODERN_LAND_LAYERS.map(() => 'none');
    expect(seen).toEqual([none, none, none, MODERN_LAND_LAYERS.map(() => 'visible')]);
  });

  it('skip a layer the style does not have', () => {
    const map = new FakeMap();
    map.getLayer = () => undefined as never;
    applyModernLand(map, 'schematic');
    expect(map.visibility.size).toBe(0);
  });
});
