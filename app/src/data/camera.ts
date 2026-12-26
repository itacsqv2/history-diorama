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

/** Pixels of the map the journey's own cards cover, so the step's place lands in the clear part (phones, #271). */
export interface CameraInset {
  top: number;
  bottom: number;
}

export interface CameraControl {
  /** Moves to `view`: a glide, or a jump when `animate` is false (reduced motion). The view's centre is the middle of the map less `inset`; with no inset the camera keeps its current one. */
  to(view: CameraView, animate: boolean, inset?: CameraInset): void;
  /** Takes the inset away again, keeping the view's centre. Optional: a camera without an inset has nothing to release. */
  release?(animate: boolean): void;
  read(): CameraView;
  /** Calls `listen` at the start and the end of every move. Returns the function that stops it. */
  watch(listen: (activity: CameraActivity) => void): () => void;
}

let current: CameraControl | null = null;
/** The right map's camera while that map is the active one of compare mode (#158). */
let activeRight: CameraControl | null = null;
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

/** Compare mode (#158): the right map became the active one and gives its camera, or it no longer is (null). */
export function setActiveRightCamera(camera: CameraControl | null): void {
  activeRight = camera;
}

/**
 * The camera of the map the reader last used: where a tap in the panel goes. The guided journey never asks for it: its
 * steps, like `c` and `z`, belong to the left map.
 */
export function activeCamera(): CameraControl | null {
  return activeRight ?? current;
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
export function cameraTo(view: CameraView, animate: boolean, inset?: CameraInset): boolean {
  if (!current) return false;
  // Without an inset the camera keeps the one it has: a move that is not the journey's (a band tap) does not undo its framing.
  if (inset) current.to(view, animate, inset);
  else current.to(view, animate);
  return true;
}

/** Gives the map back its full height after a move with an inset. */
export function releaseCamera(animate: boolean): void {
  current?.release?.(animate);
}

/** Where the camera is now, or null while there is no map. */
export function readCamera(): CameraView | null {
  return current?.read() ?? null;
}

/** Hears the camera's moves. With no map it hears nothing; `subscribeCamera` says when one appears. */
export function watchCamera(listen: (activity: CameraActivity) => void): () => void {
  return current?.watch(listen) ?? (() => {});
}
