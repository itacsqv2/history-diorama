/**
 * The map's camera for the guided journey (#271, design 2): the map provides it once it has loaded and withdraws
 * it when it stops, as `reveal.ts` does. The journey moves the camera through `cameraTo`, reads where it is, and
 * hears whether the reader moved it (a drag, a pinch, a wheel turn or a key) so Play can pause. With no map,
 * nothing moves and nothing is read.
 */

export interface CameraView {
  /** Longitude and latitude in degrees. */
  center: readonly [number, number];
  zoom: number;
}

/** What the camera is doing now: `moving` from the start of a move to its end, `user` when the reader started it. */
export interface CameraActivity {
  moving: boolean;
  user: boolean;
}

export interface CameraControl {
  /** Moves to `view`: a glide, or a jump when `animate` is false (reduced motion). */
  to(view: CameraView, animate: boolean): void;
  read(): CameraView;
  /** Calls `listen` at the start and the end of every move. Returns the function that stops it. */
  watch(listen: (activity: CameraActivity) => void): () => void;
}

let current: CameraControl | null = null;
const listeners = new Set<() => void>();

const changed = () => {
  for (const onChange of [...listeners]) onChange();
};

/** The map provides its camera; `withdrawCamera` takes it back. Both tell the listeners. */
export function provideCamera(camera: CameraControl): void {
  current = camera;
  changed();
}

/** The map withdraws its camera when it stops; one provided since stays. */
export function withdrawCamera(camera: CameraControl): void {
  if (current !== camera) return;
  current = null;
  changed();
}

/**
 * Calls `onChange` each time a camera is provided or withdrawn: the map is recreated when the view crosses into the
 * cosmos and back (design 3.6), so a journey watches and reads the new one. Returns the function that stops it.
 */
export function subscribeCamera(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => void listeners.delete(onChange);
}

/** Moves the camera to `view`; returns false, and moves nothing, while there is no map. */
export function cameraTo(view: CameraView, animate: boolean): boolean {
  if (!current) return false;
  current.to(view, animate);
  return true;
}

/** Where the camera is now, or null while there is no map. */
export function readCamera(): CameraView | null {
  return current?.read() ?? null;
}

/** Hears the camera's moves. With no map it hears nothing; `subscribeCamera` says when one appears. */
export function watchCamera(listen: (activity: CameraActivity) => void): () => void {
  return current?.watch(listen) ?? (() => {});
}
