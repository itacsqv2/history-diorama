/**
 * Whether a click belongs to a Roman road line (#270 PR 3). The selection code asks before it selects a polity; `useRoads` registers
 * the answer while the layer is on the map. A module of its own so the selection code does not pull `roads.ts` into the initial JS.
 */
let claim: ((point: readonly [number, number], touch: boolean) => boolean) | null = null;

export function claimRoadClicks(fn: typeof claim): void {
  claim = fn;
}

export function roadClaims(point: readonly [number, number], touch: boolean): boolean {
  return claim?.(point, touch) ?? false;
}
