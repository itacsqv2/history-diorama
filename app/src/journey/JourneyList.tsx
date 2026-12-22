import { useEffect, useState } from 'react';
import { format, PRECISION } from '@diorama/time';
import { useI18n } from '../i18n/I18n';
import { Notice } from '../shell/Notice';
import { fetchJourneyIndex, type JourneyListing } from './index';

/**
 * The list of guided journeys (#271, design 3): the body of the journeys menu in the top bar. It is its own lazy chunk, and it reads
 * `data/journeys/index.json` only when the reader opens the menu. A row is a button: choosing it opens the path at its first step.
 */
type State = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; list: readonly JourneyListing[] };

export default function JourneyList({ onPick }: { onPick(id: string): void }) {
  const { t, lang } = useI18n();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    fetchJourneyIndex(abort.signal, attempt > 0).then(
      (list) => setState({ status: 'ready', list }),
      (error: unknown) => {
        if (abort.signal.aborted) return;
        console.error('DIORAMA: the journey list could not be loaded', error);
        setState({ status: 'failed' });
      },
    );
    return () => abort.abort();
  }, [attempt]);
  if (state.status === 'loading') return <p className="journeys-note" data-testid="journeys-loading">{t('journeys.loading')}</p>;
  if (state.status === 'failed') {
    return (
      <Notice
        text={t('journeys.failed')}
        retryLabel={t('journey.retry')}
        onRetry={() => {
          setState({ status: 'loading' });
          setAttempt((n) => n + 1);
        }}
        testId="journeys-notice"
      />
    );
  }
  if (state.list.length === 0) return <p className="journeys-note" data-testid="journeys-empty">{t('journeys.empty')}</p>;
  return (
    <ul className="journeys-list" data-testid="journeys-list">
      {state.list.map((j) => (
        <li key={j.id}>
          <button type="button" className="journeys-row" data-testid={`journey-open-${j.id}`} onClick={() => onPick(j.id)}>
            <span className="journeys-title">{j.title[lang]}</span>
            <span className="journeys-meta">
              {t('journeys.meta', { steps: j.steps, first: format(j.firstYear, PRECISION.year, lang), last: format(j.lastYear, PRECISION.year, lang) })}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
