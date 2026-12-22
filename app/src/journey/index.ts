import { DATA_ROOT } from '../map/eras';

/** One path in `data/journeys/index.json` (`JourneyIndex`, #271): what the list shows before the file is read. */
export interface JourneyListing {
  id: string;
  title: { en: string; it: string };
  steps: number;
  firstYear: number;
  lastYear: number;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** At most this many paths: the list is a menu, not a library. The build caps the whole folder at 100 KB. */
export const MAX_LISTED = 50;

/** The paths in a parsed index, or null for anything that is not one. A row that fails the check makes the index null: no half list. */
export function parseJourneyIndex(raw: unknown): JourneyListing[] | null {
  if (!isObject(raw) || raw.schemaVersion !== 1 || raw.kind !== 'JourneyIndex' || !Array.isArray(raw.journeys) || raw.journeys.length > MAX_LISTED) return null;
  const out: JourneyListing[] = [];
  for (const row of raw.journeys as unknown[]) {
    if (!isObject(row) || !text(row.id, 60) || !ID.test(row.id) || !isObject(row.title) || !text(row.title.en, 120) || !text(row.title.it, 120)) return null;
    const { steps, firstYear, lastYear } = row;
    if (typeof steps !== 'number' || !Number.isInteger(steps) || steps < 1 || steps > 12) return null;
    if (typeof firstYear !== 'number' || typeof lastYear !== 'number' || !Number.isFinite(firstYear) || !Number.isFinite(lastYear)) return null;
    out.push({ id: row.id, title: { en: row.title.en, it: row.title.it }, steps, firstYear, lastYear });
  }
  return out;
}

/** Reads and checks the index; throws when it cannot, so the list can say so and offer Retry. */
export async function fetchJourneyIndex(signal: AbortSignal, reload: boolean, fetcher: typeof fetch = fetch): Promise<JourneyListing[]> {
  const res = await fetcher(`${DATA_ROOT}journeys/index.json`, { signal, cache: reload ? 'reload' : 'default' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const list = parseJourneyIndex((await res.json()) as unknown);
  if (!list) throw new Error('not a journey index');
  return list;
}
