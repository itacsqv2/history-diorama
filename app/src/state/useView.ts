import { useEffect, useRef, useState } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { encodeCamera, encodeSel, mapFromHash, type Projection } from './view';
import { urlWriter } from './writer';

/**
 * The hooks that keep the map's part of the view state in the URL hash (design 3.8). Each writes only
 * its own keys, through the shared writer, so no part of the view ever writes another part's keys:
 * moving the map cannot change the date, and the reverse (INV-1). Our writes use `replaceState`,
 * which fires no `hashchange`; a `hashchange` is always the reader editing or pasting the hash.
 */

/** Calls `apply` with the new hash each time the reader edits it. */
function useHashChange(apply: (hash: string) => void): void {
  const latest = useRef(apply);
  useEffect(() => {
    latest.current = apply;
  });
  useEffect(() => {
    const onHash = () => latest.current(window.location.hash);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
}

/** Globe or flat map: `p` in the hash, written when the reader switches. */
export function useProjection(): [Projection, (p: Projection) => void] {
  const [projection, setProjection] = useState(() => mapFromHash(window.location.hash).projection);
  const initial = useRef(projection);
  useEffect(() => {
    if (projection !== initial.current) urlWriter.set({ p: projection });
  }, [projection]);
  useHashChange((hash) => setProjection(mapFromHash(hash).projection));
  return [projection, setProjection];
}

/**
 * `c` and `z` follow every camera move, at most once per 150 ms. A hand-edited centre or zoom moves
 * the map; an invalid one leaves it where it is.
 */
export function useCameraUrl(map: MapLibreMap | null): void {
  useEffect(() => {
    if (!map) return;
    const onMove = () => {
      const { lng, lat } = map.getCenter();
      urlWriter.set(encodeCamera({ center: [lng, lat], zoom: map.getZoom() }));
    };
    map.on('move', onMove);
    return () => {
      map.off('move', onMove);
    };
  }, [map]);

  useHashChange((hash) => {
    if (!map) return;
    const { center, zoom } = mapFromHash(hash);
    if (center || zoom !== null) map.jumpTo({ ...(center && { center }), ...(zoom !== null && { zoom }) });
  });
}

/**
 * `sel` names the selected polity and the year it is drawn at (`encodeSel`). While a link's selection
 * waits for the map, the hash keeps it as it is. Afterwards the hash follows the selection: a dropped
 * or cleared one removes the key.
 */
export function useSelectionUrl(selected: { e: string; agg: boolean } | null, pending: boolean, t: number): void {
  const e = selected?.e ?? null;
  const agg = selected?.agg ?? false;
  const year = Math.floor(t);
  useEffect(() => {
    if (pending) return;
    urlWriter.set(encodeSel(e === null ? null : { e, agg, year }));
  }, [e, agg, year, pending]);
}
