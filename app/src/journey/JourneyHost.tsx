import { useCallback, useEffect, useReducer, useRef, useState, type KeyboardEvent } from 'react';
import { format } from '@diorama/time';
import { cameraReady, cameraTo, readCamera, watchCamera, type CameraView } from '../data/camera';
import { DATA_ROOT } from '../map/eras';
import { useI18n } from '../i18n/I18n';
import { itemLabel, useItemStore } from '../panels/event/store';
import { Notice } from '../shell/Notice';
import { hashValue } from '../state/hash';
import { encodeJourney, type JourneyLink } from '../state/journeyKey';
import { usePrefersReducedMotion } from '../state/motion';
import { urlWriter } from '../state/writer';
import { displayPrecision } from '../timeline/scale';
import type { TimeControls } from '../timeline/useTimeView';
import { driftedFrom } from './drift';
import { inLang, parseJourney, type Journey, type JourneyStep } from './file';
import { clampStep, DWELL_MS, initialJourney, reduceJourney } from './machine';

/**
 * The guided journey (#271, design 2): a controller in its own lazy chunk. It reads `journeys/<id>.json`, then drives the
 * app through the paths that exist today and adds none: the date and window through `setT` and `setSpan`, the camera
 * through `data/camera.ts` (a flight, or a jump with reduced motion), and the selection through the item store, as a
 * "Here" row does. The hash holds `j=<id>.<n>` and the keys the existing writers keep (`t`, `s`, `c`, `z`, `sel`).
 * The controls here are the plain ones; the card, the step dots and the certainty badges come with the UI (part 3).
 */

type Load = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; journey: Journey };

/** Reads and checks the journey file; a file that is missing, not JSON or not a journey is `failed` and leaves the map alone. */
function useJourneyFile(id: string): [Load, () => void] {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    fetch(`${DATA_ROOT}journeys/${id}.json`, { signal: abort.signal, cache: attempt > 0 ? 'reload' : 'default' })
      .then((res) => (res.ok ? (res.json() as Promise<unknown>) : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((raw) => {
        const journey = parseJourney(raw);
        setLoad(journey && journey.id === id ? { status: 'ready', journey } : { status: 'failed' });
      })
      .catch((error: unknown) => {
        if (abort.signal.aborted) return;
        console.error('DIORAMA: the journey could not be loaded', error);
        setLoad({ status: 'failed' });
      });
    return () => abort.abort();
  }, [id, attempt]);
  return [load, () => {
    setLoad({ status: 'loading' });
    setAttempt((n) => n + 1);
  }];
}

export interface JourneyHostProps {
  link: JourneyLink;
  time: TimeControls;
  /** The journey was left: the shell forgets the link. */
  onLeave(): void;
}

export default function JourneyHost({ link, time, onLeave }: JourneyHostProps) {
  const { t } = useI18n();
  const [load, retry] = useJourneyFile(link.id);
  // Focus goes back to what had it when the journey opened (design 2: Escape leaves, focus back to the opener).
  const opener = useRef<Element | null>(document.activeElement);
  const leave = useCallback(() => {
    urlWriter.set(encodeJourney(null));
    onLeave();
    const back = opener.current;
    if (back instanceof HTMLElement && back.isConnected) back.focus();
  }, [onLeave]);
  if (load.status === 'ready') return <JourneyView journey={load.journey} link={link} time={time} leave={leave} />;
  if (load.status === 'loading') return null;
  return (
    <div className="journey journey-failed" data-testid="journey-failed">
      <Notice text={t('journey.loadFailed')} retryLabel={t('journey.retry')} onRetry={retry} testId="journey-notice" />
      <button type="button" className="journey-button" data-testid="journey-leave" onClick={leave}>{t('journey.leave')}</button>
    </div>
  );
}

/** A step's caption: its note, or the title and date of the event it opens (design 1: with no note, the record is the caption). */
function captionOf(step: JourneyStep, lang: 'en' | 'it', title: string | null, date: string): string {
  return step.note ? inLang(step.note, lang) : title ? `${title}, ${date}` : date;
}

function JourneyView({ journey, link, time, leave }: { journey: Journey; link: JourneyLink; time: TimeControls; leave(): void }) {
  const { t, lang } = useI18n();
  const item = useItemStore();
  const reduced = usePrefersReducedMotion();
  const count = journey.steps.length;
  const [state, dispatch] = useReducer(reduceJourney, undefined, () => initialJourney(count, link.n - 1));
  const step = journey.steps[state.index]!;
  // A link that carries the view keys (`t`, ...) is the reader's own view of the step: it is kept, and "Back to step"
  // restores the step. A bare `j` opens the step. Read once, when the journey opens.
  const [opened] = useState(() => hashValue(window.location.hash, 't') !== null);

  const apply = useCallback((s: JourneyStep, animate: boolean) => {
    time.setT(s.t);
    time.setSpan(s.span);
    const view: CameraView = { center: s.view.center, zoom: s.view.zoom };
    cameraReady(() => cameraTo(view, animate));
    item.link(s.select, 'link');
  }, [time, item]);
  // `apply` changes with the render; the step effect reads the latest through a ref.
  const latest = useRef({ apply, reduced });
  useEffect(() => {
    latest.current = { apply, reduced };
  });

  // Each new step: its number goes into the hash, and the app moves to it. The first step of a link with its own
  // view only writes `j`.
  const done = useRef<number | null>(null);
  useEffect(() => {
    if (done.current === state.index) return;
    const first = done.current === null;
    done.current = state.index;
    urlWriter.set(encodeJourney({ id: link.id, n: state.index + 1 }));
    if (first && opened) return;
    latest.current.apply(journey.steps[state.index]!, !first && !latest.current.reduced);
  }, [state.index, journey, link.id, opened]);

  // A hand-edited hash that names another step of this journey moves there.
  useEffect(() => {
    dispatch({ type: 'go', index: clampStep(link.n - 1, count) });
  }, [link.n, count]);

  // The reader's own move of the map pauses Play; the camera's rest gives "Back to step" its position.
  const [moving, setMoving] = useState(false);
  const [camera, setCamera] = useState<CameraView | null>(null);
  useEffect(() => {
    let stop = () => {};
    const unready = cameraReady(() => {
      setCamera(readCamera());
      stop = watchCamera(({ moving: now, user }) => {
        setMoving(now);
        if (user) dispatch({ type: 'pause' });
        if (!now) setCamera(readCamera());
      });
    });
    return () => {
      unready();
      stop();
    };
  }, []);

  // Play dwells `DWELL_MS` on a step, and waits while the pointer or focus is on the controls.
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!state.playing || held) return;
    const timer = setTimeout(() => dispatch({ type: 'dwelled' }), DWELL_MS);
    return () => clearTimeout(timer);
  }, [state.playing, state.index, held]);
  useEffect(() => {
    if (reduced) dispatch({ type: 'pause' });
  }, [reduced]);

  const selected = item.state.pending || item.state.failed ? null : (item.state.selected?.id ?? null);
  const drifted = !moving && driftedFrom(step, { t: time.view.t, span: time.view.span, camera, selected });

  const title = item.state.selected?.id === step.select ? itemLabel(item.state.selected.detail) : null;
  const caption = captionOf(step, lang, title ? (title[lang] ?? title.en ?? null) : null, format(step.t, displayPrecision(step.span), lang));
  // The live region's text changes with the step (and when the title of a note-less step arrives), so it is read once.
  const announced = t('journey.announce', { n: state.index + 1, total: count, caption });

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'ArrowRight') dispatch({ type: 'next' });
    else if (e.key === 'ArrowLeft') dispatch({ type: 'back' });
    else if (e.key === 'Escape') leave();
    // Space on a button already presses it.
    else if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) dispatch({ type: 'toggle', allowed: !reduced });
    else return;
    e.preventDefault();
  };
  const first = state.index === 0;
  const last = state.index === count - 1;
  return (
    <section
      className="journey"
      aria-label={t('journey.label')}
      data-testid="journey"
      onKeyDown={onKeyDown}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setHeld(false);
      }}
    >
      <h2 className="journey-title">{inLang(journey.title, lang)}</h2>
      <p className="journey-step" data-testid="journey-step">{t('journey.step', { n: state.index + 1, total: count })}</p>
      <p className="journey-caption" data-testid="journey-caption">{caption}</p>
      {drifted && (
        <button type="button" className="journey-button" data-testid="journey-return" onClick={() => {
          dispatch({ type: 'pause' });
          apply(step, !reduced);
        }}>
          {t('journey.return')}
        </button>
      )}
      <div className="journey-controls">
        <button type="button" className="journey-button" data-testid="journey-back" aria-disabled={first} onClick={() => dispatch({ type: 'back' })}>
          {t('journey.back')}
        </button>
        {!reduced && count > 1 && (
          <button type="button" className="journey-button" data-testid="journey-play" aria-pressed={state.playing} onClick={() => dispatch({ type: 'toggle', allowed: true })}>
            {state.playing ? t('journey.pause') : t('journey.play')}
          </button>
        )}
        <button type="button" className="journey-button" data-testid="journey-next" aria-disabled={last} onClick={() => dispatch({ type: 'next' })}>
          {t('journey.next')}
        </button>
        <button type="button" className="journey-button" data-testid="journey-leave" onClick={leave}>{t('journey.leave')}</button>
      </div>
      <div role="status" aria-live="polite" className="visually-hidden" data-testid="journey-announce">{announced}</div>
    </section>
  );
}
