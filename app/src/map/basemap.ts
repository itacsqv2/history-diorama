import { useEffect, useRef } from 'react';
import { BASEMAP } from './style';

/**
 * The basemap loads in two steps at a world view (#240). The style starts with a coarse land outline and empty
 * lakes and rivers, so the first map waits for about 70 KB, not the 2.4 MB of the full files (`baseStyle`,
 * `start: 'preview'`). Once a polity archive shows, `useFullBasemap` swaps in the full land, lakes and rivers
 * with `setData`: the layers, their order and their paint do not change, so no layer or style is rebuilt.
 */

/** A world view starts with the preview. A link at a closer zoom starts with the full files, as it always did. */
export const PREVIEW_BELOW_ZOOM = 4;

/** Whether a map that opens at `zoom` (undefined: the world view) starts with the preview. */
export function startsWithPreview(zoom: number | null | undefined): boolean {
  return zoom == null || zoom < PREVIEW_BELOW_ZOOM;
}

interface BasemapMap {
  getStyle(): { layers: { id: string; paint?: Record<string, unknown> }[] };
  getSource(id: string): unknown;
  on(type: 'idle', listener: () => void): unknown;
  off(type: 'idle', listener: () => void): unknown;
}

const FULL = { land: BASEMAP.land, lakes: BASEMAP.lakes, rivers: BASEMAP.rivers } as const;

/** True once a polity archive is the shown one: its fill is opaque (`crossing.ts`). */
function polityShown(map: BasemapMap): boolean {
  return map.getStyle().layers.some((l) => l.id.startsWith('polity-fill@') && l.paint?.['fill-opacity'] === 1);
}

/** Points each basemap source at its full file. Returns how many sources it found. */
export function loadFullBasemap(map: Pick<BasemapMap, 'getSource'>): number {
  let n = 0;
  for (const [id, url] of Object.entries(FULL)) {
    const source = map.getSource(id) as { setData?(data: string): unknown } | undefined;
    if (source?.setData) {
      source.setData(url);
      n += 1;
    }
  }
  return n;
}

/**
 * Calls `fn` once, at the first idle after the first map: with a polity archive shown when the date has one
 * (`political`), at the first idle otherwise (deep time and prehistory draw no polity layer). Everything that
 * must not count as critical data waits for it (design 3.9, #240). Returns the cleanup.
 */
export function afterFirstMap(map: Pick<BasemapMap, 'on' | 'off' | 'getStyle'>, political: boolean, fn: () => void): () => void {
  const onIdle = () => {
    if (political && !polityShown(map as BasemapMap)) return;
    map.off('idle', onIdle);
    fn();
  };
  map.on('idle', onIdle);
  return () => {
    map.off('idle', onIdle);
  };
}

/** After the first map, loads the full basemap once. Does nothing when `preview` is false. */
export function useFullBasemap(map: BasemapMap | null, preview: boolean, political: boolean): void {
  // The date at the first map decides what "shown" means; a later scrub neither restarts nor repeats the swap.
  const first = useRef(political);
  useEffect(() => {
    if (!map || !preview) return;
    return afterFirstMap(map, first.current, () => loadFullBasemap(map));
  }, [map, preview]);
}
