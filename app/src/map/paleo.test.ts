import { describe, expect, it, vi } from 'vitest';
import type { LayerSpecification } from 'maplibre-gl';
import { PRESENT } from '@diorama/time';
import { parsePaleoIndex, sliceAt, sliceIds, SliceSwap, wantedSlices, wantedSlicesKey, type SliceMap } from './paleo';

/** The fixture build's `paleo/index.json`: Müller 0, 5, 10 Ma and Merdith 260, 270 Ma. */
const DOC = {
  handoverMa: 250,
  kind: 'PaleoIndex',
  models: [
    { fromMa: 0, id: 'muller2019', kind: 'reconstructed present-day coastlines', name: 'Müller et al. 2019', sourceId: 'src:gplates-muller2019', toMa: 10, version: 'v3.0' },
    { fromMa: 260, id: 'merdith2021', kind: 'reconstructed present-day coastlines', name: 'Merdith et al. 2021', sourceId: 'src:gplates-merdith2021', toMa: 270, version: 'v1.2.4' },
  ],
  schemaVersion: 1,
  slices: [
    { ageMa: 0, bytes: 1, model: 'muller2019', path: 'paleo/muller2019/0.json' },
    { ageMa: 5, bytes: 1, model: 'muller2019', path: 'paleo/muller2019/5.json' },
    { ageMa: 10, bytes: 1, model: 'muller2019', path: 'paleo/muller2019/10.json' },
    { ageMa: 260, bytes: 1, model: 'merdith2021', path: 'paleo/merdith2021/260.json' },
    { ageMa: 270, bytes: 1, model: 'merdith2021', path: 'paleo/merdith2021/270.json' },
  ],
};
const INDEX = parsePaleoIndex(DOC)!;
const at = (ageMa: number) => PRESENT - ageMa * 1e6;
const age = (t: number) => sliceAt(INDEX, t)?.ageMa;

describe('parsePaleoIndex', () => {
  it('reads the real index shape and sorts slices by age', () => {
    expect(INDEX.slices.map((s) => s.ageMa)).toEqual([0, 5, 10, 260, 270]);
    expect(INDEX.models.get('muller2019')).toMatchObject({ name: 'Müller et al. 2019', version: 'v3.0', fromMa: 0 });
    expect(INDEX.handoverMa).toBe(250);
    expect(parsePaleoIndex({ ...DOC, slices: [...DOC.slices].reverse() })!.slices[0]!.ageMa).toBe(0);
  });

  it('rejects a wrong shape', () => {
    expect(parsePaleoIndex(null)).toBeNull();
    expect(parsePaleoIndex({ ...DOC, slices: 'x' })).toBeNull();
    expect(parsePaleoIndex({ ...DOC, handoverMa: '250' })).toBeNull();
    expect(parsePaleoIndex({ ...DOC, slices: [{ ageMa: 5, model: 'nobody', path: 'paleo/x/5.json' }] })).toBeNull();
    expect(parsePaleoIndex({ ...DOC, slices: [{ ageMa: 5, model: 'muller2019', path: '../5.json' }] })).toBeNull();
    expect(parsePaleoIndex({ ...DOC, slices: [{ ageMa: -1, model: 'muller2019', path: 'paleo/x/5.json' }] })).toBeNull();
    expect(parsePaleoIndex({ ...DOC, models: [{ id: 'muller2019', name: 'M', version: 'v' }] })).toBeNull();
  });
});

describe('sliceAt: the nearest slice, the older one on a tie (design 3.5)', () => {
  it('picks the nearest', () => {
    expect(age(at(0))).toBe(0);
    expect(age(at(2.4))).toBe(0);
    expect(age(at(2.6))).toBe(5);
    expect(age(at(7.4))).toBe(5);
    expect(age(at(7.6))).toBe(10);
    expect(age(at(100))).toBe(10);
  });

  it('takes the older slice on an exact tie', () => {
    expect(age(at(2.5))).toBe(5);
    expect(age(at(7.5))).toBe(10);
    expect(age(at(265))).toBe(270);
  });

  it('shows Müller 250 for 251 to 254 Ma and Merdith 260 for 255 to 259 Ma (the handover gap; 255 is a tie)', () => {
    const real = parsePaleoIndex({
      ...DOC,
      slices: [...DOC.slices, { ageMa: 245, model: 'muller2019', path: 'paleo/muller2019/245.json' }, { ageMa: 250, model: 'muller2019', path: 'paleo/muller2019/250.json' }],
    })!;
    const model = (ma: number) => sliceAt(real, at(ma))!.model + sliceAt(real, at(ma))!.ageMa;
    expect(model(251)).toBe('muller2019250');
    expect(model(254.9)).toBe('muller2019250');
    expect(model(254)).toBe('muller2019250');
    expect(model(255)).toBe('merdith2021260'); // the tie goes to the older slice
    expect(model(259)).toBe('merdith2021260');
  });

  it('reaches the youngest slice for the dates down to 300 ka and beyond, and the oldest for 1 Ga', () => {
    expect(age(at(0.3))).toBe(0);
    expect(age(2026)).toBe(0);
    expect(age(at(1000))).toBe(270);
  });

  it('copes with an empty index and with NaN', () => {
    expect(sliceAt({ ...INDEX, slices: [] }, 1500)).toBeNull();
    expect(sliceAt(INDEX, Number.NaN)).toBeNull();
  });
});

describe('wantedSlices', () => {
  const paths = (w: ReturnType<typeof wantedSlices>) => [w.target?.ageMa, ...w.prefetch.map((s) => s.ageMa)];
  it('wants the target and both neighbours', () => {
    expect(paths(wantedSlices(INDEX, at(5)))).toEqual([5, 0, 10]);
    expect(paths(wantedSlices(INDEX, at(0)))).toEqual([0, 5]);
    expect(paths(wantedSlices(INDEX, at(270)))).toEqual([270, 260]);
  });

  it('changes key only when the nearest slice changes', () => {
    expect(wantedSlicesKey(wantedSlices(INDEX, at(4)))).toBe(wantedSlicesKey(wantedSlices(INDEX, at(6))));
    expect(wantedSlicesKey(wantedSlices(INDEX, at(7)))).not.toBe(wantedSlicesKey(wantedSlices(INDEX, at(8))));
    expect(wantedSlices({ ...INDEX, slices: [] }, 1500)).toEqual({ target: null, prefetch: [] });
  });
});

/** A map that loads sources when told and records opacities. */
class FakeMap implements SliceMap {
  layers: LayerSpecification[] = [{ id: 'reference-slot', type: 'background' } as LayerSpecification];
  sources = new Set<string>();
  loaded = new Set<string>();
  paint = new Map<string, unknown>();
  handlers = new Map<string, Set<(e?: unknown) => void>>();
  repaints = 0;
  addSource(id: string) {
    this.sources.add(id);
  }
  removeSource(id: string) {
    this.sources.delete(id);
    this.loaded.delete(id);
  }
  getSource(id: string) {
    return this.sources.has(id) ? {} : undefined;
  }
  addLayer(layer: LayerSpecification) {
    this.layers.push(layer);
    const p = (layer as { paint?: Record<string, unknown> }).paint ?? {};
    for (const [k, v] of Object.entries(p)) this.paint.set(`${layer.id}/${k}`, v);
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
  isSourceLoaded(id: string) {
    return this.loaded.has(id);
  }
  on(type: string, fn: (e?: unknown) => void) {
    (this.handlers.get(type) ?? this.handlers.set(type, new Set()).get(type)!).add(fn);
  }
  off(type: string, fn: (e?: unknown) => void) {
    this.handlers.get(type)?.delete(fn);
  }
  triggerRepaint() {
    this.repaints++;
  }
  fire(type: string, e?: unknown) {
    for (const fn of [...(this.handlers.get(type) ?? [])]) fn(e);
  }
  opacity(ageMa: number, model = 'muller2019') {
    return this.paint.get(`${sliceIds({ ageMa, model, path: '' }).fill}/fill-opacity`);
  }
  /** Slices drawn at opacity 1. */
  drawn(): string[] {
    return this.layers.filter((l) => l.type === 'fill' && this.paint.get(`${l.id}/fill-opacity`) === 1).map((l) => l.id);
  }
}

const sliceOf = (ageMa: number) => INDEX.slices.find((s) => s.ageMa === ageMa)!;
const want = (ageMa: number) => wantedSlices(INDEX, at(ageMa));

describe('SliceSwap: no frame is empty or draws two slices', () => {
  it('draws nothing until the first slice is loaded, then shows it', () => {
    const map = new FakeMap();
    const onShown = vi.fn();
    const swap = new SliceSwap(map, 'http://x', { onShown });
    swap.apply(want(5));
    expect(map.drawn()).toEqual([]);
    expect(map.opacity(5)).toBe(0);
    map.fire('render');
    expect(onShown).not.toHaveBeenCalled(); // not loaded yet
    map.loaded.add(sliceIds(sliceOf(5)).source);
    map.fire('render');
    expect(map.drawn()).toEqual([sliceIds(sliceOf(5)).fill]);
    expect(onShown).toHaveBeenCalledWith(sliceOf(5));
  });

  it('keeps the old slice until the new one is loaded, then swaps both opacities in one render', () => {
    const map = new FakeMap();
    const swap = new SliceSwap(map, 'http://x');
    swap.apply(want(5));
    map.loaded.add(sliceIds(sliceOf(5)).source);
    map.fire('render');
    map.fire('idle'); // neighbours load hidden
    expect(map.sources.has(sliceIds(sliceOf(10)).source)).toBe(true);
    swap.apply(want(10));
    map.fire('render');
    expect(map.drawn()).toEqual([sliceIds(sliceOf(5)).fill]); // 10 Ma is not loaded: 5 Ma stays
    map.loaded.add(sliceIds(sliceOf(10)).source);
    map.fire('render');
    expect(map.drawn()).toEqual([sliceIds(sliceOf(10)).fill]);
    expect(swap.shownSlice()).toEqual(sliceOf(10));
  });

  it('adds no neighbour before the map has been idle, and drops slices that are no longer wanted', () => {
    const map = new FakeMap();
    const swap = new SliceSwap(map, 'http://x');
    swap.apply(want(5));
    map.loaded.add(sliceIds(sliceOf(5)).source);
    map.fire('render');
    expect(map.sources.size).toBe(1);
    map.fire('idle');
    expect(map.sources.size).toBe(3);
    swap.apply(want(270));
    expect(map.sources.has(sliceIds(sliceOf(0)).source)).toBe(false);
    expect(map.sources.has(sliceIds(sliceOf(5)).source)).toBe(true); // the shown one stays until the swap
  });

  it('removes everything when no slice is wanted', () => {
    const map = new FakeMap();
    const onShown = vi.fn();
    const swap = new SliceSwap(map, 'http://x', { onShown });
    swap.apply(want(5));
    map.loaded.add(sliceIds(sliceOf(5)).source);
    map.fire('render');
    swap.apply({ target: null, prefetch: [] });
    expect([...map.sources]).toEqual([]);
    expect(map.layers.map((l) => l.id)).toEqual(['reference-slot']);
    expect(onShown).toHaveBeenLastCalledWith(null);
  });

  it('adds slice layers under the reference slot', () => {
    const map = new FakeMap();
    new SliceSwap(map, 'http://x').apply(want(5));
    expect(map.layers.map((l) => l.id)[0]).toBe('reference-slot');
    expect(map.layers).toHaveLength(3);
  });

  it('keeps the old slice when the new one fails, tells the reader, and loads it again on Retry', () => {
    const map = new FakeMap();
    const onLoad = vi.fn();
    const swap = new SliceSwap(map, 'http://x', { onLoad });
    swap.apply(want(5));
    map.loaded.add(sliceIds(sliceOf(5)).source);
    map.fire('render');
    swap.apply(want(10));
    map.fire('error', { sourceId: sliceIds(sliceOf(10)).source });
    map.fire('render');
    expect(map.drawn()).toEqual([sliceIds(sliceOf(5)).fill]);
    expect(onLoad).toHaveBeenLastCalledWith({ kind: 'stale', shown: sliceOf(5) });
    swap.retry();
    map.loaded.add(sliceIds(sliceOf(10), 1).source);
    map.fire('render');
    expect(map.drawn()).toEqual([sliceIds(sliceOf(10), 1).fill]);
    expect(onLoad).toHaveBeenLastCalledWith({ kind: 'ok' });
  });

  it('ignores a late error from a source that was removed, once the slice is loaded again', () => {
    const map = new FakeMap();
    const onLoad = vi.fn();
    const swap = new SliceSwap(map, 'http://x', { onLoad });
    swap.apply(want(5));
    const first = sliceIds(sliceOf(5)).source;
    map.fire('error', { sourceId: first });
    expect(onLoad).toHaveBeenLastCalledWith({ kind: 'none' });
    swap.retry();
    const again = sliceIds(sliceOf(5), 1).source;
    expect(again).not.toBe(first);
    expect(map.sources.has(again)).toBe(true);
    expect(map.sources.has(first)).toBe(false);
    map.fire('error', { sourceId: first }); // the old source reports late
    map.loaded.add(again);
    map.fire('render');
    expect(map.drawn()).toEqual([sliceIds(sliceOf(5), 1).fill]);
    expect(onLoad).toHaveBeenLastCalledWith({ kind: 'ok' });
    expect(swap.shownSlice()).toEqual(sliceOf(5));
  });

  it('says no reconstruction is shown when the first slice fails', () => {
    const map = new FakeMap();
    const onLoad = vi.fn();
    const swap = new SliceSwap(map, 'http://x', { onLoad });
    swap.apply(want(5));
    map.fire('error', { sourceId: sliceIds(sliceOf(5)).source });
    expect(onLoad).toHaveBeenLastCalledWith({ kind: 'none' });
    map.fire('error', { sourceId: 'unrelated' });
    map.fire('error');
  });

  it('stops listening on dispose', () => {
    const map = new FakeMap();
    const swap = new SliceSwap(map, 'http://x');
    swap.apply(want(5));
    swap.dispose();
    expect([...map.handlers.values()].every((h) => h.size === 0)).toBe(true);
    expect([...map.sources]).toEqual([]);
  });
});
