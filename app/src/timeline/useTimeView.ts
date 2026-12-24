import { useCallback, useEffect, useRef, useState } from 'react';
import { urlWriter } from '../state/writer';
import { clampView } from './scale';
import { encodeTime, timeFromHash, type TimeView } from './url';

export interface TimeControls {
  view: TimeView;
  /** Moves the date. Changes the window only to keep it valid at the new date (`minSpanAt`); never other view state (INV-1). */
  setT: (t: number) => void;
  /** Changes the window. Never changes the date or any other view state (INV-1). */
  setSpan: (span: number) => void;
}

/**
 * The date and window, read from the URL hash on load and again when the reader edits the hash.
 * After either changes, `t` and `s` go back to the hash through the shared writer (at most once per
 * 150 ms, design 3.8). An untouched page leaves the URL alone, so a shared link keeps exactly the keys
 * it was opened with; the first write of another part of the view adds `t` and `s` (`withTimeKeys`).
 */
export function useTimeView(): TimeControls {
  const [view, setView] = useState(() => timeFromHash(window.location.hash));
  const initial = useRef(view);

  // Both keep the window at least as wide as the narrowest allowed at the date (`minSpanAt`), so a
  // move into deep time can widen the window. Neither touches any other view state.
  const setT = useCallback((t: number) => setView((v) => clampView(t, v.span)), []);
  const setSpan = useCallback((span: number) => setView((v) => clampView(v.t, span)), []);

  useEffect(() => {
    if (view !== initial.current) urlWriter.set(encodeTime(view));
  }, [view]);

  // A hand-edited hash moves the timeline without a reload. Our own writes use `replaceState`, which
  // fires no `hashchange`.
  useEffect(() => {
    const onHash = () => {
      const next = timeFromHash(window.location.hash);
      setView((v) => (v.t === next.t && v.span === next.span ? v : next));
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  return { view, setT, setSpan };
}
