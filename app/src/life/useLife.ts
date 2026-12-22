import { useEffect, useSyncExternalStore } from 'react';
import { geologicOnce, type GeoInterval } from '../timeline/geologic';
import { loadLife, type Life } from './life';

export interface LifeState {
  life: Life | null;
  intervals: readonly GeoInterval[];
  failed: boolean;
}

/**
 * One store for the page: the card lines, the list, the notice and the ticks all read the same file, so a failed load
 * shows in each of them and one Retry loads it for all.
 */
let state: LifeState = { life: null, intervals: [], failed: false };
let loading = false;
let started = false;
const listeners = new Set<() => void>();

function set(next: Partial<LifeState>): void {
  state = { ...state, ...next };
  for (const l of listeners) l();
}

function load(): void {
  if (loading || state.life) return;
  loading = true;
  set({ failed: false });
  geologicOnce().then((intervals) => set({ intervals }));
  loadLife().then(
    (life) => {
      loading = false;
      set({ life });
    },
    () => {
      loading = false;
      set({ failed: true });
    },
  );
}

/** Asks for the file again after a failure. */
export function retryLife(): void {
  load();
}

/** The first request: a component that mounts later, while the file has failed, must not ask again (only Retry does). */
function start(): void {
  if (started) return;
  started = true;
  load();
}

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const snapshot = (): LifeState => state;

/** The store as it stands now, for tests. */
export const lifeStore = { snapshot, subscribe };

/**
 * Starts loading the first-appearance file and the geologic scale the first time a component that needs them mounts, and
 * not before: the file is lazy (#247), so a reader who never opens deep time never asks for it.
 */
export function useLife(): LifeState & { retry(): void } {
  useEffect(start, []);
  return { ...useSyncExternalStore(subscribe, snapshot), retry: retryLife };
}
