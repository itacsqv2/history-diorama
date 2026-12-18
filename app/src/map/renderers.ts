import { PRESENT } from '@diorama/time';
import type { MapLayerId } from '../state/layers';
import { ERA_BANDS } from '../timeline/scale';

/**
 * The era registry (design 2, "Deep time"; PRD-DTM-04). All ranges share one timeline and one time
 * model; only the renderer changes. This table is the only place that decides which renderer runs
 * for a date. Boundaries come from the timeline's era bands (`ERA_BANDS`), so the overview strip and
 * the map never disagree.
 */
export type RendererId = 'political' | 'prehistory' | 'paleogeography' | 'schematic' | 'cosmos';

export type RangeId = 'cosmos' | 'deep' | 'precambrian' | 'phanerozoic' | 'prehistory' | 'history';

/** The oldest date with a reconstruction: 1 Ga, where the Merdith 2021 slices end (#200, owner decision D2). */
export const PALEO_OLDEST = PRESENT - 1e9;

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
 * The paleogeography renderer (#201) draws the nearest plate-model slice from 1 Ga to 300 ka (`paleo.ts`). The
 * schematic renderer (#201 part B) draws no land from Earth's formation to 1 Ga: no model claims continents there.
 * The Phanerozoic joins the overview's Paleozoic-Mesozoic and Cenozoic bands.
 */
export const RANGES: readonly RangeEntry[] = [
  { id: 'cosmos', ...ERA_BANDS.cosmos, renderer: 'cosmos' },
  // Beyond 1 Ga no plate model claims coastlines. The strip keeps one Precambrian band; the registry splits it.
  { id: 'deep', start: ERA_BANDS.precambrian.start, end: PALEO_OLDEST, renderer: 'schematic' },
  { id: 'precambrian', start: PALEO_OLDEST, end: ERA_BANDS.precambrian.end, renderer: 'paleogeography' },
  { id: 'phanerozoic', start: ERA_BANDS.paleoMesozoic.start, end: ERA_BANDS.cenozoic.end, renderer: 'paleogeography' },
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

/**
 * The layer groups a renderer never draws, whatever the reader's toggles say: the paleogeography and schematic
 * renderers have no polity layer, no place squares and no modern reference.
 */
const DEEP_HIDES: readonly MapLayerId[] = ['borders', 'places', 'reference'];
/** Only the paleogeography renderer draws the fossil layer (#203): every other renderer hides it. */
const SCHEMATIC_HIDES: readonly MapLayerId[] = [...DEEP_HIDES, 'life'];
const OTHER_HIDES: readonly MapLayerId[] = ['life'];
export function rendererHides(id: RendererId): readonly MapLayerId[] {
  if (id === 'paleogeography') return DEEP_HIDES;
  return id === 'schematic' || id === 'cosmos' ? SCHEMATIC_HIDES : OTHER_HIDES;
}

/**
 * What the map legend may name under a renderer (#201): the stipple of land with no polity is drawn in the political
 * view, the placeholders and prehistory; the outline of a grouping of polities only where polities are drawn. The
The paleogeography and schematic renderers draw neither. The fossil classes are named only while the
fossil cells are drawn (`fossils`, #203).
 */
export function legendFor(id: RendererId, fossils = false): { unrecorded: boolean; aggregate: boolean; fossils: boolean } {
  if (id === 'paleogeography' || id === 'schematic' || id === 'cosmos') return { unrecorded: false, aggregate: false, fossils: id === 'paleogeography' && fossils };
  return { unrecorded: true, aggregate: id !== 'prehistory', fossils: false };
}

/** The renderer id for the date `t`: the one switch point of the map. */
export function rendererAt(t: number): RendererId {
  return rangeAt(t).renderer;
}
