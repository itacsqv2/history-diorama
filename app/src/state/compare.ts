import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { readCamera } from '../data/camera';
import { hashValue } from './hash';
import { useHashChange } from './useView';
import { encodeCamera, MAX_ZOOM, type Camera } from './view';
import { urlWriter } from './writer';

/**
 * Compare mode's part of the view state (#158, design 2 and 3.8): two maps side by side on one timeline. The key
 * `cmp=<longitude>,<latitude>,<zoom>` is the mode: it holds the right map's camera, and a hash without it shows one map.
 * `c` and `z` stay the left map's. The right map shows the page's date; a second date, if it ever comes, is a key of its
 * own beside `cmp`.
 */

const PART = /^-?\d+(\.\d+)?$/;

/** The right map's camera in `cmp`, or null when the key is missing or any part of it is invalid. */
export function compareFromHash(hash: string): Camera | null {
  const parts = hashValue(hash, 'cmp')?.split(',');
  if (parts?.length !== 3 || !parts.every((p) => PART.test(p))) return null;
  const [lng, lat, zoom] = parts.map(Number);
  return Math.abs(lng) <= 180 && Math.abs(lat) <= 90 && zoom >= 0 && zoom <= MAX_ZOOM ? { center: [lng, lat], zoom } : null;
}

/** `cmp` for the right map's camera, with the decimals of `c` and `z`; null removes the key. */
export function encodeCompare(camera: Camera | null): { cmp: string | null } {
  if (!camera) return { cmp: null };
  const { c, z } = encodeCamera(camera);
  return { cmp: `${c},${z}` };
}

/**
 * What the hash changing from `oldHash` to `hash` does (on load, `oldHash` is empty). `current` is the right map's
 * camera, null while there is none.
 * - A valid `cmp` opens compare mode. `move` is its camera, or null when its text is the current camera's own
 *   encoding, so an edit of `t` alone never moves the map by a rounding (INV-1).
 * - An invalid `cmp` is invalid as a whole: one map, and the key is removed (`remove`).
 * - A removed `cmp` closes compare mode. A hash that had none leaves it as it is (`open` null).
 */
export function compareEdit(oldHash: string, hash: string, current: Camera | null): { open: boolean | null; move: Camera | null; remove: boolean } {
  const value = hashValue(hash, 'cmp');
  if (value === null) return { open: hashValue(oldHash, 'cmp') === null ? null : false, move: null, remove: false };
  const camera = compareFromHash(hash);
  if (!camera) return { open: false, move: null, remove: true };
  return { open: true, move: current && encodeCompare(current).cmp === value ? null : camera, remove: false };
}

/** Two maps need this width (owner decision on #158). Under it the left map shows alone, with a note. */
export const COMPARE_QUERY = '(min-width: 1024px)';

function wideEnough(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(COMPARE_QUERY).matches;
}

function subscribeWidth(notify: () => void): () => void {
  if (typeof window.matchMedia !== 'function') return () => {};
  const list = window.matchMedia(COMPARE_QUERY);
  list.addEventListener('change', notify);
  return () => list.removeEventListener('change', notify);
}

export interface Compare {
  /** The view asks for two maps: `cmp` is in the link, or the reader pressed Compare. */
  readonly open: boolean;
  /** The window is wide enough for two maps. */
  readonly wide: boolean;
  /**
   * The right map's camera as last seen, null while compare mode is closed. The right map keeps it current and starts
   * from it, so it comes back where it was after the window was narrow, the date was in the cosmos, or a Retry.
   */
  readonly camera: RefObject<Camera | null>;
  setOpen(open: boolean): void;
}

/** Whether two maps are open, from `cmp` on load and on each hand edit. The Compare button opens the right map on the left one's camera. */
export function useCompare(): Compare {
  const [opened] = useState(() => compareEdit('', window.location.hash, null));
  const [open, setOpenState] = useState(opened.open === true);
  const camera = useRef<Camera | null>(opened.move);
  const wide = useSyncExternalStore(subscribeWidth, wideEnough, () => false);
  useEffect(() => {
    if (opened.remove) urlWriter.set({ cmp: null });
  }, [opened]);
  useHashChange((hash, oldHash) => {
    const edit = compareEdit(oldHash, hash, camera.current);
    if (edit.open === null) return;
    if (!edit.open) {
      camera.current = null;
      // An invalid `cmp` goes, and so does a move of the right map still queued, which would open it again.
      urlWriter.set({ cmp: null });
    } else if (edit.move) camera.current = edit.move;
    setOpenState(edit.open);
  });
  const setOpen = useCallback((next: boolean) => {
    const left = next ? readCamera() : null;
    camera.current = left ? { center: [left.center[0], left.center[1]], zoom: left.zoom } : null;
    // Before the left map has loaded there is no camera to copy: the right map writes `cmp` once it has one.
    if (!next || camera.current) urlWriter.set(encodeCompare(camera.current));
    setOpenState(next);
  }, []);
  return { open, wide, camera, setOpen };
}
