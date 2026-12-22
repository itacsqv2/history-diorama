import { DATA_ROOT } from '../map/eras';
import type { Lang } from '../state/lang';

/**
 * A guided journey file, `data/journeys/<id>.json` (#271, `Journey` in `packages/schema`). The build has already
 * checked the file in full (`pipeline/publish/journeys.py`: every ID exists, every date fits its event), and the app
 * cannot run the schema validator (the CSP forbids ajv's runtime compile, design 3.11). So this guard checks only the
 * shape the app needs and the limits that keep a wrong file from doing harm, and returns null for anything else.
 */

export interface JourneyStep {
  /** The year, astronomical. */
  t: number;
  /** The timeline window, years. */
  span: number;
  view: { center: readonly [number, number]; zoom: number };
  /** The event the step opens. */
  select: string;
  /** Up to 3 polities to highlight. */
  polities: readonly string[];
  note: { en: string; it: string } | null;
  cites: readonly string[];
}

export interface Journey {
  id: string;
  title: { en: string; it: string };
  steps: readonly JourneyStep[];
}

/** The limits of `JourneySchema`. */
export const JOURNEY_MAX_STEPS = 12;
/** The limits of the schema (`JOURNEY_MAX_ZOOM`, `JOURNEY_MAX_LATITUDE`): the map's own, so the camera reaches a view as written. */
export const MAX_ZOOM = 22;
export const MAX_LATITUDE = 85.05;
export const JOURNEY_NOTE_MAX = 140;
const MAX_POLITIES = 3;
const MAX_CITES = 6;


const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
/** The shape of a record ID (`ID_PATTERN` in the schema, as `state/view.ts` checks it). */
const ID = /^[a-z][a-z0-9-]*:[A-Za-z0-9._~%#-]+$/;
const id = (v: unknown): v is string => typeof v === 'string' && v.length <= 200 && ID.test(v);
const idList = (v: unknown, max: number): v is string[] => Array.isArray(v) && v.length <= max && v.every(id);

function pair(v: unknown, max: number): { en: string; it: string } | null {
  return isObject(v) && text(v.en, max) && text(v.it, max) ? { en: v.en, it: v.it } : null;
}

function step(raw: unknown): JourneyStep | null {
  if (!isObject(raw) || !num(raw.t) || !num(raw.span) || raw.span <= 0 || !id(raw.select) || !isObject(raw.view)) return null;
  const { center, zoom } = raw.view;
  if (!Array.isArray(center) || center.length !== 2 || !num(center[0]) || !num(center[1]) || Math.abs(center[0]) > 180 || Math.abs(center[1]) > MAX_LATITUDE) return null;
  if (!num(zoom) || zoom < 0 || zoom > MAX_ZOOM) return null;
  const polities = raw.polities ?? [];
  const cites = raw.cites ?? [];
  if (!idList(polities, MAX_POLITIES) || !idList(cites, MAX_CITES)) return null;
  const note = raw.note === undefined ? null : pair(raw.note, JOURNEY_NOTE_MAX);
  if (raw.note !== undefined && note === null) return null;
  return { t: raw.t, span: raw.span, view: { center: [center[0], center[1]], zoom }, select: raw.select, polities, note, cites };
}

/** The journey in a parsed file, or null for anything that is not one. */
export function parseJourney(raw: unknown): Journey | null {
  if (!isObject(raw) || raw.schemaVersion !== 1 || raw.kind !== 'Journey' || typeof raw.id !== 'string') return null;
  const title = pair(raw.title, 120);
  if (!title || !Array.isArray(raw.steps) || raw.steps.length < 1 || raw.steps.length > JOURNEY_MAX_STEPS) return null;
  const steps: JourneyStep[] = [];
  for (const s of raw.steps) {
    const parsed = step(s);
    if (!parsed) return null;
    steps.push(parsed);
  }
  return { id: raw.id, title, steps };
}

/** A text in the reader's language. */
export const inLang = (pair: { en: string; it: string }, lang: Lang): string => pair[lang === 'it' ? 'it' : 'en'];

/** What `fetchJourney` gives: the journey, or that the file is missing, not a journey, or another journey's. */
export type JourneyLoad = { status: 'ready'; journey: Journey } | { status: 'failed' };

/**
 * Reads `data/journeys/<id>.json` and checks it. A file that is missing, not JSON, not a journey, or whose `id` is not
 * the one asked for is `failed`. `reload` asks past the HTTP cache, for Retry. An aborted read throws, so the caller can tell.
 */
export async function fetchJourney(id: string, signal: AbortSignal, reload: boolean, fetcher: typeof fetch = fetch): Promise<JourneyLoad> {
  try {
    const res = await fetcher(`${DATA_ROOT}journeys/${id}.json`, { signal, cache: reload ? 'reload' : 'default' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const journey = parseJourney((await res.json()) as unknown);
    return journey && journey.id === id ? { status: 'ready', journey } : { status: 'failed' };
  } catch (error) {
    if (signal.aborted) throw error;
    console.error('DIORAMA: the journey could not be loaded', error);
    return { status: 'failed' };
  }
}
