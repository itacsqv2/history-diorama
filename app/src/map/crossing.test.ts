import { describe, expect, it, vi } from 'vitest';
import type { LayerSpecification } from 'maplibre-gl';
import { EraCrossing, PREFETCH_FRACTION, wantedAt, wantedKey, type CrossingMap, type Wanted } from './crossing';
import { parseEraIndex } from './eras';
import { AGG_OPACITY, polityIds } from './style';

/** The fixture build's index: an empty first era, then four archives (issue #11, design 3.6). */
const INDEX = parseEraIndex({
  eras: [
    { start: -3399, end: 0, rows: 0, labels: 'polities/era_-3399_0.labels.json' },
    { start: 0, end: 1000, rows: 1, labels: 'polities/era_0_1000.labels.json', tiles: 'polities/era_0_1000.pmtiles' },
    { start: 1000, end: 1500, rows: 1004, labels: 'polities/era_1000_1500.labels.json', tiles: 'polities/era_1000_1500.pmtiles' },
    { start: 1500, end: 1800, rows: 978, labels: 'polities/era_1500_1800.labels.json', tiles: 'polities/era_1500_1800.pmtiles' },
    { start: 1800, end: 2025, rows: 4, labels: 'polities/era_1800_2025.labels.json', tiles: 'polities/era_1800_2025.pmtiles' },
  ],
  layer: 'polities',
})!;
const YEARS = [1402, 1450, 1497, 1502, 1550, 1790, 1805];
const starts = (w: Wanted) => ({ target: w.target && [w.target.era.start, w.target.year], prefetch: w.prefetch.map((p) => [p.era.start, p.year]) });

describe('wantedAt: the archive at the date, and its neighbour near a boundary (design 3.6)', () => {
  it('prefetches the next era within 10% of the window before its start', () => {
    expect(PREFETCH_FRACTION).toBe(0.1);
    expect(starts(wantedAt(INDEX, YEARS, 1480, 200))).toEqual({ target: [1000, 1450], prefetch: [[1500, 1500]] });
    expect(starts(wantedAt(INDEX, YEARS, 1479.9, 200))).toEqual({ target: [1000, 1450], prefetch: [] });
  });

  it('prefetches the previous era within 10% of the window after its end, at its last year', () => {
    expect(starts(wantedAt(INDEX, YEARS, 1520, 200))).toEqual({ target: [1500, 1502], prefetch: [[1000, 1497]] });
    expect(starts(wantedAt(INDEX, YEARS, 1520.1, 200))).toEqual({ target: [1500, 1502], prefetch: [] });
  });

  it('never prefetches beyond the adjacent eras, however wide the window', () => {
    expect(starts(wantedAt(INDEX, YEARS, 1500, 5000))).toEqual({ target: [1500, 1500], prefetch: [[1000, 1497], [1800, 1800]] });
  });

  it('wants no archive in an era without rows, or outside every era', () => {
    expect(wantedAt(INDEX, YEARS, -500, 200).target).toBeNull();
    expect(starts(wantedAt(INDEX, YEARS, -10, 200))).toEqual({ target: null, prefetch: [[0, 0]] });
    expect(starts(wantedAt(INDEX, YEARS, 2026, 200))).toEqual({ target: null, prefetch: [[1800, 1805]] });
    expect(wantedAt(INDEX, YEARS, -5000, 200)).toEqual({ target: null, prefetch: [] });
  });

  it('changes key only when the map must change', () => {
    expect(wantedKey(wantedAt(INDEX, YEARS, 1451, 200))).toBe(wantedKey(wantedAt(INDEX, YEARS, 1470, 200)));
    expect(wantedKey(wantedAt(INDEX, YEARS, 1470, 200))).not.toBe(wantedKey(wantedAt(INDEX, YEARS, 1485, 200)));
    expect(wantedKey(wantedAt(INDEX, YEARS, 1499, 200))).not.toBe(wantedKey(wantedAt(INDEX, YEARS, 1500, 200)));
  });
});

/**
 * A stand-in for MapLibre with the behaviour the crossing relies on: a new source or a new filter
 * leaves the source not loaded until the test says it is, and layers keep their order.
 */
function fakeMap() {
  const sources = new Map<string, { loaded: boolean; spec: unknown }>();
  const layers: (LayerSpecification & { paint: Record<string, unknown> })[] = [];
  const listeners: Record<string, ((e?: unknown) => void)[]> = { render: [], idle: [], error: [] };
  const log: string[] = [];
  const layer = (id: string) => layers.find((l) => l.id === id)!;
  const map: CrossingMap = {
    addSource: (id, spec) => {
      if (sources.has(id)) throw new Error(`duplicate source ${id}`);
      sources.set(id, { loaded: false, spec });
    },
    removeSource: (id) => void sources.delete(id),
    getSource: (id) => sources.get(id),
    addLayer: (l, before) => {
      if (layers.some((x) => x.id === l.id)) throw new Error(`duplicate layer ${l.id}`);
      const copy = structuredClone({ ...l, paint: { ...(l as { paint?: object }).paint } }) as (typeof layers)[number];
      const i = before ? layers.findIndex((x) => x.id === before) : -1;
      layers.splice(i < 0 ? layers.length : i, 0, copy);
    },
    removeLayer: (id) => void layers.splice(layers.indexOf(layer(id)), 1),
    getLayer: (id) => layers.find((l) => l.id === id),
    moveLayer: (id, before) => {
      const l = layer(id);
      layers.splice(layers.indexOf(l), 1);
      const i = before ? layers.findIndex((x) => x.id === before) : -1;
      layers.splice(i < 0 ? layers.length : i, 0, l);
    },
    setFilter: (id, filter) => {
      (layer(id) as { filter?: unknown }).filter = filter;
      sources.get((layer(id) as { source: string }).source)!.loaded = false;
      log.push(`filter ${id}`);
    },
    setPaintProperty: (id, name, value) => {
      layer(id).paint[name] = value;
      log.push(`paint ${id} ${name}=${String(value)}`);
    },
    setLayoutProperty: (id, name, value) => {
      (layer(id) as { layout: Record<string, unknown> }).layout[name] = value;
    },
    isSourceLoaded: (id) => {
      const s = sources.get(id);
      if (!s) throw new Error(`no source ${id}`);
      return s.loaded;
    },
    on: (type, fn) => void listeners[type].push(fn),
    off: (type, fn) => void (listeners[type] = listeners[type].filter((f) => f !== fn)),
    triggerRepaint: () => {},
  };
  return {
    map,
    log,
    layers,
    /** Marks the archive of `eraStart` (tiles and labels) loaded or not. */
    load(eraStart: number, loaded = true) {
      const ids = polityIds(eraStart);
      for (const id of [ids.source, ids.labels]) sources.get(id)!.loaded = loaded;
    },
    fire(type: 'render' | 'idle' | 'error', e?: unknown) {
      for (const f of [...listeners[type]]) f(e);
    },
    /** Eras whose archive is on the map, and the one shown (fill opacity 1). */
    eras() {
      return [...sources.keys()].filter((id) => id.startsWith('polities@')).map((id) => Number(id.slice('polities@'.length))).sort((a, b) => a - b);
    },
    shown(): number | null {
      const fills = layers.filter((l) => l.id.startsWith('polity-fill@') && l.paint['fill-opacity'] === 1);
      expect(fills.length).toBeLessThanOrEqual(1); // never two archives shown (INV-9)
      return fills.length ? Number(fills[0].id.split('@')[1]) : null;
    },
    filterYear(eraStart: number): number {
      return ((layer(polityIds(eraStart).fill) as { filter: unknown[] }).filter[1] as unknown[])[2] as number;
    },
    opacities(eraStart: number) {
      const ids = polityIds(eraStart);
      return [layer(ids.fill).paint['fill-opacity'], layer(ids.line).paint['line-opacity'], layer(ids.agg).paint['line-opacity'], layer(ids.label).paint['text-opacity']];
    },
    order: () => layers.map((l) => l.id),
    url: (eraStart: number) => (sources.get(polityIds(eraStart).source)!.spec as { url: string }).url,
  };
}

function setup() {
  const f = fakeMap();
  const hooks = { onVisibleChange: vi.fn(), onFilter: vi.fn(), onSwap: vi.fn() };
  let clock = 0;
  const crossing = new EraCrossing(f.map, 'polities', 'http://localhost', 'en', hooks, () => clock);
  const at = (t: number, span = 200) => crossing.apply(wantedAt(INDEX, YEARS, t, span));
  const tick = (ms: number) => (clock += ms);
  /** Shows the era at `t` from a fresh map: load, render, first idle. */
  const settle = (t: number) => {
    at(t);
    const era = Math.max(...f.eras());
    f.load(era);
    f.fire('render');
    f.fire('idle');
  };
  return { f, hooks, crossing, at, tick, settle };
}

describe('EraCrossing (design 3.6 "Rendering", AC-22, INV-9)', () => {
  it('shows the first archive only once it is loaded, then prefetches after the first idle', () => {
    const { f, at } = setup();
    at(1490);
    expect(f.eras()).toEqual([1000]);
    expect(f.shown()).toBeNull();
    f.fire('render');
    expect(f.shown()).toBeNull(); // not loaded: nothing swaps in
    f.load(1000);
    f.fire('render');
    expect(f.shown()).toBe(1000);
    expect(f.eras()).toEqual([1000]); // no prefetch before the first idle (critical data, design 3.9)
    f.fire('idle');
    expect(f.eras()).toEqual([1000, 1500]);
    expect(f.opacities(1500)).toEqual([0, 0, 0, 0]);
    expect(f.opacities(1000)).toEqual([1, 1, AGG_OPACITY, 1]);
    expect(f.filterYear(1500)).toBe(1500);
  });

  it('adds every hidden layer under the shown labels, so hidden names never displace shown ones', () => {
    const { f, settle } = setup();
    settle(1490);
    const order = f.order();
    const shownLabel = order.indexOf('polity-label@1000');
    for (const id of ['polity-line@1500', 'polity-agg@1500', 'polity-label@1500']) expect(order.indexOf(id)).toBeLessThan(shownLabel);
  });

  it('forward: keeps the old archive shown until the new one is loaded, then swaps every layer in one call', () => {
    const { f, hooks, at, tick, settle } = setup();
    settle(1490);
    f.load(1500);
    at(1500.5);
    f.load(1500, false); // the delayed tiles of the new era
    tick(500);
    f.fire('render');
    expect(f.shown()).toBe(1000); // the old borders, never an empty frame
    expect(f.opacities(1000)).toEqual([1, 1, AGG_OPACITY, 1]);
    f.log.length = 0;
    f.load(1500);
    f.fire('render');
    expect(f.shown()).toBe(1500);
    expect(f.opacities(1500)).toEqual([1, 1, AGG_OPACITY, 1]);
    expect(f.opacities(1000)).toEqual([0, 0, 0, 0]);
    expect(f.log.filter((l) => l.startsWith('paint'))).toHaveLength(8); // both archives in the same render event
    expect(hooks.onSwap).toHaveBeenLastCalledWith(expect.objectContaining({ start: 1500 }), 500);
    // The old archive is now the prefetched neighbour: it stays, hidden, under the shown labels.
    expect(f.eras()).toEqual([1000, 1500]);
    expect(f.order().indexOf('polity-label@1000')).toBeLessThan(f.order().indexOf('polity-label@1500'));
  });

  it('a prefetched archive at the right year swaps on the next frame, without a new filter', () => {
    const { f, at, settle } = setup();
    settle(1490);
    f.load(1500);
    f.log.length = 0;
    at(1500);
    expect(f.log.filter((l) => l.startsWith('filter'))).toEqual([]);
    f.fire('render');
    expect(f.shown()).toBe(1500);
  });

  it('backward: the previous era is filtered to its last year and swaps the same way', () => {
    const { f, at, settle } = setup();
    settle(1510);
    expect(f.eras()).toEqual([1000, 1500]);
    expect(f.filterYear(1000)).toBe(1497);
    f.load(1000);
    at(1499.5);
    expect(f.filterYear(1000)).toBe(1497);
    f.fire('render');
    expect(f.shown()).toBe(1000);
    at(1460); // further back, out of reach of 1500: the hidden 1500 archive goes
    expect(f.eras()).toEqual([1000]);
  });

  it('a new filter on the hidden target blocks the swap until it is loaded again', () => {
    const { f, at, settle } = setup();
    settle(1490);
    f.load(1500);
    at(1503); // the target year is 1502, not the prefetched 1500
    expect(f.filterYear(1500)).toBe(1502);
    f.fire('render');
    expect(f.shown()).toBe(1000);
    f.load(1500);
    f.fire('render');
    expect(f.shown()).toBe(1500);
  });

  it('fast scrubbing across several eras never shows a stale archive, only the latest one', () => {
    const { f, at, settle } = setup();
    settle(1490);
    at(1550); // into 1500-1800, not loaded yet
    at(1850); // on to 1800-2025 before 1500 loaded
    expect(f.eras()).toEqual([1000, 1800]); // the stale target is gone; the shown archive stays
    f.fire('render');
    expect(f.shown()).toBe(1000);
    f.load(1800);
    f.fire('render');
    expect(f.shown()).toBe(1800);
    expect(f.eras()).toEqual([1800]); // 1000 is not adjacent: dropped after the swap
  });

  it('a late load of an archive the date has left never swaps it in', () => {
    const { f, at, settle } = setup();
    settle(1490);
    at(1505); // 1500 wanted (prefetched, but at 1500 it needs a new filter)
    at(1495); // back before it loaded
    f.load(1500);
    f.fire('render');
    expect(f.shown()).toBe(1000);
    expect(f.filterYear(1000)).toBe(1450);
  });

  it('an era without rows removes the shown archive at once', () => {
    const { f, hooks, at, settle } = setup();
    settle(200);
    hooks.onVisibleChange.mockClear();
    at(-500);
    expect(f.eras()).toEqual([]);
    expect(hooks.onVisibleChange).toHaveBeenCalled();
  });

  it('a failed prefetch does not break the crossing: the archive is loaded again when it is needed', () => {
    const { f, at, settle } = setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    settle(1490);
    f.fire('error', { sourceId: polityIds(1500).source, error: new Error('tile failed') });
    expect(console.error).toHaveBeenCalled(); // MapLibre's own report is kept
    const before = f.layers.find((l) => l.id === 'polity-fill@1500');
    at(1500);
    const after = f.layers.find((l) => l.id === 'polity-fill@1500');
    expect(after).toBeDefined();
    expect(after).not.toBe(before); // removed and added again, so MapLibre requests the tiles again
    // under a new URL: the pmtiles protocol keeps a failed header for good, keyed by URL.
    expect(f.url(1500)).toBe('pmtiles://http://localhost/data/polities/era_1500_1800.pmtiles?retry=1');
    f.fire('render');
    expect(f.shown()).toBe(1000);
    f.load(1500);
    f.fire('render');
    expect(f.shown()).toBe(1500);
  });

  it('a filter change on the shown archive quiets fades and is sampled; a hidden one is not', () => {
    const { hooks, at, settle } = setup();
    settle(1460);
    hooks.onVisibleChange.mockClear();
    at(1470); // same change year: nothing
    expect(hooks.onFilter).not.toHaveBeenCalled();
    at(1497);
    expect(hooks.onFilter).toHaveBeenCalledTimes(1);
    expect(hooks.onVisibleChange).toHaveBeenCalledTimes(1);
  });

  it('labels follow the language on every archive', () => {
    const { f, crossing, settle } = setup();
    settle(1490);
    crossing.setLang('it');
    for (const id of ['polity-label@1000', 'polity-label@1500']) {
      const field = (f.layers.find((l) => l.id === id) as { layout: { 'text-field': unknown } }).layout['text-field'];
      expect(JSON.stringify(field)).toContain('n_it');
    }
  });

  it('dispose stops listening', () => {
    const { f, crossing, at, settle } = setup();
    settle(1490);
    crossing.dispose();
    f.load(1500);
    at(1500);
    f.fire('render');
    expect(f.shown()).toBe(1000);
  });
});
