import type { FetchJson } from '@diorama/engine';

/**
 * The `fetchJson` the chunk loader uses (design 3.7, "Index and chunk out of step"): `path` is relative
 * to `dataRoot`. `{ reload: true }` becomes `cache: 'reload'`, so after a deploy the 300 s HTTP cache
 * cannot serve an old `events/index.json` beside new chunks. It rejects on a status that is not ok and on
 * a body that is not JSON.
 */
export function fetchJsonFrom(dataRoot: string): FetchJson {
  return async (path, signal, options) => {
    const url = dataRoot + path;
    const res = await fetch(url, { signal, cache: options?.reload ? 'reload' : 'default' });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return (await res.json()) as unknown;
  };
}
