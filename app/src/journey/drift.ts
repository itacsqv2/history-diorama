import type { CameraView } from '../data/camera';
import { clampView } from '../timeline/scale';
import type { JourneyStep } from './file';

/**
 * Whether the reader has moved the view away from a step (#271, design 2): "Back to step" shows then, and restores
 * the step. The hash keeps `j`, so the link still names the step the reader left.
 * - the date or the window differs from the step's;
 * - the camera is more than `CENTER_TOLERANCE` degrees of its centre or `ZOOM_TOLERANCE` of its zoom away;
 * - another event is selected (`selected` is the open one; null while none is open or one still loads, which is no drift).
 * The tolerances absorb what the hash rounds (`encodeCamera`, `encodeTime`) and what a flight leaves.
 */
export const CENTER_TOLERANCE = 0.01;
export const ZOOM_TOLERANCE = 0.01;
export const TIME_TOLERANCE = 1e-6;

export interface ViewNow {
  t: number;
  span: number;
  camera: CameraView | null;
  selected: string | null;
}

/** The date and window the step asks for, as the timeline holds them: the window is widened where the date needs it. */
export function stepTime(step: JourneyStep): { t: number; span: number } {
  return clampView(step.t, step.span);
}

export function driftedFrom(step: JourneyStep, now: ViewNow): boolean {
  const want = stepTime(step);
  if (Math.abs(now.t - want.t) > TIME_TOLERANCE * Math.max(1, Math.abs(want.t)) || Math.abs(now.span - want.span) > TIME_TOLERANCE * Math.max(1, want.span)) return true;
  if (now.camera) {
    const [lon, lat] = step.view.center;
    if (Math.abs(now.camera.center[0] - lon) > CENTER_TOLERANCE || Math.abs(now.camera.center[1] - lat) > CENTER_TOLERANCE) return true;
    if (Math.abs(now.camera.zoom - step.view.zoom) > ZOOM_TOLERANCE) return true;
  }
  return now.selected !== null && now.selected !== step.select;
}
