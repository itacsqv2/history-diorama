import { isId, resolveId, type DetailShard } from '@diorama/schema';
import { details, type DetailLoader } from './details';

/**
 * Restoring an event or place from a link's `sel` (#57, design 2 "Shared URLs", 3.8, AC-12).
 *
 * The ID follows the redirect map, then loads its detail shard. The detail's `kind` decides what opens:
 * an event or a place opens in the panel, an entity becomes a polity link (Q2: the date wins, as for any
 * polity link), and a person, which has no view in M2, is dropped as unknown.
 */

/**
 * The redirect map, merged Wikidata ID to target (design 3.3, AC-21). The pipeline publishes
 * `redirects.json`, still empty; the app does not load it until #69 builds its loader. This seam is
 * where that loader goes. Until then every ID resolves to itself, as `REDIRECTS` does in the map.
 */
export async function redirects(): Promise<Readonly<Record<string, string>>> {
  return {};
}

const PROPERTY_EVENT = /^(wd:Q[1-9]\d*)(#P[1-9]\d*)$/;

/**
 * The ID `id` resolves to through `map`, or null on a cycle or a chain that is too long. The map is
 * keyed by `wd:Q…` only (Q3): a property event `wd:Q…#P…` is looked up whole first, then by its item,
 * and keeps its property suffix on the target.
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
  redirectMap?: () => Promise<Readonly<Record<string, string>>>;
}

/**
 * What a link's `sel=<id>` opens. Rejects when the detail could not be loaded, and when the redirect map
 * failed and the ID as written is not in the data: the miss is not proven then, so the caller shows the
 * load notice with Retry, not the unknown-ID note.
 */
export async function restoreItem(id: string, options: { reload?: boolean } = {}, deps: RestoreDeps = {}): Promise<Restored> {
  const loader = deps.loader ?? details;
  if (!isId(id)) return { kind: 'unknown' };
  let map: Readonly<Record<string, string>> | null;
  try {
    map = await (deps.redirectMap ?? redirects)();
  } catch (error) {
    console.warn('DIORAMA: the redirect map could not be loaded; the ID is tried as written.', error);
    map = null;
  }
  const resolved = map === null ? id : resolveItemId(id, map);
  if (resolved === null || !isId(resolved)) return { kind: 'unknown' };
  const detail = await loader.getDetail(resolved, options);
  if (!detail) {
    if (map === null) throw new Error(`${id} is not in its shard, and the redirect map did not load`);
    return { kind: 'unknown' };
  }
  if (detail.kind === 'event' || detail.kind === 'place') return { kind: detail.kind, id: resolved, detail };
  if (detail.kind === 'entity') return { kind: 'entity', id: resolved };
  return { kind: 'unknown' };
}
