import { describe, expect, it, vi } from 'vitest';
import type { LayerSpecification } from 'maplibre-gl';
import { PRESENT } from '@diorama/time';
import { FossilController, IDLE_FOSSILS, type FossilSnapshot } from './fossilController';
import { fossilIds, parseFossils, type FossilMap } from './fossils';
import { parsePaleoIndex, type PaleoIndex, type Slice } from './paleo';

const CELL_SIZE = (3 * Math.PI) / 180 / Math.sqrt(3);
const at = (ma: number) => PRESENT - ma * 1e6;

const DOC = parseFossils({
  schemaVersion: 1, kind: 'FossilOccurrences', sourceId: 'src:pbdb', licence: 'CC0-1.0', stageTable: {}, retrieved: '2026-12-18', unit: 'u', rule: 'r', sliceRule: 's', positions: 'p',
  grid: { type: 't', plane: 'p', widthDegreesAtEquator: 3, cellSize: CELL_SIZE, roundedTo: 0.01, cell: 'c', antimeridian: 'a' },
  models: { muller2019: {} },
  stages: [
    { id: 'gts:age:tortonian', name: 'Tortonian', bAge: 11.63, tAge: 7.246, slices: [
      { ageMa: 5, model: 'muller2019', occurrences: 5, cells: [[-41, 15, 2], [-40, 15, 3]] },
      { ageMa: 10, model: 'muller2019', occurrences: 4, cells: [[-40, 15, 4]] },
    ] },
    { id: 'gts:age:messinian', name: 'Messinian', bAge: 7.246, tAge: 5.333, slices: [{ ageMa: 5, model: 'muller2019', occurrences: 9, cells: [[-41, 14, 9]] }] },
    { id: 'gts:age:calabrian', name: 'Calabrian', bAge: 1.8, tAge: 0, slices: [{ ageMa: 0, model: 'muller2019', occurrences: 1, cells: [[-45, 12, 1]] }] },
  ],
})!;

const INDEX: PaleoIndex = parsePaleoIndex({
  handoverMa: 250,
  models: [{ fromMa: 0, id: 'muller2019', name: 'Müller et al. 2019', version: 'v3.0' }],
  slices: [0, 5, 10].map((a) => ({ ageMa: a, model: 'muller2019', path: `paleo/muller2019/${a}.json` })),
})!;
const slice = (a: number): Slice => INDEX.slices.find((s) => s.ageMa === a)!;

class FakeMap implements FossilMap {
  layers: string[] = ['sea', 'reference-slot', 'lakes'];
  sources = new Set<string>();
  loaded = new Set<string>();
  paint = new Map<string, unknown>();
  handlers = new Set<() => void>();
  addSource(id: string) { this.sources.add(id); this.loaded.add(id); }
  removeSource(id: string) { this.sources.delete(id); }
  getSource(id: string) { return this.sources.has(id) ? {} : undefined; }
  addLayer(layer: LayerSpecification, before?: string) { this.layers.splice(before ? this.layers.indexOf(before) : this.layers.length, 0, layer.id); }
  removeLayer(id: string) { this.layers = this.layers.filter((l) => l !== id); }
  getLayer(id: string) { return this.layers.includes(id) ? {} : undefined; }
  setPaintProperty(id: string, name: string, value: unknown) { this.paint.set(`${id}/${name}`, value); }
  isSourceLoaded(id: string) { return this.loaded.has(id); }
  on(_: 'render', fn: () => void) { this.handlers.add(fn); }
  off(_: 'render', fn: () => void) { this.handlers.delete(fn); }
  triggerRepaint() {}
  render() { for (const h of [...this.handlers]) h(); }
}

function setup(load = () => Promise.resolve(DOC)) {
  const map = new FakeMap();
  const loadFn = vi.fn(load);
  const seen: FossilSnapshot[] = [];
  const c = new FossilController(map, { load: loadFn, onChange: (s) => seen.push(s) });
  return { map, c, loadFn, seen, last: () => c.snapshot() };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('FossilController (#203)', () => {
  it('does nothing while the layer is off: no request, no layer, an idle snapshot', async () => {
    const { map, c, loadFn } = setup();
    c.setIndex(INDEX);
    c.setDate(at(9));
    c.setShown(slice(10));
    await settle();
    expect(loadFn).not.toHaveBeenCalled();
    expect(map.sources.size).toBe(0);
    expect(c.snapshot()).toBe(IDLE_FOSSILS);
  });

  it('asks for no file at 539 Ma, just older than the stage table, and says there is no data', async () => {
    const { c, loadFn } = setup();
    c.setIndex(INDEX);
    c.setDate(at(539));
    c.setActive(true);
    await settle();
    expect(loadFn).not.toHaveBeenCalled();
    expect(c.snapshot().gap).toBe('before');
  });

  it('puts the sets of the stages beside the current one on the map ahead, so a step over a stage boundary finds its set loaded', async () => {
    const { map, c } = setup();
    c.setIndex(INDEX);
    c.setDate(at(8));
    c.setActive(true);
    c.setShown(slice(5));
    await settle();
    map.render();
    expect(c.snapshot().drawn?.stage.name).toBe('Tortonian');
    expect(map.sources.has(fossilIds('gts:age:messinian@5').source)).toBe(true);
    c.setDate(at(6.5));
    expect(c.snapshot().drawn?.stage.name).toBe('Messinian');
  });

  it('asks for no file at a date older than the stage table, and says there is no stage then', async () => {
    const { c, loadFn } = setup();
    c.setIndex(INDEX);
    c.setDate(at(600));
    c.setActive(true);
    await settle();
    expect(loadFn).not.toHaveBeenCalled();
    expect(c.snapshot()).toEqual({ status: 'ready', drawn: null, gap: 'before', gapStage: null });
  });

  it('requests the file once, on the first date inside the stage table, however many dates follow', async () => {
    const { c, loadFn } = setup();
    c.setIndex(INDEX);
    c.setDate(at(600));
    c.setActive(true);
    c.setDate(at(9));
    c.setDate(at(8));
    c.setDate(at(7));
    await settle();
    expect(loadFn).toHaveBeenCalledTimes(1);
    c.setActive(false);
    c.setActive(true);
    c.setDate(at(3));
    await settle();
    expect(loadFn).toHaveBeenCalledTimes(1);
  });

  it('draws the set of the stage on the slice on screen, and swaps with the slice', async () => {
    const { map, c } = setup();
    c.setIndex(INDEX);
    c.setDate(at(9));
    c.setActive(true);
    c.setShown(slice(10));
    await settle();
    map.render();
    const first = c.snapshot();
    expect(first.drawn?.stage.name).toBe('Tortonian');
    expect(first.drawn?.set.ageMa).toBe(10);
    // The date moves to 8 Ma: the same stage, the slice is still 10 until the slice swap says otherwise (the nearest is 10).
    c.setDate(at(8));
    expect(c.snapshot().drawn?.set.ageMa).toBe(10);
    // The slice swap shows 5 Ma: the controller changes the fossils in that call, not on the next frame.
    c.setShown(slice(5));
    map.render();
    expect(c.snapshot().drawn?.set.ageMa).toBe(5);
    expect(map.paint.get(`${fossilIds('gts:age:tortonian@5').fill}/fill-opacity`)).toBe(0.8);
    expect(map.paint.get(`${fossilIds('gts:age:tortonian@10').fill}/fill-opacity`)).toBe(0);
  });

  it('changes the stage on the same slice when the date crosses a stage boundary', async () => {
    const { map, c } = setup();
    c.setIndex(INDEX);
    c.setDate(at(8));
    c.setActive(true);
    c.setShown(slice(10));
    await settle();
    c.setShown(slice(5));
    map.render();
    expect(c.snapshot().drawn?.stage.name).toBe('Tortonian');
    c.setDate(at(6.5)); // Messinian, on the same 5 Ma slice
    map.render();
    expect(c.snapshot().drawn?.stage.name).toBe('Messinian');
  });

  it('names a stage with no set on the slice, and draws nothing', async () => {
    const { c } = setup();
    c.setIndex(INDEX);
    c.setDate(at(9));
    c.setActive(true);
    c.setShown(slice(0));
    await settle();
    expect(c.snapshot()).toMatchObject({ status: 'ready', drawn: null, gap: 'empty' });
    expect(c.snapshot().gapStage?.name).toBe('Tortonian');
  });

  it('reports a failed file, draws nothing, and loads again on Retry', async () => {
    let calls = 0;
    const { c, loadFn, seen } = setup(() => (++calls === 1 ? Promise.reject(new Error('down')) : Promise.resolve(DOC)));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    c.setIndex(INDEX);
    c.setDate(at(9));
    c.setActive(true);
    c.setShown(slice(10));
    await settle();
    expect(c.snapshot().status).toBe('failed');
    expect(seen.at(-1)?.status).toBe('failed');
    c.setDate(at(8));
    expect(loadFn).toHaveBeenCalledTimes(1); // a failed file is not asked for again on each step
    c.retry();
    await settle();
    expect(loadFn).toHaveBeenCalledTimes(2);
    expect(c.snapshot().status).toBe('ready');
    spy.mockRestore();
  });

  it('tells the card only when the stage or the slice changes, not on every step', async () => {
    const { map, c, seen } = setup();
    c.setIndex(INDEX);
    c.setDate(at(9));
    c.setActive(true);
    c.setShown(slice(10));
    await settle();
    map.render();
    const n = seen.length;
    for (const ma of [8.9, 8.8, 8.7, 8.6]) c.setDate(at(ma));
    expect(seen).toHaveLength(n);
  });

  it('removes every layer and source when the layer is turned off or the controller is disposed', async () => {
    const { map, c } = setup();
    c.setIndex(INDEX);
    c.setDate(at(9));
    c.setActive(true);
    c.setShown(slice(10));
    await settle();
    map.render();
    expect(map.sources.size).toBeGreaterThan(0);
    c.setActive(false);
    expect(map.sources.size).toBe(0);
    expect(map.layers).toEqual(['sea', 'reference-slot', 'lakes']);
    expect(c.snapshot()).toBe(IDLE_FOSSILS);
    c.setActive(true);
    c.dispose();
    expect(map.handlers.size).toBe(0);
  });
});
