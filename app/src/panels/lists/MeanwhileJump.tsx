import { memo } from 'react';
import { format } from '@diorama/time';
import { useI18n } from '../../i18n/I18n';
import { displayPrecision } from '../../timeline/scale';
import { useLists } from './Lists';

/**
 * The header of "Here and meanwhile" (owner's request): "Meanwhile" with its count and the date. It sits at the foot of the
 * panel, outside its scroller, so it is always in sight and never covers a row; a click or tap jumps to the "Meanwhile" list
 * and focuses its heading. In the expanded desktop panel it heads the right-hand column.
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
