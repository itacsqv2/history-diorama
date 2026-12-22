import { describe, expect, it } from 'vitest';
import { hashValue, hashWith } from './hash';
import { DEFAULT_LAYERS, encodeLayers, LAYER_IDS, layersEdit, MAP_LAYER_IDS, parseLayers, referenceCredited, type Layers } from './layers';

/** #62: the `l` key round trip (AC-12, layers part). Only layers that differ from the default are stored. */
const off = (...ids: (typeof LAYER_IDS)[number][]): Layers => ({ ...DEFAULT_LAYERS, ...Object.fromEntries(ids.map((id) => [id, false])) });

describe('layers in the hash (#62, design 3.8)', () => {
  it('has the four map layers on, the fossils, the voyages and "verified only" off by default, and a default view writes no `l`', () => {
    expect(LAYER_IDS).toEqual(['borders', 'events', 'places', 'reference', 'life', 'flows', 'roads', 'verified']);
    expect(MAP_LAYER_IDS.filter((id) => DEFAULT_LAYERS[id])).toEqual(['borders', 'events', 'places', 'reference']);
    expect(DEFAULT_LAYERS.life).toBe(false);
    // The voyage layer (#270) is off by default too, and a difference from the default only when it is on.
    expect(DEFAULT_LAYERS.flows).toBe(false);
    expect(encodeLayers({ ...DEFAULT_LAYERS, flows: true })).toBe('flows');
    expect(parseLayers('flows')).toEqual({ ...DEFAULT_LAYERS, flows: true });
    // So is the Roman road layer (#270 PR 3), which sits under the voyages in the menu.
    expect(DEFAULT_LAYERS.roads).toBe(false);
    expect(encodeLayers({ ...DEFAULT_LAYERS, roads: true })).toBe('roads');
    expect(parseLayers('flows,roads')).toEqual({ ...DEFAULT_LAYERS, flows: true, roads: true });
    expect(DEFAULT_LAYERS.verified).toBe(false);
    // The fossil layer is a difference from the default only when it is on (#203).
    expect(encodeLayers({ ...DEFAULT_LAYERS, life: true })).toBe('life');
    expect(parseLayers('life')).toEqual({ ...DEFAULT_LAYERS, life: true });
    expect(parseLayers('-life')).toEqual(DEFAULT_LAYERS);
    expect(encodeLayers(DEFAULT_LAYERS)).toBeNull();
    expect(hashWith('#t=1500&s=200', { l: encodeLayers(DEFAULT_LAYERS) })).toBe('#t=1500&s=200');
  });

  it('round-trips every combination, in a fixed order, with only the layers turned off', () => {
    expect(encodeLayers(off('events'))).toBe('-events');
    expect(encodeLayers(off('reference', 'borders'))).toBe('-borders,-reference');
    for (let mask = 0; mask < 2 ** LAYER_IDS.length; mask++) {
      const layers = Object.fromEntries(LAYER_IDS.map((id, i) => [id, (mask & (1 << i)) === 0])) as unknown as Layers;
      expect(parseLayers(encodeLayers(layers))).toEqual(layers);
      expect(layersEdit('', `#t=1500&l=${encodeLayers(layers) ?? ''}`).layers ?? DEFAULT_LAYERS).toEqual(
        encodeLayers(layers) === null ? DEFAULT_LAYERS : layers,
      );
    }
  });

  it('opens an old link with no `l` on the default, and one that names a default value on the default', () => {
    expect(layersEdit('', '#t=1500&s=200&c=9.19,45.46&z=11')).toEqual({ layers: DEFAULT_LAYERS, remove: false });
    expect(parseLayers('events,borders')).toEqual(DEFAULT_LAYERS);
  });

  it('ignores IDs it does not know, so a link from a later version still opens', () => {
    expect(parseLayers('-terrain')).toEqual(DEFAULT_LAYERS);
    expect(parseLayers('-events,-terrain,rivers')).toEqual(off('events'));
    expect(layersEdit('', '#l=-places,-x-1')).toEqual({ layers: off('places'), remove: false });
  });

  it('falls back to the default for an invalid value, and removes it', () => {
    for (const bad of ['', ',', '-events,', ',-events', '-', '--events', '-Events', 'events;', '-events,-events', '-events,events', '%2Devents', '1events', `-${'a'.repeat(40)}`]) {
      expect(parseLayers(bad), bad).toBeNull();
      expect(layersEdit('', `#t=1500&l=${bad}`), bad).toEqual({ layers: DEFAULT_LAYERS, remove: true });
    }
    expect(parseLayers(Array.from({ length: 33 }, (_, i) => `-x${i}`).join(','))).toBeNull();
  });

  it('on a hand edit, follows a changed `l` and leaves the layers alone when `l` did not change (INV-1)', () => {
    expect(layersEdit('#t=1500&l=-events', '#t=1450&l=-events')).toEqual({ layers: null, remove: false });
    expect(layersEdit('#t=1500', '#t=1450')).toEqual({ layers: null, remove: false });
    expect(layersEdit('#t=1500&l=-events', '#t=1500&l=-borders')).toEqual({ layers: off('borders'), remove: false });
    expect(layersEdit('#t=1500&l=-events', '#t=1500')).toEqual({ layers: DEFAULT_LAYERS, remove: false });
    expect(layersEdit('#t=1500', '#t=1500&l=nope!')).toEqual({ layers: DEFAULT_LAYERS, remove: true });
  });

  it('keeps "verified only" as `verified` in `l`, so old links open unfiltered and a hand edit turns it on or off (#156)', () => {
    const verified: Layers = { ...DEFAULT_LAYERS, verified: true };
    expect(encodeLayers(verified)).toBe('verified');
    expect(encodeLayers({ ...verified, borders: false })).toBe('-borders,verified');
    expect(parseLayers('verified')).toEqual(verified);
    expect(parseLayers('verified,-events')).toEqual({ ...verified, events: false });
    // `-verified` names the default: valid, and the filter stays off.
    expect(parseLayers('-verified')).toEqual(DEFAULT_LAYERS);
    // A link made before #156, with or without `l`, opens unfiltered.
    expect(layersEdit('', '#t=1500&l=-borders')).toEqual({ layers: off('borders'), remove: false });
    expect(layersEdit('', '#t=1500')).toEqual({ layers: DEFAULT_LAYERS, remove: false });
    // An unknown ID next to it is ignored; the same ID twice is invalid as a whole.
    expect(parseLayers('verified,-terrain')).toEqual(verified);
    expect(layersEdit('', '#l=verified,-verified')).toEqual({ layers: DEFAULT_LAYERS, remove: true });
    expect(layersEdit('#t=1500', '#t=1500&l=verified')).toEqual({ layers: verified, remove: false });
    expect(layersEdit('#t=1500&l=verified', '#t=1500')).toEqual({ layers: DEFAULT_LAYERS, remove: false });
  });

  it('credits the reference from the request on and until the map has drawn without it (review L1)', () => {
    const on = DEFAULT_LAYERS;
    const offRef = off('reference');
    // Turning on: requested on, the map has not drawn it yet. The credit is already there.
    expect(referenceCredited(on, offRef, true)).toBe(true);
    // Turning off: requested off, the map still draws it. The credit stays.
    expect(referenceCredited(offRef, on, true)).toBe(true);
    // Settled either way.
    expect(referenceCredited(on, on, true)).toBe(true);
    expect(referenceCredited(offRef, offRef, true)).toBe(false);
    // Out of the reference's view nothing is credited.
    for (const [r, d] of [[on, on], [on, offRef], [offRef, on], [offRef, offRef]]) expect(referenceCredited(r, d, false)).toBe(false);
  });

  it('a toggle writes only `l`: the date, window, centre, zoom and the other keys keep their exact text (INV-1)', () => {
    const hash = '#t=1450.5&s=50&c=9.19012,45.46427&z=11.25&p=flat&lang=it&sel=wd:Q1';
    const toggled = hashWith(hash, { l: encodeLayers(off('events')) });
    expect(toggled).toBe(`${hash}&l=-events`);
    const back = hashWith(toggled, { l: encodeLayers(DEFAULT_LAYERS) });
    expect(back).toBe(hash);
    for (const key of ['t', 's', 'c', 'z', 'p', 'lang', 'sel']) expect(hashValue(toggled, key)).toBe(hashValue(hash, key));
  });
});
