import { useEffect, useLayoutEffect, useRef } from 'react';
import type { ExpressionSpecification, FilterSpecification, Map as MapLibreMap, PointLike } from 'maplibre-gl';
import { yearLabel, type Lang } from '@diorama/time';
import type { Translate } from '../i18n/catalogue';
import { usePolityStore, type PolityDetail, type PolityName, type Via } from '../panels/polity/store';
import { BASE_IDS, LABEL_SOURCE, POLITY_LAYERS, POLITY_SOURCE, polityLayers } from './style';

/**
 * Selecting a polity (issue #13, design 2 "Selecting", 3.6 "Selection").
 *
 * - A click or tap on the shown archive selects the polity under it. With the map focused, Enter
 *   selects the polity at the centre of the map, and Escape clears the selection.
 * - The selection is an entity plus its aggregate flag. Every polity border layer outlines the rows of
 *   that pair, and those layers already show only the rows of the date, so the outline follows the
 *   entity to its shape at each year without any filter of its own.
 * - When the drawn year changes, the panel follows the entity to its row at that year, read from the
 *   era's label points, which hold every row of the era wherever the map looks. When the entity has no
 *   row at that year, the selection is cleared and the reader is told.
 * - The panel shows only what the data carries: names, the source row's years, status, dataset and
 *   version from the tile, and the source record from `sources.json`.
 */

// --- Years ------------------------------------------------------------------------------------------

/** A Cliopatria year as an astronomical year (`pipeline/polities/years.py`): -100 is -99, 1500 stays. */
export function astronomical(year: number): number {
  return year < 0 ? year + 1 : year;
}

/**
 * The source row's `FromYear` and `ToYear` (inclusive, Cliopatria's signed years) from the tile's row
 * key `Name|FromYear|ToYear`. Names may contain `|`, so the years are the last two fields. Null when
 * the key does not end in two such years.
 */
export function parseRowKey(rk: unknown): { from: number; to: number } | null {
  if (typeof rk !== 'string') return null;
  const parts = rk.split('|');
  if (parts.length < 3) return null;
  const [from, to] = parts.slice(-2);
  if (!/^-?\d+$/.test(from) || !/^-?\d+$/.test(to)) return null;
  const f = Number(from);
  const t = Number(to);
  // Cliopatria has no year 0 as a start (design 3.6): such a key is not one of its rows.
  if (f === 0 || t < f) return null;
  return { from: f, to: t };
}

/**
 * The years a shape is valid, astronomical and inclusive. A tile's `f`/`t` are cut at its era's
 * bounds (design 3.6), so the Duchy of Milan's 1497–1501 row reads 1500–1501 in the 1500 archive. The
 * row key keeps the source years, so they come from there. If the key cannot be read, or does not
 * contain the tile's years, the tile's own `[f, t)` is used.
 */
export function shapeYears(f: number, t: number, rk: unknown): { start: number; last: number } {
  const key = parseRowKey(rk);
  if (key) {
    const start = astronomical(key.from);
    const last = astronomical(key.to);
    if (start <= f && t <= last + 1) return { start, last };
  }
  return { start: f, last: t - 1 };
}

/** "1497 – 1501", "14 BCE – 1 BCE", or one year when the shape lasts one year. No JS Date (INV-2). */
export function formatYears(years: { start: number; last: number }, lang: Lang, t: Translate): string {
  if (years.start === years.last) return yearLabel(years.start, lang);
  return t('polity.years.range', { from: yearLabel(years.start, lang), to: yearLabel(years.last, lang) });
}

// --- Names and links ----------------------------------------------------------------------------------

/**
 * The name in the reader's language (design 3.10). English is Cliopatria's `n`. Italian is the
 * Wikidata label `n_it`; without one the panel shows `n` and marks it as English (`fallback`).
 */
export function nameIn(name: PolityName, lang: Lang): { text: string; fallback: Lang | null } {
  if (lang === 'it' && name.nIt) return { text: name.nIt, fallback: null };
  return { text: name.n, fallback: lang === 'en' ? null : 'en' };
}

/** The Wikidata page of a `wd:Q…` entity, always `https:`; null for any other entity key. */
export function wikidataUrl(e: string): string | null {
  const m = /^wd:(Q[1-9]\d*)$/.exec(e);
  return m ? `https://www.wikidata.org/wiki/${m[1]}` : null;
}

// --- Data ---------------------------------------------------------------------------------------------

/** A label point's properties (`era.label_feature` in the pipeline). */
export interface LabelRow {
  id: string;
  e: string;
  n: string;
  nIt?: string;
  f: number;
  t: number;
  agg: boolean;
  a: number;
}

const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** The rows of a label points document. Features without the fields a row needs are skipped. */
export function parseLabelRows(doc: unknown): LabelRow[] {
  const features = (doc as { features?: unknown } | null)?.features;
  if (!Array.isArray(features)) return [];
  const rows: LabelRow[] = [];
  for (const feature of features as { properties?: Record<string, unknown> }[]) {
    const p = feature?.properties;
    if (!p || !isText(p.id) || !isText(p.e) || !isText(p.n) || !isInt(p.f) || !isInt(p.t)) continue;
    rows.push({
      id: p.id,
      e: p.e,
      n: p.n,
      nIt: isText(p.n_it) ? p.n_it : undefined,
      f: p.f,
      t: p.t,
      agg: p.agg === 1,
      a: typeof p.a === 'number' ? p.a : 0,
    });
  }
  return rows;
}

/**
 * The row of entity `e` (aggregate or not) valid in `year`. If several are, `prefer` wins when it is
 * one of them, so the panel does not jump between rows; otherwise the largest.
 */
export function rowAt(rows: readonly LabelRow[], e: string, agg: boolean, year: number, prefer?: string): LabelRow | null {
  let best: LabelRow | null = null;
  for (const r of rows) {
    if (r.e !== e || r.agg !== agg || r.f > year || r.t <= year) continue;
    if (r.id === prefer) return r;
    if (!best || r.a > best.a) best = r;
  }
  return best;
}

/** A tile feature's properties as a detail, or null when a field the panel needs is missing. */
export function detailFrom(p: Record<string, unknown>, nIt: string | undefined): PolityDetail | null {
  const { id, e, n, f, t, agg, status, ds, v, rk } = p;
  if (!isText(id) || !isText(e) || !isText(n) || !isInt(f) || !isInt(t) || !isText(status) || !isText(ds) || !isText(v)) return null;
  return { id, e, agg: agg === 1, name: { n, nIt }, years: shapeYears(f, t, rk), status, ds, v };
}

// --- The shown archive -----------------------------------------------------------------------------------

/** The part of MapLibre's `Map` used to find the shown archive. */
export interface ShownMap {
  getLayersOrder(): string[];
  getPaintProperty(layer: string, name: string): unknown;
  getFilter(layer: string): unknown;
}

export interface Shown {
  /** The `@…` suffix of the archive's IDs (`polityIds`): its era start and Retry generation. */
  suffix: string;
  /** The year its layers are filtered to. */
  year: number;
  source: string;
  labels: string;
  fill: string;
  line: string;
  agg: string;
}

/** The year in a `timeFilter` (`style.ts`): `['all', ['<=', ['get', 'f'], year], …]`. */
export function filterYearOf(filter: unknown): number | null {
  if (!Array.isArray(filter) || filter[0] !== 'all') return null;
  const first = filter[1] as unknown;
  if (!Array.isArray(first) || first[0] !== '<=' || JSON.stringify(first[1]) !== '["get","f"]') return null;
  return isInt(first[2]) ? first[2] : null;
}

/**
 * The archive the reader sees. Hidden archives have opacity 0 (`crossing.ts`) and still answer
 * queries, so a click must only read the one whose fill is at opacity 1.
 */
export function shownArchive(map: ShownMap): Shown | null {
  const prefix = `${POLITY_LAYERS.fill}@`;
  for (const id of map.getLayersOrder()) {
    if (!id.startsWith(prefix) || map.getPaintProperty(id, 'fill-opacity') !== 1) continue;
    const year = filterYearOf(map.getFilter(id));
    if (year === null) return null;
    const suffix = id.slice(POLITY_LAYERS.fill.length);
    return {
      suffix,
      year,
      source: POLITY_SOURCE + suffix,
      labels: LABEL_SOURCE + suffix,
      fill: id,
      line: POLITY_LAYERS.line + suffix,
      agg: POLITY_LAYERS.agg + suffix,
    };
  }
  return null;
}

/** The properties of the polity a click hit: an aggregate outline near the point first, else the fill under it. */
export function pickPolity(aggHits: readonly { properties: Record<string, unknown> }[], fillHits: readonly { properties: Record<string, unknown> }[]): Record<string, unknown> | null {
  return aggHits[0]?.properties ?? fillHits[0]?.properties ?? null;
}

/** How near (px) a click must be to an aggregate's dashed outline to select it. */
export const AGG_HIT_PX = 4;

// --- The outline ----------------------------------------------------------------------------------------

export const SELECTED_COLOUR = '#2b2621';

/** True for the rows of the selected entity and kind. */
export function isSelected(e: string, agg: boolean): ExpressionSpecification {
  return ['all', ['==', ['get', 'e'], e], ['==', ['get', 'agg'], agg ? 1 : 0]];
}

type PaintValue = number | string | ExpressionSpecification;

/**
 * `base` for other rows, `pick(base)` for the selected ones. A zoom curve keeps its stops and wraps
 * each output, because MapLibre allows `zoom` only at the top of an expression.
 */
export function emphasise(base: PaintValue, selected: ExpressionSpecification, pick: (v: PaintValue) => PaintValue): ExpressionSpecification {
  if (Array.isArray(base) && base[0] === 'interpolate' && JSON.stringify(base[2]) === '["zoom"]') {
    const [, kind, input, ...stops] = base as unknown[];
    const wrapped = stops.map((s, i) => (i % 2 === 0 ? s : ['case', selected, pick(s as PaintValue), s]));
    return ['interpolate', kind, input, ...wrapped] as unknown as ExpressionSpecification;
  }
  return ['case', selected, pick(base), base] as unknown as ExpressionSpecification;
}

type BorderKind = 'line' | 'agg';

/** The style's own border paint, which the outline restores when nothing is selected. */
function basePaint(kind: BorderKind): { colour: PaintValue; width: PaintValue } {
  const layer = polityLayers({ tiles: '', labels: '', layer: '' }, 0, 'en').above.find((l) => l.id === BASE_IDS[kind]);
  const paint = (layer as { paint?: Record<string, PaintValue> } | undefined)?.paint ?? {};
  return { colour: paint['line-color'], width: paint['line-width'] };
}
const BASE = { line: basePaint('line'), agg: basePaint('agg') } as const;

/** The selected width: thick enough to read over any fill. */
const widen = (v: PaintValue): PaintValue => (typeof v === 'number' ? v * 2 + 1.5 : v);

/** The paint and layout that outline `key` on one border layer, or restore it when `key` is null. */
export function outline(kind: BorderKind, key: { e: string; agg: boolean } | null): { color: PaintValue; width: PaintValue; sortKey: ExpressionSpecification | undefined } {
  const base = BASE[kind];
  if (!key) return { color: base.colour, width: base.width, sortKey: undefined };
  const sel = isSelected(key.e, key.agg);
  return {
    color: emphasise(base.colour, sel, () => SELECTED_COLOUR),
    width: emphasise(base.width, sel, widen),
    // Drawn last, so a neighbour's pale border never covers half of the outline.
    sortKey: ['case', sel, 1, 0],
  };
}

/** The border layer kind of a layer ID on the map, or null. */
export function borderKind(id: string): BorderKind | null {
  if (id.startsWith(`${POLITY_LAYERS.line}@`)) return 'line';
  if (id.startsWith(`${POLITY_LAYERS.agg}@`)) return 'agg';
  return null;
}

// --- The hook ---------------------------------------------------------------------------------------------

/** The label rows of the archive whose labels source is `sourceId`, read from the map's own copy. */
const labelCache = new Map<string, Promise<LabelRow[]>>();
function labelRows(map: MapLibreMap, sourceId: string): Promise<LabelRow[]> {
  let rows = labelCache.get(sourceId);
  if (!rows) {
    const source = map.getSource(sourceId) as { getData?(): Promise<unknown> } | undefined;
    if (typeof source?.getData !== 'function') return Promise.reject(new Error(`${sourceId}: no label points`));
    rows = source.getData().then(parseLabelRows);
    labelCache.set(sourceId, rows);
    rows.catch(() => labelCache.delete(sourceId));
  }
  return rows;
}

/** The tile feature of row `id` in the shown archive, if a loaded tile holds it. */
function tileDetail(map: MapLibreMap, shown: Shown, id: string, nIt: string | undefined): PolityDetail | null {
  const sourceLayer = (map.getLayer(shown.fill) as { sourceLayer?: string } | undefined)?.sourceLayer;
  if (!sourceLayer) return null;
  const filter: FilterSpecification = ['==', ['get', 'id'], id];
  for (const f of map.querySourceFeatures(shown.source, { sourceLayer, filter })) {
    const d = detailFrom(f.properties, nIt);
    if (d) return d;
  }
  return null;
}

/**
 * Selection on the map: click, tap and keyboard, the outline, and following the date. `t` is the
 * timeline date, named when the selection is cleared because the polity has no shape then.
 */
export function usePolitySelection(map: MapLibreMap | null, t: number): void {
  const store = usePolityStore();
  const latest = useRef({ store, t });
  useLayoutEffect(() => {
    latest.current = { store, t };
  });
  const sel = store.state.selected;
  const keyE = sel?.e ?? null;
  const keyAgg = sel?.agg ?? false;

  useEffect(() => {
    if (!map) return;
    const canvas = map.getCanvas();
    let seq = 0; // the latest request; an older answer is dropped
    let lastShown = '';
    const sigOf = (s: Shown | null) => (s ? `${s.suffix}:${s.year}` : '-');

    const selectAt = (point: PointLike, via: Via) => {
      const shown = shownArchive(map);
      if (!shown) return;
      const [x, y] = Array.isArray(point) ? point : [point.x, point.y];
      const box: [PointLike, PointLike] = [[x - AGG_HIT_PX, y - AGG_HIT_PX], [x + AGG_HIT_PX, y + AGG_HIT_PX]];
      const props = pickPolity(map.queryRenderedFeatures(box, { layers: [shown.agg] }), map.queryRenderedFeatures([x, y], { layers: [shown.fill] }));
      const { store: s } = latest.current;
      if (!props) {
        seq++;
        s.clear();
        return;
      }
      const id = ++seq;
      const finish = (rows: LabelRow[]) => {
        if (id !== seq) return;
        const detail = detailFrom(props, rows.find((r) => r.id === props.id)?.nIt);
        if (!detail) return;
        lastShown = sigOf(shown);
        latest.current.store.select({ e: detail.e, agg: detail.agg, rowId: detail.id, name: detail.name, detail }, via);
      };
      // Without the label points the name stays English, marked as such.
      labelRows(map, shown.labels).then(finish, () => finish([]));
    };

    /** The drawn year changed: follow the entity to its row then, or clear it. */
    const follow = (shown: Shown | null) => {
      const { store: s } = latest.current;
      const current = s.state.selected;
      if (!current) return;
      const id = ++seq;
      if (!shown) {
        s.gone(Math.floor(latest.current.t));
        return;
      }
      labelRows(map, shown.labels).then(
        (rows) => {
          if (id !== seq) return;
          const { store: now, t: date } = latest.current;
          const row = rowAt(rows, current.e, current.agg, shown.year, current.rowId);
          if (!row) {
            now.gone(Math.floor(date));
            return;
          }
          if (row.id === current.rowId && current.detail) return;
          const name = { n: row.n, nIt: row.nIt };
          now.update({ e: current.e, agg: current.agg, rowId: row.id, name, detail: tileDetail(map, shown, row.id, row.nIt) });
        },
        // The label points failed: the selection stays as it is rather than be cleared on a guess.
        (error: unknown) => console.error('DIORAMA: the label points could not be read for the selection', error),
      );
    };

    const onRender = () => {
      const shown = shownArchive(map);
      const sig = sigOf(shown);
      if (sig === lastShown) return;
      lastShown = sig;
      follow(shown);
    };

    /** A row whose tile was off screen gets its details once a loaded tile holds it. */
    const onIdle = () => {
      const current = latest.current.store.state.selected;
      const shown = current && !current.detail ? shownArchive(map) : null;
      if (!current || !shown) return;
      const detail = tileDetail(map, shown, current.rowId, current.name.nIt);
      if (detail) latest.current.store.update({ ...current, detail });
    };

    const onClick = (e: { point: { x: number; y: number } }) => selectAt([e.point.x, e.point.y], 'pointer');
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        selectAt([canvas.clientWidth / 2, canvas.clientHeight / 2], 'keyboard');
      } else if (e.key === 'Escape' && latest.current.store.state.selected) {
        e.preventDefault();
        seq++;
        latest.current.store.clear();
      }
    };

    const focusMap = latest.current.store.focusMap;
    focusMap.current = () => canvas.focus();
    map.on('click', onClick);
    map.on('render', onRender);
    map.on('idle', onIdle);
    canvas.addEventListener('keydown', onKey);
    return () => {
      map.off('click', onClick);
      map.off('render', onRender);
      map.off('idle', onIdle);
      canvas.removeEventListener('keydown', onKey);
      focusMap.current = null;
      labelCache.clear();
    };
  }, [map]);

  // The outline: every border layer, shown or hidden, so a swap shows it at once. Layers the crossing
  // adds later get it when they appear.
  useEffect(() => {
    if (!map) return;
    const key = keyE === null ? null : { e: keyE, agg: keyAgg };
    const done = new Set<string>();
    const apply = () => {
      for (const id of map.getLayersOrder()) {
        const kind = borderKind(id);
        if (!kind || done.has(id)) continue;
        done.add(id);
        const o = outline(kind, key);
        map.setPaintProperty(id, 'line-color', o.color as ExpressionSpecification);
        map.setPaintProperty(id, 'line-width', o.width as ExpressionSpecification);
        map.setLayoutProperty(id, 'line-sort-key', o.sortKey);
      }
    };
    apply();
    map.on('styledata', apply);
    return () => {
      map.off('styledata', apply);
    };
  }, [map, keyE, keyAgg]);
}
