import { describe, expect, it } from 'vitest';
import type { FilterSpecification, LayerSpecification } from 'maplibre-gl';
import { createPropertyExpression, featureFilter, latest, validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { PLACE_TILE_MIN_ZOOM } from '@diorama/schema';
import { BIG_BANG } from '@diorama/time';
import { TIMELINE_END } from '../timeline/scale';
import { EVENT_LAYERS, EventLayer, ITEM_LAYER, type EventMap } from './events';
import { ItemRing } from './items';
import {
  PLACE_ICON,
  PLACE_LAYER_ORDER,
  PLACE_LAYERS,
  PLACE_SOURCE,
  placeFilter,
  PlaceLayer,
  placeLabelText,
  placeLayers,
  placeSource,
  placeYear,
  squareImage,
  SQUARE_HALF_PX,
  type PlaceMap,
} from './places';
import { baseStyle, labelText, LABEL_FONT } from './style';

/**
 * Place squares (#58 PR 1): the date filter of design 3.5, the names of design 3.10, zoom 11 and the
 * layer order. Filters and names are evaluated by MapLibre's own style-spec engine.
 */

/** Whether MapLibre's filter keeps a place with these tile properties. */
function keeps(year: number, properties: Record<string, unknown>): boolean {
  return featureFilter(placeFilter(year), 'layers[0].filter').filter({ zoom: 11 }, { type: 1, properties } as never);
}

describe('the date filter (design 3.5: [f, t), a missing bound read with coalesce)', () => {
  it('keeps Santa Maria delle Grazie, f 1401 and no t, from 1401 on, for ever', () => {
    const smg = { id: 'wd:Q244952', n: 'Santa Maria delle Grazie', f: 1401 };
    expect(keeps(1400, smg)).toBe(false);
    expect(keeps(1401, smg)).toBe(true);
    expect(keeps(1500, smg)).toBe(true);
    expect(keeps(2025, smg)).toBe(true);
    expect(keeps(1350, smg)).toBe(false);
  });

  it('keeps a place with both bounds in the half-open [f, t): t itself is out', () => {
    const p = { f: 1494, t: 1559 };
    expect(keeps(1493, p)).toBe(false);
    expect(keeps(1494, p)).toBe(true);
    expect(keeps(1558, p)).toBe(true);
    expect(keeps(1559, p)).toBe(false);
  });

  it('reads a missing f as -∞, and a place with no interval matches every year', () => {
    expect(keeps(-3000, { t: 1500 })).toBe(true);
    expect(keeps(1499, { t: 1500 })).toBe(true);
    expect(keeps(1500, { t: 1500 })).toBe(false);
    expect(keeps(-3000, {})).toBe(true);
    expect(keeps(2025, {})).toBe(true);
  });

  it('keeps a place with no f at the Big Bang, and one with no t at the end of the timeline', () => {
    expect(keeps(Math.floor(BIG_BANG), { t: 1500 })).toBe(true);
    expect(keeps(Math.floor(BIG_BANG), {})).toBe(true);
    expect(keeps(Math.floor(BIG_BANG), { f: 1401 })).toBe(false);
    expect(keeps(Math.floor(TIMELINE_END), { f: 1401 })).toBe(true);
  });

  it('takes a fractional start as it is: La Scala, f 1778.586, shows from 1779', () => {
    expect(keeps(1778, { f: 1778.5863013698631 })).toBe(false);
    expect(keeps(1779, { f: 1778.5863013698631 })).toBe(true);
  });

  it('filters on the calendar year that holds the date', () => {
    expect(placeYear(1500)).toBe(1500);
    expect(placeYear(1500.99)).toBe(1500);
    expect(placeYear(-0.5)).toBe(-1);
  });
});

/** The text MapLibre draws for a place, and its sections. */
function labelOf(lang: 'en' | 'it', properties: Record<string, unknown>, expression = placeLabelText(lang)): { text: string; sections: { text: string; scale: number | null; colour: string | null }[] } {
  const parsed = createPropertyExpression(expression, 'layers[0].layout.text-field', latest.layout_symbol['text-field'] as never);
  if (parsed.result !== 'success') throw new Error(JSON.stringify(parsed.value));
  const value = parsed.value.evaluate({ zoom: 11 }, { type: 'Point', properties } as never) as unknown;
  if (typeof value === 'string') return { text: value, sections: [{ text: value, scale: null, colour: null }] };
  const sections = (value as { sections: { text: string; scale: number | null; textColor: { toString(): string } | null }[] }).sections.map((s) => ({
    text: s.text,
    scale: s.scale,
    colour: s.textColor ? s.textColor.toString() : null,
  }));
  return { text: sections.map((s) => s.text).join(''), sections };
}

describe('place names (design 3.10: n_it for Italian, else n with the fallback marker)', () => {
  const smg = { n: 'Santa Maria delle Grazie', n_it: 'chiesa di Santa Maria delle Grazie' };

  it('Italian shows n_it, with no marker', () => {
    expect(labelOf('it', smg).text).toBe('chiesa di Santa Maria delle Grazie');
    expect(labelOf('it', smg).sections).toHaveLength(1);
  });

  it('English shows n, with no marker, when n is English', () => {
    expect(labelOf('en', smg).text).toBe('Santa Maria delle Grazie');
    expect(labelOf('en', smg).sections).toHaveLength(1);
  });

  it('Italian without n_it shows n with a separate, smaller, lighter EN marker', () => {
    const { text, sections } = labelOf('it', { n: 'Monza Cathedral' });
    expect(text).toBe('Monza Cathedral EN');
    expect(sections.map((s) => s.text)).toEqual(['Monza Cathedral', ' EN']);
    expect(sections[1]!.scale).toBe(0.75);
    // The marker of the polity names: the same scale and colour (FALLBACK_MARKER_COLOUR).
    const polity = labelOf('it', { n: 'Kingdom of Hungary' }, labelText('it')).sections[1]!;
    expect(polity.colour).not.toBeNull();
    expect(sections[1]).toEqual({ ...polity, text: ' EN' });
  });

  it('Italian without n_it marks n with its own language when it is not English', () => {
    expect(labelOf('it', { n: 'Catanauan', n_lang: 'mul' }).sections.map((s) => s.text)).toEqual(['Catanauan', ' MUL']);
    expect(labelOf('it', { n: '北京', n_lang: 'zh' }).text).toBe('北京 ZH');
  });

  it('English marks n when it is not English, such as a place named only in Italian', () => {
    // A place labelled only in Italian: n is that label, n_lang is it, and n_it holds it too (pipeline/publish/places.py).
    const onlyItalian = { n: 'chiesa di San Fedele', n_lang: 'it', n_it: 'chiesa di San Fedele' };
    expect(labelOf('en', onlyItalian).sections.map((s) => s.text)).toEqual(['chiesa di San Fedele', ' IT']);
    expect(labelOf('it', onlyItalian).text).toBe('chiesa di San Fedele');
    expect(labelOf('en', { n: 'Catanauan', n_lang: 'mul' }).text).toBe('Catanauan MUL');
  });
});

describe('zoom 11 (decision B4: no place tile below PLACE_TILE_MIN_ZOOM)', () => {
  it('the source and both layers start at zoom 11', () => {
    expect(PLACE_TILE_MIN_ZOOM).toBe(11);
    expect(placeSource('http://localhost').minzoom).toBe(11);
    expect(placeSource('http://localhost').url).toBe('pmtiles://http://localhost/data/places.pmtiles');
    for (const layer of placeLayers(1500, 'en')) expect(layer.minzoom, layer.id).toBe(11);
  });

  it('adds nothing to the map below zoom 11, and the source and layers once the camera reaches it', () => {
    const fake = fakeMap(10.5);
    const places = new PlaceLayer(fake.map, 'http://localhost', () => ({ t: 1500, lang: 'en' }), { throttle: manual().throttle });
    expect(fake.sources.size).toBe(0);
    expect(fake.layers).toEqual(['sea']);
    expect(fake.images.size).toBe(0);
    expect(places.added).toBe(false);
    fake.zoom = 10.99;
    fake.fire('zoom');
    expect(fake.sources.size).toBe(0);
    fake.zoom = 11;
    fake.fire('zoom');
    expect([...fake.sources.keys()]).toEqual([PLACE_SOURCE]);
    expect(fake.layers).toEqual(['sea', ...PLACE_LAYER_ORDER]);
    expect(fake.images.get(PLACE_ICON)).toEqual({ sdf: true, pixelRatio: 1 });
    expect(places.year).toBe(1500);
    // Back below 11 and in again: added once.
    fake.zoom = 9;
    fake.fire('zoom');
    fake.zoom = 12;
    fake.fire('zoom');
    expect(fake.layers).toEqual(['sea', ...PLACE_LAYER_ORDER]);
    places.dispose();
    expect(fake.layers).toEqual(['sea']);
    expect(fake.sources.size).toBe(0);
    expect(fake.images.size).toBe(0);
    expect([...fake.listeners.values()].every((s) => s.size === 0)).toBe(true);
  });

  it('a map opened at zoom 11 or more adds them at once', () => {
    const fake = fakeMap(14);
    new PlaceLayer(fake.map, 'http://localhost', () => ({ t: 1500, lang: 'en' }));
    expect(fake.layers).toEqual(['sea', ...PLACE_LAYER_ORDER]);
  });
});

describe('the date and the language', () => {
  it('follows the date through the throttle, setting the filter only when the year changes', () => {
    const fake = fakeMap(11);
    let inputs = { t: 1500, lang: 'en' as 'en' | 'it' };
    const th = manual();
    const places = new PlaceLayer(fake.map, 'http://localhost', () => inputs, { throttle: th.throttle });
    inputs = { ...inputs, t: 1350 };
    places.timeChanged();
    expect(fake.filters).toEqual([]); // nothing until the throttle applies
    th.flush();
    expect(fake.filters).toEqual(PLACE_LAYER_ORDER.map((id) => [id, placeFilter(1350)]));
    expect(places.year).toBe(1350);
    inputs = { ...inputs, t: 1350.6 };
    places.timeChanged();
    th.flush();
    expect(fake.filters).toHaveLength(2); // the same year: no new filter
  });

  it('a date change before zoom 11 is the year the layers start with', () => {
    const fake = fakeMap(5);
    let inputs = { t: 1500, lang: 'en' as 'en' | 'it' };
    const th = manual();
    const places = new PlaceLayer(fake.map, 'http://localhost', () => inputs, { throttle: th.throttle });
    inputs = { ...inputs, t: 1350 };
    places.timeChanged();
    th.flush();
    expect(fake.filters).toEqual([]);
    fake.zoom = 11;
    fake.fire('zoom');
    expect(places.year).toBe(1350);
    expect(fake.added.find((l) => l.id === PLACE_LAYERS.square)?.filter).toEqual(placeFilter(1350));
  });

  it('switches the label text with the language, and nothing else', () => {
    const fake = fakeMap(11);
    let inputs = { t: 1500, lang: 'en' as 'en' | 'it' };
    const places = new PlaceLayer(fake.map, 'http://localhost', () => inputs);
    inputs = { ...inputs, lang: 'it' };
    places.langChanged();
    expect(fake.layout).toEqual([[PLACE_LAYERS.label, 'text-field', placeLabelText('it')]]);
    places.langChanged();
    expect(fake.layout).toHaveLength(1);
  });
});

describe('dispose after map.remove() (#58 review M1)', () => {
  it('does not throw when the style is gone: getLayer and getSource return undefined, hasImage throws', () => {
    const fake = fakeMap(11);
    const places = new PlaceLayer(fake.map, 'http://localhost', () => ({ t: 1500, lang: 'en' }));
    // What MapLibre's remove() leaves: no style, so its getters find nothing and hasImage throws.
    fake.layers.length = 0;
    fake.sources.clear();
    const gone = () => {
      throw new TypeError("Cannot read properties of undefined (reading 'getImage')");
    };
    fake.map.hasImage = gone;
    fake.map.removeImage = gone;
    expect(() => places.dispose()).not.toThrow();
  });

  it('never touches the image when the layers were never added', () => {
    const fake = fakeMap(3);
    const places = new PlaceLayer(fake.map, 'http://localhost', () => ({ t: 1500, lang: 'en' }));
    fake.map.hasImage = () => {
      throw new TypeError('no style');
    };
    expect(() => places.dispose()).not.toThrow();
  });
});

describe('a failed archive', () => {
  it('is an error of the places source with no tile; a failed tile or another source is not', () => {
    const fake = fakeMap(11);
    const places = new PlaceLayer(fake.map, 'http://localhost', () => ({ t: 1500, lang: 'en' }));
    fake.fire('error', { sourceId: 'polities@1500' });
    fake.fire('error', { sourceId: PLACE_SOURCE, tile: { tileID: {} } });
    expect(places.failed).toBe(false);
    fake.fire('error', { sourceId: PLACE_SOURCE, error: new Error('404') });
    expect(places.failed).toBe(true);
  });
});

describe('layer order (decision 1: under the event halo; the ring stays last)', () => {
  it('puts the place layers directly under the halo, and keeps them there when an archive lands on top', () => {
    const fake = fakeMap(5);
    const events = new EventLayer(fake.map as unknown as EventMap, { query: () => 1, workerFailed: false }, () => ({ t: 1500, span: 200, lang: 'en' }), {
      throttle: () => ({ push: () => {}, cancel: () => {} }),
      frame: () => () => {},
    });
    new ItemRing(fake.map as never);
    fake.fire('styledata');
    const places = new PlaceLayer(fake.map, 'http://localhost', () => ({ t: 1500, lang: 'en' }), { before: EVENT_LAYERS.halo });
    expect(fake.layers.slice(-3)).toEqual([EVENT_LAYERS.halo, EVENT_LAYERS.dot, ITEM_LAYER]);
    fake.zoom = 11;
    fake.fire('zoom');
    fake.fire('styledata');
    expect(fake.layers.slice(-5)).toEqual([PLACE_LAYERS.square, PLACE_LAYERS.label, EVENT_LAYERS.halo, EVENT_LAYERS.dot, ITEM_LAYER]);
    // Without polity names on the map the event titles sit right under the place layers.
    expect(fake.layers.at(-6)).toBe(EVENT_LAYERS.label);
    // The crossing adds an archive's labels on top: the tail comes back, and the event titles go under the names.
    fake.map.addLayer({ id: 'polity-label@1500', type: 'symbol', source: 'polity-labels@1500' } as LayerSpecification);
    fake.shown.push('polity-label@1500');
    fake.fire('styledata');
    expect(fake.layers.slice(-5)).toEqual([PLACE_LAYERS.square, PLACE_LAYERS.label, EVENT_LAYERS.halo, EVENT_LAYERS.dot, ITEM_LAYER]);
    expect(fake.layers.indexOf(EVENT_LAYERS.label)).toBe(fake.layers.indexOf('polity-label@1500') - 1);
    fake.moves.length = 0;
    fake.fire('styledata');
    expect(fake.moves).toEqual([]);
    places.dispose();
    fake.fire('styledata');
    expect(fake.layers.slice(-3)).toEqual([EVENT_LAYERS.halo, EVENT_LAYERS.dot, ITEM_LAYER]);
    events.dispose();
  });
});

describe('the style', () => {
  it.each(['en', 'it'] as const)('is valid MapLibre style with the place source and layers (%s)', (lang) => {
    const style = baseStyle({});
    style.sources = { ...style.sources, [PLACE_SOURCE]: placeSource('http://localhost') };
    style.layers = [...style.layers, ...placeLayers(1500, lang)];
    expect(validateStyleMin(style as never)).toEqual([]);
  });

  it('names are upright Inter 600, as the polity names; squares never hide and never hide a label', () => {
    const [square, label] = placeLayers(1500, 'en');
    expect(square!.type === 'symbol' && square!.layout).toMatchObject({ 'icon-image': PLACE_ICON, 'icon-allow-overlap': true, 'icon-ignore-placement': true });
    expect(label!.type === 'symbol' && label!.layout?.['text-font']).toEqual([LABEL_FONT]);
    for (const layer of [square!, label!]) expect((layer as { filter?: FilterSpecification }).filter).toEqual(placeFilter(1500));
  });

  it('the square is a signed distance field: the stroke above the edge value, its hollow and its outside below', () => {
    const { width, height, data } = squareImage();
    expect(width).toBe(height);
    const alpha = (x: number, y: number) => data[(Math.floor(y + height / 2) * width + Math.floor(x + width / 2)) * 4 + 3]!;
    const mid = SQUARE_HALF_PX - 1; // the middle of the 2 px stroke
    expect(alpha(0, 0)).toBeLessThan(192); // the hollow centre
    expect(alpha(mid, 0)).toBeGreaterThan(192);
    expect(alpha(0, -mid - 0.5)).toBeGreaterThan(192);
    expect(alpha(SQUARE_HALF_PX + 3, 0)).toBeLessThan(192);
    expect(alpha(-width / 2, -height / 2)).toBe(0); // the corner of the image
    // The RGB channels are unused: MapLibre colours an SDF icon with icon-color.
    expect(data.filter((_, i) => i % 4 !== 3).every((v) => v === 0)).toBe(true);
  });
});

/** A throttle that applies only when the test says so. */
function manual() {
  let pending: (() => void) | null = null;
  let apply: (() => void) | null = null;
  return {
    throttle: (fn: () => void) => {
      apply = fn;
      return { push: () => void (pending = apply), cancel: () => void (pending = null) };
    },
    flush: () => {
      const p = pending;
      pending = null;
      p?.();
    },
  };
}

/** A map with what `PlaceLayer`, `EventLayer` and `ItemRing` use. `layers` is the style's layer order. */
function fakeMap(initialZoom: number) {
  const layers: string[] = ['sea'];
  const added: (LayerSpecification & { filter?: unknown })[] = [];
  const sources = new Map<string, unknown>();
  const images = new Map<string, unknown>();
  const listeners = new Map<string, Set<(event?: unknown) => void>>();
  const filters: [string, unknown][] = [];
  const layout: [string, string, unknown][] = [];
  const moves: string[] = [];
  const shown: string[] = [];
  const state = { zoom: initialZoom };
  const map: PlaceMap & Record<string, unknown> = {
    addSource: (id: string, s: unknown) => void sources.set(id, s),
    getSource: (id: string) => (sources.has(id) ? { setData: () => {} } : undefined),
    removeSource: (id: string) => void sources.delete(id),
    addLayer: (l: LayerSpecification, before?: string) => {
      added.push(l);
      layers.splice(before && layers.includes(before) ? layers.indexOf(before) : layers.length, 0, l.id);
    },
    getLayer: (id: string) => (layers.includes(id) ? { id } : undefined),
    removeLayer: (id: string) => void layers.splice(layers.indexOf(id), 1),
    moveLayer: (id: string, before?: string) => {
      moves.push(id);
      layers.splice(layers.indexOf(id), 1);
      layers.splice(before ? layers.indexOf(before) : layers.length, 0, id);
    },
    getLayersOrder: () => [...layers],
    setFilter: (id: string, f: unknown) => void filters.push([id, f]),
    setLayoutProperty: (id: string, name: string, v: unknown) => void layout.push([id, name, v]),
    addImage: (id: string, _image: unknown, options: unknown) => void images.set(id, options),
    hasImage: (id: string) => images.has(id),
    removeImage: (id: string) => void images.delete(id),
    getZoom: () => state.zoom,
    on: (type: string, fn: (event?: unknown) => void) => void (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn),
    off: (type: string, fn: (event?: unknown) => void) => void listeners.get(type)?.delete(fn),
    once: () => {},
    getBounds: () => ({ getWest: () => 9, getSouth: () => 45, getEast: () => 9.4, getNorth: () => 45.6 }),
    getCenter: () => ({ lng: 9.17, lat: 45.47 }),
    getProjection: () => ({ type: 'mercator' }),
    project: () => ({ x: -1, y: -1 }),
    unproject: () => ({ lng: 0, lat: 0 }),
    getPaintProperty: (id: string) => (shown.includes(id) ? 1 : 0),
    getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }),
    isSourceLoaded: () => true,
  };
  const fire = (type: string, event?: unknown) => listeners.get(type)?.forEach((fn) => fn(event));
  return {
    map,
    layers,
    added,
    sources,
    images,
    listeners,
    filters,
    layout,
    moves,
    shown,
    fire,
    get zoom() {
      return state.zoom;
    },
    set zoom(z: number) {
      state.zoom = z;
    },
  };
}
