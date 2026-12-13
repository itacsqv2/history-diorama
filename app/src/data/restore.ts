import { isId, resolveId, type DetailShard } from '@diorama/schema';
import { details, type DetailLoader } from './details';
import { loadRedirects, type RedirectMap } from './redirects';

/**
 * Restoring an event or place from a link's `sel` (#57, design 2 "Shared URLs", 3.8, AC-12).
 *
 * The ID follows the redirect map (`redirects.ts`, #69), then loads its detail shard. The detail's `kind`
 * decides what opens: an event or a place opens in the panel, an entity becomes a polity link (Q2: the
 * date wins, as for any polity link), and a person, which has no view in M2, is dropped as unknown.
 */

const PROPERTY_EVENT = /^(wd:Q[1-9]\d*)(#P[1-9]\d*)$/;

/**
 * The ID `id` resolves to through `map`, or null on a cycle or a chain that is too long. The whole ID is
 * looked up first, so a merged NOAA ID `noaa-eq:…` (#118) resolves as a merged `wd:Q…` does. A property
 * event `wd:Q…#P…` is then looked up by its item (Q3) and keeps its property suffix on the target.
 */
export function resolveItemId(id: string, map: Readonly<Record<string, string>>): string | null {
  if (Object.hasOwn(map, id)) return resolveId(id, map);
  const m = PROPERTY_EVENT.exec(id);
  if (!m || !Object.hasOwn(map, m[1])) return id;
  const target = resolveId(m[1], map);
  return target === null ? null : `${target}${m[2]}`;
}

export type Restored =
  | { kind: 'event' | 'place'; id: string; detail: DetailShard }
  /** A polity entity: the caller hands it to the polity store as a link (Q2). */
  | { kind: 'entity'; id: string }
  /** Not a record ID, not in the data, a person, or a broken redirect chain. */
  | { kind: 'unknown' };

export interface RestoreDeps {
  loader?: DetailLoader;
  redirectMap?: () => Promise<RedirectMap>;
}

/**
 * What a link's `sel=<id>` opens; with `redirect: false`, what a selected ID from the current data opens,
 * without the redirect map. Rejects when the detail could not be loaded, and when the redirect map
 * failed and the ID as written is not in the data: the miss is not proven then, so the caller shows the
 * load notice with Retry, not the unknown-ID note.
 */
export async function restoreItem(id: string, options: { reload?: boolean; redirect?: boolean } = {}, deps: RestoreDeps = {}): Promise<Restored> {
  const loader = deps.loader ?? details;
  if (!isId(id)) return { kind: 'unknown' };
  const { redirect = true, ...load } = options;
  let map: RedirectMap | null = {};
  // Only a link's ID can be a merged one (#69): an ID from the current data skips the map.
  if (redirect) {
    try {
      map = await (deps.redirectMap ?? loadRedirects)();
    } catch (error) {
      console.warn('DIORAMA: the redirect map could not be loaded; the ID is tried as written.', error);
      map = null;
    }
  }
  const resolved = map === null ? id : resolveItemId(id, map);
  if (resolved === null || !isId(resolved)) return { kind: 'unknown' };
  const detail = await loader.getDetail(resolved, load);
  if (!detail) {
    if (map === null) throw new Error(`${id} is not in its shard, and the redirect map did not load`);
    return { kind: 'unknown' };
  }
  if (detail.kind === 'event' || detail.kind === 'place') return { kind: detail.kind, id: resolved, detail };
  if (detail.kind === 'entity') return { kind: 'entity', id: resolved };
  return { kind: 'unknown' };
}
