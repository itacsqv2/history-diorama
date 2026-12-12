import { useCallback, useRef, useSyncExternalStore } from 'react';
import { loadStatus, retryEvents, subscribeLoad, type LoadStatus } from '../data/eventLoad';
import { useI18n } from '../i18n/I18n';
import { Notice } from '../shell/Notice';

export interface LoadStateViewProps {
  status: LoadStatus;
  onRetry(): void;
  /** Where focus goes when the notice closes while Retry has focus. */
  focusAfter?(): void;
}

/**
 * What the panel says about the events of the focus window (#59, design 2 "Empty, failed and limited
 * states"). A failure shows the load notice with Retry, never the empty-data text (AC-24, INV-3); the
 * empty text shows only when every required chunk loaded in full and nothing matches; a cache that had
 * to drop events says "partial" (AC-28). It reuses #12's notice.
 */
export function LoadStateView({ status, onRetry, focusAfter }: LoadStateViewProps) {
  const { t } = useI18n();
  return (
    <>
      <Notice
        text={status === 'failed' ? t('events.failed') : null}
        retryLabel={t('events.retry')}
        onRetry={onRetry}
        focusAfter={focusAfter}
        testId="events-notice"
      />
      {status === 'empty' && <p className="panel-note" data-testid="events-empty">{t('events.empty')}</p>}
      {status === 'partial' && <p className="panel-note" data-testid="events-partial">{t('events.partial')}</p>}
    </>
  );
}

/** The live load state of the map's events, with Retry. Focus moves to the wrapper when Retry closes the notice. */
export function LoadState() {
  const status = useSyncExternalStore(subscribeLoad, loadStatus);
  const box = useRef<HTMLDivElement>(null);
  const focusAfter = useCallback(() => box.current?.focus(), []);
  return (
    <div ref={box} tabIndex={-1} className="load-state" data-testid="events-load">
      <LoadStateView status={status} onRetry={retryEvents} focusAfter={focusAfter} />
    </div>
  );
}
