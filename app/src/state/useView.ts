import { useEffect, useRef, useState } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { hashValue } from './hash';
import { cameraEdit, encodeCamera, encodeSel, mapFromHash, PROJECTIONS, selFromHash, type Projection } from './view';
import { changesOnly, urlWriter } from './writer';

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

/**
 * Globe or flat map: `p` in the hash, written when the reader switches. A hand edit to a valid `p`
 * switches; a removed or invalid one is written back with the projection on screen.
 */
export function useProjection(): [Projection, (p: Projection) => void] {
  const [projection, setProjection] = useState(() => mapFromHash(window.location.hash).projection);
  const [write] = useState(() => changesOnly(projection, (p: Projection) => urlWriter.set({ p })));
  useEffect(() => write(projection), [write, projection]);
  useHashChange((hash) => {
    const p = hashValue(hash, 'p');
    if (p !== null && (PROJECTIONS as readonly string[]).includes(p)) setProjection(p as Projection);
    else urlWriter.set({ p: projection });
  });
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
    const { lng, lat } = map.getCenter();
    const move = cameraEdit(hash, { center: [lng, lat], zoom: map.getZoom() });
    if (move) map.jumpTo(move);
  });
}

/**
 * `sel` names the selected polity and the year it is drawn at (`encodeSel`). While a link's selection
 * waits for the map, the hash keeps it as it is. Afterwards the hash follows the selection: a dropped
 * or cleared one removes the key. A hand-edited or pasted `sel` naming another polity goes to `link`,
 * which makes it the pending selection; an invalid or removed one is put back from the selection.
 */
export function useSelectionUrl(selected: { e: string; agg: boolean } | null, pending: boolean, t: number, link: (key: { e: string; agg: boolean }) => void): void {
  const e = selected?.e ?? null;
  const agg = selected?.agg ?? false;
  const year = Math.floor(t);
  useEffect(() => {
    if (pending) return;
    urlWriter.set(encodeSel(e === null ? null : { e, agg, year }));
  }, [e, agg, year, pending]);

  useHashChange((hash) => {
    const key = selFromHash(hash);
    if (key && (key.e !== e || key.agg !== agg)) link({ e: key.e, agg: key.agg });
    else if (!pending) urlWriter.set(encodeSel(e === null ? null : { e, agg, year }));
  });
}
