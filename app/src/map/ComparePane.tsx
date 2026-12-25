import type { Map as MapLibreMap } from 'maplibre-gl';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useI18n } from '../i18n/I18n';
import type { Camera } from '../state/view';
import type { TimeView } from '../timeline/url';
import { MapBoundary, MapError, MapLoading } from './MapArea';
import { watchLostFocus } from './lostFocus';
import { MapView, type MapContent } from './MapView';
import { useRightDate, useRightStart, type PaneEngine, type PaneInput, type PaneRole } from './panes';

export interface ComparePaneProps extends MapContent {
  /** The page's date and window; the map follows them at its own pace (`useRightDate`). */
  view: TimeView;
  /** Play runs. */
  playing: boolean;
  role: PaneRole;
  onActive(): void;
  reports: PaneInput;
  /** The first map is done (`watchFirstMap`): the right map starts then, so it never competes for the critical data (design 3.9, #240). */
  firstMapDone: boolean;
  /** The left map's engine, which serves this one too. */
  engine: PaneEngine | null;
  camera: RefObject<Camera | null>;
  /** Told whether this map has stopped: the page then has one map until Retry. */
  onFailed(failed: boolean): void;
  /** The close button. */
  onClose(): void;
  /** This half is gone and the focus was in it. */
  onFocusLost(): void;
}

/**
 * The right half of compare mode (#158): the second map, its close button and its failures. An error here, a map that
 * cannot start or a lost WebGL context, stays here: the left map keeps working. The first failure offers Retry; when the map
 * fails again before it has loaded, only closing is left.
 */
export function ComparePane({ view, playing, role, onActive, reports, firstMapDone, engine, camera, onFailed, onClose, onFocusLost, ...content }: ComparePaneProps) {
  const { t } = useI18n();
  /** The loaded map, null before it loads and after it fails. */
  const loaded = useRef<MapLibreMap | null>(null);
  const busy = useCallback(() => loaded.current !== null && !(loaded.current.loaded() && loaded.current.areTilesLoaded()), []);
  const shown = useRightDate(view, playing, busy);
  const start = useRightStart(firstMapDone, engine !== null);
  const pane = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  /** Failures since the map last loaded. */
  const failures = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const [final, setFinal] = useState(false);
  const onLoaded = useCallback((map: MapLibreMap) => {
    loaded.current = map;
    failures.current = 0;
  }, []);
  const lost = useRef(onFocusLost);
  useLayoutEffect(() => {
    lost.current = onFocusLost;
  });
  useLayoutEffect(() => {
    const el = pane.current;
    return () => {
      if (el?.contains(document.activeElement)) lost.current();
    };
  }, []);
  const focus = useRef<{ lost(): boolean } | null>(null);
  useEffect(() => {
    if (!pane.current) return;
    const watch = watchLostFocus(pane.current, close.current);
    focus.current = watch;
    return watch.stop;
  }, []);
  const fail = () => {
    // The map went with the focus in it: the focus moves to the button that stays.
    if (focus.current?.lost()) close.current?.focus();
    loaded.current = null;
    failures.current += 1;
    setFinal(failures.current >= 2);
    onFailed(true);
  };
  const retry = () => {
    // The Retry button goes: the focus moves to the button that stays.
    close.current?.focus();
    setAttempt((n) => n + 1);
    onFailed(false);
  };
  return (
    <div ref={pane} className="map-pane-b" data-testid="map-pane-b">
      {!(start && engine) && <MapLoading />}
      {start && engine && (
        <MapBoundary key={attempt} fallback={final ? <MapError text={t('compare.failed')} /> : <MapError onRetry={retry} />} onFail={fail}>
          <MapView {...content} t={shown.t} span={shown.span} title={t('compare.right')} role={role} onActive={onActive} reports={reports} engine={engine} camera={camera} onLoaded={onLoaded} />
        </MapBoundary>
      )}
      <button ref={close} type="button" className="compare-close" data-testid="compare-close" onClick={onClose}>
        {t('compare.close')}
      </button>
    </div>
  );
}
