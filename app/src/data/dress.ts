import type { Region } from '@diorama/schema';

/**
 * The macro-region under the map centre, at any zoom, for the "How people dressed" section (#280). The event layer (in
 * the lazy map chunk) reports it from the region grid each time it sends a query; the panel reads it without importing
 * the chunk. Unlike the lists' region, which exists only below zoom 3, this one has no zoom limit: a reader zoomed in
 * on Florence still gets the Europe cell. Null while the grid has not loaded or the map is gone, never a guess. Like
 * `lists.ts`, this module only bridges the two.
 */
let region: Region | null = null;
const listeners = new Set<() => void>();

/** The map reports the region under its centre, or none (null). The same region again notifies nobody. */
export function reportCentreRegion(next: Region | null): void {
  if (next === region) return;
  region = next;
  for (const l of [...listeners]) l();
}

export function centreRegionSnapshot(): Region | null {
  return region;
}

/** For `useSyncExternalStore`: `listener` runs whenever the region changes. */
export function subscribeCentreRegion(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
