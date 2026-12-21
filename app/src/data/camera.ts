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

/** The map provides its camera; `withdrawCamera` takes it back. */
export function provideCamera(camera: CameraControl): void {
  current = camera;
}

/** The map withdraws its camera when it stops; one provided since stays. */
export function withdrawCamera(camera: CameraControl): void {
  if (current === camera) current = null;
}

/** Moves the camera to `view`; does nothing while there is no map. */
export function cameraTo(view: CameraView, animate: boolean): void {
  current?.to(view, animate);
}

/** Where the camera is now, or null while there is no map. */
export function readCamera(): CameraView | null {
  return current?.read() ?? null;
}

/**
 * Hears the camera's moves. With no map yet it hears nothing; the journey asks again when the map appears
 * (`cameraReady`).
 */
export function watchCamera(listen: (activity: CameraActivity) => void): () => void {
  return current?.watch(listen) ?? (() => {});
}

const waiting = new Set<() => void>();

/** Calls `ready` now when the map provided its camera, else once it does. Returns the function that stops waiting. */
export function cameraReady(ready: () => void): () => void {
  if (current) {
    ready();
    return () => {};
  }
  waiting.add(ready);
  return () => void waiting.delete(ready);
}

/** Wakes the journeys that wait for the camera. The map calls it right after `provideCamera`. */
export function announceCamera(): void {
  for (const ready of [...waiting]) ready();
  waiting.clear();
}
