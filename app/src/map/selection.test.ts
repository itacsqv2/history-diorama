import { describe, expect, it, vi } from 'vitest';
import { createPropertyExpression, latest } from '@maplibre/maplibre-gl-style-spec';
import {
  astronomical,
  backLeftRow,
  rowLeft,
  borderKind,
  detailFrom,
  emphasise,
  applyOutline,
  AGG_HIT_PX,
  clearCentre,
  coveredBelow,
  REVEAL_MARGIN_PX,
  revealOffset,
  revealCamera,
  facesCamera,
  REVEAL_HOLD_MS,
  type Frames,
  type RevealMap,
  NO_MAX_ZOOM,
  type OutlineMap,
  cycleFrom,
  hasItem,
  itemReveal,
  isSelected,
  outline,
  labelRowAt,
  parseLabelRows,
  parseRowKey,
  pickPolity,
  eraStartOf,
  restoreSelection,
  showsTarget,
  type Shown,
  rowAt,
  SELECTED_COLOUR,
  shapeYears,
  shownArchive,
  type ShownMap,
} from './selection';
import { AGG_MAX_ZOOM, AGG_OPACITY, labelFilter, polityLayers, timeFilter, timeFilterYear } from './style';
import { EMPTY_ITEM, type ItemSelected } from '../panels/event/store';
import { hitAt, type SquareHit } from './items';

/** Issue #13: selecting a polity. Rows are real fixture rows (`app/public/data/polities/*.labels.json`). */

describe('years of a shape (historical notation, INV-2)', () => {
  it('converts Cliopatria years to astronomical years as the pipeline does (pipeline/polities/years.py)', () => {
    expect(astronomical(-100)).toBe(-99);
    expect(astronomical(-1)).toBe(0); // 1 BCE
    expect(astronomical(0)).toBe(0); // a ToYear of 0 is 1 BCE (design 3.6)
    expect(astronomical(1500)).toBe(1500);
  });

  it('reads the source years from the row key, even when the name contains "|"', () => {
    expect(parseRowKey('Duchy of Milan|1497|1501')).toEqual({ from: 1497, to: 1501 });
    expect(parseRowKey('Roman Empire|-14|0')).toEqual({ from: -14, to: 0 });
    expect(parseRowKey('A|B|-500|-450')).toEqual({ from: -500, to: -450 });
  });

  it('rejects keys that are not a Cliopatria row: no years, FromYear 0, ToYear before FromYear', () => {
    for (const bad of [undefined, 12, '', 'Milan', 'Milan|1497', 'Milan|x|1501', 'Milan|0|5', 'Milan|1501|1497', 'Milan|1.5|1501']) {
      expect(parseRowKey(bad), String(bad)).toBeNull();
    }
  });

  it("gives the source row's years, not the era-clipped f/t of the tile (Duchy of Milan in the 1500 archive)", () => {
    // In the 1500-1800 archive this row reads f 1500, t 1502: the era boundary cut it (design 3.6).
    expect(shapeYears(1500, 1502, 'Duchy of Milan|1497|1501')).toEqual({ start: 1497, last: 1501 });
    expect(shapeYears(1497, 1500, 'Duchy of Milan|1497|1501')).toEqual({ start: 1497, last: 1501 });
  });

  it('keeps the year-0 edge: Roman Empire -14..0 is 14 BCE to 1 BCE', () => {
    expect(shapeYears(-13, 0, 'Roman Empire|-14|0')).toEqual({ start: -13, last: 0 });
  });

  it("falls back to the tile's own [f, t) when the key is unreadable or does not contain it", () => {
    expect(shapeYears(1500, 1502, 'garbled')).toEqual({ start: 1500, last: 1501 });
    expect(shapeYears(1500, 1502, 'Other|1400|1450')).toEqual({ start: 1500, last: 1501 });
  });

});

const LABELS = {
  type: 'FeatureCollection',
  features: [
    // An entity with an aggregate row and a member row at the same years (wd:Q12548).
    { properties: { a: 379377, agg: 1, c: 6, e: 'wd:Q12548', f: 1497, id: 'geo:10d7c1d44d8bcbb3', n: '(Holy Roman Empire)', n_it: 'Sacro Romano Impero', t: 1500 } },
    { properties: { a: 343575, agg: 0, c: 6, e: 'wd:Q12548', f: 1497, id: 'geo:1af6ef38eb14bfd6', n: 'Holy Roman Empire Minor States', n_it: 'Sacro Romano Impero', t: 1500 } },
    { properties: { a: 33695, agg: 0, c: 2, e: 'wd:Q153529', f: 1497, id: 'geo:11e481d4b5e5f4ae', n: 'Duchy of Milan', n_it: 'Ducato di Milano', t: 1500 } },
    { properties: { a: 35203, agg: 0, c: 2, e: 'wd:Q153529', f: 1492, id: 'geo:a242c2c20518fc6c', n: 'Duchy of Milan', n_it: 'Ducato di Milano', t: 1497 } },
    { properties: { a: 337523, agg: 0, c: 4, e: 'wd:Q16056854', f: 1492, id: 'geo:d4e1ee7bdb08f620', n: 'Kingdom of Hungary', t: 1500 } },
    { properties: { e: 'wd:Q1', n: 'no id' } },
    null,
  ],
};

describe('the row a selection follows to at each year', () => {
  const rows = parseLabelRows(LABELS);

  it('reads label points and skips incomplete features', () => {
    expect(rows.map((r) => r.id)).toEqual(['geo:10d7c1d44d8bcbb3', 'geo:1af6ef38eb14bfd6', 'geo:11e481d4b5e5f4ae', 'geo:a242c2c20518fc6c', 'geo:d4e1ee7bdb08f620']);
    expect(rows[4]).toEqual({ i: 4, id: 'geo:d4e1ee7bdb08f620', e: 'wd:Q16056854', n: 'Kingdom of Hungary', nIt: undefined, f: 1492, t: 1500, agg: false, a: 337523, rk: undefined });
    expect(parseLabelRows(null)).toEqual([]);
    expect(parseLabelRows({ features: 'x' })).toEqual([]);
  });

  it('keeps a Point label position, where a search pick reveals the row (#155)', () => {
    const props = { id: 'geo:1', e: 'wd:Q153529', n: 'Duchy of Milan', f: 1497, t: 1500 };
    const [withPoint, noGeometry, badPoint, notPoint] = parseLabelRows({
      features: [
        { properties: props, geometry: { type: 'Point', coordinates: [9.19, 45.46] } },
        { properties: props },
        { properties: props, geometry: { type: 'Point', coordinates: [9.19, 'x'] } },
        { properties: props, geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] } },
      ],
    });
    expect(withPoint.x).toEqual([9.19, 45.46]);
    expect([noGeometry.x, badPoint.x, notPoint.x]).toEqual([undefined, undefined, undefined]);
  });

  it('follows the entity to its row valid in the year, half-open [f, t)', () => {
    expect(rowAt(rows, 'wd:Q153529', false, 1495)?.id).toBe('geo:a242c2c20518fc6c');
    expect(rowAt(rows, 'wd:Q153529', false, 1497)?.id).toBe('geo:11e481d4b5e5f4ae');
    expect(rowAt(rows, 'wd:Q153529', false, 1499)?.id).toBe('geo:11e481d4b5e5f4ae');
  });

  it('finds nothing when the entity has no row in the year, so the selection is cleared', () => {
    expect(rowAt(rows, 'wd:Q153529', false, 1500)).toBeNull();
    expect(rowAt(rows, 'wd:Q153529', false, 1491)).toBeNull();
    expect(rowAt(rows, 'wd:Q999', false, 1498)).toBeNull();
  });

  it('keeps an aggregate and the member row of the same entity apart (D1)', () => {
    expect(rowAt(rows, 'wd:Q12548', true, 1498)?.n).toBe('(Holy Roman Empire)');
    expect(rowAt(rows, 'wd:Q12548', false, 1498)?.n).toBe('Holy Roman Empire Minor States');
  });

  it('prefers the current row, else the largest, when several are valid', () => {
    const twins = [...rows, { ...rows[2], id: 'geo:other', a: 99_999 }];
    expect(rowAt(twins, 'wd:Q153529', false, 1498)?.id).toBe('geo:other');
    expect(rowAt(twins, 'wd:Q153529', false, 1498, 'geo:11e481d4b5e5f4ae')?.id).toBe('geo:11e481d4b5e5f4ae');
  });
});

describe('the detail of a clicked shape (#107: the tile row joined to its label row by `i`)', () => {
  const SHARED = { status: 'approximate', ds: 'cliopatria', v: 'v0.2.2' };
  // The 1500 archive's label points. The first feature lacks a name, so the app skips it: Milan stays at position 2.
  const rows = parseLabelRows({
    features: [
      { properties: { a: 90000, agg: 0, c: 1, e: 'wd:Q1', f: 1500, id: 'geo:0000000000000001', t: 1600 } },
      { properties: { a: 50000, agg: 0, c: 4, e: 'wd:Q16056854', f: 1500, id: 'geo:d4e1ee7bdb08f620', n: 'Kingdom of Hungary', rk: 'Kingdom of Hungary|1492|1526', t: 1527 } },
      { properties: { a: 33695, agg: 0, c: 2, e: 'wd:Q153529', f: 1500, id: 'geo:11e481d4b5e5f4ae', n: 'Duchy of Milan', n_it: 'Ducato di Milano', rk: 'Duchy of Milan|1497|1501', t: 1502 } },
      { properties: { a: 20000, agg: 1, c: 6, e: 'wd:Q12548', f: 1500, id: 'geo:10d7c1d44d8bcbb3', n: '(Holy Roman Empire)', rk: '(Holy Roman Empire)|1497|1599', t: 1600 } },
    ],
  });
  // What the tiles carry now: `i`, `e`, `f`, `t`, `agg` and `c` (`era.TILE_FIELDS`).
  const tile = { i: 2, e: 'wd:Q153529', f: 1500, t: 1502, agg: 0, c: 2 };

  it('takes the ID, names and row key from the label row at `i`, and status, dataset and version from the era index', () => {
    expect(detailFrom(tile, rows, SHARED)).toEqual({
      id: 'geo:11e481d4b5e5f4ae',
      e: 'wd:Q153529',
      agg: false,
      name: { n: 'Duchy of Milan', nIt: 'Ducato di Milano' },
      years: { start: 1497, last: 1501 },
      status: 'approximate',
      ds: 'cliopatria',
      v: 'v0.2.2',
    });
    expect(detailFrom({ i: 3, e: 'wd:Q12548', f: 1500, t: 1600, agg: 1, c: 6 }, rows, SHARED)).toMatchObject({ id: 'geo:10d7c1d44d8bcbb3', agg: true, years: { start: 1497, last: 1599 } });
  });

  it('keeps every row at its position in the document when a feature before it is skipped', () => {
    expect(rows.map((r) => [r.i, r.id])).toEqual([
      [1, 'geo:d4e1ee7bdb08f620'],
      [2, 'geo:11e481d4b5e5f4ae'],
      [3, 'geo:10d7c1d44d8bcbb3'],
    ]);
    expect(labelRowAt(rows, 0)).toBeNull();
    expect(labelRowAt(rows, 1)?.n).toBe('Kingdom of Hungary');
    expect(labelRowAt(rows, 2)?.n).toBe('Duchy of Milan');
    // Many skipped features: every position still finds its own row, or none.
    const doc = { features: Array.from({ length: 40 }, (_, k) => (k % 3 === 0 ? null : { properties: { e: 'wd:Q1', f: 0, t: 1, id: `geo:${k}`, n: `n${k}` } })) };
    const sparse = parseLabelRows(doc);
    for (let k = 0; k < 42; k++) expect(labelRowAt(sparse, k)?.id ?? null, String(k)).toBe(k < 40 && k % 3 !== 0 ? `geo:${k}` : null);
  });

  it('opens nothing when `i` is missing, not an index, or past the label rows', () => {
    for (const i of [undefined, null, -1, 1.5, '2', 0, 4, 99]) expect(detailFrom({ ...tile, i }, rows, SHARED), String(i)).toBeNull();
  });

  it("opens nothing when the label row at `i` is another row, rather than show that row's data", () => {
    expect(detailFrom({ ...tile, i: 1 }, rows, SHARED)).toBeNull(); // Hungary's row
    expect(detailFrom({ ...tile, e: 'wd:Q999' }, rows, SHARED)).toBeNull();
    expect(detailFrom({ ...tile, f: 1501 }, rows, SHARED)).toBeNull();
    expect(detailFrom({ ...tile, t: 1503 }, rows, SHARED)).toBeNull();
    expect(detailFrom({ ...tile, agg: 1 }, rows, SHARED)).toBeNull();
  });

  it('opens nothing without the label rows or the era index fields, or without a tile field it joins on', () => {
    expect(detailFrom(tile, [], SHARED)).toBeNull(); // the label points failed to load
    expect(detailFrom(tile, rows, null)).toBeNull();
    for (const key of ['i', 'e', 'f', 't']) {
      const rest: Record<string, unknown> = { ...tile };
      delete rest[key];
      expect(detailFrom(rest, rows, SHARED), key).toBeNull();
    }
    // A tile row of the old shape, with `id` and no `i`, joins to nothing.
    expect(detailFrom({ id: 'geo:11e481d4b5e5f4ae', e: 'wd:Q153529', n: 'Duchy of Milan', f: 1500, t: 1502, agg: 0, status: 'approximate', ds: 'cliopatria', v: 'v0.2.2', rk: 'Duchy of Milan|1497|1501', c: 2 }, rows, SHARED)).toBeNull();
  });

  it('prefers the fill under the pointer; the aggregate outline wins only with no fill there, or on a second click (D1)', () => {
    const agg = { properties: { e: 'wd:Q12548', agg: 1, n: '(Holy Roman Empire)' } };
    const fill = { properties: { e: 'wd:Q153529', agg: 0, n: 'Duchy of Milan' } };
    expect(pickPolity([agg], [fill], null)).toBe(fill.properties);
    expect(pickPolity([agg], [], null)).toBe(agg.properties);
    expect(pickPolity([], [fill], null)).toBe(fill.properties);
    expect(pickPolity([], [], null)).toBeNull();
    // Milan is selected: clicking the outline again reaches the grouping.
    expect(pickPolity([agg], [fill], { e: 'wd:Q153529', agg: false })).toBe(agg.properties);
    // Another polity is selected, or the aggregate already is: the fill wins.
    expect(pickPolity([agg], [fill], { e: 'wd:Q1', agg: false })).toBe(fill.properties);
    expect(pickPolity([agg], [fill], { e: 'wd:Q12548', agg: true })).toBe(fill.properties);
  });

  it('ignores a RELATION outline, which has no entity ID: the fill wins, or nothing is picked (#108)', () => {
    // As the tiles carry it: no `e` key. An empty string, should a writer ever emit one, is no ID either.
    const relation = { properties: { id: 'geo:r', agg: 1, n: '(Joseon nominally subject to Ming Dynasty)' } };
    const blank = { properties: { ...relation.properties, e: '' } };
    const joseon = { properties: { e: 'wd:Q28179', agg: 0, n: 'Joseon' } };
    const hre = { properties: { e: 'wd:Q12548', agg: 1, n: '(Holy Roman Empire)' } };
    for (const r of [relation, blank]) {
      expect(pickPolity([r], [], null)).toBeNull(); // the selection clears, as on empty sea
      expect(pickPolity([r], [joseon], null)).toBe(joseon.properties);
      // Joseon is selected: a second click near the relation's outline stays on Joseon.
      expect(pickPolity([r], [joseon], { e: 'wd:Q28179', agg: false })).toBe(joseon.properties);
      // A real aggregate further down the hits still counts.
      expect(pickPolity([r, hre], [], null)).toBe(hre.properties);
    }
  });

  it('gives a finger more room than a mouse to reach a dashed outline', () => {
    expect(AGG_HIT_PX.mouse).toBe(4);
    expect(AGG_HIT_PX.touch).toBe(12);
  });
});

describe('the shown archive', () => {
  it("reads the year from the polity layers' own time filter (style.ts)", () => {
    expect(timeFilterYear(timeFilter(1500, 0))).toBe(1500);
    expect(timeFilterYear(timeFilter(-13, 1))).toBe(-13);
    expect(timeFilterYear(labelFilter(1500))).toBeNull();
    expect(timeFilterYear(['all', ['<=', ['get', 't'], 1500]])).toBeNull();
    expect(timeFilterYear(['all', ['<=', ['get', 'f'], 1500.5]])).toBeNull();
    expect(timeFilterYear(undefined)).toBeNull();
  });

  function fakeMap(opacity: Record<string, number>, years: Record<string, number>): ShownMap {
    return {
      getLayersOrder: () => ['sea', 'land-unrecorded', ...Object.keys(opacity), 'lakes'],
      getPaintProperty: (id, name) => (name === 'fill-opacity' ? opacity[id] : undefined),
      getFilter: (id) => timeFilter(years[id], 0),
    };
  }

  it('is the archive at opacity 1, never a hidden one, Retry generations included', () => {
    const map = fakeMap({ 'polity-fill@1000': 0, 'polity-fill@1500~1': 1 }, { 'polity-fill@1000': 1497, 'polity-fill@1500~1': 1500 });
    expect(shownArchive(map)).toEqual({
      suffix: '@1500~1',
      year: 1500,
      source: 'polities@1500~1',
      labels: 'polity-labels@1500~1',
      fill: 'polity-fill@1500~1',
      line: 'polity-line@1500~1',
      agg: 'polity-agg@1500~1',
    });
    expect(shownArchive(fakeMap({ 'polity-fill@1000': 0 }, { 'polity-fill@1000': 1497 }))).toBeNull();
  });
});

describe('the outline (design 3.6, "Selection")', () => {
  const props = (e: string, agg: 0 | 1) => ({ type: 'Polygon', properties: { e, agg } }) as never;

  function evaluate(kind: 'line' | 'agg', prop: 'line-color' | 'line-width', key: { e: string; agg: boolean } | null, e: string, agg: 0 | 1, zoom = 4) {
    const o = outline(kind, key);
    const value = prop === 'line-color' ? o.color : o.width;
    const parsed = createPropertyExpression(value, `paint.${prop}`, latest.paint_line[prop] as never);
    if (parsed.result !== 'success') throw new Error(JSON.stringify(parsed.value));
    return parsed.value.evaluate({ zoom }, props(e, agg)) as unknown;
  }

  it('draws the selected entity in ink and wider, on both border layers, and leaves the others as they were', () => {
    const milan = { e: 'wd:Q153529', agg: false };
    const colour = (v: unknown) => (v as { toString(): string }).toString();
    const selected = colour(evaluate('line', 'line-color', milan, 'wd:Q153529', 0));
    const other = colour(evaluate('line', 'line-color', milan, 'wd:Q6', 0));
    expect(selected).not.toBe(other);
    expect(other).toBe(colour(evaluate('line', 'line-color', null, 'wd:Q6', 0)));
    for (const zoom of [1, 4, 7]) {
      expect(evaluate('line', 'line-width', milan, 'wd:Q153529', 0, zoom) as number).toBeGreaterThan((evaluate('line', 'line-width', milan, 'wd:Q6', 0, zoom) as number) + 1);
      expect(evaluate('line', 'line-width', milan, 'wd:Q6', 0, zoom)).toBe(evaluate('line', 'line-width', null, 'wd:Q6', 0, zoom));
    }
    const hre = { e: 'wd:Q12548', agg: true };
    expect(evaluate('agg', 'line-width', hre, 'wd:Q12548', 1) as number).toBeGreaterThan(evaluate('agg', 'line-width', hre, 'wd:Q12548', 0) as number);
  });

  it('outlines each polity a journey cites, shape or grouping, with or without a selection (#271)', () => {
    const colour = (v: unknown) => (v as { toString(): string }).toString();
    const at = (cited: string[], key: { e: string; agg: boolean } | null, e: string, agg: 0 | 1) => {
      const o = outline('line', key, cited);
      const parsed = createPropertyExpression(o.color, 'paint.line-color', latest.paint_line['line-color'] as never);
      if (parsed.result !== 'success') throw new Error(JSON.stringify(parsed.value));
      return colour(parsed.value.evaluate({ zoom: 4 }, props(e, agg)));
    };
    const plain = at([], null, 'wd:Q6', 0);
    expect(at(['wd:Q1', 'wd:Q2'], null, 'wd:Q1', 0)).not.toBe(plain);
    expect(at(['wd:Q1', 'wd:Q2'], null, 'wd:Q2', 1)).not.toBe(plain);
    expect(at(['wd:Q1', 'wd:Q2'], null, 'wd:Q6', 0)).toBe(plain);
    // The selected polity and the cited ones are outlined together.
    expect(at(['wd:Q1'], { e: 'wd:Q9', agg: false }, 'wd:Q9', 0)).not.toBe(plain);
    expect(at(['wd:Q1'], { e: 'wd:Q9', agg: false }, 'wd:Q1', 0)).not.toBe(plain);
  });

  it('draws a cited grouping at full opacity and at every zoom, and changes nothing with no citation', () => {
    const o = outline('agg', null, ['wd:Q12548']);
    expect(o.maxzoom).toBe(NO_MAX_ZOOM);
    const none = outline('agg', null, []);
    expect(none).toEqual(outline('agg', null));
    expect(none.maxzoom).toBe(AGG_MAX_ZOOM);
  });

  it('tells an aggregate from the member row of the same entity (D1)', () => {
    const hre = { e: 'wd:Q12548', agg: true };
    expect(evaluate('line', 'line-width', hre, 'wd:Q12548', 0)).toBe(evaluate('line', 'line-width', null, 'wd:Q12548', 0));
  });

  it("restores the style's own paint when nothing is selected", () => {
    const line = polityLayers({ tiles: '', labels: '', layer: '' }, 0, 'en').above[0] as { paint: Record<string, unknown> };
    const o = outline('line', null);
    expect(o.color).toEqual(line.paint['line-color']);
    expect(o.width).toEqual(line.paint['line-width']);
  });

  it('uses no year: the border layers already filter to the date, so the outline follows the entity through time', () => {
    const o = outline('line', { e: 'wd:Q153529', agg: false });
    expect(JSON.stringify([o.color, o.width])).not.toMatch(/"get","[ft]"/);
    expect(JSON.stringify(o.color)).toContain(SELECTED_COLOUR);
  });

  it('reads only `e` and `agg`, which the tiles still carry (#107)', () => {
    const keys = new Set<unknown>();
    const walk = (v: unknown): void => {
      if (!Array.isArray(v)) return;
      if (v[0] === 'get') keys.add(v[1]);
      v.forEach(walk);
    };
    for (const kind of ['line', 'agg'] as const) {
      const o = outline(kind, { e: 'wd:Q12548', agg: true });
      walk([o.color, o.width, o.opacity]);
    }
    expect([...keys].sort()).toEqual(['agg', 'e']);
  });

  it('wraps only the outputs of a zoom curve, never the zoom input', () => {
    const sel = isSelected('wd:Q1', false);
    expect(emphasise(['interpolate', ['linear'], ['zoom'], 1, 0.6, 7, 1.6], sel, (v) => (v as number) * 2)).toEqual([
      'interpolate', ['linear'], ['zoom'], 1, ['case', sel, 1.2, 0.6], 7, ['case', sel, 3.2, 1.6],
    ]);
    expect(emphasise(0.8, sel, () => 3)).toEqual(['case', sel, 3, 0.8]);
  });

  it('applies to the border layers of every archive and generation only', () => {
    expect(borderKind('polity-line@1500')).toBe('line');
    expect(borderKind('polity-agg@1500~2')).toBe('agg');
    expect(borderKind('polity-fill@1500')).toBeNull();
    expect(borderKind('polity-label@1500')).toBeNull();
    expect(borderKind('polity-line')).toBeNull();
  });

  it('draws a selected aggregate at full opacity and at every zoom, and hides other aggregates above AGG_MAX_ZOOM as before', () => {
    const hre = outline('agg', { e: 'wd:Q12548', agg: true });
    expect(hre.maxzoom).toBe(NO_MAX_ZOOM);
    const parsed = createPropertyExpression(hre.opacity, 'paint.line-opacity', latest.paint_line['line-opacity'] as never);
    if (parsed.result !== 'success') throw new Error(JSON.stringify(parsed.value));
    const at = (e: string, zoom: number) => parsed.value.evaluate({ zoom }, props(e, 1)) as number;
    expect(at('wd:Q12548', 3)).toBe(1);
    expect(at('wd:Q12548', 8)).toBe(1);
    expect(at('wd:Q155599', 3)).toBe(AGG_OPACITY);
    expect(at('wd:Q155599', 8)).toBe(0);
    // A member selection, or none, keeps the style's aggregate layer.
    for (const key of [null, { e: 'wd:Q153529', agg: false }]) {
      const o = outline('agg', key);
      expect(o.opacity).toBe(AGG_OPACITY);
      expect(o.maxzoom).toBe(AGG_MAX_ZOOM);
    }
  });
});

/** A map holding style layers with their paint, as the crossing adds them. */
function fakeOutlineMap(ids: string[]) {
  const base = polityLayers({ tiles: '', labels: '', layer: '' }, 1500, 'en', undefined, true);
  const spec = (id: string) => [...base.below, ...base.above].find((l) => id.startsWith(`${l.id}@`)) as { paint?: Record<string, unknown>; maxzoom?: number };
  const layers = new Map<string, { paint: Record<string, unknown>; maxzoom?: number }>();
  const add = (id: string, opacity?: number) => {
    const s = spec(id);
    const paint = { ...s.paint };
    if (opacity !== undefined) paint['line-opacity'] = opacity;
    layers.set(id, { paint, maxzoom: s.maxzoom });
  };
  ids.forEach((id) => add(id));
  let writes = 0;
  const map: OutlineMap = {
    getLayersOrder: () => [...layers.keys()],
    getLayer: (id) => layers.get(id),
    getPaintProperty: (id, name) => layers.get(id)?.paint[name],
    setPaintProperty: (id, name, value) => {
      writes++;
      layers.get(id)!.paint[name] = value;
    },
    setLayerZoomRange: (id, _min, max) => {
      writes++;
      layers.get(id)!.maxzoom = max;
    },
  };
  return { map, layers, add, remove: (id: string) => layers.delete(id), writes: () => writes };
}

describe('applying the outline to the map', () => {
  const milan = { e: 'wd:Q153529', agg: false };

  it('outlines a layer the crossing removed and added again under the same ID (review on #13)', () => {
    const m = fakeOutlineMap(['polity-fill@1500', 'polity-line@1500', 'polity-agg@1500']);
    applyOutline(m.map, milan);
    expect(JSON.stringify(m.layers.get('polity-line@1500')!.paint['line-color'])).toContain('wd:Q153529');
    // The date leaves the era: the archive is pruned. It comes back with the style's own paint.
    m.remove('polity-line@1500');
    m.add('polity-line@1500');
    expect(JSON.stringify(m.layers.get('polity-line@1500')!.paint['line-color'])).not.toContain('wd:Q153529');
    applyOutline(m.map, milan);
    expect(JSON.stringify(m.layers.get('polity-line@1500')!.paint['line-color'])).toContain('wd:Q153529');
  });

  it('writes nothing when every layer is already right, so it can run on every style change', () => {
    const m = fakeOutlineMap(['polity-line@1500', 'polity-agg@1500', 'polity-line@1000~1']);
    applyOutline(m.map, null);
    expect(m.writes()).toBe(0);
    applyOutline(m.map, milan);
    const after = m.writes();
    expect(after).toBeGreaterThan(0);
    applyOutline(m.map, milan);
    expect(m.writes()).toBe(after);
  });

  it('leaves a hidden archive hidden: opacity 0 belongs to the crossing', () => {
    const m = fakeOutlineMap([]);
    m.add('polity-agg@1000', 0);
    m.add('polity-agg@1500', AGG_OPACITY);
    const hre = { e: 'wd:Q12548', agg: true };
    applyOutline(m.map, hre);
    expect(m.layers.get('polity-agg@1000')!.paint['line-opacity']).toBe(0);
    expect(JSON.stringify(m.layers.get('polity-agg@1500')!.paint['line-opacity'])).toContain('wd:Q12548');
    expect(m.layers.get('polity-agg@1500')!.maxzoom).toBe(NO_MAX_ZOOM);
    applyOutline(m.map, null);
    expect(m.layers.get('polity-agg@1500')!.paint['line-opacity']).toBe(AGG_OPACITY);
    expect(m.layers.get('polity-agg@1500')!.maxzoom).toBe(AGG_MAX_ZOOM);
  });
});

describe('a selection from a link (#15, design 3.3: entity plus year; AC-12, AC-21)', () => {
  const rows = parseLabelRows(LABELS);

  it('selects the entity row valid at the drawn year, an aggregate kept apart', () => {
    expect(restoreSelection({ e: 'wd:Q153529', agg: false }, rows, 1498, {})).toMatchObject({ kind: 'found', e: 'wd:Q153529', row: { id: 'geo:11e481d4b5e5f4ae' } });
    expect(restoreSelection({ e: 'wd:Q12548', agg: true }, rows, 1498, {})).toMatchObject({ kind: 'found', row: { n: '(Holy Roman Empire)' } });
  });

  it('follows a merged QID through the redirect map to its target', () => {
    const redirects = { 'wd:Q1001': 'wd:Q1002', 'wd:Q1002': 'wd:Q153529' };
    expect(restoreSelection({ e: 'wd:Q1001', agg: false }, rows, 1498, redirects)).toMatchObject({ kind: 'found', e: 'wd:Q153529' });
  });

  it('drops a selection it cannot resolve: unknown entity, broken or cyclic redirect', () => {
    expect(restoreSelection({ e: 'wd:Q999', agg: false }, rows, 1498, {})).toEqual({ kind: 'unresolved' });
    expect(restoreSelection({ e: 'wd:Q1001', agg: false }, rows, 1498, { 'wd:Q1001': 'wd:Q999' })).toEqual({ kind: 'unresolved' });
    expect(restoreSelection({ e: 'wd:Q1001', agg: false }, rows, 1498, { 'wd:Q1001': 'wd:Q1002', 'wd:Q1002': 'wd:Q1001' })).toEqual({ kind: 'unresolved' });
    // An ID of the right shape that the exact rule rejects (`isId`, checked here, not in the initial JS).
    expect(restoreSelection({ e: 'wd:Q0', agg: false }, rows, 1498, {})).toEqual({ kind: 'unresolved' });
    // A member row of the aggregate's entity is not the aggregate.
    expect(restoreSelection({ e: 'wd:Q153529', agg: true }, rows, 1498, {})).toEqual({ kind: 'unresolved' });
  });

  it('drops an old link to a RELATION row: the polity flagged as an aggregate has no such row any more (#108)', () => {
    // Before #108, "(Alliance between Han Dynasty and Xiongnu)" was an aggregate row under Han's ID, so a
    // link could hold wd:Q7209 with the aggregate flag. Only Han's own POLITY row is published now.
    const han = parseLabelRows({
      type: 'FeatureCollection',
      features: [{ properties: { a: 5000000, agg: 0, c: 1, e: 'wd:Q7209', f: 43, id: 'geo:0000000000000001', n: 'Han Dynasty', t: 51 } }],
    });
    expect(restoreSelection({ e: 'wd:Q7209', agg: true }, han, 50, {})).toEqual({ kind: 'unresolved' }); // polity.unresolved
    expect(restoreSelection({ e: 'wd:Q7209', agg: false }, han, 50, {})).toMatchObject({ kind: 'found', row: { n: 'Han Dynasty' } });
  });

  it('names a known entity that has no shape at the drawn year', () => {
    expect(restoreSelection({ e: 'wd:Q153529', agg: false }, rows, 1500, {})).toEqual({ kind: 'absent', name: { n: 'Duchy of Milan', nIt: 'Ducato di Milano' } });
  });

  it('names a merged ID by its target when the target has no shape at the drawn year (#69)', () => {
    expect(restoreSelection({ e: 'wd:Q1001', agg: false }, rows, 1500, { 'wd:Q1001': 'wd:Q153529' })).toEqual({ kind: 'absent', name: { n: 'Duchy of Milan', nIt: 'Ducato di Milano' } });
  });
});

describe("a link's selection waits for the archive its date asks for (review on #68)", () => {
  const shown = (suffix: string, year: number): Shown => ({ suffix, year, source: '', labels: '', fill: '', line: '', agg: '' });

  it('reads the era start from an archive suffix, with or without a Retry generation', () => {
    expect(eraStartOf('@1500')).toBe(1500);
    expect(eraStartOf('@-3399~2')).toBe(-3399);
    expect(eraStartOf('1500')).toBeNull();
    expect(eraStartOf('@x')).toBeNull();
  });

  it('is ready only when the shown archive is the target era at the target year', () => {
    expect(showsTarget(shown('@1800', 1800), { start: 1800, year: 1800 })).toBe(true);
    expect(showsTarget(shown('@1800~1', 1800), { start: 1800, year: 1800 })).toBe(true);
    // Mid-crossing: the old era is still on screen.
    expect(showsTarget(shown('@1500', 1500), { start: 1800, year: 1800 })).toBe(false);
    // Same era, the throttled filter not yet at the new date.
    expect(showsTarget(shown('@1500', 1500), { start: 1500, year: 1526 })).toBe(false);
    expect(showsTarget(null, { start: 1500, year: 1500 })).toBe(false);
    expect(showsTarget(shown('@1500', 1500), null)).toBe(false);
  });
});

describe('the selection stays in view of the panel (#65, design 3.6 "Selection")', () => {
  // Pixel 7 in the browser tests: the map is 412 x 689 px over the timeline; the open sheet's top is 358 px above its bottom.
  const canvas = { left: 0, top: 0, right: 412, bottom: 689 };
  const sheet = { left: 8, top: 331, right: 404, bottom: 683 };

  it('counts the map the bottom sheet covers, and nothing for a panel beside the map', () => {
    expect(coveredBelow(canvas, sheet)).toBe(358);
    expect(coveredBelow(canvas, null)).toBe(0);
    // Desktop: the map narrows to end left of the open panel.
    expect(coveredBelow({ left: 0, top: 0, right: 888, bottom: 650 }, { left: 904, top: 72, right: 1264, bottom: 636 })).toBe(0);
    // Desktop: the collapsed panel is a handle over the map's top right corner.
    expect(coveredBelow({ left: 0, top: 0, right: 1440, bottom: 720 }, { left: 1290, top: 72, right: 1424, bottom: 116 })).toBe(0);
    // The collapsed sheet: its 52 px handle lies inside the map, just above the timeline (styles.css).
    expect(coveredBelow(canvas, { left: 8, top: 631, right: 404, bottom: 683 })).toBe(58);
  });

  it('does not move the camera for a point already clear of the panel', () => {
    expect(revealOffset({ x: 200, y: 150 }, 412, 689, 358)).toBeNull();
    expect(revealOffset({ x: 200, y: 689 - 358 - REVEAL_MARGIN_PX }, 412, 689, 358)).toBeNull();
    // Desktop: nothing covered, and the point is on the map.
    expect(revealOffset({ x: 860, y: 600 }, 888, 650, 0)).toBeNull();
  });

  it('brings a point under the sheet to the centre of the clear map, the same as bottom padding of the sheet height', () => {
    const offset = revealOffset({ x: 200, y: 500 }, 412, 689, 358)!;
    expect(offset).toEqual([0, -179]);
    // easeTo puts the point at the canvas centre plus the offset: the middle of the 331 px left clear.
    expect(689 / 2 + offset[1]).toBe((689 - 358) / 2);
    expect(revealOffset({ x: 200, y: 689 - 358 - REVEAL_MARGIN_PX + 1 }, 412, 689, 358)).not.toBeNull();
  });

  it('brings back a point the narrowed map left off its edge, on desktop', () => {
    expect(revealOffset({ x: 1000, y: 300 }, 888, 650, 0)).toEqual([0, 0]);
    expect(revealOffset({ x: 10, y: 300 }, 888, 650, 0)).not.toBeNull();
  });

  it('selects at the centre of the clear map with the keyboard', () => {
    expect(clearCentre(412, 689, 358)).toEqual([206, 165.5]);
    // Sheet collapsed: just above the middle, clear of its handle.
    expect(clearCentre(412, 689, 58)).toEqual([206, 315.5]);
    expect(clearCentre(888, 650, 0)).toEqual([444, 325]);
  });
});

describe('facesCamera (#154): a far-side point does not come back from its pixel', () => {
  it('is true when the pixel unprojects to the point, across the antimeridian too', () => {
    expect(facesCamera({ lng: 10, lat: 45 }, { lng: 10.001, lat: 45.001 })).toBe(true);
    expect(facesCamera({ lng: 179.999, lat: 0 }, { lng: -179.999, lat: 0 })).toBe(true);
  });
  it('is false when the pixel shows another place', () => {
    expect(facesCamera({ lng: -160, lat: -30 }, { lng: 20, lat: 30 })).toBe(false);
  });
});

describe('an Enter during the reveal waits for it (#78, design 3.6 "Keeping the selection in view")', () => {
  // Pixel 7 with the sheet open, as above. A map position is a page row: the camera shifts it by `top`.
  const OPEN = { width: 412, height: 689, covered: 358 };

  /** Frames and timers that run only when the test says so. */
  function manualFrames(): Frames & { flush(): void; tick(ms: number): void; pending(): number } {
    let queue = new Map<number, () => void>();
    const timers = new Map<number, { at: number; run: () => void }>();
    let next = 0;
    let now = 0;
    return {
      request: (run) => (queue.set(++next, run), next),
      cancel: (id) => void queue.delete(id),
      after: (ms, run) => (timers.set(++next, { at: now + ms, run }), next),
      clear: (id) => void timers.delete(id),
      flush() {
        const due = queue;
        queue = new Map();
        for (const run of due.values()) run();
      },
      tick(ms) {
        now += ms;
        for (const [id, t] of [...timers]) {
          if (t.at > now) continue;
          timers.delete(id);
          t.run();
        }
      },
      pending: () => queue.size + timers.size,
    };
  }

  /** A camera that eases a point to the canvas centre plus the offset, and ends when the test says so. */
  function fakeMap() {
    let moving = false;
    let ends: (() => void)[] = [];
    const map = {
      top: 0,
      eases: [] as { center: number; offset: [number, number]; animate: boolean }[],
      project: (at: number) => ({ x: 206, y: at - map.top }),
      getZoom: () => 6,
      easeTo(o: { center: number; zoom: number; offset: [number, number]; animate: boolean }) {
        map.eases.push({ center: o.center, offset: o.offset, animate: o.animate });
        if (moving) map.end(); // a new ease interrupts the one running, which ends first
        map.top = o.center - (OPEN.height / 2 + o.offset[1]);
        moving = o.animate;
      },
      isMoving: () => moving,
      once(_type: 'moveend', listener: () => void) {
        ends.push(listener);
      },
      /** The running ease ends, or a drag stops it: MapLibre fires `moveend`. */
      end() {
        moving = false;
        const now = ends;
        ends = [];
        for (const listener of now) listener();
      },
    };
    return map satisfies RevealMap<number>;
  }

  function setup(reduced = false) {
    const map = fakeMap();
    const frames = manualFrames();
    const focus = { onMap: true };
    const camera = revealCamera(map, () => OPEN, () => reduced, { frames, focused: () => focus.onMap });
    /** The selection is made at `at`, and React commits it. */
    const select = (at: number) => {
      camera.hold(at);
      camera.committed();
    };
    /** The reveal's two frames. */
    const frame2 = () => {
      frames.flush();
      frames.flush();
    };
    return { map, frames, focus, camera, select, frame2 };
  }

  it('moves the camera to a point on the far side of the globe, though it projects inside the canvas (#154)', () => {
    const map = fakeMap();
    const frames = manualFrames();
    // 200 projects to y 200, inside the clear map: in view, unless it faces away from the camera.
    const camera = revealCamera(map, () => OPEN, () => false, { frames, facing: (at) => at !== 200 });
    camera.hold(200);
    camera.committed();
    frames.flush();
    frames.flush();
    expect(map.eases).toEqual([{ center: 200, offset: [0, -179], animate: true }]);
    map.end();
    camera.hold(150); // facing and in view: the camera stays
    camera.committed();
    frames.flush();
    frames.flush();
    expect(map.eases).toHaveLength(1);
  });

  it('applies an Enter at once when no reveal is in progress', () => {
    const { camera } = setup();
    const enter = vi.fn();
    camera.afterReveal(enter);
    expect(enter).toHaveBeenCalledOnce();
  });

  it('holds an Enter from the selection until the ease that brings the point clear of the sheet ends', () => {
    const { map, frames, camera, frame2 } = setup();
    const at = 315; // the clear centre with the sheet collapsed: under the open sheet
    camera.hold(at); // the selection is made
    const enter = vi.fn(() => map.project(at).y);
    camera.afterReveal(enter); // before React has even committed it
    camera.committed();
    frames.flush();
    expect(enter).not.toHaveBeenCalled(); // the panel's first frame
    frames.flush();
    expect(map.eases).toEqual([{ center: at, offset: [0, -179], animate: true }]);
    expect(enter).not.toHaveBeenCalled(); // the camera is moving
    map.end();
    expect(enter).toHaveBeenCalledOnce();
    // Where the Enter then selects, the clear centre, holds the selected point.
    expect(enter.mock.results[0].value).toBe((OPEN.height - OPEN.covered) / 2);
    frame2();
    expect(map.eases).toHaveLength(1);
  });

  it('keeps the reveal when the selection is cleared, so a fast Escape and Enter select the same polity again', () => {
    // Before #78 an Escape or a second Enter in the two-frame wait dropped the reveal; the Enter then
    // selected at the clear centre of a camera that had not moved, 150 px north of the duchy.
    const { map, camera, select, frame2 } = setup();
    select(315);
    camera.drop(); // Escape
    const enter = vi.fn();
    camera.afterReveal(enter);
    frame2();
    expect(map.eases).toHaveLength(1);
    map.end();
    expect(enter).toHaveBeenCalledOnce();
  });

  it('applies a waiting Enter when a drag stops the ease', () => {
    const { map, camera, select, frame2 } = setup();
    select(315);
    const enter = vi.fn();
    camera.afterReveal(enter);
    frame2();
    map.end(); // the reader drags: MapLibre ends the ease with its moveend
    expect(enter).toHaveBeenCalledOnce();
  });

  it('ends the reveal after its frames when the point is already clear, and at once when the camera jumps', () => {
    const still = setup();
    const enter = vi.fn();
    still.select(150);
    still.camera.afterReveal(enter);
    still.frame2();
    expect(still.map.eases).toEqual([]);
    expect(enter).toHaveBeenCalledOnce();

    const reduced = setup(true);
    const jumped = vi.fn();
    reduced.select(315);
    reduced.camera.afterReveal(jumped);
    reduced.frame2();
    expect(reduced.map.eases).toEqual([{ center: 315, offset: [0, -179], animate: false }]);
    expect(jumped).toHaveBeenCalledOnce();
  });

  it('lets only the newest selection release the Enter: the ease it interrupts ends without doing so', () => {
    const { map, camera, select, frame2 } = setup();
    select(315);
    frame2(); // the first ease runs
    camera.hold(500); // a click selects another polity under the sheet
    const enter = vi.fn();
    camera.afterReveal(enter);
    camera.committed();
    frame2(); // its ease interrupts the first, whose moveend fires now
    expect(map.eases.map((e) => e.center)).toEqual([315, 500]);
    expect(enter).not.toHaveBeenCalled();
    map.end();
    expect(enter).toHaveBeenCalledOnce();
  });

  it('ends the hold of a selection that never reaches the page, dropping the waiting Enter', () => {
    // A click on empty map or a pasted link cleared the selection before React rendered it.
    const { map, frames, camera } = setup();
    camera.hold(315);
    const enter = vi.fn();
    camera.afterReveal(enter);
    frames.tick(REVEAL_HOLD_MS - 1);
    frames.tick(1);
    expect(enter).not.toHaveBeenCalled();
    expect(map.eases).toEqual([]);
    // Enter no longer waits.
    const later = vi.fn();
    camera.afterReveal(later);
    expect(later).toHaveBeenCalledOnce();
  });

  it('still reveals the point of a selection that commits after the hold ran out, and runs no Enter', () => {
    const { map, frames, camera, frame2 } = setup();
    camera.hold(315);
    const enter = vi.fn();
    camera.afterReveal(enter);
    frames.tick(REVEAL_HOLD_MS);
    camera.committed(); // a slow page commits late
    frame2();
    expect(map.eases).toEqual([{ center: 315, offset: [0, -179], animate: true }]);
    map.end();
    expect(enter).not.toHaveBeenCalled();
  });

  it("lets a link's camera win: a link cancels the reveal, its point and a waiting Enter (AC-12)", () => {
    // Held but not committed: a later commit, the link's own selection, must not reveal the old point.
    const early = setup();
    const enter = vi.fn();
    early.camera.hold(315);
    early.camera.afterReveal(enter);
    early.camera.cancel();
    early.camera.committed();
    early.frame2();
    early.frames.tick(REVEAL_HOLD_MS);
    expect(early.map.eases).toEqual([]);
    expect(enter).not.toHaveBeenCalled();
    expect(early.frames.pending()).toBe(0);

    // Committed, its frames pending: the camera does not move.
    const late = setup();
    late.select(315);
    late.frames.flush();
    late.camera.cancel();
    late.frames.flush();
    expect(late.map.eases).toEqual([]);
    const next = vi.fn();
    late.camera.afterReveal(next);
    expect(next).toHaveBeenCalledOnce(); // nothing in progress any more
  });

  it('drops a waiting Enter once the reader has moved the focus away from the map', () => {
    const { map, focus, camera, select, frame2 } = setup();
    select(315);
    const enter = vi.fn();
    camera.afterReveal(enter);
    focus.onMap = false; // the reader moved the focus to the timeline
    frame2();
    map.end();
    expect(enter).not.toHaveBeenCalled();
  });

  it('drops a waiting Enter on Escape or a click', () => {
    const { map, camera, select, frame2 } = setup();
    const enter = vi.fn();
    select(315);
    camera.afterReveal(enter);
    camera.drop();
    frame2();
    map.end();
    expect(enter).not.toHaveBeenCalled();
  });
  describe('an event or place loading holds the reveal; a link cancels it (#57, review I2 on #105)', () => {
    const pointer = { via: 'pointer' as const };
    const keyboard = { via: 'keyboard' as const };

    function withItems() {
      const t = setup();
      return { ...t, items: itemReveal(t.camera) };
    }

    it('waits while the detail loads; a failed load ends the wait, the reveal runs and Enter goes through', () => {
      const { map, camera, items, frames, frame2 } = withItems();
      camera.hold(315); // a click on a marker the open sheet will cover
      items.committed(pointer); // the request is on the page; its panel is not
      const enter = vi.fn();
      camera.afterReveal(enter);
      frame2();
      expect(map.eases).toEqual([]);
      items.committed(null); // the load failed: the panel shows the notice
      frame2();
      expect(map.eases).toHaveLength(1);
      map.end();
      expect(enter).toHaveBeenCalledOnce();
      expect(frames.pending()).toBe(0);
    });

    it('releases a load that never ends after REVEAL_HOLD_MS: the waiting Enter is dropped, the next one runs', () => {
      const { map, camera, items, frames } = withItems();
      camera.hold(315);
      items.committed(pointer);
      const enter = vi.fn();
      camera.afterReveal(enter);
      frames.tick(REVEAL_HOLD_MS - 1);
      expect(enter).not.toHaveBeenCalled();
      frames.tick(1);
      const next = vi.fn();
      camera.afterReveal(next);
      expect(next).toHaveBeenCalledOnce();
      expect(enter).not.toHaveBeenCalled();
      expect(map.eases).toEqual([]);
    });

    it('releases the hold when a polity click, a clear or a replace ends the load', () => {
      for (const end of ['polity', 'clear', 'replace'] as const) {
        const { map, camera, items, frame2 } = withItems();
        camera.hold(315);
        items.committed(keyboard);
        const enter = vi.fn();
        camera.afterReveal(enter);
        // A polity click holds its own point; a clear or a replace only ends the load. Either way the
        // next commit has no item loading.
        if (end === 'polity') camera.hold(320);
        items.committed(null);
        frame2();
        expect(map.eases.map((e) => e.center), end).toEqual([end === 'polity' ? 320 : 315]);
        map.end();
        expect(enter, end).toHaveBeenCalledOnce();
      }
    });

    it("cancels on a link's load, once: the waiting Enter is dropped and the old point is not revealed", () => {
      const { map, camera, items, frame2, frames } = withItems();
      camera.hold(315);
      items.committed(keyboard);
      const enter = vi.fn();
      camera.afterReveal(enter);
      const link = { via: 'link' as const };
      items.committed(link);
      items.committed(null); // the link's event loaded
      frame2();
      frames.tick(REVEAL_HOLD_MS);
      expect(map.eases).toEqual([]);
      expect(enter).not.toHaveBeenCalled();
      // A link's load cancels on the commit that first shows it, not on every commit while it loads.
      const slow = { via: 'link' as const };
      items.committed(slow);
      camera.hold(315);
      items.committed(slow); // a re-render while the link still loads, as a date change makes: no cancel
      items.committed(null);
      frame2();
      expect(map.eases).toHaveLength(1);
    });
  });

  it('Escape has something to clear in every item state: a selection, a load, a failure or a note', () => {
    expect(hasItem(EMPTY_ITEM)).toBe(false);
    expect(hasItem({ ...EMPTY_ITEM, pending: { id: 'wd:Q330', via: 'keyboard', redirect: false } })).toBe(true);
    expect(hasItem({ ...EMPTY_ITEM, failed: { id: 'wd:Q330', via: 'keyboard', redirect: false } })).toBe(true);
    expect(hasItem({ ...EMPTY_ITEM, unresolved: 'wd:Q244952#P999' })).toBe(true);
  });
});

describe('no frame shows other aggregates when the era swaps with an aggregate selected above zoom 5 (#65)', () => {
  const hre = { e: 'wd:Q12548', agg: true };

  /** What the crossing's swap does to two aggregate layers (`crossing.ts`, `setShown`). */
  function swap(m: ReturnType<typeof fakeOutlineMap>, from: string, to: string) {
    m.map.setPaintProperty(to, 'line-opacity', AGG_OPACITY);
    m.map.setPaintProperty(from, 'line-opacity', 0);
  }
  /** True when the layer draws every aggregate above AGG_MAX_ZOOM: a plain opacity and no zoom cap. */
  const flashes = (m: ReturnType<typeof fakeOutlineMap>, id: string) => {
    const l = m.layers.get(id)!;
    return typeof l.paint['line-opacity'] === 'number' && l.paint['line-opacity'] > 0 && (l.maxzoom ?? NO_MAX_ZOOM) > AGG_MAX_ZOOM;
  };

  it('would flash if the outline waited for styledata, and does not once applied in the swap turn', () => {
    const m = fakeOutlineMap([]);
    m.add('polity-agg@1500', AGG_OPACITY);
    m.add('polity-agg@1800', 0); // prefetched, hidden
    applyOutline(m.map, hre);
    expect(flashes(m, 'polity-agg@1800')).toBe(false); // hidden at 0
    swap(m, 'polity-agg@1500', 'polity-agg@1800');
    // The state MapLibre would draw if nothing ran before the next frame: every aggregate, at every zoom.
    expect(flashes(m, 'polity-agg@1800')).toBe(true);
    // `afterSwap` runs applyOutline in the same turn (usePolities, onSwap), so the next frame draws this.
    applyOutline(m.map, hre);
    expect(flashes(m, 'polity-agg@1800')).toBe(false);
    expect(JSON.stringify(m.layers.get('polity-agg@1800')!.paint['line-opacity'])).toContain('wd:Q12548');
    expect(m.layers.get('polity-agg@1500')!.paint['line-opacity']).toBe(0);
  });
});

describe('Back to a polity (#58 PR 3): the map follows only a Back selection whose row the date has left', () => {
  const wallachia = {
    e: 'wd:Q389004',
    agg: false,
    rowId: 'geo:142d9636d3a42bf5',
    name: { n: 'Principality of Wallachia', nIt: 'Principato di Valacchia' },
    detail: { id: 'geo:142d9636d3a42bf5', e: 'wd:Q389004', agg: false, name: { n: 'Principality of Wallachia' }, years: { start: 1422, last: 1528 }, status: 'approximate', ds: 'cliopatria', v: 'v0.2.2' },
  };
  const reopen = { list: 'events' as const, row: null };

  it('follows a Back selection once the date has left its row', () => {
    expect(backLeftRow(wallachia, reopen, 1530)).toBe(true);
    expect(backLeftRow(wallachia, reopen, 1380)).toBe(true);
  });

  it('leaves a Back selection alone while its row holds the date', () => {
    expect(backLeftRow(wallachia, reopen, 1500)).toBe(false);
    expect(backLeftRow(wallachia, reopen, 1528.9)).toBe(false);
  });

  it('never acts on a plain selection (no reopen), a selection without a detail, or none', () => {
    expect(backLeftRow(wallachia, null, 1530)).toBe(false);
    // In compare mode the right map can pick a row the page's date has left, with no Back (#158).
    expect([rowLeft(wallachia, 1530), rowLeft(wallachia, 1500), rowLeft(null, 1500)]).toEqual([true, false, false]);
    expect(backLeftRow({ ...wallachia, detail: null }, reopen, 1530)).toBe(false);
    expect(backLeftRow(null, reopen, 1530)).toBe(false);
  });
});

describe('a repeat on a shared point moves on from the current item (#123)', () => {
  const CHAPEL = 'wd:Q429192';
  const CATHEDRAL = 'wd:Q5419362';
  const shown = (id: string) => ({ id, kind: 'place', detail: {} }) as unknown as ItemSelected;
  const load = (id: string) => ({ id, via: 'keyboard' as const, redirect: false });

  it('moves on from the item loading, else the one shown, else the one that failed', () => {
    expect(cycleFrom(EMPTY_ITEM)).toBeNull();
    expect(cycleFrom({ ...EMPTY_ITEM, selected: shown(CHAPEL) })).toBe(CHAPEL);
    expect(cycleFrom({ ...EMPTY_ITEM, selected: shown(CHAPEL), pending: load(CATHEDRAL) })).toBe(CATHEDRAL);
    expect(cycleFrom({ ...EMPTY_ITEM, failed: load(CATHEDRAL) })).toBe(CATHEDRAL);
  });

  it('gives Enter on the same point the next place each time, at the clear centre, and wraps', () => {
    const [cx, cy] = clearCentre(800, 600, 0);
    const at: SquareHit[] = [{ id: CATHEDRAL, x: cx, y: cy }, { id: CHAPEL, x: cx, y: cy }];
    const enter = (state: typeof EMPTY_ITEM) => hitAt(clearCentre(800, 600, 0), false, () => [], () => at, cycleFrom(state));
    const first = enter(EMPTY_ITEM);
    expect(first).toMatchObject({ kind: 'place', square: { id: CHAPEL }, stack: { ids: [CHAPEL, CATHEDRAL], index: 0 } });
    expect(enter({ ...EMPTY_ITEM, selected: shown(CHAPEL) })).toMatchObject({ kind: 'place', square: { id: CATHEDRAL }, stack: { index: 1 } });
    expect(enter({ ...EMPTY_ITEM, selected: shown(CATHEDRAL) })).toMatchObject({ kind: 'place', square: { id: CHAPEL }, stack: { index: 0 } });
    // A second Enter while the cathedral still loads moves on from it, not from the chapel shown.
    expect(enter({ ...EMPTY_ITEM, selected: shown(CHAPEL), pending: load(CATHEDRAL) })).toMatchObject({ square: { id: CHAPEL } });
    // An event shown in the panel: the stack starts again from its first place.
    expect(enter({ ...EMPTY_ITEM, selected: shown('wd:Q128910') })).toMatchObject({ square: { id: CHAPEL } });
  });
});
