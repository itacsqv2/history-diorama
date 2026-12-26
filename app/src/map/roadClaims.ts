/**
 * Whether a click belongs to a Roman road line (#270 PR 3). The selection code asks before it selects a polity; `useRoads` registers
 * the answer while the layer is on the map, for each map on its own: compare mode has two (#158). A module of its own so the selection code does not pull `roads.ts` into the initial JS.
 */
type RoadClaim = (point: readonly [number, number], touch: boolean) => boolean;
const claims = new WeakMap<object, RoadClaim>();

export function claimRoadClicks(map: object, fn: RoadClaim | null): void {
  if (fn) claims.set(map, fn);
  else claims.delete(map);
}

export function roadClaims(map: object, point: readonly [number, number], touch: boolean): boolean {
  return claims.get(map)?.(point, touch) ?? false;
}
