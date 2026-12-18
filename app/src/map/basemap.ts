import { useEffect, useRef, useState } from 'react';
import { BASEMAP } from './style';

/**
 * The basemap loads in two steps at a world view (#240). The style starts with a coarse land outline and empty
 * lakes and rivers, so the first map waits for 30 KB, not the 2.4 MB of the full files (`baseStyle`,
 * `start: 'preview'`). When the first map is done (`watchFirstMap`), `useFullBasemap` swaps in the full land, lakes and
 * rivers with `setData`: the layers, their order and their paint do not change, so no layer or style is rebuilt.
 */

/** A world view starts with the preview. A link at a closer zoom starts with the full files, as it always did. */
export const PREVIEW_BELOW_ZOOM = 4;

/** Whether a map that opens at `zoom` (undefined: the world view) starts with the preview. */
export function startsWithPreview(zoom: number | null | undefined): boolean {
  return zoom == null || zoom < PREVIEW_BELOW_ZOOM;
}

interface BasemapMap {
  getSource(id: string): unknown;
}

/** What the first-map gate reads from the map. */
export interface GateMap {
  on(type: 'idle', listener: () => void): unknown;
  off(type: 'idle', listener: () => void): unknown;
  /** True when the style and its sources have loaded and no tile is pending: the map is idle. */
  loaded(): boolean;
  getZoom(): number;
}

/** How long after the first idle the gate waits for the borders before it releases anyway. */
export const FIRST_MAP_TIMEOUT_MS = 4000;

const FULL = { land: BASEMAP.land, lakes: BASEMAP.lakes, rivers: BASEMAP.rivers } as const;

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
 * The first map is done, so what must not count as critical data may load (design 3.9, #240): the full basemap and the
 * neighbour event chunks. `onDone` runs once, at the first of these, always from an idle map:
 * (a) `isSettled()`: the borders of the current date are shown or failed, or the date has none;
 * (b) the map is at zoom `PREVIEW_BELOW_ZOOM` or closer, where the preview is too coarse;
 * (c) `timeoutMs` after the first idle, so a stalled load never keeps the preview.
 * Call `check` when `isSettled` may have changed.
 */
export function watchFirstMap(map: GateMap, isSettled: () => boolean, onDone: () => void, timeoutMs = FIRST_MAP_TIMEOUT_MS): { check(): void; stop(): void } {
  let done = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = () => {
    map.off('idle', onIdle);
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const finish = () => {
    if (done) return;
    done = true;
    stop();
    onDone();
  };
  const check = () => {
    if (!done && (isSettled() || map.getZoom() >= PREVIEW_BELOW_ZOOM) && map.loaded()) finish();
  };
  function onIdle() {
    timer ??= setTimeout(finish, timeoutMs);
    check();
  }
  map.on('idle', onIdle);
  return { check, stop };
}

/** True once `watchFirstMap` has released: the page does what waits for the first map when it turns true, never twice. */
export function useFirstMapDone(map: GateMap | null, settled: boolean): boolean {
  const [done, setDone] = useState(false);
  const isSettled = useRef(settled);
  const gate = useRef<{ check(): void } | null>(null);
  useEffect(() => {
    isSettled.current = settled;
    gate.current?.check();
  }, [settled]);
  useEffect(() => {
    if (!map) return;
    const g = watchFirstMap(map, () => isSettled.current, () => setDone(true));
    gate.current = g;
    return () => {
      g.stop();
      gate.current = null;
    };
  }, [map]);
  return done;
}

/** When the first map is done, loads the full basemap once. Does nothing when `preview` is false. */
export function useFullBasemap(map: BasemapMap | null, preview: boolean, done: boolean): void {
  useEffect(() => {
    if (map && preview && done) loadFullBasemap(map);
  }, [map, preview, done]);
}
