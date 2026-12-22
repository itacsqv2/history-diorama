/**
 * Where the panel asks the map to go to a point of the Earth (#272, PR 3: a tap on a region's band). Like `reveal.ts`,
 * this bridges the lazy map chunk and the panel without React: the map provides the move once it has loaded and
 * withdraws it when it stops; with no map, nothing moves. The date never changes (INV-1).
 */

/** Moves the camera to `point` (`[lon, lat]`) and keeps the zoom unless it is above `maxZoom`. */
export type GoTo = (point: readonly [number, number], maxZoom: number) => void;

let current: GoTo | null = null;

/** The map provides its move; `withdrawGoTo` takes it back. */
export function provideGoTo(goTo: GoTo): void {
  current = goTo;
}

/** The map withdraws its move when it stops; one provided since stays. */
export function withdrawGoTo(goTo: GoTo): void {
  if (current === goTo) current = null;
}

/** Asks the map to go to `point`; does nothing while there is no map. */
export function goTo(point: readonly [number, number], maxZoom: number): void {
  current?.(point, maxZoom);
}
