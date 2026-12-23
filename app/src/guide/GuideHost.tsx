import { Suspense, useEffect, useRef, useState, type ComponentType } from 'react';
import { useI18n } from '../i18n/I18n';
import { PanelBoundary, retryableLazy } from '../panels/lazyPanel';

const loader = retryableLazy(() => import('./GuideDialog'));

/**
 * Mounts the guide dialog from its lazy chunk while it is open. A chunk that fails to load (offline, or a deploy replaced it)
 * shows a small dialog with Retry instead, never a blank app (`lazyPanel`). Focus goes back to what had it when the guide
 * opened: the native dialog does that, and so does this host, because Retry replaces one dialog with another.
 */
export function GuideHost({ onClose }: { onClose(): void }) {
  const [attempt, setAttempt] = useState(0);
  const [opener] = useState(() => document.activeElement);
  useEffect(() => () => (opener instanceof HTMLElement ? opener.focus() : undefined), [opener]);
  const Dialog = loader.component() as ComponentType<{ onClose(): void }>;
  return (
    <PanelBoundary
      key={attempt}
      fallback={
        <GuideFailure
          onClose={onClose}
          onRetry={() => {
            loader.reset();
            setAttempt((n) => n + 1);
          }}
        />
      }
    >
      <Suspense fallback={null}>
        <Dialog onClose={onClose} />
      </Suspense>
    </PanelBoundary>
  );
}

function GuideFailure({ onClose, onRetry }: { onClose(): void; onRetry(): void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog ref={ref} className="credits guide-failed" aria-label={t('guide.title')} onClose={onClose} data-testid="guide-failed">
      <p role="alert">{t('panel.lazyFailed')}</p>
      <div className="credits-error">
        <button type="button" data-testid="guide-retry" onClick={onRetry}>
          {t('map.retry')}
        </button>
        <button type="button" onClick={() => ref.current?.close()}>
          {t('guide.close')}
        </button>
      </div>
    </dialog>
  );
}
