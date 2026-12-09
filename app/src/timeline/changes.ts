/**
 * Border-change years for the red ticks under the detail axis (design 2, "Timeline").
 *
 * `changes.json` is a JSON array of integer astronomical years in strictly ascending order:
 * every year at which the polity layer can differ from the year before (design 3.5).
 * The polity pipeline (`pipeline/polities/era.py`) publishes it; without it the timeline
 * draws no ticks.
 */
export const CHANGES_URL = '/data/polities.changes.json';

/** The years if `data` has the documented shape, else null. */
export function parseChangeYears(data: unknown): readonly number[] | null {
  if (!Array.isArray(data)) return null;
  for (let i = 0; i < data.length; i++) {
    const y: unknown = data[i];
    if (typeof y !== 'number' || !Number.isInteger(y)) return null;
    if (i > 0 && y <= (data[i - 1] as number)) return null;
  }
  return data as number[];
}

/**
 * Loads the change years. It never rejects: a network error, an HTTP error, invalid JSON or a
 * file of the wrong shape all give an empty list (no ticks) and a console warning.
 */
export async function loadChangeYears(url: string = CHANGES_URL, fetchFn: typeof fetch = fetch): Promise<readonly number[]> {
  try {
    const response = await fetchFn(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const years = parseChangeYears(await response.json());
    if (!years) throw new Error('not an ascending array of integer years');
    return years;
  } catch (error) {
    console.warn(`DIORAMA: border-change years unavailable (${url}); the timeline shows no change ticks.`, error);
    return [];
  }
}

let shared: Promise<readonly number[]> | null = null;

/** `loadChangeYears` once per page: the timeline and the map share one request. */
export function changeYearsOnce(): Promise<readonly number[]> {
  return (shared ??= loadChangeYears());
}

/** The change years in [start, end], by binary search on the sorted list. */
export function changesInWindow(years: readonly number[], start: number, end: number): readonly number[] {
  return years.slice(lowerBound(years, start), lowerBound(years, end, true));
}

/** First index whose value is >= v (or > v when `after`). */
function lowerBound(a: readonly number[], v: number, after = false): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (a[m] < v || (after && a[m] === v)) lo = m + 1;
    else hi = m;
  }
  return lo;
}
