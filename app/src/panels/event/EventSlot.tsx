import { Component, lazy, Suspense, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { useI18n } from '../../i18n/I18n';
import { usePolityStore } from '../polity/store';
import { useItemStore } from './store';

/**
 * Where the shell shows the event panel (#57). The panel is a lazy chunk (design 3.9). Its import can
 * fail, after a deploy replaced the chunk or offline, and a render can throw: the boundary then shows
 * the load notice in the panel instead of unmounting the page. React caches a rejected `lazy` for good,
 * so the next selection, or Retry, starts a fresh import.
 */

/** `year`: the year the map draws the place squares in (#123). */
export const importEventPanel = (): Promise<{ EventDetails: ComponentType<{ year?: number | null }> }> => import('./index');

/** The failure notice, remounting on `resetKey` (the next selection). */
export class EventBoundary extends Component<{ resetKey: string; fallback: ReactNode; onError: () => void; children: ReactNode }, { failed: boolean; key: string }> {
  state = { failed: false, key: this.props.resetKey };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  static getDerivedStateFromProps(props: { resetKey: string }, state: { failed: boolean; key: string }) {
    return props.resetKey === state.key ? null : { failed: false, key: props.resetKey };
  }
  componentDidCatch(error: unknown) {
    console.error('DIORAMA: the event panel stopped', error);
    this.props.onError();
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/**
 * The notice in place of the panel. If focus was in the panel when it failed, focus moves to the note,
 * so it never drops to the page. Escape clears the selection and returns focus to the map, as in the panel.
 */
export function SlotFailure({ onRetry, focusNote }: { onRetry: () => void; focusNote: boolean }) {
  const { t } = useI18n();
  const { clear } = useItemStore();
  const { focusMap } = usePolityStore();
  const note = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (focusNote) note.current?.focus();
  }, [focusNote]);
  return (
    <section
      className="panel-section event"
      data-testid="event-slot-failed"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        clear();
        focusMap.current?.();
      }}
    >
      <h2>{t('event.heading')}</h2>
      <div className="event-failed">
        <p ref={note} tabIndex={-1} data-testid="event-failed">{t('event.failed')}</p>
        <button type="button" className="polity-clear" onClick={onRetry} data-testid="event-retry">
          {t('event.retry')}
        </button>
      </div>
    </section>
  );
}

const lazyPanel = (load: typeof importEventPanel) => lazy(() => load().then((m) => ({ default: m.EventDetails })));

export function EventSlot({ load = importEventPanel, year = null }: { load?: typeof importEventPanel; year?: number | null }) {
  const { state, retry } = useItemStore();
  const [attempt, setAttempt] = useState(0);
  const selection = state.selected?.id ?? state.pending?.id ?? state.failed?.id ?? state.unresolved;
  // The next selection, or Retry, remounts the boundary. After a failure it also takes a fresh lazy
  // import; a failure never retries on its own, so a dead chunk cannot loop.
  const resetKey = `${attempt}:${selection}`;
  const [panel, setPanel] = useState(() => ({ key: resetKey, broken: false, focusNote: false, Panel: lazyPanel(load) }));
  if (panel.broken && panel.key !== resetKey) setPanel({ key: resetKey, broken: false, focusNote: false, Panel: lazyPanel(load) });
  // Chrome fires no blur when a focused element is removed, so this stays true when the panel fails.
  const focusInside = useRef(false);
  if (selection === null) return null;
  const { Panel } = panel;
  return (
    // `display: contents`: the wrapper only tracks whether focus is in the panel when it fails.
    <div
      className="event-slot"
      onFocus={() => (focusInside.current = true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) focusInside.current = false;
      }}
    >
      <EventBoundary
        resetKey={resetKey}
        onError={() => setPanel((p) => ({ ...p, key: resetKey, broken: true, focusNote: focusInside.current }))}
        fallback={
          <SlotFailure
            focusNote={panel.focusNote}
            onRetry={() => {
              setAttempt((n) => n + 1);
              retry();
            }}
          />
        }
      >
        <Suspense fallback={null}>
          <Panel year={year} />
        </Suspense>
      </EventBoundary>
    </div>
  );
}
