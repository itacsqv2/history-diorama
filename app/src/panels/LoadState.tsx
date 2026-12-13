import { memo, useSyncExternalStore } from 'react';
import { loadStatus, retryEvents, subscribeLoad, type LoadStatus } from '../data/eventLoad';
import { listsSnapshot, subscribeLists } from '../data/lists';
import { useI18n } from '../i18n/I18n';
import { Notice } from '../shell/Notice';

/** The live load status of the map's events (#59). */
export function useEventLoad(): LoadStatus {
  return useSyncExternalStore(subscribeLoad, loadStatus, loadStatus);
}

export interface LoadStateViewProps {
  status: LoadStatus;
  onRetry(): void;
  /** Where focus goes when the notice closes while Retry has focus. */
  focusAfter?(): void;
  /**
   * The reply came from a "verified only" query (#156): an empty window then says the filter left nothing
   * and how to turn it off, not that the data has a gap (INV-3).
   */
  verified?: boolean;
}

/**
 * What the panel says about the events of the focus window (#59, design 2 "Empty, failed and limited
 * states"). A failure shows the load notice with Retry, never the empty-data text (AC-24, INV-3); the
 * empty text shows only when every required chunk loaded in full and nothing matches; a cache that had
 * to drop events says "partial" (AC-28). It reuses #12's notice. The notice is not a live region of its
 * own: `LoadAnnouncer`, outside the panel body, announces the failure whether the panel is open or not.
 */
export function LoadStateView({ status, onRetry, focusAfter, verified = false }: LoadStateViewProps) {
  const { t } = useI18n();
  return (
    <>
      <Notice
        text={status === 'failed' ? t('events.failed') : null}
        retryLabel={t('events.retry')}
        onRetry={onRetry}
        focusAfter={focusAfter}
        testId="events-notice"
        live={false}
      />
      {status === 'empty' && <p className="panel-note" data-testid="events-empty">{t(verified ? 'events.emptyVerified' : 'events.empty')}</p>}
      {status === 'partial' && <p className="panel-note" data-testid="events-partial">{t('events.partial')}</p>}
    </>
  );
}

/** The live load state of the map's events, with Retry. After a Retry that closes the notice, `focusAfter` runs. */
export const LoadState = memo(function LoadState({ focusAfter }: { focusAfter?(): void }) {
  const status = useEventLoad();
  const verified = useListsVerified();
  return (
    <div className="load-state" data-testid="events-load">
      <LoadStateView status={status} onRetry={retryEvents} focusAfter={focusAfter} verified={verified} />
    </div>
  );
});

/**
 * The polite live region for event failures (#59). It sits outside the panel body, which is hidden while
 * the panel is closed, so a failure is announced once, open or closed. With "verified only" on (#156), an
 * empty window is announced too: the filter, not the reader's move, emptied the map, and a reader with the
 * panel closed would otherwise hear nothing. The plain empty-data text stays unannounced, as before.
 */
export function LoadAnnouncerView({ status, verified = false }: { status: LoadStatus; verified?: boolean }) {
  const { t } = useI18n();
  const text = status === 'failed' ? t('events.failed') : status === 'empty' && verified ? t('events.emptyVerified') : '';
  return (
    <div role="status" aria-live="polite" className="visually-hidden" data-testid="events-announce">
      {text}
    </div>
  );
}

function useListsVerified(): boolean {
  return useSyncExternalStore(subscribeLists, () => listsSnapshot().verified, () => listsSnapshot().verified);
}

export const LoadAnnouncer = memo(function LoadAnnouncer() {
  return <LoadAnnouncerView status={useEventLoad()} verified={useListsVerified()} />;
});

/** A glyph, not a word: the same in every language. */
const MARK_GLYPH = '!';

/**
 * The mark on the panel handle while events failed (#59): a "!" glyph, not colour alone, and the failure
 * text as its accessible name, so a closed panel never hides a failure (INV-3). The panel does not open
 * by itself.
 */
export function LoadMarkView({ status }: { status: LoadStatus }) {
  const { t } = useI18n();
  if (status !== 'failed') return null;
  return (
    <span className="load-mark" data-testid="events-mark">
      <span aria-hidden="true">{MARK_GLYPH}</span>
      <span className="visually-hidden">{t('events.failed')}</span>
    </span>
  );
}

export const LoadMark = memo(function LoadMark() {
  return <LoadMarkView status={useEventLoad()} />;
});
