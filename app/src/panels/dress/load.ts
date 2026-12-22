import type { Region } from '@diorama/schema';
import { DATA_ROOT } from '../../map/eras';
import { parseDress, type DressEra, type DressShard } from './shard';

/**
 * Loads the one shard of a cell (#280): `dress/<region>-<era>.json` under the data root, when the reader's view is in that
 * cell. Nothing else is fetched: the images load from the shard's items as they scroll into view or open. A cell with
 * fewer than 3 objects has no file, so a 404, a body that is not JSON (a host that answers every path with its page) and a
 * file that fails the guard all mean "no section" and are kept for the page's life. A network failure or another status is
 * not kept, so the next visit to the cell asks again.
 */
const cache = new Map<string, Promise<DressShard | null>>();

export function dressUrl(region: Region, era: DressEra): string {
  return `${DATA_ROOT}dress/${region}-${era}.json`;
}

/** The URL of a file named by a shard item (`img/<id>-240.webp`), in the shard's own folder. */
export function dressFile(path: string): string {
  return `${DATA_ROOT}dress/${path}`;
}

export function loadDress(region: Region, era: DressEra, get: typeof fetch = (...a) => fetch(...a)): Promise<DressShard | null> {
  const key = `${region}-${era}`;
  let hit = cache.get(key);
  if (!hit) {
    hit = (async () => {
      const res = await get(dressUrl(region, era));
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`${dressUrl(region, era)}: HTTP ${res.status}`);
      let doc: unknown;
      try {
        doc = await res.json();
      } catch {
        return null;
      }
      return parseDress(doc, region, era);
    })();
    cache.set(key, hit);
    hit.catch(() => {
      if (cache.get(key) === hit) cache.delete(key);
    });
  }
  return hit;
}

/** A shard with the cell it was loaded for (`<region>-<era>`), so a reader never pairs it with another cell. */
export interface Loaded {
  key: string;
  shard: DressShard | null;
}

export function shardFor(loaded: Loaded | null, key: string): DressShard | null {
  return loaded !== null && loaded.key === key ? loaded.shard : null;
}

/**
 * Loads the cell and reports it to `onLoaded` unless the returned cleanup ran first. A slow answer for a cell the reader has
 * left therefore never lands after, or over, the answer for the cell they are in. A failure goes to `onError`.
 */
export function watchDress(region: Region, era: DressEra, onLoaded: (l: Loaded) => void, onError: (e: unknown) => void,
  get?: typeof fetch): () => void {
  let live = true;
  loadDress(region, era, get).then(
    (shard) => live && onLoaded({ key: `${region}-${era}`, shard }),
    (error: unknown) => live && onError(error),
  );
  return () => {
    live = false;
  };
}

/** Test only: forgets every loaded shard. */
export function forgetDress(): void {
  cache.clear();
}
