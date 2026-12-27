import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n/I18n';
import type { MessageKey } from '../i18n/catalogue';
import type { Pane } from '../data/protocol';
import { Notice } from '../shell/Notice';
import type { Compare } from '../state/compare';
import type { Projection } from '../state/view';
import type { TimeView } from '../timeline/url';
import { ComparePane } from './ComparePane';
import { MapView, type MapContent } from './MapView';
import { PaneReports, useRightStart, type PaneEngine, type PaneOutput, type PaneRole } from './panes';

export interface MapPanesProps extends MapContent, PaneOutput {
  view: TimeView;
  onProjection(p: Projection): void;
  compare: Compare;
  /** Play runs: the right map then follows at a limited rate (`RightDate`). */
  playing: boolean;
}

/**
 * The map chunk's entry (#158): one map, or two side by side on one timeline while `compare` is open and the window is wide
 * enough. The left map is always the same component in the same place, so opening and closing the right one never
 * reloads or moves it. The active map is the one the reader last pressed or focused (`panes.ts`).
 */
export default function MapPanes({ view, playing, onProjection, compare, onReference, onCredit, onDrawn, onFlows, onRoads, ...content }: MapPanesProps) {
  const { t } = useI18n();
  const { open, wide, camera, setOpen } = compare;
  const two = open && wide;
  const [engine, setEngine] = useState<PaneEngine | null>(null);
  const [firstMapDone, setFirstMapDone] = useState(false);
  const onFirstMapDone = useCallback(() => setFirstMapDone(true), []);
  // Counted from the left map's load, so closing and opening again does not start the wait over.
  const start = useRightStart(firstMapDone, engine !== null);
  const [chosen, setChosen] = useState<Pane>('a');
  const [rightFailed, setRightFailed] = useState(false);
  if (!two && (chosen === 'b' || rightFailed)) {
    setChosen('a');
    setRightFailed(false);
  }
  // Two maps are on screen. While the right one has stopped, the page behaves as with one.
  const split = two && !rightFailed;
  const active: Pane = split ? chosen : 'a';

  const seq = useRef(0);
  const left = useMemo((): PaneRole => ({ pane: 'a', lead: true, active: active === 'a', split, seq }), [active, split]);
  const right = useMemo((): PaneRole => ({ pane: 'b', lead: false, active: active === 'b', split, seq }), [active, split]);
  const chooseLeft = useCallback(() => setChosen('a'), []);
  const chooseRight = useCallback(() => setChosen('b'), []);
  const onFailed = useCallback((failed: boolean) => {
    setRightFailed(failed);
    if (failed) setChosen('a');
  }, []);

  const [reports] = useState(() => new PaneReports({ onReference, onCredit, onDrawn, onFlows, onRoads }));
  useLayoutEffect(() => {
    reports.to({ onReference, onCredit, onDrawn, onFlows, onRoads });
  });
  useEffect(() => reports.focus(active, split), [reports, active, split]);
  const client = engine?.client ?? null;
  useEffect(() => client?.showLists(active, split), [client, active, split]);

  // The reader opened or closed the comparison, with the button or by editing the link: say so once.
  const [wasOpen, setWasOpen] = useState(open);
  const [said, setSaid] = useState<MessageKey | null>(null);
  const [noteClosed, setNoteClosed] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    setNoteClosed(false);
    setSaid(open ? (wide ? 'compare.opened' : null) : 'compare.closed');
  }

  const pane = useRef<HTMLDivElement>(null);
  const focusMap = useCallback(() => pane.current?.querySelector('canvas')?.focus(), []);
  // The right half goes with the focus in it: the focus returns to the Compare button, or to the map where there is none.
  const refocus = useRef(false);
  useEffect(() => {
    if (two || !refocus.current) return;
    refocus.current = false;
    const toggle = pane.current?.querySelector<HTMLElement>('[data-testid="compare-toggle"]');
    if (toggle) toggle.focus();
    else focusMap();
  }, [two, focusMap]);
  const onFocusLost = useCallback(() => {
    refocus.current = true;
  }, []);

  const toggle = useMemo(() => (wide ? { on: open, onToggle: () => setOpen(!open) } : null), [wide, open, setOpen]);
  return (
    <>
      <div ref={pane} className="map-pane-a">
        <MapView {...content} t={view.t} span={view.span} title={t(split ? 'compare.left' : 'map.label')} role={left} onActive={chooseLeft} reports={reports.a} engine={engine} onEngine={setEngine} onFirstMapDone={onFirstMapDone} camera={camera} controls={{ onProjection, compare: toggle }} />
      </div>
      {two && <ComparePane {...content} view={view} playing={playing} role={right} onActive={chooseRight} reports={reports.b} start={start} engine={engine} camera={camera} onFailed={onFailed} onClose={() => setOpen(false)} onFocusLost={onFocusLost} />}
      <Notice text={open && !wide && !noteClosed ? t('compare.narrow') : null} retryLabel={t('compare.narrowClose')} onRetry={() => setNoteClosed(true)} focusAfter={focusMap} testId="compare-note" />
      <p className="visually-hidden" role="status" aria-live="polite" data-testid="compare-status">
        {said && t(said)}
      </p>
    </>
  );
}
