import type { FetchJson } from '@diorama/engine';
import { isId } from '@diorama/schema';
import { DATA_ROOT } from '../map/eras';
import { fetchJsonFrom } from './fetchJson';

/**
 * The redirect map loader (#69, design 3.3, 3.8, AC-21). `redirects.json` sends a merged Wikidata ID, or a
 * NOAA ID merged into a Wikidata earthquake (#118), to the ID that replaced it, so an old link still opens
 * its target. Only a link that carries `sel` needs it: `data/restore.ts` (an event or a place) and the
 * map's link restore (a polity) call it, so it never loads for a reader who did not open such a link, and
 * it stays out of the initial JS.
 *
 * The app does not validate with ajv (the CSP forbids its compile, design 3.3). It checks the envelope
 * and that every `from` and `to` is a record ID; anything else is a failed load. Resolution (cycles, the
 * hop limit, the property suffix) stays in `resolveId` and `resolveItemId`.
 */

export type RedirectMap = Readonly<Record<string, string>>;

/** `redirects.json` is missing, is not JSON, or is not a `Redirect` envelope of record IDs. */
export class RedirectFormatError extends Error {}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The map in `doc`, or throws `RedirectFormatError` unless it is a `Redirect` envelope of valid pairs. */
export function checkRedirects(doc: unknown): RedirectMap {
  if (!isObject(doc) || doc.kind !== 'Redirect' || doc.schemaVersion !== 1 || !Array.isArray(doc.records)) {
    throw new RedirectFormatError('redirects.json is not a Redirect envelope');
  }
  // Lookups use `Object.hasOwn` (`resolveId`), and `isId` rejects `__proto__`, so a plain object is safe.
  const map: Record<string, string> = {};
  doc.records.forEach((r: unknown, i) => {
    if (!isObject(r) || typeof r.from !== 'string' || typeof r.to !== 'string' || !isId(r.from) || !isId(r.to)) {
      throw new RedirectFormatError(`redirects.json: record ${i} is not a pair of record IDs`);
    }
    map[r.from] = r.to;
  });
  return map;
}

/**
 * A loader over `fetchJson`. A successful load is kept for the page's life; a failed one is not, so the
 * next call, a Retry, fetches again.
 */
export function createRedirectLoader(fetchJson: FetchJson): () => Promise<RedirectMap> {
  let loading: Promise<RedirectMap> | null = null;
  return () => {
    if (!loading) {
      const attempt = fetchJson('redirects.json', new AbortController().signal).then(checkRedirects);
      loading = attempt;
      attempt.catch(() => {
        if (loading === attempt) loading = null;
      });
    }
    return loading;
  };
}

/** The app's redirect map, over `/data/`. */
export const loadRedirects: () => Promise<RedirectMap> = createRedirectLoader(fetchJsonFrom(DATA_ROOT));
