/**
 * Where the panel asks the map to go to a point of the Earth (#272, PR 3: a tap on a region's band). Like `reveal.ts`,
 * this bridges the lazy map chunk and the panel without React: the map provides the move once it has loaded and
 * withdraws it when it stops; with no map, nothing moves. The date never changes (INV-1).
 */

/** Moves the camera to `point` (`[lon, lat]`) and keeps the zoom unless it is above `maxZoom`. */
export type GoTo = (point: readonly [number, number], maxZoom: number) => void;

let current: GoTo | null = null;
/** A request made before the map had loaded, kept for `WAIT_MS`: the map runs it as soon as it provides its move. */
let waiting: { point: readonly [number, number]; maxZoom: number; at: number } | null = null;
const WAIT_MS = 10_000;

/** The map provides its move, and runs a request that was waiting for it; `withdrawGoTo` takes it back. */
export function provideGoTo(goTo: GoTo, now: number = Date.now()): void {
  current = goTo;
  const request = waiting;
  waiting = null;
  if (request && now - request.at <= WAIT_MS) goTo(request.point, request.maxZoom);
}

/** The map withdraws its move when it stops; one provided since stays. */
export function withdrawGoTo(goTo: GoTo): void {
  if (current === goTo) current = null;
}

/** Asks the map to go to `point`. While the map chunk has not loaded the last request waits for it (10 s at most). */
export function goTo(point: readonly [number, number], maxZoom: number, now: number = Date.now()): void {
  if (current) current(point, maxZoom);
  else waiting = { point, maxZoom, at: now };
}
