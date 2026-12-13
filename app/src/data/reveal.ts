/**
 * Where a "here" or "meanwhile" row asks the map to go to its event (#154, design 2 "Meanwhile": "Clicking
 * an item flies there and keeps the date"). The map provides the reveal once it has loaded
 * (`selection.ts`) and withdraws it when it stops; the panel asks through this module, as `polityAt.ts`
 * does. The map keeps its zoom and never touches the date (INV-1). With no map, nothing moves.
 */

/**
 * Brings the point `[lon, lat]` of event `id` into the clear part of the map once the selection of `id`
 * has loaded and committed. Call it just before selecting `id`.
 */
export type Reveal = (point: readonly [number, number], id: string) => void;

let current: Reveal | null = null;

/** The map provides its reveal; `withdrawReveal` takes it back. */
export function provideReveal(reveal: Reveal): void {
  current = reveal;
}

/** The map withdraws its reveal when it stops; a reveal provided since stays. */
export function withdrawReveal(reveal: Reveal): void {
  if (current === reveal) current = null;
}

/** Asks the map to bring event `id` at `point` into view; does nothing while there is no map. */
export function revealAt(point: readonly [number, number], id: string): void {
  current?.(point, id);
}
