import { useCallback, useEffect, useState, type ComponentType } from 'react';
import { useI18n } from '../i18n/I18n';
import { journeyFromHash, type JourneyLink } from '../state/journeyKey';
import type { TimeControls } from '../timeline/useTimeView';
import type { JourneyHostProps } from '../journey/JourneyHost';
import { Notice } from './Notice';

/** The guided journey is its own lazy chunk (#271, design 2, 3.9): the initial JS holds only this slot and the shape check of `j`. */
const importJourney = () => import('../journey/JourneyHost');

/**
 * The journey the hash names, `j=<id>.<n>`: read on load and on every edit by the reader. Our own writes use `replaceState`
 * and fire no `hashchange`, so a step the journey writes never comes back here. `close` forgets the link.
 */
export function useJourneyLink(): [JourneyLink | null, () => void] {
  const [link, setLink] = useState(() => journeyFromHash(window.location.hash));
  useEffect(() => {
    const onHash = () => setLink(journeyFromHash(window.location.hash));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  return [link, useCallback(() => setLink(null), [])];
}

type Load = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; Host: ComponentType<JourneyHostProps> };

/** Loads the journey chunk once a journey is named, and says so when it cannot (the map stays as it is). */
export function JourneySlot({ link, time, onLeave }: { link: JourneyLink | null; time: TimeControls; onLeave(): void }) {
  const { t } = useI18n();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const wanted = link !== null;
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    importJourney().then(
      (m) => live && setLoad({ status: 'ready', Host: m.default }),
      (error: unknown) => {
        console.error('DIORAMA: the journey chunk could not load', error);
        if (live) setLoad({ status: 'failed' });
      },
    );
    return () => {
      live = false;
    };
  }, [wanted, attempt]);
  if (!link) return null;
  if (load.status === 'ready') return <load.Host key={link.id} link={link} time={time} onLeave={onLeave} />;
  if (load.status === 'loading') return null;
  return (
    <div className="journey journey-failed" data-testid="journey-chunk-failed">
      <Notice text={t('journey.loadFailed')} retryLabel={t('journey.retry')} onRetry={() => { setLoad({ status: 'loading' }); setAttempt((n) => n + 1); }} testId="journey-chunk-notice" />
      <button type="button" className="journey-button" onClick={onLeave}>{t('journey.leave')}</button>
    </div>
  );
}
