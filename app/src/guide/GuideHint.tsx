import { useI18n } from '../i18n/I18n';
import { clock, GUIDE_SECONDS } from './guide';

/**
 * The first-visit hint under the top bar: one button opens the guide, the other dismisses the hint. The shell remembers either
 * choice in `localStorage` (`dismissHint`), so the hint shows until the reader acts on it once.
 */
export function GuideHint({ onOpen, onDismiss }: { onOpen(): void; onDismiss(): void }) {
  const { t } = useI18n();
  return (
    <div className="guide-hint" data-testid="guide-hint">
      <button type="button" className="guide-hint-open" aria-haspopup="dialog" data-testid="guide-hint-open" onClick={onOpen}>
        {t('guide.hint', { duration: clock(GUIDE_SECONDS) })}
      </button>
      <button type="button" className="guide-hint-close" aria-label={t('guide.hintDismiss')} data-testid="guide-hint-dismiss" onClick={onDismiss} />
    </div>
  );
}
