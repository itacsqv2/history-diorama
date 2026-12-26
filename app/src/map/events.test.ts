import { describe, expect, it } from 'vitest';
import { decodeRegionGrid, REGION_GRID, REGIONS } from '@diorama/schema';
import type { LayerSpecification } from 'maplibre-gl';
import { createPropertyExpression, latest, validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import type { EventQuery, MarkerOut, Reply } from '../data/protocol';
import { STANDINS } from '../data/standins';
import {
  cameraQuery,
  DRAW_WAIT_MS,
  drawnKey,
  EVENT_LAYER_ORDER,
  EVENT_LAYERS,
  EVENT_SOURCE,
  EventLayer,
  eventLayers,
  eventSource,
  haloRadius,
  HORIZON_DEG,
  ITEM_LAYER,
  ITEM_SOURCE,
  markerFeatures,
  readCamera,
  type EventMap,
  type SourceEvent,
} from './events';
import { coveredByLabelFont, LABEL_FONT_FACES } from './fonts';
import { baseStyle, EVENT_LABEL_FONT, LABEL_FONT } from './style';

/**
 * Event markers on the map (#56): replies become features, identical replies are not drawn again, the
 * camera becomes a query, and the halo grows with the hidden count. Titles are read from the stand-in
 * chunks (`app/e2e/fixtures/events/`, re-encoded from the committed Wikidata fixtures), never typed in.
 */

/** The title map of a stand-in event. */
function titleOf(id: string): Record<string, string> {
  for (const [path, doc] of Object.entries(STANDINS)) {
    if (path === 'events/index.json') continue;
    const hit = (doc as { records: { id: string; title: Record<string, string> }[] }).records.find((r) => r.id === id);
    if (hit) return hit.title;
  }
  throw new Error(`no stand-in event ${id}`);
}

const ST_JOHNS = 'wd:Q2082#P571'; // English label "St. John's": an apostrophe (AC-25)
const EN_ONLY = 'wd:Q4187393#P571'; // of the chain languages only an English label (AC-32)
const MUL_ONLY = 'wd:Q103872#P571'; // no Italian or English label, only `mul`
const SPAIN = 'wd:Q29#P571';

const marker = (id: string, extra: Partial<MarkerOut> = {}): MarkerOut => ({
  id,
  lon: 10,
  lat: 45,
  hidden: 0,
  title: titleOf(id).en ?? null,
  titleLang: 'en',
  fallback: false,
  placeId: null,
  ...extra,
});

const QUERY: EventQuery = { t: 1500, span: 200, bbox: [-180, -85, 180, 85], zoom: 1, cap: null, lang: 'en' };
const LOAD = { index: 'loaded', ready: true, failed: false, partial: false, neighboursSkipped: false, chunks: [] } as const;
const reply = (seq: number, markers: MarkerOut[]): Reply => ({ type: 'reply', seq, query: QUERY, focus: { start: 1495, end: 1505 }, markers, load: LOAD, area: null, here: [], meanwhile: [] });

describe('markerFeatures (#56, design 3.10): what each marker draws', () => {
  it("carries the event's place, so a square wins only over its own events' dots (#58 M1)", () => {
    const [own, none] = markerFeatures([marker(ST_JOHNS, { placeId: 'wd:Q244952' }), marker(SPAIN)]).features;
    expect(own.properties.placeId).toBe('wd:Q244952');
    expect('placeId' in none.properties).toBe(false);
    expect(drawnKey([marker(SPAIN)])).not.toBe(drawnKey([marker(SPAIN, { placeId: 'wd:Q1' })]));
  });

  it('keeps the title raw: an apostrophe stays an apostrophe (AC-25)', () => {
    const title = titleOf(ST_JOHNS).en;
    expect(title).toContain("'");
    const [f] = markerFeatures([marker(ST_JOHNS)]).features;
    expect(f.properties.title).toBe(title);
    expect(f.properties.marker).toBeUndefined();
  });

  it('adds the language marker after a fallback title: " EN" for English, " MUL" for mul', () => {
    const en = marker(EN_ONLY, { title: titleOf(EN_ONLY).en, titleLang: 'en', fallback: true });
    const mul = marker(MUL_ONLY, { title: titleOf(MUL_ONLY).mul, titleLang: 'mul', fallback: true });
    const [a, b] = markerFeatures([en, mul]).features;
    expect(a.properties).toMatchObject({ title: titleOf(EN_ONLY).en, marker: ' EN' });
    expect(b.properties).toMatchObject({ title: titleOf(MUL_ONLY).mul, marker: ' MUL' });
  });

  it('draws a dot with no label for a null title, and never a QID', () => {
    const fc = markerFeatures([marker(MUL_ONLY, { title: null, titleLang: null, fallback: false })]);
    expect(fc.features).toHaveLength(1);
    expect(fc.features[0].properties.title).toBeUndefined();
    expect(JSON.stringify(fc.features[0].properties)).not.toMatch(/"title"|"marker"/);
  });

  it('draws no label when a character is outside the shipped label fonts (design 3.10, "Fonts")', () => {
    const ja = titleOf(SPAIN).ja;
    expect(coveredByLabelFont(ja)).toBe(false);
    const [f] = markerFeatures([marker(SPAIN, { title: ja, titleLang: 'ja', fallback: true })]).features;
    expect(f.properties.title).toBeUndefined();
    // Greek, Cyrillic and Latin Extended titles are covered.
    for (const lang of ['ru', 'fr', 'de']) expect(coveredByLabelFont(titleOf(SPAIN)[lang])).toBe(true);
  });

  it('carries position, hidden count and rank, in reply order', () => {
    const fc = markerFeatures([marker(SPAIN, { lon: -3.5, lat: 40.2, hidden: 4 }), marker(ST_JOHNS)]);
    expect(fc.features.map((f) => [f.geometry.coordinates, f.properties.hidden, f.properties.rank])).toEqual([
      [[-3.5, 40.2], 4, 0],
      [[10, 45], 0, 1],
    ]);
  });
});

describe('the event style (design 2, 3.7)', () => {
  it('is a valid style on top of the base style, with no clustering', () => {
    const style = baseStyle(LABEL_FONT_FACES);
    style.sources[EVENT_SOURCE] = eventSource();
    style.layers.push(...eventLayers());
    expect(validateStyleMin(style)).toEqual([]);
    expect(eventSource().cluster).toBe(false);
    expect(eventLayers().map((l) => l.id)).toEqual(EVENT_LAYER_ORDER);
  });

  it('labels events in Inter 600 italic, with the same ranges as the upright polity names', () => {
    const label = eventLayers().find((l) => l.id === EVENT_LAYERS.label) as Extract<LayerSpecification, { type: 'symbol' }>;
    expect(label.layout?.['text-font']).toEqual([EVENT_LABEL_FONT]);
    const italic = LABEL_FONT_FACES[EVENT_LABEL_FONT];
    const upright = LABEL_FONT_FACES[LABEL_FONT];
    expect(Array.isArray(italic) && Array.isArray(upright)).toBe(true);
    if (!Array.isArray(italic) || !Array.isArray(upright)) return;
    expect(italic.map((f) => f['unicode-range'])).toEqual(upright.map((f) => f['unicode-range']));
    for (const f of italic) expect(f.url).toMatch(/inter-[a-z-]+-600-italic\.woff2/);
    for (const f of upright) expect(f.url).toMatch(/inter-[a-z-]+-600-normal\.woff2/);
  });

  it('grows the halo with the hidden count, from 7 px up to 15 px (PRD-EVT-04)', () => {
    const parsed = createPropertyExpression(haloRadius(), 'paint.circle-radius', latest.paint_circle['circle-radius'] as never);
    if (parsed.result !== 'success') throw new Error(JSON.stringify(parsed.value));
    const radius = (hidden: number) => parsed.value.evaluate({ zoom: 2 }, { type: 'Point', properties: { hidden } } as never) as number;
    expect(radius(0)).toBe(7);
    expect(radius(1)).toBeGreaterThan(radius(0));
    expect(radius(10)).toBeGreaterThan(radius(1));
    expect(radius(100)).toBeGreaterThan(radius(10));
    expect(radius(1e6)).toBe(15);
    // The dot is 4.2 px with a 1.5 px stroke, so any halo is wider than its dot.
    expect(radius(1)).toBeGreaterThan(4.2 + 1.5);
    const halo = eventLayers().find((l) => l.id === EVENT_LAYERS.halo);
    expect(halo && 'filter' in halo ? halo.filter : null).toEqual(['>', ['get', 'hidden'], 0]);
  });
});

describe('cameraQuery (#56): the camera becomes a query', () => {
  it('sends "verified only" only when it is on, so the default query is unchanged (#156)', () => {
    const view = { projection: 'mercator', bounds: [-30, 20, 50, 60], center: { lng: 10, lat: 40 }, zoom: 3.2 } as const;
    expect(cameraQuery(view, 1500, 200, 'en')).not.toHaveProperty('verified');
    expect(cameraQuery(view, 1500, 200, 'en', null, false)).not.toHaveProperty('verified');
    expect(cameraQuery(view, 1500, 200, 'en', null, true)).toMatchObject({ verified: true });
    const globe = { projection: 'globe', bounds: [-70, -40, 110, 80], center: { lng: 10, lat: 40 }, zoom: 1.4, poles: { north: false, south: false } } as const;
    expect(cameraQuery(globe, 1500, 200, 'en', null, true)).toMatchObject({ verified: true, cap: expect.any(Object) });
  });

  const center = { lng: 20, lat: 30 };

  it('on the flat map, sends the bounds and no cap', () => {
    const q = cameraQuery({ projection: 'mercator', bounds: [-30, 20, 50, 60], center, zoom: 3.2 }, 1500, 200, 'it');
    expect(q).toEqual({ t: 1500, span: 200, bbox: [-30, 20, 50, 60], zoom: 3.2, cap: null, lang: 'it', region: null });
  });

  it('on the globe, sends the hemisphere facing the camera as the cap', () => {
    const q = cameraQuery({ projection: 'globe', bounds: [-70, -40, 110, 80], center, zoom: 1.4, poles: { north: false, south: false } }, 1500, 200, 'en');
    expect(q.cap).toEqual({ lon: 20, lat: 30, radius: HORIZON_DEG });
    expect(q.bbox).toEqual([-70, -40, 110, 80]);
  });

  it('on the globe, widens the bbox to every longitude and to ±90° when a pole is on screen', () => {
    const north = cameraQuery({ projection: 'globe', bounds: [-70, 10, 110, 84], center, zoom: 1.4, poles: { north: true, south: false } }, 1500, 200, 'en');
    expect(north.bbox).toEqual([-180, 10, 180, 90]);
    const south = cameraQuery({ projection: 'globe', bounds: [-70, -84, 110, 10], center: { lng: 20, lat: -60 }, zoom: 1.4, poles: { north: false, south: true } }, 1500, 200, 'en');
    expect(south.bbox).toEqual([-180, -90, 180, 10]);
  });

  // #154: a synthetic grid, west half `northern-america`, east half `europe` (as regionGrid.test.ts).
  const grid = decodeRegionGrid({
    schemaVersion: 1,
    kind: 'RegionGrid',
    records: [{ ...REGION_GRID, regions: [...REGIONS], runs: Array.from({ length: 360 }, () => [7, 360, 0, 360]), sources: ['test:region-grid'] }],
  });

  it('sends the centre\'s region below zoom 3, on both projections (#154, AC-19)', () => {
    const flat = cameraQuery({ projection: 'mercator', bounds: [-180, -85, 180, 85], center: { lng: -40, lat: 30 }, zoom: 2 }, 1500, 200, 'en', grid);
    expect(flat.region).toBe('northern-america');
    const globe = cameraQuery({ projection: 'globe', bounds: [-180, -85, 180, 85], center: { lng: 10, lat: 45 }, zoom: 2.99 }, 1500, 200, 'en', grid);
    expect(globe.region).toBe('europe');
  });

  it('sends no region from zoom 3, where the engine uses the view, nor without a grid: never a guess (#154)', () => {
    const view = { projection: 'mercator' as const, bounds: [-30, 20, 50, 60] as const, center: { lng: 10, lat: 45 } };
    expect(cameraQuery({ ...view, zoom: 3 }, 1500, 200, 'en', grid).region).toBeNull();
    expect(cameraQuery({ ...view, zoom: 5 }, 1500, 200, 'en', grid).region).toBeNull();
    expect(cameraQuery({ ...view, zoom: 1 }, 1500, 200, 'en', null).region).toBeNull();
    expect(cameraQuery({ ...view, zoom: 1 }, 1500, 200, 'en').region).toBeNull();
  });

  it('wraps a flat-map centre past the antimeridian into its region (#154)', () => {
    // 320° E is 40° W: the west half.
    const q = cameraQuery({ projection: 'mercator', bounds: [200, -85, 440, 85], center: { lng: 320, lat: 30 }, zoom: 1 }, 1500, 200, 'en', grid);
    expect(q.region).toBe('northern-america');
  });

  it('keeps latitudes within ±90 and the zoom at 0 or more', () => {
    const q = cameraQuery({ projection: 'mercator', bounds: [-200, -95, 200, 95], center, zoom: -0.5 }, 1500, 200, 'en');
    expect(q.bbox).toEqual([-200, -90, 200, 90]);
    expect(q.zoom).toBe(0);
  });
});

/** A map with only what `EventLayer` uses. `layers` is the style's layer order. */
function fakeMap(
  opts: { projection?: 'globe' | 'mercator'; center?: { lng: number; lat: number }; edge?: { lng: number; lat: number }; project?: (ll: [number, number]) => { x: number; y: number } } = {},
) {
  const layers: string[] = ['sea', 'polity-fill@1500'];
  /** Polity label layers drawn at opacity 1 (the shown archive). */
  const shownLabels: string[] = [];
  const sources = new Map<string, { data: unknown[] }>();
  const listeners = new Map<string, Set<(event?: SourceEvent) => void>>();
  /** Whether the event source has no load in flight, as `map.isSourceLoaded` reports it. */
  const source = { loaded: true };
  const onceIdle: (() => void)[] = [];
  const moves: string[] = [];
  const map: EventMap = {
    addSource: (id) => void sources.set(id, { data: [] }),
    getSource: (id) => {
      const s = sources.get(id);
      return s && { setData: (d: unknown) => s.data.push(d) };
    },
    removeSource: (id) => void sources.delete(id),
    addLayer: (l) => void layers.push(l.id),
    getLayer: (id) => (layers.includes(id) ? { id } : undefined),
    removeLayer: (id) => void layers.splice(layers.indexOf(id), 1),
    moveLayer: (id, before) => {
      moves.push(id);
      layers.splice(layers.indexOf(id), 1);
      layers.splice(before ? layers.indexOf(before) : layers.length, 0, id);
    },
    getLayersOrder: () => [...layers],
    on: (type, fn) => void (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn),
    off: (type, fn) => void listeners.get(type)?.delete(fn),
    once: (type, fn) => void (type === 'idle' && onceIdle.push(fn)),
    getBounds: () => ({ getWest: () => -30, getSouth: () => 20, getEast: () => 50, getNorth: () => 60 }),
    getCenter: () => opts.center ?? { lng: 20, lat: 30 },
    getZoom: () => 3.2,
    getProjection: () => ({ type: opts.projection ?? 'mercator' }),
    project: opts.project ?? (() => ({ x: -1, y: -1 })),
    unproject: () => opts.edge ?? { lng: 20, lat: -60 },
    getPaintProperty: (id) => (shownLabels.includes(id) ? 1 : 0),
    getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }),
    isSourceLoaded: (id) => sources.has(id) && source.loaded,
  };
  const fire = (type: string, event?: SourceEvent) => listeners.get(type)?.forEach((fn) => fn(event));
  const draws = () => sources.get(EVENT_SOURCE)?.data ?? [];
  return { map, layers, moves, fire, draws, listeners, shownLabels, source, sources };
}

function harness(projection: 'globe' | 'mercator' = 'mercator', enabled?: boolean) {
  const fake = fakeMap({ projection });
  const queries: EventQuery[] = [];
  const client = { query: (q: EventQuery) => queries.push(q), workerFailed: false };
  let inputs: { t: number; span: number; lang: 'en' | 'it'; verified?: boolean } = { t: 1500, span: 200, lang: 'en' };
  let pendingThrottle: (() => void) | null = null;
  let pendingFrame: (() => void) | null = null;
  const waits: { fn: () => void; ms: number; cancelled: boolean }[] = [];
  const layer = new EventLayer(fake.map, client, () => inputs, {
    throttle: (apply) => ({ push: () => void (pendingThrottle = apply), cancel: () => void (pendingThrottle = null) }),
    frame: (fn) => {
      pendingFrame = fn;
      return () => void (pendingFrame = null);
    },
    wait: (fn, ms) => {
      const w = { fn, ms, cancelled: false };
      waits.push(w);
      return () => void (w.cancelled = true);
    },
    enabled,
  });
  return {
    ...fake,
    layer,
    queries,
    set: (i: Partial<typeof inputs>) => void (inputs = { ...inputs, ...i }),
    flushThrottle: () => pendingThrottle?.(),
    flushFrame: () => pendingFrame?.(),
    /** The timers still armed. */
    armed: () => waits.filter((w) => !w.cancelled),
    /** Runs the armed timers, as if their time had passed. */
    flushWaits: () => {
      for (const w of waits.splice(0)) if (!w.cancelled) w.fn();
    },
  };
}

describe('EventLayer (#56): the source, the layers and the queries', () => {
  it('sends a query at once when the region grid loads, so the lists fill without a camera move (#154)', () => {
    const h = harness();
    const grid = decodeRegionGrid({
      schemaVersion: 1,
      kind: 'RegionGrid',
      records: [{ ...REGION_GRID, regions: [...REGIONS], runs: Array.from({ length: 360 }, () => [0, 720]), sources: ['test:region-grid'] }],
    });
    h.layer.setRegionGrid(grid);
    expect(h.queries).toHaveLength(2);
    // The fake camera is at zoom 3.2: from zoom 3 the engine uses the view, so no region is sent.
    expect(h.queries[1].region).toBeNull();
    // The right map of compare mode (#158) can start with the grid: the same grid again asks nothing more.
    h.layer.setRegionGrid(grid);
    expect(h.queries).toHaveLength(2);
  });

  it('adds the source and its layers last, the title under the halo, and sends the first query at once', () => {
    const h = harness();
    expect(h.layers.slice(-3)).toEqual([EVENT_LAYERS.label, EVENT_LAYERS.halo, EVENT_LAYERS.dot]);
    expect(h.queries).toEqual([{ t: 1500, span: 200, bbox: [-30, 20, 50, 60], zoom: 3.2, cap: null, lang: 'en', region: null }]);
  });

  it('hands MapLibre the markers only when the drawn list changes', () => {
    const h = harness();
    const a = [marker(SPAIN, { hidden: 2 }), marker(ST_JOHNS)];
    h.layer.apply(reply(1, a));
    expect(h.draws()).toHaveLength(1);
    // The same markers again, as most one-year scrub steps give: nothing is drawn.
    h.layer.apply(reply(2, a.map((m) => ({ ...m }))));
    expect(h.draws()).toHaveLength(1);
    // A load settled under the same seq and a hidden count changed.
    h.layer.apply(reply(2, [marker(SPAIN, { hidden: 3 }), marker(ST_JOHNS)]));
    expect(h.draws()).toHaveLength(2);
    // A language switch that changes a title draws again.
    h.layer.apply(reply(3, [marker(SPAIN, { hidden: 3, title: titleOf(SPAIN).it, titleLang: 'it' }), marker(ST_JOHNS)]));
    expect(h.draws()).toHaveLength(3);
    expect(h.layer.draws).toBe(3);
    expect(h.layer.last?.seq).toBe(3);
  });

  it('keys a fallback by the language shown, so a switch from EN to MUL draws again', () => {
    const title = titleOf(MUL_ONLY).mul;
    expect(drawnKey([marker(MUL_ONLY, { title, titleLang: 'mul', fallback: true })])).not.toBe(
      drawnKey([marker(MUL_ONLY, { title, titleLang: 'en', fallback: true })]),
    );
  });

  it('sends one query per frame while the camera moves', () => {
    const h = harness();
    h.fire('move');
    h.fire('move');
    h.fire('move');
    expect(h.queries).toHaveLength(1);
    h.flushFrame();
    expect(h.queries).toHaveLength(2);
  });

  it('sends a query when the projection switches, though the camera does not move', () => {
    const h = harness();
    h.fire('projectiontransition');
    h.flushFrame();
    expect(h.queries).toHaveLength(2);
  });

  it('sends date and window changes through the throttle, with the latest values', () => {
    const h = harness();
    h.layer.timeChanged();
    h.set({ t: 1550, span: 20 });
    h.layer.timeChanged();
    expect(h.queries).toHaveLength(1);
    h.flushThrottle();
    expect(h.queries.at(-1)).toMatchObject({ t: 1550, span: 20 });
  });

  it('keeps halo and dot last and the titles directly under the shown polity names, moving only when needed', () => {
    const h = harness();
    h.moves.length = 0;
    h.fire('styledata');
    expect(h.moves).toEqual([]);
    // The crossing adds an archive on top: its labels are shown, the event titles go under them.
    h.map.addLayer({ id: 'polity-label@1000', type: 'symbol', source: 'polity-labels@1000' });
    h.shownLabels.push('polity-label@1000');
    h.fire('styledata');
    expect(h.layers.slice(-4)).toEqual([EVENT_LAYERS.label, 'polity-label@1000', EVENT_LAYERS.halo, EVENT_LAYERS.dot]);
    // A hidden archive's labels added under the shown ones end up under the event titles.
    h.layers.splice(h.layers.indexOf('polity-label@1000'), 0, 'polity-label@1500');
    h.moves.length = 0;
    h.fire('styledata');
    expect(h.layers.slice(-5)).toEqual(['polity-label@1500', EVENT_LAYERS.label, 'polity-label@1000', EVENT_LAYERS.halo, EVENT_LAYERS.dot]);
    expect(h.moves).toEqual([EVENT_LAYERS.label]);
    h.moves.length = 0;
    h.fire('styledata');
    expect(h.moves).toEqual([]);
  });

  it("keeps the selected event's ring above the dots, whichever was added first and after an archive lands on top (#57)", () => {
    // The ring layer first, as when the ring's hook runs before the engine starts.
    const fake = fakeMap();
    fake.map.addLayer({ id: ITEM_LAYER, type: 'circle', source: ITEM_SOURCE });
    const layer = new EventLayer(fake.map, { query: () => 1, workerFailed: false }, () => ({ t: 1500, span: 200, lang: 'en' }), {
      throttle: () => ({ push: () => {}, cancel: () => {} }),
      frame: () => () => {},
    });
    expect(fake.layers.slice(-3)).toEqual([EVENT_LAYERS.halo, EVENT_LAYERS.dot, ITEM_LAYER]);
    fake.moves.length = 0;
    fake.fire('styledata');
    expect(fake.moves).toEqual([]);
    // The crossing adds the first archive's labels on top (no archive shown yet): the tail is restored.
    fake.map.addLayer({ id: 'polity-label@1500', type: 'symbol', source: 'polity-labels@1500' });
    fake.shownLabels.push('polity-label@1500');
    fake.fire('styledata');
    expect(fake.layers.slice(-3)).toEqual([EVENT_LAYERS.halo, EVENT_LAYERS.dot, ITEM_LAYER]);
    expect(fake.layers.indexOf(EVENT_LAYERS.label)).toBe(fake.layers.indexOf('polity-label@1500') - 1);
    // An era swap moves the outgoing labels under the incoming ones: the ring stays last.
    fake.map.addLayer({ id: 'polity-label@1000', type: 'symbol', source: 'polity-labels@1000' });
    fake.map.moveLayer('polity-label@1000', 'polity-label@1500');
    fake.fire('styledata');
    expect(fake.layers.at(-1)).toBe(ITEM_LAYER);
    fake.moves.length = 0;
    fake.fire('styledata');
    expect(fake.moves).toEqual([]);
    layer.dispose();
    expect(fake.layers).toContain(ITEM_LAYER); // the ring is not the event layer's to remove
  });

  it('removes its layers and source, and stops listening, on dispose', () => {
    const h = harness();
    h.layer.dispose();
    expect(h.layers).toEqual(['sea', 'polity-fill@1500']);
    expect(h.draws()).toEqual([]);
    expect([...h.listeners.values()].every((s) => s.size === 0)).toBe(true);
    const last = h.layer.last;
    h.layer.apply(reply(9, [marker(SPAIN)]));
    expect(h.draws()).toEqual([]);
    expect(h.layer.last).toBe(last);
  });
});

describe('EventLayer (#156): "verified only"', () => {
  it('sends the flag from its inputs with the unchanged camera and date, and leaves it out when off (INV-1)', () => {
    const h = harness();
    const first = h.queries.at(-1)!;
    expect(first).not.toHaveProperty('verified');
    h.set({ verified: true });
    h.layer.send();
    const on = h.queries.at(-1)!;
    expect(on).toEqual({ ...first, verified: true });
    h.set({ verified: false });
    h.layer.send();
    expect(h.queries.at(-1)).toEqual(first);
  });
});

describe('EventLayer (#62): turning events off and on', () => {
  const empty = { type: 'FeatureCollection', features: [] };

  it('off empties the markers and sends no query for a camera move, a date change or a language change', () => {
    const h = harness();
    h.layer.apply(reply(1, [marker(SPAIN)]));
    h.layer.setEnabled(false);
    expect(h.draws().at(-1)).toEqual(empty);
    h.fire('move');
    h.flushFrame();
    h.fire('projectiontransition');
    h.flushFrame();
    h.set({ t: 1550 });
    h.layer.timeChanged();
    h.flushThrottle();
    expect(h.layer.send()).toBe(-1);
    expect(h.queries).toHaveLength(1);
  });

  it('off drops a query waiting for its frame or the throttle, and a reply still on its way', () => {
    const h = harness();
    h.fire('move');
    h.layer.timeChanged();
    h.layer.apply(reply(1, [marker(SPAIN)]));
    h.source.loaded = false;
    h.layer.apply(reply(2, [marker(SPAIN), marker(ST_JOHNS)]));
    expect(h.layer.waiting).toBe(true);
    h.layer.setEnabled(false);
    expect(h.layer.waiting).toBe(false);
    expect(h.armed()).toEqual([]);
    h.flushFrame();
    h.flushThrottle();
    h.layer.apply(reply(3, [marker(EN_ONLY)]));
    h.source.loaded = true;
    h.fire('sourcedata', { sourceId: EVENT_SOURCE });
    expect(h.queries).toHaveLength(1);
    expect(h.draws().at(-1)).toEqual(empty);
    expect(h.layer.last).toBeNull();
  });

  it('on sends one query for the camera and date as they are now, and draws its reply', () => {
    const h = harness();
    h.layer.setEnabled(false);
    h.set({ t: 1450, span: 50 });
    h.layer.setEnabled(true);
    expect(h.queries).toHaveLength(2);
    expect(h.queries[1]).toEqual({ ...h.queries[0], t: 1450, span: 50 });
    // The same markers as before the switch are drawn again: the source was emptied.
    h.layer.apply(reply(2, [marker(SPAIN)]));
    expect((h.draws().at(-1) as { features: unknown[] }).features).toHaveLength(1);
    h.layer.setEnabled(true);
    expect(h.queries).toHaveLength(2);
  });

  it('a layer that starts off (a link with `l=-events`) sends no first query', () => {
    const h = harness('mercator', false);
    expect(h.queries).toEqual([]);
    h.fire('move');
    h.flushFrame();
    expect(h.queries).toEqual([]);
    h.layer.setEnabled(true);
    expect(h.queries).toHaveLength(1);
  });

  it('never moves the camera or changes the date (INV-1): a toggle only reads the map and empties the source', () => {
    const h = harness();
    const called: string[] = [];
    const watched = new Proxy(h.map, {
      get: (target, name, receiver) => {
        const value: unknown = Reflect.get(target, name, receiver);
        return typeof value === 'function' ? (...args: unknown[]) => (called.push(String(name)), (value as (...a: unknown[]) => unknown)(...args)) : value;
      },
    });
    const queries: EventQuery[] = [];
    const inputs = { t: 1500, span: 200, lang: 'en' as const };
    const layer = new EventLayer(watched, { query: (q: EventQuery) => queries.push(q), workerFailed: false }, () => inputs, {
      throttle: () => ({ push: () => {}, cancel: () => {} }),
      frame: () => () => {},
      wait: () => () => {},
    });
    called.length = 0;
    layer.setEnabled(false);
    layer.setEnabled(true);
    const reads = new Set(['getSource', 'getBounds', 'getCenter', 'getZoom', 'getProjection', 'getCanvas', 'project', 'unproject']);
    expect(called.filter((n) => !reads.has(n))).toEqual([]);
    expect(inputs).toEqual({ t: 1500, span: 200, lang: 'en' });
    expect(queries.at(-1)).toEqual(queries[0]);
  });
});

describe('EventLayer (#56): one tile reload at a time, the newest reply wins (MapLibre 6.21 loadTile race)', () => {
  const ids = (d: unknown) => (d as { features: { properties: { id: string } }[] }).features.map((f) => f.properties.id);
  const partial = [marker(SPAIN)];
  const more = [marker(SPAIN), marker(ST_JOHNS)];
  const settledMarkers = [marker(SPAIN), marker(ST_JOHNS), marker(EN_ONLY)];

  it('hands a reply to MapLibre at once when the source has no load in flight', () => {
    const h = harness();
    h.layer.apply(reply(1, partial));
    expect(h.draws().map(ids)).toEqual([[SPAIN]]);
    expect(h.layer.waiting).toBe(false);
    expect(h.armed()).toEqual([]);
  });

  it('holds replies while the previous draw reloads tiles, then draws only the newest, on the event that ends the load', () => {
    // A partial reply, then two more under the same seq a few ms apart, as the AC-5 run at 1500 gives.
    const h = harness();
    h.layer.apply(reply(1, partial));
    h.source.loaded = false;
    h.layer.apply(reply(1, more));
    h.layer.apply(reply(1, settledMarkers));
    expect(h.draws()).toHaveLength(1);
    expect(h.layer.waiting).toBe(true);
    // Another source's data event while the events source still loads changes nothing.
    h.fire('sourcedata', { sourceId: 'polities' });
    expect(h.draws()).toHaveLength(1);
    // The last tile of the events source loads: the newest reply is drawn in the same turn, the older one never.
    h.source.loaded = true;
    h.fire('sourcedata', { sourceId: EVENT_SOURCE });
    expect(h.draws().map(ids)).toEqual([[SPAIN], [SPAIN, ST_JOHNS, EN_ONLY]]);
    expect(h.layer.waiting).toBe(false);
    expect(h.armed()).toEqual([]);
    expect(h.layer.last?.markers).toEqual(settledMarkers);
  });

  it('drops a waiting reply only for a newer one: back to the drawn markers, nothing is drawn', () => {
    const h = harness();
    h.layer.apply(reply(1, partial));
    h.source.loaded = false;
    h.layer.apply(reply(2, more));
    h.layer.apply(reply(3, partial.map((m) => ({ ...m }))));
    expect(h.layer.waiting).toBe(false);
    h.source.loaded = true;
    h.fire('sourcedata', { sourceId: EVENT_SOURCE });
    expect(h.draws().map(ids)).toEqual([[SPAIN]]);
  });

  it(`draws the newest reply after ${DRAW_WAIT_MS} ms when the source never reports loaded`, () => {
    const h = harness();
    h.source.loaded = false;
    h.layer.apply(reply(1, partial));
    h.layer.apply(reply(2, more));
    expect(h.draws()).toEqual([]);
    expect(h.armed().map((w) => w.ms)).toEqual([DRAW_WAIT_MS]);
    h.flushWaits();
    expect(h.draws().map(ids)).toEqual([[SPAIN, ST_JOHNS]]);
    expect(h.layer.waiting).toBe(false);
  });

  it('never draws on a metadata event, which comes before the tiles start to reload; a following content or tile event draws', () => {
    const h = harness();
    h.layer.apply(reply(1, partial));
    h.source.loaded = false;
    h.layer.apply(reply(1, more));
    // The previous update's metadata event: MapLibre reports the source loaded until its content event.
    h.source.loaded = true;
    h.fire('sourcedata', { sourceId: EVENT_SOURCE, sourceDataType: 'metadata' });
    expect(h.draws()).toHaveLength(1);
    expect(h.layer.waiting).toBe(true);
    h.fire('sourcedata', { sourceId: EVENT_SOURCE, sourceDataType: 'content' });
    expect(h.draws().map(ids)).toEqual([[SPAIN], [SPAIN, ST_JOHNS]]);
    // The same with a tile event, which carries no sourceDataType.
    h.source.loaded = false;
    h.layer.apply(reply(2, settledMarkers));
    h.source.loaded = true;
    h.fire('sourcedata', { sourceId: EVENT_SOURCE, sourceDataType: 'metadata' });
    expect(h.draws()).toHaveLength(2);
    h.fire('sourcedata', { sourceId: EVENT_SOURCE });
    expect(h.draws().map(ids).at(-1)).toEqual([SPAIN, ST_JOHNS, EN_ONLY]);
  });

  it('draws when the last reloading tile is aborted (it left the view), on the event source\'s abort event only', () => {
    const h = harness();
    h.layer.apply(reply(1, partial));
    h.source.loaded = false;
    h.layer.apply(reply(1, more));
    h.source.loaded = true;
    h.fire('sourcedataabort', { sourceId: 'polities' });
    expect(h.layer.waiting).toBe(true);
    h.fire('sourcedataabort', { sourceId: EVENT_SOURCE });
    expect(h.draws().map(ids)).toEqual([[SPAIN], [SPAIN, ST_JOHNS]]);
    expect(h.layer.waiting).toBe(false);
  });

  it('clears the waiting reply when the source is removed (a style change)', () => {
    const h = harness();
    h.source.loaded = false;
    h.layer.apply(reply(1, partial));
    h.sources.delete(EVENT_SOURCE);
    h.flushWaits();
    expect(h.layer.waiting).toBe(false);
    expect(h.armed()).toEqual([]);
    expect(h.draws()).toEqual([]);
  });

  it('on an error of the event source, draws only if the source now reports loaded (an errored tile counts as done)', () => {
    const h = harness();
    h.source.loaded = false;
    h.layer.apply(reply(1, partial));
    // Still loading: the error does not force a draw, and the timer stays armed.
    h.fire('error', { sourceId: EVENT_SOURCE });
    expect(h.layer.waiting).toBe(true);
    expect(h.armed().map((w) => w.ms)).toEqual([DRAW_WAIT_MS]);
    // The errored tile was the last one: another source's error changes nothing, the event source's draws.
    h.source.loaded = true;
    h.fire('error', { sourceId: 'polities' });
    expect(h.layer.waiting).toBe(true);
    h.fire('error', { sourceId: EVENT_SOURCE });
    expect(h.draws().map(ids)).toEqual([[SPAIN]]);
    expect(h.layer.waiting).toBe(false);
    expect(h.armed()).toEqual([]);
  });

  it('clears the waiting reply and its timer on dispose', () => {
    const h = harness();
    h.source.loaded = false;
    h.layer.apply(reply(1, partial));
    h.layer.dispose();
    expect(h.layer.waiting).toBe(false);
    expect(h.armed()).toEqual([]);
  });
});

describe('readCamera (#56): the poles on the globe', () => {
  it('takes the cap radius from the edge of the visible disc, at most 90°', () => {
    // The disc edge 60° from the centre (20° E, 30° N): straight south along the meridian.
    const near = readCamera(fakeMap({ projection: 'globe', center: { lng: 20, lat: 30 }, edge: { lng: 20, lat: -30 } }).map);
    expect(near.horizon).toBeCloseTo(60, 9);
    expect(cameraQuery(near, 1500, 200, 'en').cap?.radius).toBeCloseTo(60, 9);
    const far = readCamera(fakeMap({ projection: 'globe', center: { lng: 20, lat: 30 }, edge: { lng: -160, lat: 30 } }).map);
    expect(far.horizon).toBe(HORIZON_DEG);
  });

  it('reports a pole only when it is on screen and on the near side', () => {
    const onScreen = () => ({ x: 400, y: 10 });
    expect(readCamera(fakeMap({ projection: 'globe', center: { lng: 20, lat: 30 }, project: onScreen }).map).poles).toEqual({ north: true, south: false });
    expect(readCamera(fakeMap({ projection: 'globe', center: { lng: 20, lat: 30 } }).map).poles).toEqual({ north: false, south: false });
    expect(readCamera(fakeMap({ projection: 'mercator', project: onScreen }).map).poles).toBeUndefined();
  });
});
