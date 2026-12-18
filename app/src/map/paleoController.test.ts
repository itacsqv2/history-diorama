import { describe, expect, it, vi } from 'vitest';
import type { LayerSpecification } from 'maplibre-gl';
import { PRESENT } from '@diorama/time';
import { parsePaleoIndex, sliceIds, type PaleoIndex } from './paleo';
import { EMPTY_SNAPSHOT, MODERN_LAND_LAYERS, PaleoController, type PaleoMap, type PaleoSnapshot } from './paleoController';

const INDEX: PaleoIndex = parsePaleoIndex({
  handoverMa: 250,
  models: [{ fromMa: 0, id: 'muller2019', name: 'Müller et al. 2019', version: 'v3.0' }],
  slices: [
    { ageMa: 0, model: 'muller2019', path: 'paleo/muller2019/0.json' },
    { ageMa: 5, model: 'muller2019', path: 'paleo/muller2019/5.json' },
  ],
})!;
const at = (ma: number) => PRESENT - ma * 1e6;

/** A map with the modern layers, sources that load when told, and a log of what is drawn. */
class FakeMap implements PaleoMap {
  layers: LayerSpecification[] = [...MODERN_LAND_LAYERS, 'reference-slot'].map((id) => ({ id, type: 'background' }) as LayerSpecification);
  visibility = new Map<string, unknown>();
  sources = new Set<string>();
  loaded = new Set<string>();
  paint = new Map<string, unknown>();
  handlers = new Map<string, Set<(e?: unknown) => void>>();
  addSource(id: string) {
    this.sources.add(id);
  }
  removeSource(id: string) {
    this.sources.delete(id);
  }
  getSource(id: string) {
    return this.sources.has(id) ? {} : undefined;
  }
  addLayer(layer: LayerSpecification) {
    this.layers.push(layer);
    for (const [k, v] of Object.entries((layer as { paint?: Record<string, unknown> }).paint ?? {})) this.paint.set(`${layer.id}/${k}`, v);
  }
  removeLayer(id: string) {
    this.layers = this.layers.filter((l) => l.id !== id);
  }
  getLayer(id: string) {
    return this.layers.find((l) => l.id === id);
  }
  setPaintProperty(id: string, name: string, value: unknown) {
    this.paint.set(`${id}/${name}`, value);
  }
  setLayoutProperty(id: string, name: string, value: unknown) {
    this.visibility.set(`${id}/${name}`, value);
  }
  isSourceLoaded(id: string) {
    return this.loaded.has(id);
  }
  on(type: string, fn: (e?: unknown) => void) {
    (this.handlers.get(type) ?? this.handlers.set(type, new Set()).get(type)!).add(fn);
  }
  off(type: string, fn: (e?: unknown) => void) {
    this.handlers.get(type)?.delete(fn);
  }
  triggerRepaint() {}
  fire(type: string, e?: unknown) {
    for (const fn of [...(this.handlers.get(type) ?? [])]) fn(e);
  }
  land(id: string) {
    return this.visibility.get(`${id}/visibility`);
  }
}

/** A controller on a map, an index load the test settles by hand, and an immediate throttle. */
function setup() {
  const map = new FakeMap();
  const snapshots: PaleoSnapshot[] = [];
  const loads: { resolve(i: PaleoIndex): void; reject(e: Error): void }[] = [];
  const loadIndex = vi.fn(() => new Promise<PaleoIndex>((resolve, reject) => loads.push({ resolve, reject })));
  const controller = new PaleoController(map, {
    origin: 'http://x',
    loadIndex,
    schedule: (apply) => ({ push: () => apply(), cancel: () => {} }),
    onChange: (s) => snapshots.push(s),
  });
  const last = () => snapshots.at(-1) ?? EMPTY_SNAPSHOT;
  return { map, controller, loadIndex, loads, last };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('PaleoController: the paleogeography renderer on one map (#201)', () => {
  it('loads the index only once the renderer is active', () => {
    const { controller, loadIndex } = setup();
    controller.setDate(at(5));
    expect(loadIndex).not.toHaveBeenCalled();
    controller.setActive(true);
    expect(loadIndex).toHaveBeenCalledTimes(1);
    controller.setActive(true);
    expect(loadIndex).toHaveBeenCalledTimes(1);
  });

  it('hides the modern land while active and restores it on a renderer switch, disposing the slices', async () => {
    const { map, controller, loads, last } = setup();
    controller.setDate(at(5));
    controller.setActive(true);
    for (const id of MODERN_LAND_LAYERS) expect(map.land(id)).toBe('none');
    loads[0]!.resolve(INDEX);
    await flush();
    expect([...map.sources]).toEqual([sliceIds(INDEX.slices[1]!).source]);
    map.loaded.add(sliceIds(INDEX.slices[1]!).source);
    map.fire('render');
    expect(last().shown).toEqual(INDEX.slices[1]);
    controller.setActive(false);
    for (const id of MODERN_LAND_LAYERS) expect(map.land(id)).toBe('visible');
    expect([...map.sources]).toEqual([]);
    expect(map.layers.map((l) => l.id)).toEqual([...MODERN_LAND_LAYERS, 'reference-slot']);
    expect(last()).toMatchObject({ shown: null, load: { kind: 'ok' } });
    expect([...map.handlers.values()].every((h) => h.size === 0)).toBe(true);
  });

  it('says no reconstruction when the index fails, and clears that when the index loads', async () => {
    const { controller, loads, last, loadIndex } = setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    controller.setDate(at(5));
    controller.setActive(true);
    loads[0]!.reject(new Error('HTTP 500'));
    await flush();
    expect(last()).toMatchObject({ indexFailed: true, load: { kind: 'none' }, index: null });
    controller.retry();
    expect(loadIndex).toHaveBeenCalledTimes(2);
    expect(last().indexFailed).toBe(false);
    loads[1]!.resolve(INDEX);
    await flush();
    expect(last()).toMatchObject({ indexFailed: false, load: { kind: 'ok' }, index: INDEX });
  });

  it('keeps no stale failure after leaving the renderer and coming back (the index loads on the way back)', async () => {
    const { map, controller, loads, last } = setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    controller.setDate(at(5));
    controller.setActive(true);
    loads[0]!.reject(new Error('offline'));
    await flush();
    expect(last().indexFailed).toBe(true);
    controller.setActive(false);
    controller.setActive(true); // back in deep time: the index is asked for again
    loads[1]!.resolve(INDEX);
    await flush();
    expect(last().indexFailed).toBe(false);
    expect(last().load).toEqual({ kind: 'ok' });
    map.loaded.add(sliceIds(INDEX.slices[1]!).source);
    map.fire('render');
    expect(last()).toMatchObject({ shown: INDEX.slices[1], indexFailed: false, load: { kind: 'ok' } });
  });

  it('follows the date to the nearest slice and retries a failed slice', async () => {
    const { map, controller, loads, last } = setup();
    controller.setDate(at(0));
    controller.setActive(true);
    loads[0]!.resolve(INDEX);
    await flush();
    map.loaded.add(sliceIds(INDEX.slices[0]!).source);
    map.fire('render');
    expect(last().shown).toEqual(INDEX.slices[0]);
    controller.setDate(at(4));
    map.fire('error', { sourceId: sliceIds(INDEX.slices[1]!).source });
    expect(last().load).toEqual({ kind: 'stale', shown: INDEX.slices[0] });
    controller.retry();
    map.loaded.add(sliceIds(INDEX.slices[1]!, 1).source);
    map.fire('render');
    expect(last()).toMatchObject({ shown: INDEX.slices[1], load: { kind: 'ok' } });
  });

  it('draws nothing for a date outside every slice', async () => {
    const { map, controller, loads } = setup();
    controller.setDate(Number.NaN);
    controller.setActive(true);
    loads[0]!.resolve(INDEX);
    await flush();
    expect([...map.sources]).toEqual([]);
  });
});
