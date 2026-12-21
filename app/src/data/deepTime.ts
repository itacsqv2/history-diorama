/**
 * The fossil numbers of the stage on screen, for the panel (#272). Before 3400 BCE the "Here & meanwhile" panel shows
 * the geologic position of the date and, with the fossil layer on, the counts of the stage the map draws. The map chunk
 * holds the fossil data, so it reports the numbers here and the panel reads them without importing the chunk. Like
 * `lists.ts`, this module only bridges the two.
 */

export interface DeepFossils {
  /** The stage's name, English in every language, and its ages in Ma. */
  readonly stage: { readonly name: string; readonly bAge: number; readonly tAge: number };
  readonly occurrences: number;
  /** Hexagons with a find. */
  readonly cells: number;
  /** Hexagons in each of the five count classes of `FOSSIL_CLASSES`, in order. */
  readonly classes: readonly number[];
}

let fossils: DeepFossils | null = null;
let key = '';
const listeners = new Set<() => void>();

/** The map draws the fossils of `next`, or none (null). The same numbers again notify nobody. */
export function reportDeepFossils(next: DeepFossils | null): void {
  const nextKey = next === null ? '' : JSON.stringify(next);
  if (nextKey === key) return;
  key = nextKey;
  fossils = next;
  for (const l of [...listeners]) l();
}

export function deepFossilsSnapshot(): DeepFossils | null {
  return fossils;
}

/** For `useSyncExternalStore`: `listener` runs whenever the numbers change. */
export function subscribeDeepFossils(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
