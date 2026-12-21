/**
 * What the paleogeography card says, for the panel (#272). Before 3400 BCE the "Here & meanwhile" panel shows what
 * Earth was like then, from the same data and the same words as the card on the map: the slice and its model, and the
 * fossil counts of the stage when the fossil layer is on. The map chunk holds that data, so it reports the lines here
 * and the panel reads them without React ever importing the chunk. Like `lists.ts`, this module only bridges the two.
 */

/** A fossil sentence cut where the stage's name stands, so the panel can set the name in its own language span. */
export interface DeepFossil {
  readonly before: string;
  /** The stage's name (English in every language), or null when the sentence names no stage. */
  readonly stage: string | null;
  readonly after: string;
}

export interface DeepCard {
  /** The slice line and the "not ancient shorelines" line, in the reader's language. */
  readonly live: readonly string[];
  readonly fossils: readonly DeepFossil[];
}

let card: DeepCard | null = null;
let key = '';
const listeners = new Set<() => void>();

/** The map shows a reconstruction (`next`), or none (null). The same lines again notify nobody. */
export function reportDeepCard(next: DeepCard | null): void {
  const nextKey = next === null ? '' : JSON.stringify(next);
  if (nextKey === key) return;
  key = nextKey;
  card = next;
  for (const l of [...listeners]) l();
}

export function deepCardSnapshot(): DeepCard | null {
  return card;
}

/** For `useSyncExternalStore`: `listener` runs whenever the card changes. */
export function subscribeDeepCard(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
