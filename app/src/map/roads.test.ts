import { describe, expect, it, vi } from 'vitest';
import { FLOW_LAYER_ORDER } from './flows';
import {
  countActive, distanceKm, IDLE_ROADS, inView, loadRoads, longestInView, parseRoads, ROAD_LAYER_ORDER, ROAD_LAYERS, roadActive, roadAt, roadStale, RoadController, roadBounds, roadData, roadId, roadLayers, timeFilter,
  type Road, type RoadDoc, type RoadMap, type RoadSnapshot,
} from './roads';
import { claimFlowClicks, flowClaims } from './flows';
import { claimRoadClicks, roadClaims } from './roadClaims';

/** A file as `pipeline/roads.py` writes it, with three roads: undated (span), dated by the source, and a short one. */
const ROWS = [
  [1, 'Roma-Ostia', 'main', 'certain', 'span', -299, 301, [[[12.5, 41.9], [12.3, 41.75]]], null],
  [2, 'Lugdunum-Vienna', 'secondary', 'estimate', 'start', 50, 301, [[[4.8, 45.7], [4.9, 45.5]], [[4.9, 45.5], [5.0, 45.3]]], 'Claudius (46 CE)'],
  [3, 'Tingi-Tamuda', 'secondary', 'reconstruction', 'span', -299, 301, [[[-5.81, 35.79], [-5.8, 35.78]]], null],
];
const FILE = { schemaVersion: 1, kind: 'Roads', sources: [{ id: 'src:itinere', licence: 'CC-BY-4.0', attribution: 'x', url: 'https://doi.org/10.5281/zenodo.17122148', retrieved: '2026-12-22' }], span: { t0: -299, t1: 301 }, columns: [], roads: ROWS };
const DOC = parseRoads(FILE) as RoadDoc;

describe('reading roads/roads.json (#270 PR 3)', () => {
  it('turns each row into a road with its id, its box and its length', () => {
    expect(DOC.roads.map((r) => r.id)).toEqual(['road:itinere:00001', 'road:itinere:00002', 'road:itinere:00003']);
    const second = DOC.roads[1]!;
    expect(second.bbox).toEqual([4.8, 45.3, 5.0, 45.7]);
    expect(second.kind).toBe('secondary');
    expect(second.dating).toBe('start');
    expect(second.period).toBe('Claudius (46 CE)');
    expect(DOC.roads[0]!.period).toBeNull();
    // Two lines of about 24 km each.
    expect(second.km).toBeGreaterThan(40);
    expect(second.km).toBeLessThan(55);
    expect(roadId(4217)).toBe('road:itinere:04217');
    expect(DOC.span).toEqual({ t0: -299, t1: 301 });
  });

  it('measures a degree of latitude as 111 km', () => {
    expect(distanceKm([0, 0], [0, 1])).toBeCloseTo(111.2, 1);
    expect(distanceKm([10, 45], [10, 45])).toBe(0);
  });

  it('rejects a file that is not a roads file, or has one bad row, as a whole', () => {
    expect(parseRoads(null)).toBeNull();
    expect(parseRoads({ ...FILE, kind: 'Flows' })).toBeNull();
    expect(parseRoads({ ...FILE, span: null })).toBeNull();
    expect(parseRoads({ ...FILE, sources: [] })).toBeNull();
    const row = (i: number, v: unknown) => ({ ...FILE, roads: ROWS.map((r, k) => (k === 0 ? r.map((x, j) => (j === i ? v : x)) : r)) });
    expect(parseRoads(row(3, 'sure'))).toBeNull();
    expect(parseRoads(row(2, 'highway'))).toBeNull();
    expect(parseRoads(row(4, 'guess'))).toBeNull();
    expect(parseRoads(row(5, 400))).toBeNull(); // t0 not before t1
    expect(parseRoads(row(7, [[[1, 2]]]))).toBeNull(); // a line of one vertex
    expect(parseRoads(row(1, ''))).toBeNull();
    expect(parseRoads({ ...FILE, roads: [[1, 'x']] })).toBeNull();
  });

  it('fails the load on an HTTP error or a file of the wrong kind', async () => {
    await expect(loadRoads('u', (async () => ({ ok: false, status: 404 })) as unknown as typeof fetch)).rejects.toThrow('HTTP 404');
    await expect(loadRoads('u', (async () => ({ ok: true, json: async () => ({}) })) as unknown as typeof fetch)).rejects.toThrow('not a roads file');
    expect((await loadRoads('u', (async () => ({ ok: true, json: async () => FILE })) as unknown as typeof fetch)).roads).toHaveLength(3);
  });
});

describe('which roads are on the map at a date', () => {
  it('keeps an undated road in every year of the span and drops it after the span', () => {
    const roma = DOC.roads[0]!;
    expect(roadActive(roma, 100, 200)).toBe(true);
    expect(roadActive(roma, -250, 200)).toBe(true);
    expect(roadActive(roma, 300, 20)).toBe(true);
    expect(roadActive(roma, 1500, 200)).toBe(false);
    // The end is open: the span ends where year 301 begins.
    expect(roadActive(roma, 301.5, 1)).toBe(false);
    expect(roadActive(roma, 300.5, 1)).toBe(true);
  });

  it('holds a dated road back until the window reaches its start', () => {
    const lyon = DOC.roads[1]!;
    expect(roadActive(lyon, 0, 20)).toBe(false);
    expect(roadActive(lyon, 49.5, 40)).toBe(true); // window [48.5, 50.5]
    expect(countActive(DOC, 0, 20)).toBe(2);
    expect(countActive(DOC, 100, 20)).toBe(3);
    expect(countActive(DOC, 1900, 200)).toBe(0);
  });

  it('writes the window into the filter of every line layer', () => {
    expect(timeFilter(100, 200)).toEqual(['all', ['<=', ['get', 't0'], 105], ['>', ['get', 't1'], 95]]);
    const layers = roadLayers(100, 200, null);
    expect(layers.map((l) => l.id)).toEqual([...ROAD_LAYER_ORDER]);
    const filter = (id: string) => (layers.find((l) => l.id === id) as { filter?: unknown }).filter;
    expect(filter(ROAD_LAYERS.estimate)).toEqual(['all', ['==', ['get', 'certainty'], 'estimate'], timeFilter(100, 200)]);
    expect(filter(ROAD_LAYERS.selected)).toEqual(['all', ['==', ['get', 'id'], ''], timeFilter(100, 200)]);
    expect(filter((roadLayers(100, 200, 'road:itinere:00001').find((l) => l.id === ROAD_LAYERS.selected) as { id: string }).id)).toBeDefined();
  });
});

describe('a selected road that the map no longer draws (#270 PR 3 review M2)', () => {
  it('is cleared when its layer is off, or when the date leaves its window', () => {
    const lyon = DOC.roads[1]!; // dated from 50
    expect(roadStale(lyon, true, 100, 20)).toBe(false);
    expect(roadStale(lyon, false, 100, 20)).toBe(true);
    expect(roadStale(lyon, true, 0, 20)).toBe(true);
    expect(roadStale(lyon, true, 1500, 200)).toBe(true);
    expect(roadStale(DOC.roads[0]!, true, 100, 20)).toBe(false);
  });
});

describe('the keyboard list', () => {
  it('names the longest roads in view, longest first, with ties by id', () => {
    const near = longestInView(DOC, 100, 20, [4, 45, 6, 46]);
    expect(near.map((r) => r.id)).toEqual(['road:itinere:00002']);
    const all = longestInView(DOC, 100, 20, null);
    expect(all.map((r) => r.id)).toEqual(['road:itinere:00002', 'road:itinere:00001', 'road:itinere:00003']);
    expect(longestInView(DOC, 100, 20, null, 1)).toHaveLength(1);
    // Out of its years a road is not listed.
    expect(longestInView(DOC, 0, 20, null).map((r) => r.id)).not.toContain('road:itinere:00002');
    expect(longestInView(DOC, 1900, 200, null)).toEqual([]);
  });

  it('meets a view in any world copy, and a view as wide as the world meets every road', () => {
    const bbox = [10, 40, 20, 50] as const;
    expect(inView(bbox, [0, 0, 30, 60])).toBe(true);
    expect(inView(bbox, [0, 55, 30, 60])).toBe(false);
    expect(inView(bbox, [-350, 0, -330, 60])).toBe(true); // the copy at -360
    expect(inView(bbox, [370, 0, 380, 60])).toBe(true); // the copy at +360
    expect(inView(bbox, [100, 0, 130, 60])).toBe(false);
    expect(inView(bbox, [-180, -80, 180, 80])).toBe(true);
    expect(inView(bbox, [-400, -80, 400, 80])).toBe(true);
  });

  it('frames a road by its box', () => {
    expect(roadBounds(DOC.roads[1]!)).toEqual([4.8, 45.3, 5.0, 45.7]);
  });
});

describe('GeoJSON', () => {
  it('has one MultiLineString per road, with the id, certainty, class and years the filters and the click read', () => {
    const { features } = roadData(DOC);
    expect(features).toHaveLength(3);
    expect(features[1]!.properties).toEqual({ id: 'road:itinere:00002', certainty: 'estimate', kind: 'secondary', t0: 50, t1: 301 });
    expect(features[1]!.geometry.coordinates).toHaveLength(2);
    // No world copies: MapLibre draws them, and the roads do not cross the antimeridian.
    expect(features[0]!.geometry.coordinates[0]).toEqual([[12.5, 41.9], [12.3, 41.75]]);
  });
});

describe('the style', () => {
  it('is solid for certain, long dashes for an estimate and short dashes for a reconstruction, thinner than a voyage', () => {
    const layers = roadLayers(0, 100, null);
    const paint = (id: string) => layers.find((l) => l.id === id)!.paint as Record<string, unknown>;
    expect(paint(ROAD_LAYERS.certain)['line-dasharray']).toBeUndefined();
    expect(paint(ROAD_LAYERS.estimate)['line-dasharray']).toEqual([4, 2]);
    expect(paint(ROAD_LAYERS.reconstruction)['line-dasharray']).toEqual([1.5, 2]);
    // A main road is wider than a secondary one: the width reads the class.
    expect(JSON.stringify(paint(ROAD_LAYERS.certain)['line-width'])).toContain('"kind"');
  });
});

// --- The controller, on a fake map --------------------------------------------------------------------------

class FakeMap implements RoadMap {
  layers: string[] = ['sea', 'polity-fill@1500', 'place-square', 'event-halo', 'event-dot'];
  sources = new Map<string, unknown>();
  filters = new Map<string, unknown>();
  listeners = new Map<string, Set<() => void>>();
  west = -10;
  addSource(id: string, source: unknown) { this.sources.set(id, source); }
  getSource(id: string) { return this.sources.has(id) ? {} : undefined; }
  removeSource(id: string) { this.sources.delete(id); }
  addLayer(layer: { id: string }, before?: string) { this.layers.splice(before ? this.layers.indexOf(before) : this.layers.length, 0, layer.id); }
  getLayer(id: string) { return this.layers.includes(id) ? {} : undefined; }
  removeLayer(id: string) { this.layers = this.layers.filter((l) => l !== id); }
  moveLayer(id: string, before?: string) { this.layers = this.layers.filter((l) => l !== id); this.layers.splice(before ? this.layers.indexOf(before) : this.layers.length, 0, id); }
  getLayersOrder() { return [...this.layers]; }
  setFilter(id: string, f: unknown) { this.filters.set(id, f); }
  getBounds() { return { getWest: () => this.west, getSouth: () => -80, getEast: () => this.west + 40, getNorth: () => 80 }; }
  on(type: string, fn: () => void) { (this.listeners.get(type) ?? this.listeners.set(type, new Set()).get(type)!).add(fn); }
  off(type: string, fn: () => void) { this.listeners.get(type)?.delete(fn); }
  fire(type: string) { for (const f of [...(this.listeners.get(type) ?? [])]) f(); }
}

function setup() {
  const map = new FakeMap();
  const load = vi.fn(() => Promise.resolve(DOC));
  const seen: RoadSnapshot[] = [];
  const actives: string[][] = [];
  const c = new RoadController(map, { load, onChange: (s) => seen.push(s), onActive: (roads: Road[]) => actives.push(roads.map((r) => r.id)) });
  return { map, c, load, seen, actives };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('the controller', () => {
  it('requests nothing while the layer is off, and puts nothing on the map', () => {
    const { map, c, load } = setup();
    c.setView(100, 200);
    expect(load).not.toHaveBeenCalled();
    expect(map.sources.size).toBe(0);
    expect(c.snapshot()).toBe(IDLE_ROADS);
  });

  it('loads once on the first turn-on, draws, and sets the date as a filter instead of new data', async () => {
    const { map, c, load, seen, actives } = setup();
    c.setView(100, 200);
    c.setActive(true);
    expect(c.snapshot().status).toBe('loading');
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    expect(c.snapshot()).toEqual({ status: 'ready', drawn: 3 });
    expect(map.sources.has('roman-road-lines')).toBe(true);
    expect(map.layers.filter((l) => l.startsWith('roman-road-'))).toEqual([...ROAD_LAYER_ORDER]);
    // Under the place squares, so the squares and the dots stay clickable.
    expect(map.layers.indexOf('roman-road-line-certain')).toBeLessThan(map.layers.indexOf('place-square'));
    expect(map.filters.get(ROAD_LAYERS.certain)).toEqual(['all', ['==', ['get', 'certainty'], 'certain'], timeFilter(100, 200)]);
    const sourceBefore = map.sources.get('roman-road-lines');
    c.setView(1900, 200);
    expect(map.filters.get(ROAD_LAYERS.certain)).toEqual(['all', ['==', ['get', 'certainty'], 'certain'], timeFilter(1900, 200)]);
    expect(map.sources.get('roman-road-lines')).toBe(sourceBefore);
    expect(c.snapshot()).toEqual({ status: 'ready', drawn: 0 });
    expect(seen.at(-1)).toEqual({ status: 'ready', drawn: 0 });
    expect(actives.at(-1)).toEqual([]);
    c.setView(0, 20);
    expect(actives.at(-1)).toEqual(['road:itinere:00001', 'road:itinere:00003']);
  });

  it('keeps the list in step with the view of the map', async () => {
    const { map, c, actives } = setup();
    map.west = 8;
    c.setView(100, 20);
    c.setActive(true);
    await settle();
    expect(actives.at(-1)).toEqual(['road:itinere:00001']); // the view [8, 48] holds Rome and nothing else
    map.west = 0;
    map.fire('moveend');
    expect(actives.at(-1)).toEqual(['road:itinere:00002', 'road:itinere:00001']);
    map.west = -50;
    map.fire('moveend');
    expect(actives.at(-1)).toEqual([]);
    map.west = -10;
    map.fire('moveend');
    expect(actives.at(-1)).toEqual(['road:itinere:00002', 'road:itinere:00001', 'road:itinere:00003']);
  });

  it('marks the selected road, and takes everything off the map when the layer is turned off', async () => {
    const { map, c, actives } = setup();
    c.setView(100, 20);
    c.setActive(true);
    await settle();
    c.setSelected('road:itinere:00001');
    expect(map.filters.get(ROAD_LAYERS.selected)).toEqual(['all', ['==', ['get', 'id'], 'road:itinere:00001'], timeFilter(100, 20)]);
    expect(c.road('road:itinere:00001')?.name).toBe('Roma-Ostia');
    expect(c.road('road:itinere:99999')).toBeNull();
    c.setActive(false);
    expect(map.sources.size).toBe(0);
    expect(map.layers.some((l) => l.startsWith('roman-road-'))).toBe(false);
    expect(actives.at(-1)).toEqual([]);
    expect(c.snapshot()).toBe(IDLE_ROADS);
    // Turned on again, the file is not requested again.
    c.setActive(true);
    expect(c.snapshot().status).toBe('ready');
  });

  it('sits under the voyages when they are on the map, and goes back under them when a style change moves it', async () => {
    const { map, c } = setup();
    const lowest = FLOW_LAYER_ORDER[0]!;
    map.layers.splice(map.layers.indexOf('place-square'), 0, ...FLOW_LAYER_ORDER);
    c.setView(100, 20);
    c.setActive(true);
    await settle();
    expect(map.layers.indexOf('roman-road-line-reconstruction')).toBe(map.layers.indexOf(lowest) - 1);
    // A later layer lands between the roads and the voyages: the next style change puts the roads back.
    map.layers.splice(map.layers.indexOf(lowest), 0, 'late-layer');
    map.fire('styledata');
    expect(map.layers.indexOf('roman-road-line-reconstruction')).toBe(map.layers.indexOf(lowest) - 1);
  });

  it('reports a failed load once, draws nothing, and tries again on retry', async () => {
    const { c, load, seen } = setup();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    load.mockRejectedValueOnce(new Error('down'));
    c.setView(100, 20);
    c.setActive(true);
    await settle();
    expect(seen.at(-1)).toEqual({ status: 'failed', drawn: 0 });
    c.retry();
    await settle();
    expect(c.snapshot().status).toBe('ready');
    expect(load).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });
});

describe('clicks', () => {
  const map = (rendered: Record<string, { properties?: Record<string, unknown> }[]>, layers: string[]) => ({
    getLayer: (id: string) => (layers.includes(id) ? {} : undefined),
    queryRenderedFeatures: (_box: unknown, o: { layers: string[] }) => o.layers.flatMap((l) => rendered[l] ?? []),
  });

  it('reads the id of the road under the point', () => {
    const m = map({ [ROAD_LAYERS.estimate]: [{ properties: { id: 'road:itinere:00002' } }] }, [ROAD_LAYERS.estimate]);
    expect(roadAt(m, [10, 10], false, [])).toBe('road:itinere:00002');
    expect(roadAt(map({}, [ROAD_LAYERS.estimate]), [10, 10], false, [])).toBeNull();
    expect(roadAt(map({}, []), [10, 10], false, [])).toBeNull();
  });

  it('gives way to an event dot, a place square or a voyage line within reach', () => {
    const rendered = { [ROAD_LAYERS.estimate]: [{ properties: { id: 'road:itinere:00002' } }], 'event-dot': [{}], 'flow-line-certain': [{}] };
    expect(roadAt(map(rendered, [ROAD_LAYERS.estimate, 'event-dot']), [1, 1], false, ['event-dot'])).toBeNull();
    expect(roadAt(map(rendered, [ROAD_LAYERS.estimate, 'flow-line-certain']), [1, 1], false, [])).toBeNull();
    expect(roadAt(map({ [ROAD_LAYERS.estimate]: rendered[ROAD_LAYERS.estimate] }, [ROAD_LAYERS.estimate, 'event-dot']), [1, 1], false, ['event-dot'])).toBe('road:itinere:00002');
  });

  it('reaches further for a finger than for a mouse', () => {
    const boxes: number[] = [];
    const m = { getLayer: () => ({}), queryRenderedFeatures: (b: [[number, number], [number, number]]) => (boxes.push(b[1][0] - b[0][0]), []) };
    roadAt(m, [50, 50], false, []);
    roadAt(m, [50, 50], true, []);
    expect(boxes).toHaveLength(4); // two queries a call: what wins over a road, then the roads
    expect(boxes[2]!).toBeGreaterThan(boxes[0]!);
    expect(boxes[3]!).toBe(boxes[2]!);
  });

  it('lets the selection code ask whether a road line claims a click', () => {
    const map = {};
    expect(roadClaims(map, [1, 1], false)).toBe(false);
    claimRoadClicks(map, () => true);
    expect(roadClaims(map, [1, 1], false)).toBe(true);
    claimRoadClicks(map, null);
    expect(roadClaims(map, [1, 1], false)).toBe(false);
  });

  it('keeps the claims of two maps apart: closing one leaves the other its own (#158)', () => {
    const [left, right] = [{}, {}];
    claimRoadClicks(left, ([x]) => x < 10);
    claimRoadClicks(right, ([x]) => x > 10);
    expect([roadClaims(left, [1, 1], false), roadClaims(right, [1, 1], false)]).toEqual([true, false]);
    claimRoadClicks(right, null);
    expect([roadClaims(left, [1, 1], false), roadClaims(right, [20, 1], false)]).toEqual([true, false]);
    claimFlowClicks(left, () => true);
    expect([flowClaims(left, [1, 1], false), flowClaims(right, [1, 1], false)]).toEqual([true, false]);
    claimFlowClicks(left, null);
  });
});
