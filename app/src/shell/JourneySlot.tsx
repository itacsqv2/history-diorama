import { useCallback, useEffect, useRef, useState, type ComponentType, type KeyboardEvent } from 'react';
import { useI18n } from '../i18n/I18n';
import { journeyFromHash, ownViewAtOpen, ownViewOnEdit, type JourneyLink } from '../state/journeyKey';
import type { TimeControls } from '../timeline/useTimeView';
import type { JourneyHostProps } from '../journey/JourneyHost';
import type { StepAnnouncement } from './announce';
import { currentOpener, leaveJourney } from './leaveJourney';
import { Notice } from './Notice';

/** The guided journey is its own lazy chunk (#271, design 2, 3.9): the initial JS holds only this slot and the shape check of `j`. */
const importJourney = () => import('../journey/JourneyHost');

/** The link in the hash, and how it came: `own` when the reader's link carries a view of its own, `seq` new for each edit. */
export interface OpenJourney extends JourneyLink {
  own: boolean;
  seq: number;
}

/**
 * The journey the hash names, `j=<id>.<n>`: read on load and on every edit by the reader. Our own writes use `replaceState`
 * and fire no `hashchange`, so a step the journey writes never comes back here. A link that opens the page counts as a view
 * of its own when it carries `t`; a later edit does only if the same edit changed `t`. `close` forgets the link.
 */
export function useJourneyLink(): [OpenJourney | null, () => void] {
  const [link, setLink] = useState<OpenJourney | null>(() => {
    const first = journeyFromHash(window.location.hash);
    return first && { ...first, own: ownViewAtOpen(window.location.hash), seq: 0 };
  });
  useEffect(() => {
    const onHash = (e: HashChangeEvent) => {
      const next = journeyFromHash(window.location.hash);
      const own = ownViewOnEdit(new URL(e.oldURL).hash, window.location.hash);
      setLink((now) => next && { ...next, own, seq: (now?.seq ?? 0) + 1 });
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  return [link, useCallback(() => setLink(null), [])];
}

type Load = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; Host: ComponentType<JourneyHostProps> };

interface Props {
  link: OpenJourney | null;
  time: TimeControls;
  stopPlay(): void;
  onLeave(): void;
  onAnnounce(announcement: StepAnnouncement | null): void;
}

/** Loads the journey chunk once a journey is named, and says so when it cannot (the map stays as it is). */
export function JourneySlot({ link, time, stopPlay, onLeave, onAnnounce }: Props) {
  const { t } = useI18n();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const wanted = link !== null;
  // What had focus when the journey opened, kept until it is left.
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    opener.current = wanted ? currentOpener() : null;
  }, [wanted]);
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
  const leave = useCallback(() => {
    const back = opener.current;
    opener.current = null;
    onAnnounce(null);
    leaveJourney(back, onLeave);
  }, [onLeave, onAnnounce]);
  if (!link) return null;
  if (load.status === 'ready') return <load.Host key={link.id} link={link} time={time} stopPlay={stopPlay} leave={leave} onAnnounce={onAnnounce} />;
  if (load.status === 'loading') return null;
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') leave();
  };
  return (
    <div className="journey journey-failed" data-testid="journey-chunk-failed" onKeyDown={onKeyDown}>
      <Notice
        text={t('journey.loadFailed')}
        retryLabel={t('journey.retry')}
        onRetry={() => {
          setLoad({ status: 'loading' });
          setAttempt((n) => n + 1);
        }}
        testId="journey-chunk-notice"
      />
      <button type="button" className="journey-button" data-testid="journey-chunk-leave" onClick={leave}>{t('journey.leave')}</button>
    </div>
  );
}
