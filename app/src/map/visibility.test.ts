import { describe, expect, it } from 'vitest';
import { DEFAULT_LAYERS, MAP_LAYER_IDS, type Layers, type MapLayerId } from '../state/layers';
import { eventLayers } from './events';
import { failedLayer } from './failures';
import { flowLayers } from './flows';
import { fossilIds, fossilLayers } from './fossils';
import { ringLayer } from './items';
import { LABEL_FONT_FACES } from './fonts';
import { placeLayers } from './places';
import { roadLayers } from './roads';
import { referenceLayers } from './reference';
import { baseStyle, polityIds, polityLayers } from './style';
import { setShownLayers, withVisibility } from './shown';
import { applyVisibility, layerGroup, type VisibilityMap } from './visibility';

/**
 * #62: each toggle hides exactly its MapLibre layers. The layer list is the real one, built by the same
 * functions the map uses: the basemap, two polity archives (an era crossing), the "not loaded" hatch,
 * the modern reference, the place squares, the event markers and the selected item's ring.
 */
const ARCHIVE = { tiles: '/data/polities/1500.pmtiles', labels: '/data/polities/1500-labels.geojson', layer: 'polities' };

function styleIds(): string[] {
  const ids = baseStyle(LABEL_FONT_FACES).layers.map((l) => l.id);
  for (const era of [1500, 1000]) {
    const { below, above } = polityLayers(ARCHIVE, 1500, 'en', polityIds(era));
    ids.push(...below.map((l) => l.id), ...above.map((l) => l.id));
  }
  ids.push(polityLayers(ARCHIVE, 1500, 'en', polityIds(1500, 1)).below[0].id);
  ids.push(failedLayer().id, ...referenceLayers('en').map((l) => l.id), ...placeLayers(1500, 'en').map((l) => l.id));
  ids.push(...fossilLayers(fossilIds('gts:age:tortonian@5')).map((l) => l.id), ...fossilLayers(fossilIds('gts:age:tortonian@10')).map((l) => l.id));
  ids.push(...flowLayers(null).map((l) => l.id), ...roadLayers(1, 100, null).map((l) => l.id));
  ids.push(...eventLayers().map((l) => l.id), ringLayer().id);
  return ids;
}

/** The layers each toggle owns. Written out, so a renamed layer fails here instead of staying on screen. */
const EXPECTED: Record<MapLayerId, (id: string) => boolean> = {
  borders: (id) => /^polity-(fill|line|agg|label)@\d+(~\d+)?$/.test(id) || id === 'land-unrecorded' || id === 'not-loaded',
  events: (id) => ['event-halo', 'event-dot', 'event-label'].includes(id),
  places: (id) => ['place-square', 'place-label'].includes(id),
  reference: (id) => id.startsWith('ref-'),
  life: (id) => id.startsWith('fossil-'),
  flows: (id) => id.startsWith('flow-'),
  roads: (id) => id.startsWith('roman-road-'),
};

function fakeMap(ids: string[]) {
  const layout = new Map<string, unknown>();
  const sets: [string, unknown][] = [];
  const map: VisibilityMap = {
    getLayersOrder: () => [...ids],
    getLayoutProperty: (id, name) => (name === 'visibility' ? layout.get(id) : undefined),
    setLayoutProperty: (id, name, value) => {
      expect(name).toBe('visibility');
      sets.push([id, value]);
      layout.set(id, value);
    },
    on: () => {},
    off: () => {},
    once: () => {},
    triggerRepaint: () => {},
  };
  const hidden = () => ids.filter((id) => layout.get(id) === 'none');
  return { map, sets, hidden, layout };
}

/** Every toggle on: the fossils (#203) are off by default, so the tests that look for a layer on screen turn them on. */
const ALL_ON: Layers = { ...DEFAULT_LAYERS, life: true, flows: true, roads: true };

describe('layer toggles on the map (#62)', () => {
  const ids = styleIds();

  it('sorts every layer of the style into its toggle, and leaves the basemap and the ring to none', () => {
    for (const id of ids) {
      const owner = MAP_LAYER_IDS.filter((g) => EXPECTED[g](id));
      expect(owner.length, id).toBeLessThanOrEqual(1);
      expect(layerGroup(id), id).toBe(owner[0] ?? null);
    }
    for (const id of ['sea', 'land-edge', 'lakes', 'rivers', 'reference-slot', 'selected-item']) expect(layerGroup(id), id).toBeNull();
    // Every toggle owns at least one layer of the real style.
    for (const g of MAP_LAYER_IDS) expect(ids.some((id) => layerGroup(id) === g), g).toBe(true);
  });

  it('hides fills, outlines, aggregates, names, the stipple and the hatch of every archive together', () => {
    const f = fakeMap(ids);
    applyVisibility(f.map, { ...ALL_ON, borders: false });
    expect(f.hidden()).toEqual(ids.filter(EXPECTED.borders));
    expect(f.hidden()).toEqual(expect.arrayContaining(['land-unrecorded', 'polity-fill@1500', 'polity-line@1000', 'polity-agg@1500', 'polity-label@1000', 'polity-fill@1500~1', 'not-loaded']));
  });

  for (const g of MAP_LAYER_IDS) {
    it(`turning ${g} off hides its layers only, and turning it on shows them again`, () => {
      const f = fakeMap(ids);
      const layers: Layers = { ...ALL_ON, [g]: false };
      applyVisibility(f.map, layers);
      expect(f.hidden()).toEqual(ids.filter(EXPECTED[g]));
      applyVisibility(f.map, ALL_ON);
      expect(f.hidden()).toEqual([]);
      expect(ids.filter(EXPECTED[g]).every((id) => f.layout.get(id) === 'visible')).toBe(true);
    });
  }

  it('hides the fossil layers by default, since the layer is off until the reader turns it on (#203)', () => {
    const f = fakeMap(ids);
    applyVisibility(f.map, DEFAULT_LAYERS);
    expect(f.hidden()).toEqual(ids.filter((id) => EXPECTED.life(id) || EXPECTED.flows(id) || EXPECTED.roads(id)));
    expect(f.hidden().length).toBeGreaterThan(0);
  });

  it('touches nothing when the layers are already right, so the styledata pass costs no style change', () => {
    const f = fakeMap(ids);
    applyVisibility(f.map, ALL_ON);
    expect(f.sets).toEqual([]);
    applyVisibility(f.map, { ...ALL_ON, events: false });
    const after = f.sets.length;
    applyVisibility(f.map, { ...ALL_ON, events: false });
    expect(f.sets).toHaveLength(after);
  });

  it('hides a layer added later, as an era crossing or the place squares at zoom 11 add theirs', () => {
    const later = ids.filter((id) => !id.startsWith('place-') && !id.endsWith('@1000'));
    const f = fakeMap(later);
    const layers: Layers = { ...ALL_ON, borders: false, places: false };
    applyVisibility(f.map, layers);
    later.push('polity-fill@1000', 'polity-label@1000', 'place-square', 'place-label');
    applyVisibility(f.map, layers);
    expect(f.hidden()).toEqual(expect.arrayContaining(['polity-fill@1000', 'polity-label@1000', 'place-square', 'place-label']));
  });

  it('adds a layer of a group that is off already hidden, and one that is on unchanged (review L2)', () => {
    const [square] = placeLayers(1500, 'en');
    const ref = referenceLayers('en')[0];
    try {
      setShownLayers({ ...ALL_ON, reference: false });
      expect(withVisibility(ref, 'reference').layout).toMatchObject({ visibility: 'none' });
      // The rest of the layer, its layout included, is kept.
      expect({ ...withVisibility(ref, 'reference'), layout: undefined }).toEqual({ ...ref, layout: undefined });
      for (const [k, v] of Object.entries(ref.layout ?? {})) expect((withVisibility(ref, 'reference').layout as Record<string, unknown>)[k]).toEqual(v);
      expect(withVisibility(square, 'places')).toBe(square);
      setShownLayers(ALL_ON);
      expect(withVisibility(ref, 'reference')).toBe(ref);
    } finally {
      setShownLayers(ALL_ON);
    }
  });
});
