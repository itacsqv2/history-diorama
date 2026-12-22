import { useSyncExternalStore } from 'react';

/**
 * Marks an overlay pins on the timeline axis (#298): a guided journey pins its steps, and a later overlay can pin its own. Each
 * owner sets and clears its marks; the axis draws all of them. It is a module of the initial JS, like `camera.ts` and
 * `cited.ts`, because the timeline and the overlays are separate chunks and meet here.
 */
export interface TimelineMark {
  /** Unique within its owner. */
  id: string;
  /** The year the mark stands at (`@diorama/time`'s astronomical years). */
  t: number;
  /** The accessible name, in the reader's language: "Step 2 of 4, 1496". */
  label: string;
  /** The mark the overlay is on now: drawn filled, kept when marks crowd. */
  current: boolean;
  /** Runs when the reader presses the mark. */
  onActivate(): void;
}

const NONE: readonly TimelineMark[] = Object.freeze([]);
const owners = new Map<string, readonly TimelineMark[]>();
let all: readonly TimelineMark[] = NONE;
const listeners = new Set<() => void>();

const sameMark = (a: TimelineMark, b: TimelineMark) => a.id === b.id && a.t === b.t && a.label === b.label && a.current === b.current && a.onActivate === b.onActivate;

function publish(): void {
  const next = [...owners.values()].flat().sort((a, b) => a.t - b.t);
  if (next.length === all.length && next.every((m, i) => sameMark(m, all[i]!))) return;
  all = next.length === 0 ? NONE : Object.freeze(next);
  for (const listener of [...listeners]) listener();
}

/** Sets the marks of `owner`, replacing its earlier ones. An empty list clears them. Setting the same marks again changes nothing. */
export function setTimelineMarks(owner: string, marks: readonly TimelineMark[]): void {
  if (marks.length === 0) owners.delete(owner);
  else owners.set(owner, Object.freeze([...marks]));
  publish();
}

export function clearTimelineMarks(owner: string): void {
  setTimelineMarks(owner, []);
}

export function getTimelineMarks(): readonly TimelineMark[] {
  return all;
}

/** Calls `listener` when the marks change. Returns the function that stops it. */
export function subscribeTimelineMarks(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Every owner's marks, in year order. The same array comes back until a mark changes. */
export function useTimelineMarks(): readonly TimelineMark[] {
  return useSyncExternalStore(subscribeTimelineMarks, getTimelineMarks, getTimelineMarks);
}
