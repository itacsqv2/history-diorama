import { memo } from 'react';
import { format } from '@diorama/time';
import { useI18n } from '../../i18n/I18n';
import { displayPrecision } from '../../timeline/scale';
import { useLists } from './Lists';

/**
 * The header of the "Here and meanwhile" part of the panel (owner's request): "Meanwhile" with its count and the date. It
 * stays in sight while the reader scrolls (sticky at the top and the bottom of the panel's scroller), so a reader always
 * knows it is there, and a click or tap jumps to the "Meanwhile" list and focuses its heading. In the expanded panel it heads
 * the right-hand column.
 */
export const MeanwhileJump = memo(function MeanwhileJump({ t: year, span }: { t: number; span: number }) {
  const { lang, t } = useI18n();
  const view = useLists();
  return (
    <button
      type="button"
      className="panel-jump"
      data-testid="meanwhile-jump"
      onClick={() => {
        const heading = document.getElementById('list-meanwhile-heading');
        heading?.scrollIntoView({ block: 'start' });
        heading?.focus({ preventScroll: true });
      }}
    >
      <span className="panel-jump-label">{t('panel.meanwhile')}</span>
      <span className="panel-jump-count" data-testid="meanwhile-jump-count">{t('lists.meanwhile.count', { n: view.meanwhile.length })}</span>
      <span className="panel-jump-when" data-testid="meanwhile-jump-when">{format(year, displayPrecision(span), lang)}</span>
    </button>
  );
});
