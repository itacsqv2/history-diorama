import { useEffect, useState, type ComponentType } from 'react';
import { useI18n } from '../i18n/I18n';
import type { Dismiss } from '../journey/JourneyList';
import { Notice } from './Notice';

type ListProps = { onPick(id: string): void; dismiss?: Dismiss };
type Load = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; List: ComponentType<ListProps> };

/**
 * Loads the journeys list chunk (#271, design 3.9) the way `JourneySlot` loads the journey: `import()` in an effect, so a chunk
 * that fails never reaches a render. A failure shows a notice with Retry, which tries the import again. The list is mounted
 * only while the menu holds it, and the chunk is fetched once the reader first opens it.
 */
export function JourneyListLoader({ onPick, dismiss }: ListProps) {
  const { t } = useI18n();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    import('../journey/JourneyList').then(
      (m) => live && setLoad({ status: 'ready', List: m.default }),
      (error: unknown) => {
        console.error('DIORAMA: the journeys list chunk could not load', error);
        if (live) setLoad({ status: 'failed' });
      },
    );
    return () => {
      live = false;
    };
  }, [attempt]);
  if (load.status === 'ready') return <load.List onPick={onPick} dismiss={dismiss} />;
  if (load.status === 'loading') return <p className="journeys-note">{t('journeys.loading')}</p>;
  return (
    <Notice
      text={t('journeys.failed')}
      retryLabel={t('journey.retry')}
      onRetry={() => {
        setLoad({ status: 'loading' });
        setAttempt((n) => n + 1);
      }}
      testId="journeys-chunk-notice"
    />
  );
}
