import { useCallback, useEffect, useRef, useState } from 'react';
import { clampView } from './scale';
import { timeFromHash, writeTimeToUrl, type TimeView } from './url';

/** How long the URL waits after the last change before it is rewritten (design 3.8). */
export const URL_WRITE_DELAY_MS = 150;

export interface TimeControls {
  view: TimeView;
  /** Moves the date. Changes the window only to keep it valid at the new date (`minSpanAt`); never other view state (INV-1). */
  setT: (t: number) => void;
  /** Changes the window. Never changes the date or any other view state (INV-1). */
  setSpan: (span: number) => void;
}

/**
 * The date and window, read from the URL hash on load. After the reader changes either,
 * `t` and `s` are written back to the hash, 150 ms after the last change. An untouched
 * view leaves the URL alone, so a shared link keeps exactly the keys it was opened with.
 */
export function useTimeView(): TimeControls {
  const [view, setView] = useState(() => timeFromHash(window.location.hash));
  const initial = useRef(view);

  // Both keep the window at least as wide as the narrowest allowed at the date (`minSpanAt`), so a
  // move into deep time can widen the window. Neither touches any other view state.
  const setT = useCallback((t: number) => setView((v) => clampView(t, v.span)), []);
  const setSpan = useCallback((span: number) => setView((v) => clampView(v.t, span)), []);

  useEffect(() => {
    if (view === initial.current) return;
    const timer = window.setTimeout(() => writeTimeToUrl(view), URL_WRITE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [view]);

  return { view, setT, setSpan };
}
