import type { FetchJson } from '@diorama/engine';
import { decodeRegionGrid, type RegionLookup } from '@diorama/schema';
import { DATA_ROOT } from '../map/eras';
import { fetchJsonFrom } from './fetchJson';

/**
 * The macro-region grid loader (#148, design 3.7, AC-19). `regions.json` (about 13 KB, 4 KB gzipped) lets
 * the main thread find the macro-region of the map centre with `regionAt`, for the "here" and "meanwhile"
 * lists below zoom 3. It is not critical data: #154 will call it after the first map idle, from the panel
 * side, so it stays out of the initial JS.
 *
 * A successful load is kept for the page's life; a failed one (network, HTTP status, not JSON, or an
 * envelope `decodeRegionGrid` rejects) is not, so the next call, a Retry, fetches again. While there is no
 * grid the app sends the engine no region and never guesses one.
 */
export function createRegionGridLoader(fetchJson: FetchJson): () => Promise<RegionLookup> {
  let loading: Promise<RegionLookup> | null = null;
  return () => {
    if (!loading) {
      const attempt = fetchJson('regions.json', new AbortController().signal).then(decodeRegionGrid);
      loading = attempt;
      attempt.catch(() => {
        if (loading === attempt) loading = null;
      });
    }
    return loading;
  };
}

/** The app's region grid, over `/data/`. */
export const loadRegionGrid: () => Promise<RegionLookup> = createRegionGridLoader(fetchJsonFrom(DATA_ROOT));
