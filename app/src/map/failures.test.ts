import { describe, expect, it } from 'vitest';
import type { LayerSpecification } from 'maplibre-gl';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import en from '../i18n/en.json';
import it_ from '../i18n/it.json';
import { translator, type Catalogue } from '../i18n/catalogue';
import {
  borderNotice,
  FAILED_BEFORE,
  FAILED_LAYER,
  FAILED_SOURCE,
  failedLayer,
  failedSource,
  FailureOverlay,
  HATCH,
  HATCH_GROUND,
  HATCH_LINE,
  hatchBoxes,
  hatchData,
  hatchPixels,
  tileBox,
  WORLD,
  type OverlayMap,
} from './failures';
import { stipplePixels } from './stipple';
import { baseStyle, polityLayers, STIPPLE } from './style';

const colours = ({ data }: { data: Uint8Array }) => {
  const out = new Set<string>();
  for (let i = 0; i < data.length; i += 4) out.add([...data.subarray(i, i + 4)].join(','));
  return out;
};

describe('"not loaded" hatch versus "no polity recorded" stipple (AC-9, INV-3)', () => {
  it('uses its own image, and no colour of it appears in the stipple', () => {
    expect(HATCH).not.toBe(STIPPLE);
    const hatch = colours(hatchPixels());
    expect(hatch).toEqual(new Set([[...HATCH_GROUND, 255].join(','), [...HATCH_LINE, 255].join(',')]));
    for (const c of colours(stipplePixels())) expect(hatch.has(c)).toBe(false);
  });

  it('draws diagonal lines that join across tiles', () => {
    const { width, data } = hatchPixels();
    const isLine = (x: number, y: number) => data[(y * width + x) * 4] === HATCH_LINE[0];
    expect(isLine(0, 0)).toBe(true);
    expect(isLine(15, 1)).toBe(true); // continues on the next tile's (0, 0)
    expect(isLine(8, 0)).toBe(false);
  });

  it('is the only layer with the hatch, and the stipple layer never uses it', () => {
    const archive = { tiles: '/t.pmtiles', labels: '/l.json', layer: 'polities' };
    const { below, above } = polityLayers(archive, 1450, 'en');
    const layers: LayerSpecification[] = [...baseStyle({}).layers, failedLayer(), ...below, ...above];
    const pattern = (l: LayerSpecification) => (l.type === 'fill' ? l.paint?.['fill-pattern'] : undefined);
    expect(layers.filter((l) => pattern(l) === HATCH).map((l) => l.id)).toEqual([FAILED_LAYER]);
    expect(layers.filter((l) => pattern(l) === STIPPLE).map((l) => l.id)).toEqual(['land-unrecorded']);
  });

  it('is a valid style layer and source', () => {
    const style = baseStyle({});
    style.sources[FAILED_SOURCE] = failedSource();
    style.layers.push(failedLayer());
    expect(validateStyleMin(style)).toEqual([]);
  });
});

describe('tile boxes (design 3.6, "Failed tiles")', () => {
  it('covers the whole Web Mercator world at zoom 0', () => {
    const [w, s, e, n] = tileBox({ z: 0, x: 0, y: 0 });
    expect([w, e]).toEqual([-180, 180]);
    expect(s).toBeCloseTo(-85.0511, 3);
    expect(n).toBeCloseTo(85.0511, 3);
    expect(WORLD[3]).toBeCloseTo(n, 9);
  });

  it('gives the north-west quarter at zoom 1, and Europe at zoom 3', () => {
    const nw = tileBox({ z: 1, x: 0, y: 0 });
    expect(nw[0]).toBe(-180);
    expect(nw[1]).toBeCloseTo(0, 9);
    expect(nw[2]).toBe(0);
    const [w, s, e, n] = tileBox({ z: 3, x: 4, y: 2 });
    expect([w, e]).toEqual([0, 45]);
    expect(s).toBeCloseTo(40.9799, 3);
    expect(n).toBeCloseTo(66.5133, 3);
  });

  it('makes one closed polygon per box', () => {
    const data = hatchData([[0, 1, 2, 3]]) as { features: { geometry: { coordinates: number[][][] } }[] };
    expect(data.features).toHaveLength(1);
    expect(data.features[0].geometry.coordinates[0]).toEqual([[0, 1], [2, 1], [2, 3], [0, 3], [0, 1]]);
  });

  it('hatches failed tiles, or the whole world when no borders loaded', () => {
    expect(hatchBoxes({ kind: 'ok' })).toEqual([]);
    expect(hatchBoxes({ kind: 'tiles', tiles: [{ z: 0, x: 0, y: 0 }] })).toEqual([tileBox({ z: 0, x: 0, y: 0 })]);
    expect(hatchBoxes({ kind: 'stale', shownYear: 1450, tiles: [] })).toEqual([]);
    expect(hatchBoxes({ kind: 'none' })).toEqual([WORLD]);
  });
});

function fakeOverlayMap() {
  const order = ['sea', 'land-unrecorded', 'land-edge', 'lakes'];
  const sources = new Map<string, { data?: unknown }>();
  const images = new Set<string>();
  const data: unknown[] = [];
  const map: OverlayMap = {
    addSource: (id) => void sources.set(id, { setData: (d: unknown) => void data.push(d) } as never),
    removeSource: (id) => void sources.delete(id),
    getSource: (id) => sources.get(id),
    addLayer: (l, before) => void order.splice(before ? order.indexOf(before) : order.length, 0, l.id),
    removeLayer: (id) => void order.splice(order.indexOf(id), 1),
    getLayer: (id) => (order.includes(id) ? { id } : undefined),
    hasImage: (id) => images.has(id),
    addImage: (id) => void images.add(id),
  };
  return { map, order, sources, images, data };
}

describe('FailureOverlay', () => {
  it('sits right above the stipple, under the land edge and so under every polity layer', () => {
    const f = fakeOverlayMap();
    new FailureOverlay(f.map);
    expect(f.order).toEqual(['sea', 'land-unrecorded', FAILED_LAYER, FAILED_BEFORE, 'lakes']);
    expect(f.images.has(HATCH)).toBe(true);
  });

  it('sets new data only when the boxes change, and removes itself', () => {
    const f = fakeOverlayMap();
    const o = new FailureOverlay(f.map);
    o.show([]);
    expect(f.data).toHaveLength(0);
    o.show([WORLD]);
    o.show([WORLD]);
    expect(f.data).toHaveLength(1);
    o.dispose();
    expect(f.order).not.toContain(FAILED_LAYER);
    expect(f.sources.has(FAILED_SOURCE)).toBe(false);
  });
});

describe('borderNotice (AC-24, border part)', () => {
  const tEn = translator(en as Catalogue, 'en');
  const tIt = translator(it_ as Catalogue, 'it');

  it('says nothing when the borders are loaded', () => {
    expect(borderNotice({ kind: 'ok' }, 1500, 'en', tEn)).toBeNull();
  });

  it('reads "Some data could not be loaded." in the active language, and explains the hatch', () => {
    const tiles = { kind: 'tiles', tiles: [{ z: 3, x: 4, y: 2 }] } as const;
    expect(borderNotice(tiles, 1500, 'en', tEn)).toEqual({ text: 'Some data could not be loaded.', hatched: true });
    expect(borderNotice(tiles, 1500, 'it', tIt)).toEqual({ text: 'Non è stato possibile caricare alcuni dati.', hatched: true });
  });

  it('never lets old borders pass for those of the date: it names both years', () => {
    const stale = { kind: 'stale', shownYear: 1450, tiles: [] } as const;
    expect(borderNotice(stale, 1550.4, 'en', tEn)).toEqual({
      text: 'Some data could not be loaded. The borders shown are those of 1450, not of 1550.',
      hatched: false,
    });
    expect(borderNotice({ ...stale, shownYear: -43 }, 1550, 'it', tIt)?.text).toBe(
      'Non è stato possibile caricare alcuni dati. I confini mostrati sono quelli del 44 a.C., non del 1550.',
    );
  });

  it('says no borders are shown when none loaded', () => {
    expect(borderNotice({ kind: 'none' }, 1500, 'en', tEn)).toEqual({ text: 'Some data could not be loaded. No borders are shown.', hatched: true });
  });
});
