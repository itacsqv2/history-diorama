import { useEffect, useRef, useState } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { provideCamera, withdrawCamera, type CameraControl } from '../data/camera';
import { cameraEdit, DEFAULT_PROJECTION, encodeCamera, encodeSel, projectionEdit, selFromHash, type Projection, type SelKey } from './view';
import { changesOnly, urlWriter } from './writer';

/**
 * The hooks that keep the map's part of the view state in the URL hash (design 3.8). Each writes only
 * its own keys, through the shared writer, so no part of the view ever writes another part's keys:
 * moving the map cannot change the date, and the reverse (INV-1). Our writes use `replaceState`,
 * which fires no `hashchange`; a `hashchange` is always the reader editing or pasting the hash.
 */

/** Calls `apply` with the new hash, and the one before, each time the reader edits it. */
export function useHashChange(apply: (hash: string, oldHash: string) => void): void {
  const latest = useRef(apply);
  useEffect(() => {
    latest.current = apply;
  });
  useEffect(() => {
    const onHash = (e: HashChangeEvent) => latest.current(window.location.hash, new URL(e.oldURL).hash);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
}

/**
 * Globe or flat map: `p` in the hash, written when the reader switches. On load and on a hand edit,
 * `projectionEdit` decides what an invalid or removed `p` means and whether to write it back.
 */
export function useProjection(): [Projection, (p: Projection) => void] {
  const [opened] = useState(() => projectionEdit('', window.location.hash, DEFAULT_PROJECTION));
  const [projection, setProjection] = useState(opened.projection);
  const [write] = useState(() => changesOnly(opened.projection, (p: Projection) => urlWriter.set({ p })));
  useEffect(() => {
    if (opened.write) urlWriter.set({ p: opened.projection });
  }, [opened]);
  useEffect(() => write(projection), [write, projection]);
  useHashChange((hash, oldHash) => {
    const next = projectionEdit(oldHash, hash, projection);
    setProjection(next.projection);
    if (next.write) urlWriter.set({ p: next.projection });
  });
  return [projection, setProjection];
}

/** `map`'s camera, as the journey and the panel move and read it (`data/camera.ts`). */
export function cameraControl(map: MapLibreMap): CameraControl {
  return {
    to: (view, animate, inset) => {
      const target = {
        center: [view.center[0], view.center[1]] as [number, number],
        zoom: view.zoom,
        ...(inset ? { padding: { top: inset.top, bottom: inset.bottom, left: 0, right: 0 } } : {}),
      };
      if (animate) map.flyTo({ ...target, essential: false });
      else map.jumpTo(target);
    },
    release: (animate) => {
      const padding = { top: 0, bottom: 0, left: 0, right: 0 };
      if (animate) map.easeTo({ padding, essential: false });
      else map.setPadding(padding);
    },
    read: () => ({ center: [map.getCenter().lng, map.getCenter().lat], zoom: map.getZoom() }),
    watch: (listen) => {
      const start = (e: { originalEvent?: unknown }) => listen({ moving: true, user: e.originalEvent !== undefined });
      const end = () => listen({ moving: false, user: false });
      map.on('movestart', start);
      map.on('moveend', end);
      return () => {
        map.off('movestart', start);
        map.off('moveend', end);
      };
    },
  };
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

  // The guided journey moves and reads the camera through this (#271, `data/camera.ts`). A move with an
  // `originalEvent` is the reader's own.
  useEffect(() => {
    if (!map) return;
    const camera = cameraControl(map);
    provideCamera(camera);
    return () => withdrawCamera(camera);
  }, [map]);

  useHashChange((hash) => {
    if (!map) return;
    const { lng, lat } = map.getCenter();
    const move = cameraEdit(hash, { center: [lng, lat], zoom: map.getZoom() });
    if (move) map.jumpTo(move);
  });
}

/** What is selected now: a polity (its year comes from the date), or an event or place by its ID. */
export type ActiveSelection = { kind: 'polity'; e: string; agg: boolean } | { kind: 'item'; id: string } | null;

function sameSelection(key: SelKey, active: ActiveSelection): boolean {
  if (!active || key.kind !== active.kind) return false;
  if (key.kind === 'item') return key.id === (active as { id: string }).id;
  const a = active as { e: string; agg: boolean };
  return key.e === a.e && key.agg === a.agg;
}

/**
 * `sel` names the selection (`encodeSel`): a polity with the year it is drawn at, or an event or place
 * by its ID (#57). While a link's selection waits for the map or for its detail shard (`hold`), the hash
 * keeps it as it is; a detail that failed to load also holds it, so Retry can still find it.
 * Afterwards the hash follows the selection: a dropped or cleared one removes the key. A hand-edited or
 * pasted `sel` naming another selection goes to `link`; an invalid or removed one is put back.
 */
export function useSelectionUrl(active: ActiveSelection, hold: boolean, t: number, link: (key: SelKey) => void): void {
  const year = Math.floor(t);
  const encoded = (a: ActiveSelection) =>
    encodeSel(a === null ? null : a.kind === 'item' ? a : { kind: 'polity', e: a.e, agg: a.agg, year });
  const value = encoded(active).sel;
  useEffect(() => {
    if (hold) return;
    urlWriter.set({ sel: value });
  }, [value, hold]);

  useHashChange((hash) => {
    const key = selFromHash(hash);
    if (key && !sameSelection(key, active)) link(key);
    else if (!hold) urlWriter.set(encoded(active));
  });
}
