import { ERA_BANDS } from '../timeline/scale';

/**
 * The era registry (design 2, "Deep time"; PRD-DTM-04). All ranges share one timeline and one time
 * model; only the renderer changes. This table is the only place that decides which renderer runs
 * for a date. Boundaries come from the timeline's era bands (`ERA_BANDS`), so the overview strip and
 * the map never disagree.
 */
export type RendererId = 'political' | 'prehistory' | 'placeholder';

export type RangeId = 'cosmos' | 'precambrian' | 'phanerozoic' | 'prehistory' | 'history';

export interface RangeEntry {
  id: RangeId;
  /** Astronomical decimal years, [start, end). */
  start: number;
  end: number;
  renderer: RendererId;
}

/**
 * The political renderer draws History. The prehistory renderer (#204) shows modern coastlines and draws no polity
 * layer (none exists before 3400 BCE; the stipple of land with no polity stays, as in every unrecorded place), with a note that the sources hold no political borders. Every other range uses the placeholder,
 * which shows what the app showed for those dates before the registry: the political hooks run
 * and find no borders. Later renderers (cosmos #198, paleogeography #201 and #204) replace a
 * `renderer` value here and nothing else in the table.
 * The Phanerozoic joins the overview's Paleozoic-Mesozoic and Cenozoic bands.
 */
export const RANGES: readonly RangeEntry[] = [
  { id: 'cosmos', ...ERA_BANDS.cosmos, renderer: 'placeholder' },
  { id: 'precambrian', ...ERA_BANDS.precambrian, renderer: 'placeholder' },
  { id: 'phanerozoic', start: ERA_BANDS.paleoMesozoic.start, end: ERA_BANDS.cenozoic.end, renderer: 'placeholder' },
  { id: 'prehistory', ...ERA_BANDS.prehistory, renderer: 'prehistory' },
  { id: 'history', ...ERA_BANDS.history, renderer: 'political' },
];

/**
 * The range holding `t`. Ranges are half-open, so a boundary date belongs to the later range.
 * A date before the first range or at or after the last end (and NaN) falls back to the nearest
 * range: the first for early dates, History for late ones and for NaN.
 */
export function rangeAt(t: number): RangeEntry {
  const first = RANGES[0]!;
  const last = RANGES[RANGES.length - 1]!;
  if (Number.isNaN(t) || t >= last.end) return last;
  if (t < first.start) return first;
  return RANGES.find((r) => r.start <= t && t < r.end) ?? last;
}

/** The renderer id for the date `t`: the one switch point of the map. */
export function rendererAt(t: number): RendererId {
  return rangeAt(t).renderer;
}
