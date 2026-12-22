import type { Year } from '@diorama/time';
import { PRESENT } from '@diorama/time';
import type { GeoInterval } from '../timeline/geologic';
import { clampView } from '../timeline/scale';

/**
 * The first-appearance file (#247, design 3.75): `life/first-appearances.json`, built from the Paleobiology Database
 * (phyla and classes, CC0) and the Wikidata extinction events (CC0). The app reads two things from it: the groups whose
 * first known fossil falls in a stage (the card of the paleogeography view) and the extinction events, each on an ICS
 * boundary (ticks under the geologic bar), and the place of each group's oldest occurrence on the slices (the map point,
 * PR 3). Nothing in it is a date of origin: the ranges are the oldest fossils the
 * database holds, and the app says so.
 */
export const LIFE_URL = '/data/life/first-appearances.json';

export interface Appearance {
  id: string;
  /** The Latin name; "Name (Parent)" when two published groups share a name. */
  name: string;
  rank: 'phylum' | 'class';
  firstMaxMa: number;
  firstMinMa: number;
  /** An interval of `geologic-scale.json`: the stage holding most of the range, or a Precambrian period. */
  stageId: string;
  /** Where the oldest occurrence was found, set only when our plate models place it on at least one slice. */
  place?: Place;
}

export interface Place {
  /** The PBDB collection number of the oldest occurrence. */
  collection: string;
  /** The collection's own age range in Ma: older bound first. */
  rangeMa: readonly [number, number];
  /** `[ageMa, lng, lat]` for each paleogeography slice the stage meets: the present-day place moved to that slice. */
  slices: readonly (readonly [number, number, number])[];
}

export interface Extinction {
  id: string;
  label: { en: string; it?: string };
  /** The ICS boundary's age in Ma. */
  ageMa: number;
  boundaryId: string;
  url?: string;
}

export interface Life {
  appearances: readonly Appearance[];
  extinctions: readonly Extinction[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && v !== '';
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The place of an oldest occurrence, or null when it is not one: a collection number, an age range and slices with real coordinates. */
function parsePlace(v: unknown): Place | null {
  if (!isObject(v) || !/^\d+$/.test(String(v.collection)) || !Array.isArray(v.rangeMa) || v.rangeMa.length !== 2 || !Array.isArray(v.slices) || v.slices.length === 0) return null;
  const [max, min] = v.rangeMa as unknown[];
  if (!num(max) || !num(min) || min > max || min < 0) return null;
  const slices: [number, number, number][] = [];
  for (const s of v.slices as unknown[]) {
    if (!Array.isArray(s) || s.length !== 3 || !s.every(num)) return null;
    const [age, lng, lat] = s as [number, number, number];
    if (age < 0 || lng < -180 || lng > 180 || lat < -90 || lat > 90) return null;
    slices.push([age, lng, lat]);
  }
  return { collection: String(v.collection), rangeMa: [max, min], slices };
}

/** The groups and events of a `FirstAppearances` document, or null when `data` is not one. */
export function parseLife(data: unknown): Life | null {
  if (!isObject(data) || data.schemaVersion !== 1 || data.kind !== 'FirstAppearances') return null;
  if (!Array.isArray(data.appearances) || !Array.isArray(data.extinctions)) return null;
  const seen = new Set<string>();
  const appearances: Appearance[] = [];
  for (const r of data.appearances as unknown[]) {
    if (!isObject(r) || !text(r.id) || seen.has(r.id) || !text(r.name) || (r.rank !== 'phylum' && r.rank !== 'class')) return null;
    if (!num(r.firstMaxMa) || !num(r.firstMinMa) || r.firstMinMa > r.firstMaxMa || r.firstMinMa < 0 || !text(r.stageId)) return null;
    const place = r.place === undefined ? undefined : parsePlace(r.place);
    if (place === null) return null;
    seen.add(r.id);
    appearances.push({ id: r.id, name: r.name, rank: r.rank, firstMaxMa: r.firstMaxMa, firstMinMa: r.firstMinMa, stageId: r.stageId, ...(place ? { place } : {}) });
  }
  const extinctions: Extinction[] = [];
  for (const r of data.extinctions as unknown[]) {
    if (!isObject(r) || !text(r.id) || seen.has(r.id) || !isObject(r.label) || !text(r.label.en) || !num(r.ageMa) || r.ageMa <= 0 || !text(r.boundaryId)) return null;
    if (r.label.it !== undefined && !text(r.label.it)) return null;
    if (r.url !== undefined && (typeof r.url !== 'string' || !r.url.startsWith('https://'))) return null;
    seen.add(r.id);
    extinctions.push({
      id: r.id,
      label: { en: r.label.en, ...(r.label.it ? { it: r.label.it } : {}) },
      ageMa: r.ageMa,
      boundaryId: r.boundaryId,
      ...(r.url ? { url: r.url } : {}),
    });
  }
  return { appearances, extinctions };
}

/** Loads the file once per call; rejects when it cannot be read, so the caller can show a notice with Retry. */
export async function loadLife(url: string = LIFE_URL, fetchFn: typeof fetch = fetch): Promise<Life> {
  const response = await fetchFn(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const life = parseLife(await response.json());
  if (!life) throw new Error('not a FirstAppearances document');
  return life;
}

/**
 * The stage that holds the age: the finest interval of the scale that contains it, the older edge open and the younger closed.
 * It is the interval a group's `stageId` names (a Phanerozoic stage, or a Precambrian period) because both are the leaves
 * of the scale at their time.
 */
export function stageAt(intervals: readonly GeoInterval[], ageMa: number): GeoInterval | null {
  let best: GeoInterval | null = null;
  for (const i of intervals) {
    if (!(i.bAge > ageMa && ageMa >= i.tAge)) continue;
    if (!best || i.bAge - i.tAge < best.bAge - best.tAge) best = i;
  }
  return best;
}

/** The groups whose first known fossil falls in the stage, oldest first as the file lists them. */
export function firstsIn(life: Life, stage: Pick<GeoInterval, 'id'>): Appearance[] {
  return life.appearances.filter((a) => a.stageId === stage.id);
}

/** The events on the stage's two edges: those at its top end it, those at its base come before it. */
export function eventsAround(life: Life, stage: Pick<GeoInterval, 'bAge' | 'tAge'>): { ends: Extinction[]; begins: Extinction[] } {
  const near = (a: number, b: number) => Math.abs(a - b) < 0.05;
  return {
    ends: life.extinctions.filter((e) => near(e.ageMa, stage.tAge)),
    begins: life.extinctions.filter((e) => near(e.ageMa, stage.bAge)),
  };
}

export const eventYear = (e: Pick<Extinction, 'ageMa'>): Year => PRESENT - e.ageMa * 1e6;

/** One tick, or several events too close to tell apart at this width. */
export interface LifeTick {
  x: number;
  events: Extinction[];
}

/** The smallest distance between two ticks, the target size of design 2 (24 px). */
export const TICK_PX = 24;

/**
 * The ticks of the events inside the window `[start, end]` drawn `width` px wide. Events closer than `TICK_PX` become one
 * tick at their mean position, so every tick is a target of full size. Left to right.
 */
export function layoutTicks(events: readonly Extinction[], start: Year, end: Year, width: number): LifeTick[] {
  if (!(width > 0) || !(end > start)) return [];
  const at = (e: Extinction) => ((eventYear(e) - start) / (end - start)) * width;
  const inside = events.map((e) => ({ e, x: at(e) })).filter((p) => p.x >= 0 && p.x <= width).sort((a, b) => a.x - b.x);
  const groups: { xs: number[]; events: Extinction[] }[] = [];
  for (const p of inside) {
    const last = groups[groups.length - 1];
    if (last && p.x - last.xs[last.xs.length - 1]! < TICK_PX) {
      last.xs.push(p.x);
      last.events.push(p.e);
    } else groups.push({ xs: [p.x], events: [p.e] });
  }
  return groups.map((g) => ({ x: g.xs.reduce((s, x) => s + x, 0) / g.xs.length, events: g.events }));
}

/** The view a tick's click goes to: the single event at the current window width, or a window holding all of a cluster. */
export function tickJump(tick: LifeTick, span: number): { t: Year; span: number } {
  const years = tick.events.map(eventYear);
  const lo = Math.min(...years);
  const hi = Math.max(...years);
  if (tick.events.length === 1) return clampView(lo, span);
  return clampView((lo + hi) / 2, Math.max((hi - lo) * 1.5, span / 8));
}

/** An event's name in the language, and whether it is the English one standing in for a missing translation. */
export function eventName(e: Extinction, lang: 'en' | 'it'): { name: string; fallback: boolean } {
  if (lang === 'it' && e.label.it) return { name: e.label.it, fallback: false };
  return { name: e.label.en, fallback: lang !== 'en' };
}
