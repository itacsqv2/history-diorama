import { Component, lazy, Suspense, useState, type ComponentType, type LazyExoticComponent, type ReactNode } from 'react';
import { useI18n } from '../i18n/I18n';

/**
 * A lazy panel chunk that cannot blank the app (#270 PR 3, review H2). A dynamic import can fail, after a deploy replaced the chunk
 * or offline, and React caches a rejected `lazy` for good, so without a boundary the error unmounts the shell. `lazyPanel` wraps one
 * import: a failure shows a short note with Retry in the panel's place, and Retry takes a fresh import. The same pattern as the event
 * panel (`EventSlot`), for the panels that have no store to reset them. A failure never retries on its own, so a dead chunk cannot loop.
 */

/** One import that can be started again: `component()` is stable until `reset()`, which makes the next `component()` a fresh `lazy`. */
export function retryableLazy<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  let current: LazyExoticComponent<ComponentType<P>> | null = null;
  return {
    component(): LazyExoticComponent<ComponentType<P>> {
      return (current ??= lazy(load));
    },
    reset(): void {
      current = null;
    },
  };
}

/** Catches the failure of the chunk or of a render under it. */
export class PanelBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error('DIORAMA: a panel stopped', error);
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** The note in place of the panel. */
export function PanelFailure({ onRetry }: { onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <section className="panel-section event" data-testid="lazy-failed">
      <p role="status">{t('panel.lazyFailed')}</p>
      <button type="button" className="polity-clear" data-testid="lazy-retry" onClick={onRetry}>
        {t('map.retry')}
      </button>
    </section>
  );
}

/** A component that loads `load` on first render, and shows the note with Retry if that fails. */
export function lazyPanel<P extends object>(load: () => Promise<{ default: ComponentType<P> }>): ComponentType<P> {
  const loader = retryableLazy<P>(load);
  return function LazyPanel(props: P) {
    const [attempt, setAttempt] = useState(0);
    const Panel = loader.component() as ComponentType<P>;
    return (
      <PanelBoundary
        key={attempt}
        fallback={
          <PanelFailure
            onRetry={() => {
              loader.reset();
              setAttempt((n) => n + 1);
            }}
          />
        }
      >
        <Suspense fallback={null}>
          <Panel {...props} />
        </Suspense>
      </PanelBoundary>
    );
  };
}
