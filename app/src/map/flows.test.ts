import { describe, expect, it, vi } from 'vitest';
import en from '../i18n/en.json';
import it_ from '../i18n/it.json';
import {
  activeAt, activePeriods, activeSegments, bandOf, flowStale, endData, fitPadding, flowBounds, FLOW_LAYER_ORDER, FLOW_LAYERS, FlowController, FOUNDATION_YEARS, flowAt, flowLayers, focusRange, IDLE_FLOWS, lineData, parseFlows, pointAlong, segmentEnd, tickData, TICK_PERIOD_MS, TRADE_BANDS, WORLD_COPIES,
  type Flow, type FlowDoc, type FlowMap, type FlowSnapshot, type Position,
} from './flows';

const seg = (id: string, t0: number, t1: number | null, line: Position[], certainty: Flow['segments'][number]['certainty'] = 'reconstruction') => ({
  id: `${id}#1`, line, t0, t1, certainty, basis: 'endpoints' as const, sourceId: 'src:wikidata-expeditions', ref: 'Q1',
});
const flow = (qid: string, segments: ReturnType<typeof seg>[]): Flow => ({
  id: `flow:wd:${qid}`, kind: 'voyage', qid, names: { en: qid },
  from: { qid: 'Q10', names: { en: 'A' }, point: segments[0]!.line[0]! }, to: { qid: 'Q20', names: { en: 'B' }, point: segments[0]!.line.at(-1)! }, segments,
});

// Kon-Tiki ran from April to August 1947; Cook's third voyage from 1776 to 1780; a voyage with no end is one year long.
const KON_TIKI = flow('Q66666935', [seg('flow:wd:Q66666935', 1947.25, 1947.667, [[-77, -12], [-120, -10], [-140.5, -16.8]])]);
const COOK = flow('Q2750283', [seg('flow:wd:Q2750283', 1776.5, 1780.8, [[-4, 50], [10, 40]])]);
const OPEN = flow('Q5', [seg('flow:wd:Q5', 1900, null, [[0, 0], [10, 0]])]);
const DOC: FlowDoc = { flows: [COOK, KON_TIKI, OPEN] };
// Fontenay, daughter house of Clairvaux, 1118, and Himmelpfort, of Lehnin, 1299.
const FONTENAY: Flow = { ...flow('Q464918', [seg('flow:wd:Q464918', 1118, null, [[4.79, 48.15], [4.39, 47.64]])]), kind: 'foundation' };
const HIMMELPFORT: Flow = { ...flow('Q935936', [seg('flow:wd:Q935936', 1299, null, [[12.74, 52.32], [13.23, 53.18]])]), kind: 'foundation' };
const HOUSES: FlowDoc = { flows: [FONTENAY, HIMMELPFORT] };
// Dutch East India voyages: 4 left in the 1650s, 12 in the 1660s, none in the 1670s, 60 in the 1680s.
const TEXEL: Flow = (() => {
  const { qid: _, ...f } = flow('Q1', [seg('flow:das:out:pl001-pl002', 1652, 1691, [[4.8, 53], [106.8, -6.1]])]);
  return { ...f, id: 'flow:das:out:pl001-pl002', kind: 'trade', segments: [{ ...f.segments[0]!, ref: 'das:1', periods: [[1652, 1661, 4], [1660, 1671, 12], [1680, 1691, 60]] }] };
})();
const SHIPS: FlowDoc = { flows: [TEXEL] };

describe('which flows are on the map at a date (#270 PR 2)', () => {
  it('uses the focus window of the events: span / 20, centred on the date', () => {
    expect(focusRange(1947, 200)).toEqual([1942, 1952]);
    expect(focusRange(1500, 4000)).toEqual([1400, 1600]);
  });

  it('keeps a flow while its interval meets the window, and drops it when the window has passed it', () => {
    // A 10-year window (span 200) around 1947.4: inside the voyage.
    expect(activeAt(DOC, 1947.4, 20).map((a) => a.flow.qid)).toEqual(['Q66666935']);
    // The window [1942, 1952] still meets the voyage; [1948, 1958] does not.
    expect(activeAt(DOC, 1947, 200).map((a) => a.flow.qid)).toEqual(['Q66666935']);
    expect(activeAt(DOC, 1953, 200)).toEqual([]);
    expect(activeAt(DOC, 1900, 200).map((a) => a.flow.qid)).toEqual(['Q5']);
  });

  it('treats the end as open: a segment ends where its last bucket ends', () => {
    // Window [1947.667, 1947.667 + 0.1]: the voyage ended at 1947.667 exactly, so it is gone.
    const s = KON_TIKI.segments[0]!;
    expect(activeSegments(KON_TIKI, 1947.667 + 0.05, 1)).toEqual([]);
    expect(activeSegments(KON_TIKI, 1947.667 - 0.05, 1)).toEqual([s]);
    // It starts when the window reaches `t0`: the start is closed.
    expect(activeSegments(KON_TIKI, 1947.25 - 0.025, 1)).toEqual([s]);
    expect(activeSegments(KON_TIKI, 1947.25 - 0.03, 1)).toEqual([]);
  });

  it('gives a voyage with no end one year, from its start', () => {
    expect(segmentEnd(OPEN.segments[0]!)).toBe(1901);
    expect(activeSegments(OPEN, 1900.5, 0.1)).toHaveLength(1);
    expect(activeSegments(OPEN, 1901.5, 0.1)).toEqual([]);
    expect(activeSegments(OPEN, 1899.5, 0.1)).toEqual([]);
  });

  it('shows nothing before the first voyage and after the last', () => {
    expect(activeAt(DOC, -3000, 200)).toEqual([]);
    expect(activeAt(DOC, 2024, 200)).toEqual([]);
    expect(activeAt({ flows: [] }, 1947, 200)).toEqual([]);
  });
});

describe('monastic foundations (#270)', () => {
  const drawn = (t: number, span: number) => activeAt(HOUSES, t, span).map((a) => a.flow.qid);

  it('are on the map for 100 years from the founding year, and then go', () => {
    expect(drawn(1117.4, 1)).toEqual([]);
    expect(FOUNDATION_YEARS).toBe(100);
    expect(drawn(1118.5, 20)).toEqual(['Q464918']);
    expect(drawn(1217.9, 1)).toEqual(['Q464918']);
    expect(drawn(1218.1, 1)).toEqual([]);
    expect(drawn(1296, 200)).toEqual(['Q935936']);
    expect(drawn(2026, 20)).toEqual([]);
    expect(flowStale(FONTENAY, true, 1200, 20)).toBe(false);
    expect(flowStale(FONTENAY, true, 1947, 20)).toBe(true);
    expect(flowStale(FONTENAY, true, 1100, 20)).toBe(true);
  });

  it('have the same number of years in the legend, the list and the panel, in both languages', () => {
    for (const c of [en, it_] as Record<string, string>[]) {
      expect(c['legend.foundations']).toMatch(new RegExp(`\\b${FOUNDATION_YEARS} (years|anni)`));
      expect(c['flow.foundation.list']).toMatch(new RegExp(`\\b${FOUNDATION_YEARS} (years|anni)`));
      expect(c['flow.foundation.notRoute']).toMatch(new RegExp(`\\b${FOUNDATION_YEARS} (years|anni)`));
    }
  });

  it('are told apart from voyages by round dots and end marks, not by colour alone', () => {
    const layers = flowLayers(null);
    const layer = (id: string) => layers.find((l) => l.id === id) as { layout?: Record<string, unknown>; paint: Record<string, unknown>; filter?: unknown };
    const dots = layer(FLOW_LAYERS.foundation);
    expect(dots.layout!['line-cap']).toBe('round');
    expect(dots.paint['line-dasharray']).toEqual([0, 2]);
    expect(dots.filter).toEqual(['==', ['get', 'kind'], 'foundation']);
    // No voyage layer draws a foundation: it would put dashes over the dots.
    for (const id of [FLOW_LAYERS.casing, FLOW_LAYERS.certain, FLOW_LAYERS.estimate, FLOW_LAYERS.reconstruction]) {
      expect(JSON.stringify(layer(id).filter)).toContain('["!",["==",["get","kind"],"foundation"]]');
    }
  });

  it('carry their kind on the line, and have no tick', () => {
    const active = [{ flow: HIMMELPFORT, segments: [...HIMMELPFORT.segments], band: 0 }, { flow: KON_TIKI, segments: [...KON_TIKI.segments], band: 0 }];
    const lines = lineData(active).features.filter((f) => f.properties.copy === 0);
    expect(lines.map((f) => f.properties.kind)).toEqual(['foundation', 'voyage']);
    expect(new Set(tickData(active, 0.5).features.map((f) => f.properties.id))).toEqual(new Set(['flow:wd:Q66666935']));
  });
});

describe('Dutch East India voyages (#270)', () => {
  const s = TEXEL.segments[0]!;

  it('are on the map only in the decades that count voyages', () => {
    const drawn = (t: number, span = 1) => activeAt(SHIPS, t, span).length;
    expect(drawn(1651.5)).toBe(0);
    expect(drawn(1652.5)).toBe(1);
    // No ship of the 1670s: the flow goes, although its segment runs from 1652 to 1691.
    expect(drawn(1675)).toBe(0);
    expect(flowStale(TEXEL, true, 1675, 1)).toBe(true);
    expect(drawn(1685)).toBe(1);
    expect(drawn(1691.5)).toBe(0);
    // A wider window reaches the next decade with ships.
    expect(drawn(1675, 240)).toBe(1);
  });

  it('have a band of three widths, by the fullest decade in the window', () => {
    expect(TRADE_BANDS).toEqual([10, 50]);
    expect([1655, 1665, 1685].map((t) => bandOf(s, t, 1))).toEqual([0, 1, 2]);
    // 1660 to 1661 is in two periods: the last ships of the 1650s were still at sea.
    expect(activePeriods(s, 1660.5, 1)).toHaveLength(2);
    expect(bandOf(s, 1660.5, 1)).toBe(1);
    expect(bandOf(KON_TIKI.segments[0]!, 1947.4, 20)).toBe(0);
  });

  it('say in the legend the numbers the widths use, in both languages', () => {
    for (const c of [en, it_] as Record<string, string>[]) for (const n of [TRADE_BANDS[0], TRADE_BANDS[1] - 1, TRADE_BANDS[1]]) expect(c['legend.trade']).toMatch(new RegExp(`\\b${n}\\b`));
  });

  it('are told apart from the other kinds by a band with dashes and dots, not by colour alone', () => {
    const layers = flowLayers(null);
    const layer = (id: string) => layers.find((l) => l.id === id) as { paint: Record<string, unknown>; filter?: unknown };
    const only = ['==', ['get', 'kind'], 'trade'];
    expect(layer(FLOW_LAYERS.tradeBand).filter).toEqual(only);
    expect(layer(FLOW_LAYERS.trade).filter).toEqual(only);
    expect(layer(FLOW_LAYERS.trade).paint['line-dasharray']).toHaveLength(4);
    // Both lie to the right of the line, so the way out and the way home do not cover each other.
    expect(layer(FLOW_LAYERS.trade).paint['line-offset']).toEqual(layer(FLOW_LAYERS.tradeBand).paint['line-offset']);
    for (const id of [FLOW_LAYERS.casing, FLOW_LAYERS.certain, FLOW_LAYERS.estimate, FLOW_LAYERS.reconstruction]) {
      expect(JSON.stringify(layer(id).filter)).toContain('["!",["==",["get","kind"],"trade"]]');
    }
  });

  it('carry their width on the line and their kind on the tick', () => {
    const active = activeAt(SHIPS, 1685, 1);
    expect(lineData(active).features[0]!.properties).toMatchObject({ kind: 'trade', band: 2 });
    expect(tickData(active, 0.5).features[0]!.properties).toEqual({ id: TEXEL.id, kind: 'trade' });
    expect(lineData(activeAt(DOC, 1947.4, 20)).features[0]!.properties).not.toHaveProperty('band');
  });

  it('are read without a Wikidata item, and refused with a period that is not one', () => {
    const file = (f: unknown) => ({ schemaVersion: 1, kind: 'Flows', sources: [], flows: [f] });
    expect(parseFlows(file(TEXEL))).not.toBeNull();
    for (const periods of [[], [[1652, 1661]], [[1661, 1652, 4]], [[1652, 1661, 0]], [[1652, 1661, 'x']], 'x']) {
      expect(parseFlows(file({ ...TEXEL, segments: [{ ...s, periods }] }))).toBeNull();
    }
  });

  it('are drawn again when only the width changes', async () => {
    const { map, c } = setup(true, SHIPS);
    c.setActive(true);
    c.setView(1655, 1);
    await settle();
    const before = map.sources.get('flow-lines')!.length;
    c.setView(1656, 1);
    expect(map.sources.get('flow-lines')).toHaveLength(before);
    c.setView(1665, 1);
    expect(map.sources.get('flow-lines')!.at(-1)).toMatchObject({ features: [{ properties: { band: 1 } }, {}, {}] });
  });

  it('are told to the legend when the file holds one, whatever the date', async () => {
    const told: boolean[] = [];
    const c = new FlowController(new FakeMap(), { load: async () => SHIPS, onChange: () => {}, onActive: (_f, _h, trade) => told.push(trade), reducedMotion: () => true });
    c.setActive(true);
    c.setView(1947.4, 20);
    await settle();
    c.setActive(false);
    expect(told).toEqual([true, false]);
  });
});

describe('a selected voyage that the map no longer draws (#270 PR 3 review M2)', () => {
  it('is cleared when its layer is off, or when the date leaves its window', () => {
    expect(flowStale(KON_TIKI, true, 1947.4, 20)).toBe(false);
    expect(flowStale(KON_TIKI, false, 1947.4, 20)).toBe(true);
    expect(flowStale(KON_TIKI, true, 1700, 20)).toBe(true);
    expect(flowStale(KON_TIKI, true, 1947.9, 1)).toBe(true);
  });
});

describe('world copies and the antimeridian', () => {
  // An arc from Kamchatka to Alaska: the file's longitude is continuous, so it runs past 180 (170 to 200, then 205 for 155 W).
  const ACROSS = flow('Q9', [seg('flow:wd:Q9', 1900, 1901, [[170, 55], [185, 58], [200, 60], [205, 62]])]);

  it('draws every line at -360, 0 and +360 degrees of longitude, so the line shows on both sides of the antimeridian', () => {
    const active = activeAt({ flows: [ACROSS] }, 1900.5, 20);
    const lines = lineData(active).features;
    expect(lines).toHaveLength(3);
    expect(WORLD_COPIES).toEqual([-360, 0, 360]);
    const [west, here, east] = lines.map((f) => (f.geometry as { coordinates: number[][] }).coordinates);
    expect(here![2]).toEqual([200, 60]);
    expect(west![2]).toEqual([-160, 60]);
    expect(east![2]).toEqual([560, 60]);
    // The copy at -360 puts the part past 180 where the western map has it (160 W to 155 W), as a vertex in [-190, -155].
    expect(west!.map((p) => p[0])).toEqual([-190, -175, -160, -155]);
  });

  it('puts the start ring and the destination dot at the ends of the drawn line, not at the places', () => {
    // `to.point` is -155 (inside [-180, 180]) while the last vertex is 205: the dot comes from the line.
    const f: Flow = { ...ACROSS, to: { ...ACROSS.to, point: [-155, 62] } };
    const ends = endData(activeAt({ flows: [f] }, 1900.5, 20)).features;
    expect(ends).toHaveLength(6);
    const dots = ends.filter((e) => e.properties.end === 'end').map((e) => (e.geometry as { coordinates: number[] }).coordinates[0]);
    expect(dots).toEqual([-155, 205, 565]);
    const rings = ends.filter((e) => e.properties.end === 'start').map((e) => (e.geometry as { coordinates: number[] }).coordinates[0]);
    expect(rings).toEqual([-190, 170, 530]);
  });

  it('carries the flow id and the certainty on each feature, so a click reads the flow and the style the line', () => {
    const f = lineData(activeAt(DOC, 1947.4, 20)).features;
    expect(new Set(f.map((x) => x.properties.id))).toEqual(new Set(['flow:wd:Q66666935']));
    expect(new Set(f.map((x) => x.properties.certainty))).toEqual(new Set(['reconstruction']));
  });
});

describe('framing a selected voyage', () => {
  it('takes the box of every vertex, past 180 degrees too', () => {
    const f = { segments: [{ line: [[-77, -12], [-142, -16]] }] } as unknown as Flow;
    expect(flowBounds(f)).toEqual([-142, -16, -77, -12]);
    const over = { segments: [{ line: [[170, -30], [185, -20]] }, { line: [[190, -10], [175, -40]] }] } as unknown as Flow;
    expect(flowBounds(over)).toEqual([170, -40, 190, -10]);
  });

  it('pads under the top bar and above the sheet', () => {
    expect(fitPadding(0, 70, 380)).toEqual({ top: 102, bottom: 412, left: 32, right: 32 });
    // A top bar above the canvas costs nothing.
    expect(fitPadding(100, 70, 0)).toEqual({ top: 32, bottom: 32, left: 32, right: 32 });
  });
});

describe('the tick', () => {
  const line: Position[] = [[0, 0], [10, 0], [10, 10]];
  it('walks the line by length from the start to the destination', () => {
    expect(pointAlong(line, 0)).toEqual([0, 0]);
    expect(pointAlong(line, 0.5)).toEqual([10, 0]);
    expect(pointAlong(line, 1)).toEqual([10, 10]);
    expect(pointAlong(line, 0.75)).toEqual([10, 5]);
    expect(pointAlong(line, -1)).toEqual([0, 0]);
    expect(pointAlong(line, 2)).toEqual([10, 10]);
    expect(pointAlong([[3, 4], [3, 4]], 0.5)).toEqual([3, 4]);
  });
  it('has one point per world copy and per segment', () => {
    expect(tickData(activeAt(DOC, 1947.4, 20), 0.5).features).toHaveLength(3);
  });
});

describe('the style', () => {
  it('is solid for certain, long dashes for an estimate and short dashes for a reconstruction', () => {
    const layers = flowLayers(null);
    const paint = (id: string) => layers.find((l) => l.id === id)!.paint as Record<string, unknown>;
    expect(paint(FLOW_LAYERS.certain)['line-dasharray']).toBeUndefined();
    expect(paint(FLOW_LAYERS.estimate)['line-dasharray']).toEqual([4, 2]);
    expect(paint(FLOW_LAYERS.reconstruction)['line-dasharray']).toEqual([1.5, 2]);
    expect(layers.map((l) => l.id)).toEqual([...FLOW_LAYER_ORDER]);
  });
  it('marks the selected flow by its id', () => {
    const layers = flowLayers('flow:wd:Q1');
    expect((layers.find((l) => l.id === FLOW_LAYERS.selected) as { filter?: unknown }).filter).toEqual(['==', ['get', 'id'], 'flow:wd:Q1']);
  });
});

describe('parseFlows', () => {
  const ok = { schemaVersion: 1, kind: 'Flows', sources: [], flows: DOC.flows };
  it('accepts the shape the pipeline writes', () => {
    expect(parseFlows(ok)?.flows).toHaveLength(3);
  });
  it('rejects a file that is not a flows file, or that has one bad flow, as a whole', () => {
    expect(parseFlows(null)).toBeNull();
    expect(parseFlows({ ...ok, kind: 'Other' })).toBeNull();
    expect(parseFlows({ ...ok, flows: 5 })).toBeNull();
    const bad = JSON.parse(JSON.stringify(ok));
    bad.flows[1].segments[0].certainty = 'sure';
    expect(parseFlows(bad)).toBeNull();
    const noLine = JSON.parse(JSON.stringify(ok));
    noLine.flows[0].segments[0].line = [[1, 2]];
    expect(parseFlows(noLine)).toBeNull();
    const backwards = JSON.parse(JSON.stringify(ok));
    backwards.flows[0].segments[0].t1 = 1;
    expect(parseFlows(backwards)).toBeNull();
  });
});

// --- The controller, on a fake map --------------------------------------------------------------------------

class FakeMap implements FlowMap {
  layers: string[] = ['sea', 'polity-fill@1500', 'polity-label@1500', 'place-square', 'event-halo', 'event-dot'];
  sources = new Map<string, unknown[]>();
  filters = new Map<string, unknown>();
  styledata = new Set<() => void>();
  idles = new Set<() => void>();
  repaints = 0;
  addSource(id: string) { this.sources.set(id, []); }
  getSource(id: string) { return this.sources.has(id) ? { setData: (d: unknown) => this.sources.get(id)!.push(d) } : undefined; }
  removeSource(id: string) { this.sources.delete(id); }
  addLayer(layer: { id: string }, before?: string) { this.layers.splice(before ? this.layers.indexOf(before) : this.layers.length, 0, layer.id); }
  getLayer(id: string) { return this.layers.includes(id) ? {} : undefined; }
  removeLayer(id: string) { this.layers = this.layers.filter((l) => l !== id); }
  moveLayer(id: string, before?: string) { this.layers = this.layers.filter((l) => l !== id); this.layers.splice(before ? this.layers.indexOf(before) : this.layers.length, 0, id); }
  getLayersOrder() { return [...this.layers]; }
  setFilter(id: string, f: unknown) { this.filters.set(id, f); }
  on(type: 'styledata' | 'idle', fn: () => void) { (type === 'idle' ? this.idles : this.styledata).add(fn); }
  off(type: 'styledata' | 'idle', fn: () => void) { (type === 'idle' ? this.idles : this.styledata).delete(fn); }
  triggerRepaint() { this.repaints += 1; }
  /** The map has drawn everything it was given. */
  rest() { for (const f of [...this.idles]) f(); }
  restyle() { for (const f of [...this.styledata]) f(); }
}

function setup(reduced = false, doc: FlowDoc = DOC) {
  const map = new FakeMap();
  const load = vi.fn(() => Promise.resolve(doc));
  const seen: FlowSnapshot[] = [];
  const actives: (string[] | null)[] = [];
  const frames: ((now: number) => void)[] = [];
  const state = { reduced };
  const c = new FlowController(map, {
    load,
    onChange: (s) => seen.push(s),
    onActive: (flows) => actives.push(flows && flows.map((f) => f.id)),
    reducedMotion: () => state.reduced,
    frame: (fn) => frames.push(fn),
    cancelFrame: () => frames.pop(),
  });
  return { map, c, load, seen, actives, frames, state };
}
const settle = () => new Promise((r) => setTimeout(r, 0));
const tickSets = (map: FakeMap) => map.sources.get('flow-ticks') ?? [];

describe('FlowController', () => {
  it('does nothing while the layer is off: no request, no layer, an idle snapshot', async () => {
    const { map, c, load } = setup();
    c.setView(1947.4, 20);
    await settle();
    expect(load).not.toHaveBeenCalled();
    expect(map.sources.size).toBe(0);
    expect(c.snapshot()).toBe(IDLE_FLOWS);
  });

  it('loads the file once, on the first turn on, and draws the flows of the date', async () => {
    const { map, c, load, seen } = setup(true);
    c.setView(1947.4, 20);
    c.setActive(true);
    expect(c.snapshot()).toEqual({ status: 'loading', drawn: 0 });
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    expect(c.snapshot()).toEqual({ status: 'ready', drawn: 1 });
    expect(seen.at(-1)).toEqual({ status: 'ready', drawn: 1 });
    expect(map.sources.get('flow-lines')!.at(-1)).toMatchObject({ features: expect.arrayContaining([expect.objectContaining({ properties: expect.objectContaining({ id: 'flow:wd:Q66666935' }) })]) });
    c.setActive(false);
    c.setActive(true);
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('tells the list the voyages active at the date, an empty list when the date has none, and none at all with the layer off', async () => {
    const { c, actives } = setup(true);
    c.setActive(true);
    c.setView(1947.4, 20);
    await settle();
    expect(actives.at(-1)).toEqual(['flow:wd:Q66666935']);
    const n = actives.length;
    c.setView(1947.45, 20);
    expect(actives.length).toBe(n); // the same voyages: no new call
    c.setView(1700, 20);
    expect(actives.at(-1)).toEqual([]);
    c.setView(1947.4, 20);
    c.setActive(false);
    expect(actives.at(-1)).toBeNull();
  });

  it('follows the date without touching the layers, and redraws only when the set of flows changes', async () => {
    const { map, c } = setup(true);
    c.setActive(true);
    c.setView(1947.4, 20);
    await settle();
    const writes = map.sources.get('flow-lines')!.length;
    c.setView(1947.45, 20);
    expect(map.sources.get('flow-lines')!.length).toBe(writes);
    c.setView(1700, 20);
    expect(c.snapshot()).toEqual({ status: 'ready', drawn: 0 });
    expect(map.sources.get('flow-lines')!.at(-1)).toMatchObject({ features: [] });
  });

  it('puts its layers in one block under the place squares, and puts them back after an era crossing adds layers on top', async () => {
    const { map, c } = setup(true);
    c.setActive(true);
    c.setView(1947.4, 20);
    await settle();
    const at = map.layers.indexOf('place-square');
    expect(map.layers.slice(at - FLOW_LAYER_ORDER.length, at)).toEqual([...FLOW_LAYER_ORDER]);
    // The crossing adds a new archive on top of everything.
    map.addLayer({ id: 'polity-fill@1000' });
    map.moveLayer('polity-fill@1000');
    map.restyle();
    // The event layer then moves its tail (the squares, the halo, the dots) back to the top, and the style changes again.
    for (const id of ['place-square', 'event-halo', 'event-dot']) map.moveLayer(id);
    map.restyle();
    const now = map.layers.indexOf('place-square');
    expect(map.layers.slice(now - FLOW_LAYER_ORDER.length, now)).toEqual([...FLOW_LAYER_ORDER]);
    expect(map.layers.indexOf('polity-fill@1000')).toBeLessThan(now - FLOW_LAYER_ORDER.length);
  });

  it('removes its layers and sources when turned off, and stops the tick', async () => {
    const { map, c, frames } = setup(false);
    c.setActive(true);
    c.setView(1947.4, 20);
    await settle();
    map.rest();
    expect(frames).toHaveLength(1);
    c.setActive(false);
    expect(map.layers.filter((l) => l.startsWith('flow-'))).toEqual([]);
    expect(map.sources.size).toBe(0);
    expect(frames).toHaveLength(0);
    expect(map.styledata.size).toBe(0);
    expect(map.idles.size).toBe(0);
  });

  it('takes each step of the tick only after the map has been idle, so what waits for idle gets its turn (#368)', async () => {
    const { map, c, frames } = setup(false);
    c.setActive(true);
    c.setView(1947.4, 20);
    await settle();
    // Drawn at the start of the line, but the map is still loading: nothing moves.
    expect(tickSets(map)).toHaveLength(1);
    expect(frames).toHaveLength(0);
    map.rest();
    // The step waits for the next frame: another idle listener may still ask the map whether it is loaded.
    expect(tickSets(map)).toHaveLength(1);
    expect(frames).toHaveLength(1);
    map.rest();
    expect(frames).toHaveLength(1); // idle twice before the frame: one step
    frames.shift()!(TICK_PERIOD_MS / 2);
    expect(tickSets(map)).toHaveLength(2);
    expect(frames).toHaveLength(0); // the next step waits for idle again
    map.rest();
    expect(frames).toHaveLength(1);
  });

  it('runs the tick only while reduced motion is off', async () => {
    const off = setup(false);
    off.c.setActive(true);
    off.c.setView(1947.4, 20);
    await settle();
    off.map.rest();
    expect(off.frames).toHaveLength(1);
    // A frame moves the tick along the line, and the next idle asks for the next one.
    off.frames.shift()!(TICK_PERIOD_MS / 2);
    off.map.rest();
    expect(off.frames).toHaveLength(1);
    expect(tickSets(off.map).at(-1)).toMatchObject({ features: expect.arrayContaining([expect.objectContaining({ geometry: expect.objectContaining({ type: 'Point' }) })]) });
    // The reader asks for reduced motion: the loop ends and the tick is cleared.
    off.state.reduced = true;
    off.c.motionChanged();
    expect(off.frames).toHaveLength(0);
    expect(off.map.idles.size).toBe(0);
    expect(tickSets(off.map).at(-1)).toMatchObject({ features: [] });

    const on = setup(true);
    on.c.setActive(true);
    on.c.setView(1947.4, 20);
    await settle();
    on.map.rest();
    expect(on.frames).toHaveLength(0);
    expect(tickSets(on.map).at(-1)).toMatchObject({ features: [] });
    // The destination dot and the start ring are still drawn: the direction reads without motion.
    expect(on.map.sources.get('flow-ends')!.at(-1)).toMatchObject({ features: expect.arrayContaining([expect.objectContaining({ properties: expect.objectContaining({ end: 'end' }) })]) });
    // Motion allowed again: the loop starts. The map may be at rest already, so it is asked for a frame, which ends in an idle.
    expect(on.map.repaints).toBe(0);
    on.state.reduced = false;
    on.c.motionChanged();
    expect(on.map.repaints).toBe(1);
    on.map.rest();
    expect(on.frames).toHaveLength(1);
  });

  it('does not run the tick when no flow is on the map', async () => {
    const { map, c, frames } = setup(false);
    c.setActive(true);
    c.setView(1500, 20);
    await settle();
    map.rest();
    expect(frames).toHaveLength(0);
  });

  it('tells whether the loaded file holds a foundation, whatever the date, and stops telling so with the layer off', async () => {
    const tell = async (doc: FlowDoc) => {
      const told: [number | null, boolean][] = [];
      const c = new FlowController(new FakeMap(), { load: async () => doc, onChange: () => {}, onActive: (flows, has) => told.push([flows && flows.length, has]), reducedMotion: () => true });
      c.setActive(true);
      c.setView(1947.4, 20);
      await settle();
      c.setActive(false);
      return told;
    };
    // A file with voyages only, as every data version before the foundations.
    expect(await tell(DOC)).toEqual([[1, false], [null, false]]);
    // No foundation is drawn in 1947: the file holds two all the same.
    expect(await tell(HOUSES)).toEqual([[0, true], [null, false]]);
  });

  it('runs no tick when only foundations are on the map, and takes one off after its 100 years', async () => {
    const { map, c, frames } = setup(false, HOUSES);
    c.setActive(true);
    c.setView(1299.5, 20);
    await settle();
    expect(c.snapshot()).toEqual({ status: 'ready', drawn: 1 });
    // A tick would wait for idle (#368), so the map must have been at rest before no frame means no tick.
    map.rest();
    expect(frames).toHaveLength(0);
    expect(map.idles.size).toBe(0);
    expect(map.repaints).toBe(0);
    c.setView(1400, 20);
    expect(map.sources.get('flow-lines')!.at(-1)).toMatchObject({ features: [] });
  });

  it('moves the tick of a voyage one step per idle beside a foundation, and stops when only the foundation is left', async () => {
    const [house] = HOUSES.flows;
    const founded = { ...house, segments: house.segments.map((s) => ({ ...s, t0: 1940 })) };
    const { map, c, frames } = setup(false, { ...DOC, flows: [...DOC.flows, founded] });
    const ticked = () => new Set((tickSets(map).at(-1) as { features: { properties: { id: string } }[] }).features.map((f) => f.properties.id));
    c.setActive(true);
    c.setView(1947.4, 20);
    await settle();
    expect(c.snapshot()).toEqual({ status: 'ready', drawn: 2 });
    map.rest();
    expect(frames).toHaveLength(1);
    frames.shift()!(TICK_PERIOD_MS / 2);
    expect(frames).toHaveLength(0); // the next step waits for idle
    expect(ticked().size).toBe(1);
    expect(ticked()).not.toContain(founded.id);
    map.rest();
    expect(frames).toHaveLength(1);
    // The voyage has ended, the foundation has not.
    c.setView(1960, 20);
    expect(c.snapshot()).toEqual({ status: 'ready', drawn: 1 });
    expect(frames).toHaveLength(0);
    expect(map.idles.size).toBe(0);
    expect(tickSets(map).at(-1)).toMatchObject({ features: [] });
  });

  it('moves the tick of a Dutch East India flow one step per idle', async () => {
    const { map, c, frames } = setup(false, { ...DOC, flows: [TEXEL] });
    c.setActive(true);
    c.setView(TEXEL.segments[0]!.t0 + 1, 20);
    await settle();
    expect(c.snapshot()).toEqual({ status: 'ready', drawn: 1 });
    expect(frames).toHaveLength(0);
    map.rest();
    expect(frames).toHaveLength(1);
    frames.shift()!(TICK_PERIOD_MS / 2);
    expect(tickSets(map).at(-1)).toMatchObject({ features: expect.arrayContaining([expect.objectContaining({ properties: { id: TEXEL.id, kind: 'trade' } })]) });
    expect(frames).toHaveLength(0);
  });

  it('marks the selected flow with a filter, also for a flow chosen before the layers exist', async () => {
    const { map, c } = setup(true);
    c.setSelected('flow:wd:Q1');
    c.setActive(true);
    c.setView(1947.4, 20);
    await settle();
    c.setSelected('flow:wd:Q66666935');
    expect(map.filters.get('flow-selected')).toEqual(['==', ['get', 'id'], 'flow:wd:Q66666935']);
    c.setSelected(null);
    expect(map.filters.get('flow-selected')).toEqual(['==', ['get', 'id'], '']);
  });

  it('says it failed, logs, and tries again on Retry', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const map = new FakeMap();
    let fail = true;
    const load = vi.fn(() => (fail ? Promise.reject(new Error('down')) : Promise.resolve(DOC)));
    const c = new FlowController(map, { load, onChange: () => {}, reducedMotion: () => true });
    c.setView(1947.4, 20);
    c.setActive(true);
    await settle();
    expect(c.snapshot()).toEqual({ status: 'failed', drawn: 0 });
    expect(error).toHaveBeenCalled();
    fail = false;
    c.retry();
    await settle();
    expect(c.snapshot()).toEqual({ status: 'ready', drawn: 1 });
    expect(load).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });

  it('finds a flow by its id', async () => {
    const { c } = setup(true);
    c.setActive(true);
    await settle();
    expect(c.flow('flow:wd:Q2750283')?.qid).toBe('Q2750283');
    expect(c.flow('flow:wd:Q404')).toBeNull();
  });
});

describe('a click on the map', () => {
  const fake = (hits: Record<string, string[]>, present = true) => ({
    getLayer: () => (present ? {} : undefined),
    queryRenderedFeatures: (_box: unknown, o: { layers: string[] }) => {
      const out: { properties: { id: string } }[] = [];
      for (const l of o.layers) for (const id of hits[l] ?? []) out.push({ properties: { id } });
      return out;
    },
  });
  it('selects the flow whose line is within reach', () => {
    expect(flowAt(fake({ 'flow-line-reconstruction': ['flow:wd:Q1'] }), [10, 10], false, ['event-dot'])).toBe('flow:wd:Q1');
  });
  it('leaves the click to an event dot or a place square in reach: the line is behind them', () => {
    expect(flowAt(fake({ 'flow-line-reconstruction': ['flow:wd:Q1'], 'event-dot': ['e'] }), [10, 10], false, ['event-dot', 'place-square'])).toBeNull();
    expect(flowAt(fake({ 'flow-line-reconstruction': ['flow:wd:Q1'], 'place-square': ['p'] }), [10, 10], true, ['event-dot', 'place-square'])).toBeNull();
  });
  it('finds nothing with no line in reach, or while the layer is off', () => {
    expect(flowAt(fake({}), [10, 10], false, [])).toBeNull();
    expect(flowAt(fake({ 'flow-line-certain': ['x'] }, false), [10, 10], false, [])).toBeNull();
  });
  it('reaches further for a finger than for a mouse', () => {
    const boxes: unknown[] = [];
    const map = { getLayer: () => ({}), queryRenderedFeatures: (box: unknown) => (boxes.push(box), []) };
    flowAt(map, [100, 100], false, []);
    flowAt(map, [100, 100], true, []);
    expect(boxes).toEqual([[[93, 93], [107, 107]], [[86, 86], [114, 114]]]);
  });
});
