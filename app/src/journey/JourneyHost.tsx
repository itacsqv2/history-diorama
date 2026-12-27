import { useCallback, useEffect, useId, useLayoutEffect, useReducer, useRef, useState, type KeyboardEvent } from 'react';
import { format } from '@diorama/time';
import { cameraTo, readCamera, releaseCamera, subscribeCamera, watchCamera, type CameraInset, type CameraView } from '../data/camera';
import { setCited } from '../data/cited';
import { clearTimelineMarks, setTimelineMarks } from '../data/timelineMarks';
import { loadEraIndex } from '../map/eras';
import { useI18n } from '../i18n/I18n';
import { itemLabel, useItemStore } from '../panels/event/store';
import type { StepAnnouncement } from '../shell/announce';
import { Notice } from '../shell/Notice';
import { useHeightVar } from '../shell/useHeightVar';
import type { OpenJourney } from '../shell/JourneySlot';
import { encodeJourney } from '../state/journeyKey';
import { usePrefersReducedMotion } from '../state/motion';
import { urlWriter } from '../state/writer';
import { displayPrecision } from '../timeline/scale';
import type { TimeControls } from '../timeline/useTimeView';
import { badgesFor, type BordersRow } from './certainty';
import { driftedFrom, stepTime } from './drift';
import { fetchJourney, inLang, type Journey, type JourneyLoad } from './file';
import { clampStep, DWELL_MS, initialJourney, reduceJourney } from './machine';

/**
 * The guided journey (#271, design 2): a controller in its own lazy chunk. It reads `journeys/<id>.json`, then drives the
 * app through the paths that exist today and adds none: the date and window through `setT` and `setSpan`, the camera
 * through `data/camera.ts` (a flight, or a jump with reduced motion), and the selection through the item store, as a
 * "Here" row does. The hash holds `j=<id>.<n>` and the keys the existing writers keep (`t`, `s`, `c`, `z`, `sel`).
 * The controls here are the plain ones; the card, the step dots and the certainty badges come with the UI (part 3).
 */

type Load = { status: 'loading' } | JourneyLoad;

/** Reads and checks the journey file; a file that is missing, not a journey or another's is `failed` and leaves the map alone. */
function useJourneyFile(id: string): [Load, () => void] {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    fetchJourney(id, abort.signal, attempt > 0).then(setLoad, () => {});
    return () => abort.abort();
  }, [id, attempt]);
  return [
    load,
    () => {
      setLoad({ status: 'loading' });
      setAttempt((n) => n + 1);
    },
  ];
}

export interface JourneyHostProps {
  link: OpenJourney;
  time: TimeControls;
  /** Leaves the journey: `j` leaves the hash, the shell forgets the link, focus goes back (`shell/leaveJourney.ts`). */
  leave(): void;
  onAnnounce(announcement: StepAnnouncement | null): void;
}

export default function JourneyHost({ link, time, leave, onAnnounce }: JourneyHostProps) {
  const { t } = useI18n();
  const [load, retry] = useJourneyFile(link.id);
  if (load.status === 'ready') return <JourneyView journey={load.journey} link={link} time={time} leave={leave} onAnnounce={onAnnounce} />;
  if (load.status === 'loading') return null;
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') leave();
  };
  return (
    <div className="journey journey-failed" data-testid="journey-failed" onKeyDown={onKeyDown}>
      <Notice text={t('journey.loadFailed')} retryLabel={t('journey.retry')} onRetry={retry} testId="journey-notice" />
      <button type="button" className="journey-button" data-testid="journey-leave" onClick={leave}>{t('journey.leave')}</button>
    </div>
  );
}

/** How long to wait for a move to start before taking the camera as settled where it is. */
const SETTLE_MS = 500;
const NONE: readonly string[] = [];

/**
 * The number of the last step sentence. It never restarts while the page lives: the announcer compares it with the number
 * it had at its last date sentence, so a journey opened after another is still heard (#338).
 */
let lastSeq = 0;

/** Set once a step moved the camera with an inset, so leaving the journey gives the map its height back. */
let padded = false;

/**
 * On a phone the card covers the top of the map and the sheet's handle the bottom, so the step's place goes to the middle of
 * what is left (#271). The inset is measured, not assumed: the card is compact or folded, the sheet is at its peek. A desktop
 * has the card at the side and the panel at the other, and needs none.
 */
const NO_INSET: CameraInset = { top: 0, bottom: 0 };

function measureInset(): CameraInset {
  if (!window.matchMedia('(max-width: 760px)').matches) return NO_INSET;
  const map = document.querySelector('[data-testid="map-area"]')?.getBoundingClientRect();
  const card = document.querySelector('[data-testid="journey"]')?.getBoundingClientRect();
  const sheet = document.querySelector('[data-testid="panel"]')?.getBoundingClientRect();
  if (!map || !card || !sheet) return NO_INSET;
  const top = Math.max(0, Math.round(card.bottom - map.top + 8));
  const bottom = Math.max(0, Math.round(map.bottom - sheet.top + 8));
  // A card and a sheet that leave less than 120 px of map are not worth framing for.
  if (map.height - top - bottom < 120) return NO_INSET;
  return { top, bottom };
}

/** The inset the camera was last given, so a resize that changes nothing moves nothing. */
let lastInset = 'none';

/** The inset for a step's move, remembered. */
function clearInset(): CameraInset {
  const inset = measureInset();
  lastInset = JSON.stringify(inset);
  if (inset.top > 0 || inset.bottom > 0) padded = true;
  return inset;
}

/**
 * The card, the sheet or the window changed size (a rotation, the Details button): measure again and, when the inset differs,
 * move the camera to where it is with the new one. A reader who has moved off the step, or a move in progress, is left alone.
 */
function reframe(busy: boolean): void {
  if (busy) return;
  const inset = measureInset();
  const key = JSON.stringify(inset);
  if (key === lastInset) return;
  const now = readCamera();
  if (!now) return;
  lastInset = key;
  if (inset.top > 0 || inset.bottom > 0) padded = true;
  cameraTo(now, false, inset);
}

interface ViewProps extends JourneyHostProps {
  journey: Journey;
}

function JourneyView({ journey, link, time, leave, onAnnounce }: ViewProps) {
  const { t, lang } = useI18n();
  const item = useItemStore();
  const reduced = usePrefersReducedMotion();
  const count = journey.steps.length;
  const [state, dispatch] = useReducer(reduceJourney, undefined, () => initialJourney(count, link.n - 1));
  const step = journey.steps[state.index]!;

  // The card publishes its bottom edge, so the map's notice and the legend stay below it on a desktop (styles.css; #371, #375).
  const section = useHeightVar<HTMLElement>('--journey-b', 'bottom');
  const playButton = useRef<HTMLButtonElement>(null);
  const caption = useRef<HTMLParagraphElement>(null);

  // What the reader sees of the step: the camera as it settled after the app's own move (a flight or a clamp can end a
  // hair away from the step's view), and whether the app is still moving it.
  const [camera, setCamera] = useState<CameraView | null>(() => readCamera());
  const [anchor, setAnchor] = useState<{ index: number; camera: CameraView } | null>(null);
  const [moving, setMoving] = useState(false);
  const [settling, setSettling] = useState(false);
  const live = useRef({ index: state.index, moving: false, awaiting: false, pending: null as { view: CameraView; animate: boolean } | null });
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // A step is entered once: the app moves to it, and what the announcer says waits for the title.
  const [entry, setEntry] = useState(0);
  const sayings = useRef({ spokenEntry: -1 });
  const apply = useCallback((index: number, animate: boolean) => {
    const s = journey.steps[index]!;
    const view: CameraView = { center: s.view.center, zoom: s.view.zoom };
    live.current.awaiting = true;
    live.current.pending = null;
    setSettling(true);
    setEntry((n) => n + 1);
    onAnnounce({ applying: true, text: null, seq: lastSeq });
    time.setT(s.t);
    time.setSpan(s.span);
    if (cameraTo(view, animate, clearInset())) {
      // No move starts when the camera is there already: the timer ends the wait.
      if (settleTimer.current) clearTimeout(settleTimer.current);
      settleTimer.current = setTimeout(() => {
        if (!live.current.moving) settle();
      }, SETTLE_MS);
    } else {
      live.current.pending = { view, animate };
    }
    item.link(s.select, 'link');
    // `settle` reads only refs and setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [journey, time, item, onAnnounce]);
  function settle() {
    live.current.awaiting = false;
    setSettling(false);
    const now = readCamera();
    setCamera(now);
    if (now) setAnchor({ index: live.current.index, camera: now });
  }
  // The effects below read the latest of these without restarting.
  const latest = useRef({ apply, reduced });
  useEffect(() => {
    latest.current = { apply, reduced };
    live.current.index = state.index;
  });
  useEffect(
    () => () => {
      if (settleTimer.current) clearTimeout(settleTimer.current);
    },
    [],
  );

  // The link: the page opened on it, or the reader edited `j` by hand. Either way the app goes to the step the link names,
  // unless the link carries a view of its own, which stays (and "Back to step" restores the step).
  const entered = useRef<number | null>(null);
  useEffect(() => {
    const index = clampStep(link.n - 1, count);
    entered.current = index;
    dispatch({ type: 'go', index });
    urlWriter.set(encodeJourney({ id: link.id, n: index + 1 }));
    if (!link.own) latest.current.apply(index, link.seq > 0 && !latest.current.reduced);
  }, [link, count]);
  // A step the reader chose with the controls.
  useEffect(() => {
    if (entered.current === state.index) return;
    entered.current = state.index;
    urlWriter.set(encodeJourney({ id: link.id, n: state.index + 1 }));
    latest.current.apply(state.index, !latest.current.reduced);
  }, [state.index, link.id]);

  // The camera: heard while the map lives, and heard again when it is recreated (the cosmos and back).
  useEffect(() => {
    let stop = () => {};
    const watch = () => {
      stop();
      stop = watchCamera(({ moving: now, user }) => {
        live.current.moving = now;
        setMoving(now);
        if (user) {
          live.current.awaiting = false;
          setSettling(false);
          dispatch({ type: 'pause' });
        }
        if (!now) {
          if (live.current.awaiting && !user) settle();
          else setCamera(readCamera());
        }
      });
    };
    const onCamera = () => {
      watch();
      live.current.moving = false;
      setMoving(false);
      setCamera(readCamera());
      const waiting = live.current.pending;
      if (waiting) cameraTo(waiting.view, waiting.animate, clearInset());
    };
    watch();
    const unsubscribe = subscribeCamera(onCamera);
    return () => {
      unsubscribe();
      stop();
    };
    // `settle` reads only refs and setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Play dwells `DWELL_MS` on a step, and waits while the pointer or focus has come into the controls since it started.
  const [pointerIn, setPointerIn] = useState(false);
  const [focusIn, setFocusIn] = useState(false);
  const held = pointerIn || focusIn;
  useEffect(() => {
    if (!state.playing || held) return;
    const timer = setTimeout(() => dispatch({ type: 'dwelled' }), DWELL_MS);
    return () => clearTimeout(timer);
  }, [state.playing, state.index, held]);
  useEffect(() => {
    if (reduced) dispatch({ type: 'pause' });
  }, [reduced]);
  // Pressing Play or Pause, by pointer or key, clears the hold: only what comes in afterwards holds.
  const toggle = () => {
    // The journey's Play replaces the timeline's (#339).
    if (!state.playing && !reduced && count > 1) time.stopPlay();
    setPointerIn(false);
    setFocusIn(false);
    dispatch({ type: 'toggle', allowed: !reduced });
  };

  // Leaving the journey gives the map its full height back, keeping the camera's centre, so the map eases back to its middle.
  useEffect(
    () => () => {
      if (!padded) return;
      padded = false;
      lastInset = 'none';
      releaseCamera(!latest.current.reduced);
    },
    [],
  );
  // How sure the borders are: one status for the whole border dataset, from the era index the map has read already.
  const [borders, setBorders] = useState<BordersRow | null>(null);
  useEffect(() => {
    let live = true;
    loadEraIndex().then(
      (index) => live && setBorders(index.row ? { status: index.row.status, ds: index.row.ds } : null),
      (error: unknown) => console.warn('DIORAMA: the polity era index could not load; the journey card shows no borders badge.', error),
    );
    return () => {
      live = false;
    };
  }, []);
  // The title and the badges fold away on a phone, where the card must leave the map in view (design 3).
  const [details, setDetails] = useState(() => !window.matchMedia('(max-width: 760px)').matches);
  const detailsId = useId();
  // Resizing, rotating the phone and folding the details change how much of the map the card covers (rAF-throttled).
  const busy = useRef(false);
  useEffect(() => {
    let frame = 0;
    const schedule = () => {
      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          reframe(busy.current);
        });
      }
    };
    window.addEventListener('resize', schedule);
    window.addEventListener('orientationchange', schedule);
    schedule();
    return () => {
      window.removeEventListener('resize', schedule);
      window.removeEventListener('orientationchange', schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [details]);

  // A dot or a timeline mark. The current step's goes back to its date and view, as "Back to step" does (#339).
  const pick = useCallback((index: number) => {
    if (index !== live.current.index) return dispatch({ type: 'go', index });
    dispatch({ type: 'pause' });
    latest.current.apply(index, !latest.current.reduced);
  }, []);

  // The controls take focus when the journey opens, so Space and the arrows work at once (design 2). A layout effect: with a
  // later one, a key pressed as the controls show went to what had focus before, and was lost (#352).
  useLayoutEffect(() => {
    section.current?.focus({ preventScroll: true });
  }, [section]);

  const selected = item.state.pending || item.state.failed ? null : (item.state.selected?.id ?? null);
  const shown = anchor && anchor.index === state.index ? { ...step, view: anchor.camera } : step;
  const drifted = !moving && !settling && driftedFrom(shown, { t: time.view.t, span: time.view.span, camera, selected });

  // The polities this step cites are outlined on the map. They go while the reader is off the step, when the step changes and when
  // the journey is left; "Back to step" brings them back.
  busy.current = drifted || moving || settling;
  const citedNow = drifted ? NONE : step.polities;
  useEffect(() => {
    setCited(citedNow);
    return () => setCited([]);
  }, [citedNow]);

  // The caption: the note, or the title and date of the event the step opens.
  const title = item.state.selected?.id === step.select ? itemLabel(item.state.selected.detail) : null;
  const eventTitle = title ? (title[lang] ?? title.en ?? null) : null;
  const when = stepTime(step);
  const date = format(when.t, displayPrecision(when.span), lang);
  const text = step.note ? inLang(step.note, lang) : eventTitle ? t('journey.untitled', { title: eventTitle, date }) : date;
  // Each step is pinned on the timeline axis (#298), the current one filled. The marks go when the journey is left.
  useEffect(() => {
    setTimelineMarks(
      'journey',
      journey.steps.map((s, i) => {
        const at = stepTime(s);
        return {
          id: `step-${i + 1}`,
          t: at.t,
          label: t('journey.mark', { n: i + 1, total: count, date: format(at.t, displayPrecision(at.span), lang) }),
          current: i === state.index,
          onActivate: () => pick(i),
        };
      }),
    );
  }, [journey, state.index, count, lang, t, pick]);
  useEffect(() => () => clearTimelineMarks('journey'), []);
  // One sentence for each step, once its title is known (or known to be missing).
  const titleKnown = step.note !== null || eventTitle !== null || item.state.failed?.id === step.select || item.state.unresolved === step.select;
  const sentence = t('journey.announce', { n: state.index + 1, total: count, caption: text });
  useEffect(() => {
    if (!titleKnown || sayings.current.spokenEntry === entry) return;
    sayings.current.spokenEntry = entry;
    lastSeq += 1;
    onAnnounce({ applying: false, text: sentence, seq: lastSeq });
  }, [titleKnown, entry, sentence, onAnnounce]);
  useEffect(() => () => onAnnounce(null), [onAnnounce]);

  // The badges describe the record the step opens (`step.select`) and, while the reader is on the step, the borders under its polities.
  const record = item.state.selected?.id === step.select && item.state.selected.detail.kind === 'event' ? item.state.selected.detail.record : null;
  const badges = badgesFor(record, step.polities.length > 0 && !drifted ? borders : null);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'ArrowRight') dispatch({ type: 'next' });
    else if (e.key === 'ArrowLeft') dispatch({ type: 'back' });
    else if (e.key === 'Escape') leave();
    // Space on a button keeps the browser's own press.
    else if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) toggle();
    else return;
    e.preventDefault();
  };
  const first = state.index === 0;
  const last = state.index === count - 1;
  return (
    <section
      ref={section}
      tabIndex={-1}
      className="journey"
      aria-label={t('journey.label')}
      data-testid="journey"
      data-details={details}
      onKeyDown={onKeyDown}
      onPointerEnter={() => setPointerIn(true)}
      onPointerLeave={() => setPointerIn(false)}
      onFocus={(e) => {
        if (e.target !== playButton.current) setFocusIn(true);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocusIn(false);
      }}
    >
      <div className="journey-head">
        <p className="journey-step" data-testid="journey-step">{t('journey.step', { n: state.index + 1, total: count })}</p>
        <button
          type="button"
          className="journey-fold"
          aria-expanded={details}
          aria-controls={detailsId}
          data-testid="journey-details"
          onClick={() => setDetails((d) => !d)}
        >
          {details ? t('journey.less') : t('journey.more')}
        </button>
      </div>
      <ol className="journey-dots" aria-label={t('journey.dots')}>
        {journey.steps.map((_, i) => (
          <li key={i}>
            <button
              type="button"
              className="journey-dot"
              aria-label={t('journey.dot', { n: i + 1, total: count })}
              aria-current={i === state.index ? 'step' : undefined}
              data-testid={`journey-dot-${i + 1}`}
              onClick={() => pick(i)}
            />
          </li>
        ))}
      </ol>
      <p ref={caption} tabIndex={-1} className="journey-caption" data-testid="journey-caption">{text}</p>
      {drifted && (
        <button
          type="button"
          className="journey-button journey-return"
          data-testid="journey-return"
          onClick={() => {
            dispatch({ type: 'pause' });
            latest.current.apply(state.index, !reduced);
            // The button goes away: focus moves to the caption, which says where the reader is.
            caption.current?.focus();
          }}
        >
          {t('journey.return')}
        </button>
      )}
      <div className="journey-controls">
        <button type="button" className="journey-icon" aria-label={t('journey.back')} data-testid="journey-back" aria-disabled={first} onClick={() => dispatch({ type: 'back' })}>
          <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M10 1 4 6l6 5zM2 1h2v10H2z" /></svg>
        </button>
        {!reduced && count > 1 && (
          <button ref={playButton} type="button" className="journey-icon" aria-label={state.playing ? t('journey.pause') : t('journey.play')} data-testid="journey-play" aria-pressed={state.playing} onClick={toggle}>
            <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
              {state.playing ? <path d="M2 1h3v10H2zM7 1h3v10H7z" /> : <path d="M2 1l9 5-9 5z" />}
            </svg>
          </button>
        )}
        <button type="button" className="journey-icon" aria-label={t('journey.next')} data-testid="journey-next" aria-disabled={last} onClick={() => dispatch({ type: 'next' })}>
          <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2 1l6 5-6 5zM8 1h2v10H8z" /></svg>
        </button>
        <button type="button" className="journey-icon journey-leave" aria-label={t('journey.leave')} data-testid="journey-leave" onClick={leave}>
          <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.6" fill="none" /></svg>
        </button>
      </div>
      {/* After the buttons, so the title and badges appearing or going never move a button under the reader's finger. */}
      <div id={detailsId} className="journey-details" hidden={!details}>
        <h2 className="journey-title">{inLang(journey.title, lang)}</h2>
        {badges.length > 0 && (
          <ul className="journey-badges" data-testid="journey-badges">
            {badges.map((b) => (
              <li key={b.group} data-group={b.group}>
                <span className={`cert-mark cert-${b.mark}`} aria-hidden="true" />
                <span className="cert-group">{t(`journey.cert.${b.group}`) + ': '}</span>
                <span className="cert-word">{t(b.word)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
