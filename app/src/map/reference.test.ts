import { describe, expect, it, vi } from 'vitest';
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import {
  CREDIT_AREA, KEPT_LAYERS, LABEL_LAYERS, REFERENCE_ARCHIVE, REFERENCE_AREA, REFERENCE_MIN_ZOOM, REFERENCE_OPACITY, REFERENCE_PREFIX,
  REFERENCE_SOURCE, ReferenceLayer, referenceLabel, referenceLayers, referenceSource, referenceVisible, refId, type ReferenceMap, type ReferenceView,
} from './reference';
import { baseStyle, LABEL_FONT, POLITY_FILL_BEFORE, REFERENCE_BEFORE, REFERENCE_SLOT } from './style';

/** #61 map PR B: the modern reference for the Milan area (design 3.6 "City scale", decision B5). */

const MILAN = { west: 9.17, south: 45.45, east: 9.21, north: 45.48 };
const ROME = { west: 12.45, south: 41.87, east: 12.53, north: 41.92 };

describe('reference style: layers and zoom range', () => {
  const layers = referenceLayers('en');

  it('keeps exactly the water, road, building and place-name layers, renamed with ref-', () => {
    expect(layers.map((l) => l.id)).toEqual(KEPT_LAYERS.map(refId));
    for (const l of layers) {
      expect(l.id.startsWith(REFERENCE_PREFIX)).toBe(true);
      expect('source' in l && l.source).toBe(REFERENCE_SOURCE);
    }
    const sourceLayers = new Set(layers.map((l) => ('source-layer' in l ? l['source-layer'] : undefined)));
    expect(sourceLayers).toEqual(new Set(['water', 'roads', 'buildings', 'places']));
  });

  it('draws nothing below zoom 10, on every layer and on the source', () => {
    for (const l of layers) expect(l.minzoom, l.id).toBeGreaterThanOrEqual(REFERENCE_MIN_ZOOM);
    expect(REFERENCE_MIN_ZOOM).toBe(10);
    expect(referenceSource('http://localhost')).toEqual({
      type: 'vector',
      url: `pmtiles://http://localhost${REFERENCE_ARCHIVE}`,
      minzoom: 10,
    });
    expect(REFERENCE_ARCHIVE).toBe('/data/osm/milan.pmtiles');
  });

  it('is muted: water and buildings at most 0.35, roads and rivers at most 0.5', () => {
    for (const l of layers) {
      if (l.type === 'fill') expect(l.paint?.['fill-opacity'], l.id).toBeLessThanOrEqual(0.35);
      if (l.type === 'line') expect(l.paint?.['line-opacity'], l.id).toBeLessThanOrEqual(0.5);
    }
    expect(REFERENCE_OPACITY.water).toBeLessThanOrEqual(0.35);
    expect(REFERENCE_OPACITY.buildings).toBeLessThanOrEqual(0.35);
  });

  it('labels only localities and neighbourhoods, in the shipped Inter, with no icon, sprite or road label', () => {
    const symbols = layers.filter((l) => l.type === 'symbol');
    expect(symbols.map((l) => l.id)).toEqual(LABEL_LAYERS.map(refId));
    for (const l of symbols) {
      expect(l.layout?.['text-font']).toEqual([LABEL_FONT]);
      expect(Object.keys(l.layout ?? {}).filter((k) => k.startsWith('icon-'))).toEqual([]);
      expect('source-layer' in l && l['source-layer']).toBe('places');
    }
    expect(JSON.stringify(layers)).not.toMatch(/sprite|icon-image|pois|Noto/);
    for (const l of symbols) expect(l.layout?.['text-field']).toEqual(referenceLabel('en'));
  });

  it('follows the language in the label text only', () => {
    const it = referenceLayers('it');
    expect(it.map((l) => l.id)).toEqual(layers.map((l) => l.id));
    expect(it.find((l) => l.type === 'symbol')?.layout?.['text-field']).toEqual(['coalesce', ['get', 'name:it'], ['get', 'name']]);
    expect(it.filter((l) => l.type !== 'symbol')).toEqual(layers.filter((l) => l.type !== 'symbol'));
  });

  it('never animates and validates as a MapLibre style', () => {
    for (const l of layers) {
      const paint = ('paint' in l ? l.paint : {}) ?? {};
      expect(Object.keys(paint).filter((k) => k.endsWith('-transition')), l.id).toEqual([]);
    }
    const base = baseStyle({ [LABEL_FONT]: [{ url: '/inter.woff2', 'unicode-range': ['U+0000-00FF'] }] });
    const style: StyleSpecification = {
      ...base,
      sources: { ...base.sources, [REFERENCE_SOURCE]: { type: 'vector', tiles: ['http://localhost/{z}/{x}/{y}.pbf'], minzoom: 10 } },
      layers: [...base.layers, ...layers],
    };
    expect(validateStyleMin(style)).toEqual([]);
  });

  it('has a slot between the polity fills and the lakes in the base style', () => {
    const ids = baseStyle({}).layers.map((l) => l.id);
    expect(POLITY_FILL_BEFORE).toBe(REFERENCE_SLOT);
    expect(REFERENCE_BEFORE).toBe('lakes');
    expect(ids.indexOf(REFERENCE_SLOT)).toBe(ids.indexOf('lakes') - 1);
    expect(baseStyle({}).layers.find((l) => l.id === REFERENCE_SLOT)?.layout).toEqual({ visibility: 'none' });
  });
});

describe('referenceVisible: zoom 10 and up, and a view that meets the extract rectangle padded by one zoom-10 tile', () => {
  it('needs zoom 10', () => {
    expect(referenceVisible(9.99, MILAN)).toBe(false);
    expect(referenceVisible(10, MILAN)).toBe(true);
    expect(referenceVisible(15, MILAN)).toBe(true);
    expect(referenceVisible(18, MILAN)).toBe(true); // overzoomed above 14
  });

  it('pads the extract rectangle by one zoom-10 tile, computed: about 0.35° of longitude and 0.25° of latitude at Milan', () => {
    const [west, south, east, north] = REFERENCE_AREA;
    const [pw, ps, pe, pn] = CREDIT_AREA;
    expect(west - pw).toBeCloseTo(360 / 1024, 10);
    expect(pe - east).toBeCloseTo(360 / 1024, 10);
    expect(south - ps).toBeGreaterThan(0.24);
    expect(south - ps).toBeLessThan(0.26);
    expect(pn - north).toBeGreaterThan(0.24);
    expect(pn - north).toBeLessThan(0.26);
  });

  it('needs the view to meet the padded rectangle; an edge counts', () => {
    const [west, south, east, north] = CREDIT_AREA;
    const lat = { south: 45.3, north: 45.5 };
    const lon = { west: 9.1, east: 9.2 };
    expect(referenceVisible(13, ROME)).toBe(false);
    // Just inside and just outside each padded edge.
    expect(referenceVisible(13, { ...lat, west: east - 0.001, east: east + 0.1 })).toBe(true);
    expect(referenceVisible(13, { ...lat, west: east + 0.001, east: east + 0.1 })).toBe(false);
    expect(referenceVisible(13, { ...lat, west: west - 0.1, east: west + 0.001 })).toBe(true);
    expect(referenceVisible(13, { ...lat, west: west - 0.1, east: west - 0.001 })).toBe(false);
    expect(referenceVisible(13, { ...lon, south: north - 0.001, north: north + 0.1 })).toBe(true);
    expect(referenceVisible(13, { ...lon, south: north + 0.001, north: north + 0.1 })).toBe(false);
    expect(referenceVisible(13, { ...lon, south: south - 0.1, north: south + 0.001 })).toBe(true);
    expect(referenceVisible(13, { ...lon, south: south - 0.1, north: south - 0.001 })).toBe(false);
    // Between the rectangle and the padded edge the extract may still hold tiles: the credit shows.
    expect(referenceVisible(13, { ...lat, west: REFERENCE_AREA[2] + 0.1, east: REFERENCE_AREA[2] + 0.2 })).toBe(true);
    expect(referenceVisible(13, { west: west - 1, south: south - 1, east: east + 1, north: north + 1 })).toBe(true);
  });

  it('reads longitudes in any world copy (getBounds may run past ±180)', () => {
    expect(referenceVisible(13, { west: MILAN.west + 360, south: MILAN.south, east: MILAN.east + 360, north: MILAN.north })).toBe(true);
    expect(referenceVisible(13, { west: MILAN.west - 360, south: MILAN.south, east: MILAN.east - 360, north: MILAN.north })).toBe(true);
    expect(referenceVisible(13, { west: ROME.west + 360, south: MILAN.south, east: ROME.east + 360, north: MILAN.north })).toBe(false);
    expect(referenceVisible(10, { west: -200, south: 45, east: 200, north: 46 })).toBe(true);
  });
});

/** A fake map with a layer order, a camera and `moveend` listeners. */
function fakeMap(zoom: number, view: typeof MILAN) {
  const order = baseStyle({}).layers.map((l) => l.id);
  const sources = new Map<string, unknown>();
  const listeners = new Map<string, Set<() => void>>();
  const layout = new Map<string, unknown>();
  const camera = { zoom, view };
  const map: ReferenceMap = {
    addSource: (id, s) => void sources.set(id, s),
    getSource: (id) => sources.get(id),
    removeSource: (id) => void sources.delete(id),
    addLayer: (l: LayerSpecification, before?: string) => {
      if (order.includes(l.id)) throw new Error(`layer ${l.id} exists`);
      order.splice(before ? order.indexOf(before) : order.length, 0, l.id);
    },
    getLayer: (id) => (order.includes(id) ? { id } : undefined),
    removeLayer: (id) => void order.splice(order.indexOf(id), 1),
    setLayoutProperty: (id, name, value) => void layout.set(`${id}.${name}`, value),
    getZoom: () => camera.zoom,
    getBounds: () => ({
      getWest: () => camera.view.west,
      getSouth: () => camera.view.south,
      getEast: () => camera.view.east,
      getNorth: () => camera.view.north,
    }),
    on: (t, f) => void (listeners.get(t) ?? listeners.set(t, new Set()).get(t)!).add(f),
    off: (t, f) => void listeners.get(t)?.delete(f),
  };
  const move = (z: number, v = camera.view) => {
    camera.zoom = z;
    camera.view = v;
    for (const f of listeners.get('moveend') ?? []) f();
  };
  return { map, order, sources, listeners, layout, move };
}

/** Resolves pending promise callbacks. */
const settle = () => new Promise((r) => setTimeout(r, 0));

function setup(zoom: number, view = MILAN, probe = vi.fn(async (_url: string) => {})) {
  const fake = fakeMap(zoom, view);
  const views: ReferenceView[] = [];
  let lang: 'en' | 'it' = 'en';
  const layer = new ReferenceLayer(fake.map, 'http://localhost:4244', {
    probe,
    lang: () => lang,
    onChange: (v) => views.push({ ...v }),
  });
  return { ...fake, layer, probe, views, setLang: (l: 'en' | 'it') => (lang = l) };
}

describe('ReferenceLayer: lazy loading from zoom 10', () => {
  it('requests nothing below zoom 10, even over Milan', async () => {
    const h = setup(9.5);
    await settle();
    h.move(9.99);
    await settle();
    expect(h.probe).not.toHaveBeenCalled();
    expect(h.sources.size).toBe(0);
    expect(h.layer.state).toBe('idle');
    expect(h.views).toEqual([]);
  });

  it('outside the area at city zoom reads only the header: the legend says where it is, the credit stays off', async () => {
    const h = setup(13, ROME);
    await settle();
    h.move(15, ROME);
    await settle();
    expect(h.probe).toHaveBeenCalledTimes(1);
    expect(h.views).toEqual([{ shown: false, legend: true }]);
    h.move(9, ROME);
    expect(h.views.at(-1)).toEqual({ shown: false, legend: false });
  });

  it('reads the header the first time it is visible, then adds the source and layers between the fills and the lakes', async () => {
    const h = setup(9);
    h.move(13, MILAN);
    expect(h.probe).toHaveBeenCalledTimes(1);
    expect(h.probe).toHaveBeenCalledWith(`http://localhost:4244${REFERENCE_ARCHIVE}`);
    expect(h.layer.state).toBe('loading');
    expect(h.views).toEqual([]);
    await settle();
    expect(h.layer.state).toBe('ready');
    expect(h.sources.get(REFERENCE_SOURCE)).toEqual(referenceSource('http://localhost:4244'));
    const refs = h.order.filter((id) => id.startsWith(REFERENCE_PREFIX));
    expect(refs).toEqual(KEPT_LAYERS.map(refId));
    const at = (id: string) => h.order.indexOf(id);
    expect(at(REFERENCE_SLOT)).toBeLessThan(at(refs[0]));
    expect(at(refs.at(-1)!)).toBeLessThan(at('lakes'));
    expect(h.views).toEqual([{ shown: true, legend: true }]);
    expect(h.layer.shown).toBe(true);
  });

  it('keeps a polity fill added later for a new era under the reference', async () => {
    const h = setup(13);
    await settle();
    h.map.addLayer({ id: 'polity-fill@1500', type: 'fill', source: 'polities@1500' }, POLITY_FILL_BEFORE);
    const at = (id: string) => h.order.indexOf(id);
    expect(at('polity-fill@1500')).toBeLessThan(at(refId('water')));
  });

  it('reads the header once: zooming out hides it and zooming back in shows it again without a new request', async () => {
    const h = setup(13);
    await settle();
    h.move(9);
    h.move(12, ROME);
    h.move(14, MILAN);
    await settle();
    expect(h.probe).toHaveBeenCalledTimes(1);
    expect(h.views).toEqual([
      { shown: true, legend: true },
      { shown: false, legend: false },
      { shown: false, legend: true },
      { shown: true, legend: true },
    ]);
  });

  it('does not report shown when the camera left before the header loaded', async () => {
    const h = setup(13);
    h.move(8);
    await settle();
    expect(h.layer.state).toBe('ready');
    expect(h.views).toEqual([]);
  });
});

describe('ReferenceLayer: a missing archive degrades silently', () => {
  it('adds no source or layer, never shows, logs nothing and never asks again', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = setup(13, MILAN, vi.fn(async () => Promise.reject(new Error('HTTP 404'))));
    await settle();
    expect(h.layer.state).toBe('missing');
    h.move(14);
    h.move(9);
    h.move(13);
    await settle();
    expect(h.probe).toHaveBeenCalledTimes(1);
    expect(h.sources.size).toBe(0);
    expect(h.order.filter((id) => id.startsWith(REFERENCE_PREFIX))).toEqual([]);
    expect(h.views).toEqual([]);
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    error.mockRestore();
    warn.mockRestore();
  });

  it('ignores a header that arrives after dispose', async () => {
    let resolve!: () => void;
    const h = setup(13, MILAN, vi.fn(() => new Promise<void>((r) => (resolve = r))));
    h.layer.dispose();
    resolve();
    await settle();
    expect(h.sources.size).toBe(0);
    expect(h.views).toEqual([]);
  });
});

describe('ReferenceLayer: language and dispose', () => {
  it('changes only the label text when the language changes', async () => {
    const h = setup(13);
    await settle();
    h.setLang('it');
    h.layer.langChanged();
    expect([...h.layout.keys()].sort()).toEqual(LABEL_LAYERS.map((id) => `${refId(id)}.text-field`).sort());
    expect(h.layout.get(`${refId('places_locality')}.text-field`)).toEqual(referenceLabel('it'));
  });

  it('removes its layers, its source and its listener, and reports it no longer shows', async () => {
    const h = setup(13);
    await settle();
    h.layer.dispose();
    expect(h.order).toEqual(baseStyle({}).layers.map((l) => l.id));
    expect(h.sources.size).toBe(0);
    expect(h.listeners.get('moveend')?.size).toBe(0);
    expect(h.views).toEqual([{ shown: true, legend: true }, { shown: false, legend: false }]);
  });
});
