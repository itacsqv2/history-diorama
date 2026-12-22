import { describe, expect, it } from 'vitest';
import type { LayerSpecification } from 'maplibre-gl';
import { PRESENT } from '@diorama/time';
import { neighbourSets, classOf, FOSSIL_CLASSES, antimeridianShifts, fossilGeoJson, fossilIds, fossilLayers, FIRST_POINTS_BOTTOM, FossilSwap, hexRing, parseFossils, pickFossils, stageAt, type FossilDoc, type FossilMap, type FossilSet } from './fossils';
import { fossilClassLabels } from './fossilClasses';
import { layerGroup } from './visibility';
import { PALEO_LAND } from './paleo';
import { SEA } from './style';
import enCatalogue from '../i18n/en.json';
import itCatalogue from '../i18n/it.json';

/** The cell size of the build: a 3 degree hexagon at the equator, in radians of longitude. */
const CELL_SIZE = (3 * Math.PI) / 180 / Math.sqrt(3);
const at = (ma: number) => PRESENT - ma * 1e6;

function documentWith(stages: unknown[]): Record<string, unknown> {
  return {
    schemaVersion: 1,
    kind: 'FossilOccurrences',
    sourceId: 'src:pbdb',
    licence: 'CC0-1.0',
    stageTable: { sourceId: 'src:macrostrat-intervals', scale: 'x' },
    retrieved: '2026-12-18',
    unit: 'occurrences dated to this stage',
    rule: 'r',
    sliceRule: 's',
    positions: 'p',
    grid: { type: 'hex-pointy-axial', plane: 'p', widthDegreesAtEquator: 3, cellSize: CELL_SIZE, roundedTo: 0.01, cell: 'c', antimeridian: 'a' },
    models: { muller2019: { name: 'Müller et al. 2019', version: 'v3.0', rangeMa: [0, 250], sourceId: 'src:gplates-muller2019' } },
    stages,
  };
}

const TORTONIAN = {
  id: 'gts:age:tortonian', name: 'Tortonian', bAge: 11.63, tAge: 7.246,
  slices: [
    { ageMa: 5, model: 'muller2019', occurrences: 5, cells: [[-41, 15, 2], [-40, 15, 3]] },
    { ageMa: 10, model: 'muller2019', occurrences: 4, cells: [[-40, 15, 4]] },
  ],
};
const ZANCLEAN = { id: 'gts:age:zanclean', name: 'Zanclean', bAge: 5.333, tAge: 3.6, slices: [{ ageMa: 5, model: 'muller2019', occurrences: 7, cells: [[-42, 12, 7]] }] };
const CALABRIAN = { id: 'gts:age:calabrian', name: 'Calabrian', bAge: 1.8, tAge: 0, slices: [{ ageMa: 0, model: 'muller2019', occurrences: 1, cells: [[-45, 12, 1]] }] };
const GOOD = (): Record<string, unknown> => documentWith([TORTONIAN, ZANCLEAN, CALABRIAN]);
const DOC = parseFossils(GOOD())!;

describe('parseFossils', () => {
  it('reads the document the build writes', () => {
    expect(DOC.cellSize).toBeCloseTo(CELL_SIZE, 12);
    expect(DOC.stages.map((s) => s.name)).toEqual(['Tortonian', 'Zanclean', 'Calabrian']);
    expect(DOC.stages[0]!.slices.map((w) => w.ageMa)).toEqual([5, 10]);
    expect(DOC.stages[0]!.slices[0]!.cells).toEqual([[-41, 15, 2], [-40, 15, 3]]);
  });

  const broken = (change: (d: Record<string, unknown>) => void): unknown => {
    const doc = JSON.parse(JSON.stringify(GOOD())) as Record<string, unknown>;
    change(doc);
    return parseFossils(doc);
  };
  const stage = (d: Record<string, unknown>, i = 0) => (d.stages as Record<string, unknown>[])[i]!;
  const slice = (d: Record<string, unknown>, i = 0, j = 0) => (stage(d, i).slices as Record<string, unknown>[])[j]!;

  it('rejects anything that is not the documented shape', () => {
    for (const bad of [null, 1, 'x', [], {}, { ...GOOD(), kind: 'Other' }, { ...GOOD(), schemaVersion: 2 }]) expect(parseFossils(bad)).toBeNull();
    expect(broken((d) => { d.extra = 1; })).toBeNull();
    expect(broken((d) => { delete d.sliceRule; })).toBeNull();
    expect(broken((d) => { (d.grid as Record<string, unknown>).cellSize = 0; })).toBeNull();
    expect(broken((d) => { (d.grid as Record<string, unknown>).cellSize = 'x'; })).toBeNull();
    expect(broken((d) => { d.models = []; })).toBeNull();
    expect(broken((d) => { d.stages = {}; })).toBeNull();
  });

  it('rejects a stage with a wrong key, age, order or no slices', () => {
    expect(broken((d) => { delete stage(d).slices; })).toBeNull();
    expect(broken((d) => { stage(d).extra = 1; })).toBeNull();
    expect(broken((d) => { stage(d).name = ''; })).toBeNull();
    expect(broken((d) => { stage(d).bAge = -1; })).toBeNull();
    expect(broken((d) => { stage(d).bAge = stage(d).tAge; })).toBeNull();
    expect(broken((d) => { stage(d).slices = []; })).toBeNull();
    expect(broken((d) => { (d.stages as unknown[]).reverse(); })).toBeNull(); // youngest first
  });

  it('rejects a slice with a wrong key, model, order, sum or cell', () => {
    expect(broken((d) => { slice(d).extra = 1; })).toBeNull();
    expect(broken((d) => { slice(d).model = 'nope'; })).toBeNull();
    expect(broken((d) => { slice(d).ageMa = -5; })).toBeNull();
    expect(broken((d) => { slice(d, 0, 1).ageMa = 5; })).toBeNull(); // two slices of one age
    expect(broken((d) => { (stage(d).slices as unknown[]).reverse(); })).toBeNull(); // oldest first
    expect(broken((d) => { slice(d).occurrences = 6; })).toBeNull(); // not the sum of its cells
    expect(broken((d) => { slice(d).cells = []; })).toBeNull();
    expect(broken((d) => { (slice(d).cells as unknown[]).reverse(); })).toBeNull(); // not sorted
    expect(broken((d) => { (slice(d).cells as unknown[][])[1] = [-41, 15, 3]; })).toBeNull(); // a repeated id
    expect(broken((d) => { (slice(d).cells as unknown[][])[0] = [-41, 15, 0]; slice(d).occurrences = 3; })).toBeNull(); // an empty cell
    expect(broken((d) => { (slice(d).cells as unknown[][])[0] = [-41, 15, 1.5]; })).toBeNull();
    expect(broken((d) => { (slice(d).cells as unknown[][])[0] = [-41, 15]; })).toBeNull();
    expect(broken((d) => { (slice(d).cells as unknown[])[0] = '1'; })).toBeNull();
  });

  it('rejects a model that is only on the prototype, an id that is not canonical, and a row past the pole', () => {
    const only = (d: Record<string, unknown>, cell: number[]) => { slice(d, 0, 1).cells = [cell]; slice(d, 0, 1).occurrences = cell[2]; };
    expect(broken((d) => only(d, [-40, 15, 4]))).not.toBeNull(); // the control: one cell, still valid
    expect(broken((d) => { slice(d).model = 'constructor'; })).toBeNull();
    expect(broken((d) => only(d, [100, 0, 4]))).toBeNull(); // centre at 300 degrees: its id is [-20, 0]
    expect(broken((d) => only(d, [-100, 0, 4]))).toBeNull();
    expect(broken((d) => only(d, [60, 0, 4]))).toBeNull(); // centre at exactly 180 degrees: its id is [-60, 0]
    expect(broken((d) => only(d, [-60, 0, 4]))).not.toBeNull(); // centre at exactly -180 degrees
    expect(broken((d) => only(d, [-41, 500, 4]))).toBeNull();
    expect(broken((d) => only(d, [-41, -500, 4]))).toBeNull();
  });
});

describe('the stage and the cell set of a date', () => {
  it('finds the stage after `tAge` up to `bAge`, and the youngest stage for the present', () => {
    expect(stageAt(DOC, 9)?.name).toBe('Tortonian');
    expect(stageAt(DOC, 11.63)?.name).toBe('Tortonian'); // `bAge` is in the stage
    expect(stageAt(DOC, 7.246)).toBeNull(); // `tAge` is not, and nothing else holds it here
    expect(stageAt(DOC, 5)?.name).toBe('Zanclean');
    expect(stageAt(DOC, 1)?.name).toBe('Calabrian');
    expect(stageAt(DOC, 0)?.name).toBe('Calabrian');
    expect(stageAt(DOC, -1)?.name).toBe('Calabrian');
    expect(stageAt(DOC, 12)).toBeNull();
    expect(stageAt(DOC, Number.NaN)).toBeNull();
  });

  const slice = (ageMa: number, model = 'muller2019') => ({ ageMa, model, path: `paleo/${model}/${ageMa}.json` });

  it('picks the set of the stage on the slice on screen: one stage has a different set on each slice', () => {
    const a = pickFossils(DOC, at(9), slice(10));
    const b = pickFossils(DOC, at(8), slice(5));
    expect(a.kind === 'set' && a.key).toBe('gts:age:tortonian@10');
    expect(b.kind === 'set' && b.key).toBe('gts:age:tortonian@5');
    expect(a.kind === 'set' && a.set.cells).not.toEqual(b.kind === 'set' && b.set.cells);
  });

  it('says `empty` for a stage with no set on the slice, and `before` for a date older than 538.8 Ma', () => {
    const empty = pickFossils(DOC, at(9), slice(260, 'merdith2021'));
    expect(empty.kind === 'empty' && empty.stage?.name).toBe('Tortonian');
    expect(pickFossils(DOC, at(600), slice(600, 'merdith2021'))).toEqual({ kind: 'before' });
    expect(pickFossils(DOC, at(539), slice(540, 'merdith2021'))).toEqual({ kind: 'before' }); // just older than 538.8 Ma
    expect(pickFossils(DOC, at(538.8), slice(540, 'merdith2021')).kind).toBe('empty'); // 538.8 Ma is inside the table
    // A date inside the table that no stage of the file holds (a stage with no placed collection): empty, with no stage.
    expect(pickFossils(DOC, at(12), slice(10))).toEqual({ kind: 'empty', stage: null });
  });
});

describe('neighbourSets', () => {
  it('lists the set of the stage just older and just younger on the slice, and none for a date no stage holds', () => {
    const five = { ageMa: 5, model: 'muller2019', path: 'p' };
    expect(neighbourSets(DOC, at(9), five).map((n) => n.key)).toEqual(['gts:age:zanclean@5']); // Tortonian: the Zanclean is next
    expect(neighbourSets(DOC, at(4), five).map((n) => n.key)).toEqual(['gts:age:tortonian@5']); // Zanclean: the Tortonian is older; the Calabrian has no 5 Ma set
    expect(neighbourSets(DOC, at(12), five)).toEqual([]);
  });
});

describe('the classes', () => {
  it('has five classes by order of magnitude: 1, 2 to 9, 10 to 99, 100 to 999, 1000 and more', () => {
    expect(FOSSIL_CLASSES.map((c) => [c.min, c.max])).toEqual([[1, 1], [2, 9], [10, 99], [100, 999], [1000, null]]);
    const expected: [number, number][] = [[1, 0], [2, 1], [9, 1], [10, 2], [99, 2], [100, 3], [999, 3], [1000, 4], [13494, 4]];
    for (const [n, k] of expected) expect(classOf(n), String(n)).toBe(k);
  });

  // The measured values (contrast and CIEDE2000 are in the PR): the contrast is recomputed here.
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const over = (fg: string, bg: string) => {
    const [f, k] = [rgb(fg), rgb(bg)];
    return '#' + f.map((v, i) => Math.round(v! * 0.8 + k[i]! * 0.2).toString(16).padStart(2, '0')).join('');
  };
  const ratio = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

  it('keeps each class at 3:1 or more against the land and the sea, and each darker than the one before', () => {
    for (const c of FOSSIL_CLASSES) {
      expect(ratio(over(c.color, PALEO_LAND), PALEO_LAND), c.color).toBeGreaterThanOrEqual(3);
      expect(ratio(over(c.color, SEA), SEA), c.color).toBeGreaterThanOrEqual(3);
    }
    const lums = FOSSIL_CLASSES.map((c) => lum(c.color));
    expect([...lums].sort((a, b) => b - a)).toEqual(lums);
    expect(new Set(FOSSIL_CLASSES.map((c) => c.color)).size).toBe(5);
  });

  it('names the ranges in the reader\'s number format, in both languages', () => {
    const tr = (cat: Record<string, string>) => (key: string, vars?: Record<string, string | number>) => (cat[key] ?? key).replace(/\{(\w+)\}/g, (_, k: string) => String(vars?.[k]));
    expect(fossilClassLabels('en', tr(enCatalogue) as never)).toEqual(['1', '2 to 9', '10 to 99', '100 to 999', '1,000 or more']);
    expect(fossilClassLabels('it', tr(itCatalogue) as never)).toEqual(['1', 'da 2 a 9', 'da 10 a 99', 'da 100 a 999', '1000 o più']);
  });
});

describe('the hexagons', () => {
  it('draws a cell as a closed ring of six points around its centre, 3 degrees wide at the equator', () => {
    const ring = hexRing(0, 0, CELL_SIZE);
    expect(ring).toHaveLength(7);
    expect(ring[6]).toEqual(ring[0]);
    const lons = ring.map((p) => p[0]);
    expect(Math.max(...lons)).toBeCloseTo(1.5, 9);
    expect(Math.min(...lons)).toBeCloseTo(-1.5, 9);
    // Pointy top: the lowest and highest vertices are above and below the centre, at the circumradius in sin(lat).
    const lats = ring.map((p) => p[1]);
    expect(Math.max(...lats)).toBeCloseTo((Math.asin(CELL_SIZE) * 180) / Math.PI, 9);
  });

  it('moves a cell by its axial id: the centre longitude is 3 degrees times q + r / 2', () => {
    for (const [q, r] of [[2, 0], [-5, 3], [10, -4]] as const) {
      const lons = hexRing(q, r, CELL_SIZE).map((p) => p[0]);
      expect((Math.max(...lons) + Math.min(...lons)) / 2).toBeCloseTo(3 * (q + r / 2), 9);
    }
  });

  it('shares its vertices with the neighbour, so the layer has no gaps', () => {
    const round = (v: number) => Math.round(v * 1e9) || 0; // no -0
    const key = (p: [number, number]) => `${round(p[0])},${round(p[1])}`;
    const a = new Set(hexRing(0, 0, CELL_SIZE).map(key));
    for (const [q, r] of [[1, 0], [0, 1], [-1, 1]] as const) {
      const shared = hexRing(q, r, CELL_SIZE).map(key).filter((k) => a.has(k));
      expect(new Set(shared).size, `${q},${r}`).toBe(2);
    }
  });

  it('clamps the vertices at the pole instead of failing', () => {
    // The row whose centre is near sin(lat) = 1.
    const r = Math.floor(1 / (CELL_SIZE * 1.5));
    for (const p of hexRing(0, r, CELL_SIZE)) expect(Number.isFinite(p[1]) && p[1] <= 90).toBe(true);
  });

  it('adds a copy a turn away only for the cell centred on the antimeridian', () => {
    // The centre longitude is 3 degrees times q + r / 2, so the cells are 1.5 degrees apart along a row of the grid.
    expect(antimeridianShifts(0, 0, CELL_SIZE)).toEqual([0]);
    expect(antimeridianShifts(59, 1, CELL_SIZE)).toEqual([0]); // centre 178.5: its east edge is at 180, not beyond
    expect(antimeridianShifts(-60, 0, CELL_SIZE)).toEqual([0, 360]); // centre -180: its west edge is at -181.5
  });

  it('builds one polygon per cell with its count, and a copy for the cell across 180', () => {
    const set: FossilSet = { ageMa: 5, model: 'muller2019', occurrences: 8, cells: [[-60, 0, 5], [0, 0, 3]] };
    const fc = fossilGeoJson(set, CELL_SIZE);
    expect(fc.features.map((f) => f.properties.n)).toEqual([5, 5, 3]);
    expect(fc.features.every((f) => f.geometry.type === 'Polygon' && f.geometry.coordinates[0]!.length === 7)).toBe(true);
    const west = fc.features[0]!.geometry.coordinates[0]!.map((p) => p[0]);
    const copy = fc.features[1]!.geometry.coordinates[0]!.map((p) => p[0]);
    expect(Math.min(...west)).toBeLessThan(-180);
    expect(Math.max(...copy)).toBeGreaterThan(180);
    expect(Math.max(...copy) - Math.min(...west)).toBeCloseTo(360 + 3, 6);
  });
});

describe('the layers', () => {
  it('belong to the fossil toggle, sit in a ring of their own and start hidden', () => {
    const ids = fossilIds('gts:age:tortonian@5');
    const layers = fossilLayers(ids);
    expect(layers.map((l) => layerGroup(l.id))).toEqual(['life', 'life']);
    const paint = (l: LayerSpecification) => (l as { paint: Record<string, unknown> }).paint;
    expect(paint(layers[0]!)['fill-opacity']).toBe(0);
    expect(paint(layers[1]!)['line-opacity']).toBe(0);
    expect((layers[1] as { minzoom?: number }).minzoom).toBe(3);
  });
});

/** A map with sources that load when told, and a log of what is drawn. */
class FakeMap implements FossilMap {
  layers: string[] = ['sea', 'reference-slot', 'lakes', 'event-dot'];
  sources = new Set<string>();
  loaded = new Set<string>();
  paint = new Map<string, unknown>();
  handlers = new Set<() => void>();
  addSource(id: string) { this.sources.add(id); }
  removeSource(id: string) { this.sources.delete(id); }
  getSource(id: string) { return this.sources.has(id) ? {} : undefined; }
  addLayer(layer: LayerSpecification, before?: string) {
    const i = before ? this.layers.indexOf(before) : this.layers.length;
    this.layers.splice(i, 0, layer.id);
    for (const [k, v] of Object.entries((layer as { paint?: Record<string, unknown> }).paint ?? {})) this.paint.set(`${layer.id}/${k}`, v);
  }
  removeLayer(id: string) { this.layers = this.layers.filter((l) => l !== id); }
  getLayer(id: string) { return this.layers.includes(id) ? {} : undefined; }
  setPaintProperty(id: string, name: string, value: unknown) { this.paint.set(`${id}/${name}`, value); }
  isSourceLoaded(id: string) { return this.loaded.has(id); }
  on(_: 'render', fn: () => void) { this.handlers.add(fn); }
  off(_: 'render', fn: () => void) { this.handlers.delete(fn); }
  triggerRepaint() {}
  render() { for (const h of [...this.handlers]) h(); }
  opacity(key: string) { return this.paint.get(`${fossilIds(key).fill}/fill-opacity`); }
}

const entry = (doc: FossilDoc, stage: string, age: number) => {
  const s = doc.stages.find((x) => x.id === stage)!;
  const set = s.slices.find((w) => w.ageMa === age)!;
  return { key: `${stage}@${age}`, set };
};

describe('FossilSwap', () => {
  const A = entry(DOC, 'gts:age:tortonian', 5);
  const B = entry(DOC, 'gts:age:tortonian', 10);

  it('puts a set added after the first-fossil points under them, so a later stage or slice never covers a point', () => {
    const map = new FakeMap();
    map.layers.splice(map.layers.indexOf('lakes'), 0, FIRST_POINTS_BOTTOM, 'fossil-first-dot');
    const swap = new FossilSwap(map);
    swap.apply(A, [B], DOC.cellSize);
    const at = (id: string) => map.layers.indexOf(id);
    for (const e of [A, B]) {
      expect(at(fossilIds(e.key).fill)).toBeLessThan(at(FIRST_POINTS_BOTTOM));
      expect(at(fossilIds(e.key).line)).toBeLessThan(at(FIRST_POINTS_BOTTOM));
    }
    expect(at('fossil-first-dot')).toBeLessThan(at('lakes'));
  });

  it('draws a set above the slices and below the lakes and the events, hidden until it is loaded', () => {
    const map = new FakeMap();
    const shown: (string | null)[] = [];
    const swap = new FossilSwap(map, (k) => shown.push(k));
    swap.apply(A, [], DOC.cellSize);
    expect(map.layers).toEqual(['sea', 'reference-slot', fossilIds(A.key).fill, fossilIds(A.key).line, 'lakes', 'event-dot']);
    expect(map.opacity(A.key)).toBe(0);
    map.render(); // not loaded: still hidden
    expect(shown).toEqual([]);
    map.loaded.add(fossilIds(A.key).source);
    map.render();
    expect(map.opacity(A.key)).toBe(0.8);
    expect(shown).toEqual([A.key]);
    expect(swap.shownKey()).toBe(A.key);
  });

  it('swaps in the same turn as the slice when the set is already loaded, and keeps the old set until then', () => {
    const map = new FakeMap();
    const shown: (string | null)[] = [];
    const swap = new FossilSwap(map, (k) => shown.push(k));
    swap.apply(A, [B], DOC.cellSize); // B is loaded ahead
    map.loaded.add(fossilIds(A.key).source).add(fossilIds(B.key).source);
    map.render();
    expect(swap.shownKey()).toBe(A.key);
    // The slice changes to 10 Ma: B is wanted and already loaded, so it shows now, in this call, and A goes with it.
    swap.apply(B, [], DOC.cellSize);
    expect(swap.shownKey()).toBe(B.key);
    expect(map.opacity(A.key)).toBe(0);
    expect(map.opacity(B.key)).toBe(0.8);
    expect(shown).toEqual([A.key, B.key]);
  });

  it('hides the old set at once when the land changed and the new set is not loaded: it must not sit on the wrong land', () => {
    const map = new FakeMap();
    const shown: (string | null)[] = [];
    const swap = new FossilSwap(map, (k) => shown.push(k));
    swap.apply(A, [], DOC.cellSize);
    map.loaded.add(fossilIds(A.key).source);
    map.render();
    swap.apply(B, [], DOC.cellSize); // B is not loaded
    expect(swap.shownKey()).toBeNull();
    expect(map.opacity(A.key)).toBe(0);
    expect(shown).toEqual([A.key, null]);
    map.loaded.add(fossilIds(B.key).source);
    map.render();
    expect(swap.shownKey()).toBe(B.key);
  });

  it('keeps the old set while the stage changes on the same slice and the new set loads', () => {
    const Z = entry(DOC, 'gts:age:zanclean', 5);
    const map = new FakeMap();
    const swap = new FossilSwap(map);
    swap.apply(A, [], DOC.cellSize);
    map.loaded.add(fossilIds(A.key).source);
    map.render();
    swap.apply(Z, [], DOC.cellSize); // the same slice (5 Ma): the old set stays until Z loads
    expect(swap.shownKey()).toBe(A.key);
    map.loaded.add(fossilIds(Z.key).source);
    map.render();
    expect(swap.shownKey()).toBe(Z.key);
    expect([...map.sources]).toEqual([fossilIds(Z.key).source]); // A was pruned
  });

  it('draws nothing at once for no set, and removes every layer and source on dispose', () => {
    const map = new FakeMap();
    const swap = new FossilSwap(map);
    swap.apply(A, [B], DOC.cellSize);
    map.loaded.add(fossilIds(A.key).source);
    map.render();
    swap.apply(null, [], DOC.cellSize);
    expect(swap.shownKey()).toBeNull();
    expect(map.sources.size).toBe(0);
    swap.apply(B, [], DOC.cellSize);
    swap.dispose();
    expect(map.sources.size).toBe(0);
    expect(map.layers).toEqual(['sea', 'reference-slot', 'lakes', 'event-dot']);
    expect(map.handlers.size).toBe(0);
  });
});
