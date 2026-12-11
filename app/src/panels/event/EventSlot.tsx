import { Component, lazy, Suspense, useState, type ComponentType, type ReactNode } from 'react';
import { useI18n } from '../../i18n/I18n';
import { useItemStore } from './store';

/**
 * Where the shell shows the event panel (#57). The panel is a lazy chunk (design 3.9). Its import can
 * fail, after a deploy replaced the chunk or offline, and a render can throw: the boundary then shows
 * the load notice in the panel instead of unmounting the page. React caches a rejected `lazy` for good,
 * so the next selection, or Retry, starts a fresh import.
 */

export const importEventPanel = (): Promise<{ EventDetails: ComponentType }> => import('./index');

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

function SlotFailure({ onRetry }: { onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <section className="panel-section event" data-testid="event-slot-failed">
      <h2>{t('event.heading')}</h2>
      <div className="event-failed">
        <p data-testid="event-failed">{t('event.failed')}</p>
        <button type="button" className="polity-clear" onClick={onRetry} data-testid="event-retry">
          {t('event.retry')}
        </button>
      </div>
    </section>
  );
}

const lazyPanel = (load: typeof importEventPanel) => lazy(() => load().then((m) => ({ default: m.EventDetails })));

export function EventSlot({ load = importEventPanel }: { load?: typeof importEventPanel }) {
  const { state, retry } = useItemStore();
  const [attempt, setAttempt] = useState(0);
  const selection = state.selected?.id ?? state.pending?.id ?? state.failed?.id ?? state.unresolved;
  // The next selection, or Retry, remounts the boundary. After a failure it also takes a fresh lazy
  // import; a failure never retries on its own, so a dead chunk cannot loop.
  const resetKey = `${attempt}:${selection}`;
  const [panel, setPanel] = useState(() => ({ key: resetKey, broken: false, Panel: lazyPanel(load) }));
  if (panel.broken && panel.key !== resetKey) setPanel({ key: resetKey, broken: false, Panel: lazyPanel(load) });
  if (selection === null) return null;
  const { Panel } = panel;
  return (
    <EventBoundary
      resetKey={resetKey}
      onError={() => setPanel((p) => ({ ...p, key: resetKey, broken: true }))}
      fallback={
        <SlotFailure
          onRetry={() => {
            setAttempt((n) => n + 1);
            retry();
          }}
        />
      }
    >
      <Suspense fallback={null}>
        <Panel />
      </Suspense>
    </EventBoundary>
  );
}
