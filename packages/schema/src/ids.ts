import { GEO_ID_PATTERN, ID_PATTERN, WD_ID_PATTERN } from './schemas';

const ANY_ID = new RegExp(ID_PATTERN, 'u');
const WD_ID = new RegExp(WD_ID_PATTERN, 'u');
const GEO_ID = new RegExp(GEO_ID_PATTERN, 'u');
const QID = /^Q[1-9][0-9]*$/u;
const PID = /^P[1-9][0-9]*$/u;

/** A redirect chain longer than this resolves to `null`. */
export const MAX_REDIRECT_HOPS = 10;

/** `wd:<QID>` for an entity, place or person with a Wikidata item (INV-7). */
export function wdId(qid: string): string {
  if (!QID.test(qid)) throw new RangeError(`not a QID: ${qid}`);
  return `wd:${qid}`;
}

/** `wd:<QID>#<property>` for an event derived from an item's property, for example `wd:Q244952#P571`. */
export function wdPropertyId(qid: string, property: string): string {
  if (!PID.test(property)) throw new RangeError(`not a property: ${property}`);
  return `${wdId(qid)}#${property}`;
}

/** True when `id` has the shape of a record ID. It does not say the record exists. */
export const isId = (id: string): boolean => ANY_ID.test(id);
export const isWdId = (id: string): boolean => WD_ID.test(id);
/** Geometry keys are computed only by the pipeline (Python); the app checks their shape. */
export const isGeoId = (id: string): boolean => GEO_ID.test(id);

export type DuplicatePair = { id: string; first: number; second: number };

/** Every pair of positions in `records` that share an ID, in input order (AC-21). */
export function findDuplicateIds(records: readonly { id?: unknown }[]): DuplicatePair[] {
  const seen = new Map<string, number[]>();
  const pairs: DuplicatePair[] = [];
  records.forEach((r, i) => {
    if (typeof r.id !== 'string') return;
    const earlier = seen.get(r.id) ?? [];
    for (const first of earlier) pairs.push({ id: r.id, first, second: i });
    seen.set(r.id, [...earlier, i]);
  });
  return pairs;
}

/**
 * Follows the redirect map (merged Wikidata QIDs and NOAA rows, #118) from a merged ID to its current
 * target (AC-21, INV-7). Returns `null` on a cycle, after more than `MAX_REDIRECT_HOPS` redirects, or
 * when `exists` is given and rejects the final ID. An ID with no redirect resolves to itself.
 */
export function resolveId(
  id: string,
  redirects: Readonly<Record<string, string>>,
  exists?: (id: string) => boolean,
): string | null {
  const seen = new Set([id]);
  let current = id;
  for (let hops = 0; Object.hasOwn(redirects, current); hops++) {
    if (hops === MAX_REDIRECT_HOPS) return null;
    current = redirects[current]!;
    if (seen.has(current)) return null;
    seen.add(current);
  }
  return exists && !exists(current) ? null : current;
}
