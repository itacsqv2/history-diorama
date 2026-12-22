import { useI18n } from '../i18n/I18n';
import { Notice } from '../shell/Notice';
import { useLife } from './useLife';

/** The notice for a first-appearance file that failed to load, with Retry. Nothing else of the map changes. */
export function LifeNotice({ focusAfter }: { focusAfter?: () => void }) {
  const { t: tr } = useI18n();
  const { failed, retry } = useLife();
  return <Notice text={failed ? tr('map.life.first.failed') : null} retryLabel={tr('map.retry')} onRetry={retry} focusAfter={focusAfter} testId="life-notice" />;
}

