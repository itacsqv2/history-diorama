import { useCallback, useEffect, useState } from 'react';
import { geologicOnce, type GeoInterval } from '../timeline/geologic';
import { loadLife, type Life } from './life';

let shared: Promise<Life> | null = null;

/** The file once per page; a failed load is forgotten so Retry asks again. */
function lifeOnce(): Promise<Life> {
  if (!shared) {
    const p = loadLife();
    shared = p;
    p.catch(() => {
      if (shared === p) shared = null;
    });
  }
  return shared;
}

export interface LifeState {
  life: Life | null;
  intervals: readonly GeoInterval[];
  failed: boolean;
  retry(): void;
}

/**
 * Loads the first-appearance file and the geologic scale the first time a component that needs them mounts, and not
 * before: the file is lazy (#247), so a reader who never opens deep time never asks for it.
 */
export function useLife(): LifeState {
  const [life, setLife] = useState<Life | null>(null);
  const [intervals, setIntervals] = useState<readonly GeoInterval[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    lifeOnce().then(
      (l) => live && setLife(l),
      () => live && setFailed(true),
    );
    geologicOnce().then((i) => live && setIntervals(i));
    return () => {
      live = false;
    };
  }, [attempt]);
  const retry = useCallback(() => {
    setFailed(false);
    setAttempt((n) => n + 1);
  }, []);
  return { life, intervals, failed, retry };
}
