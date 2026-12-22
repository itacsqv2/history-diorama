import { useSyncExternalStore } from 'react';

/**
 * The polities a guided journey cites at its current step (#271, design 3), at most 3 entity IDs. The journey chunk sets
 * them and the map outlines them like a selected polity (`map/selection.ts`, `outline`). It is a module of the initial JS
 * for the same reason `camera.ts` is: the map and the journey are separate chunks and meet here.
 */
const NONE: readonly string[] = Object.freeze([]);
let current: readonly string[] = NONE;
const listeners = new Set<() => void>();

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

/** Sets the cited polities; an empty list clears them. Setting the same list again changes nothing. */
export function setCited(ids: readonly string[]): void {
  const next = ids.length === 0 ? NONE : Object.freeze([...ids]);
  if (same(current, next)) return;
  current = next;
  for (const listener of [...listeners]) listener();
}

export function getCited(): readonly string[] {
  return current;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The cited polities now, read again when they change. The same array comes back until they do. */
export function useCited(): readonly string[] {
  return useSyncExternalStore(subscribe, getCited, getCited);
}
