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
const SPACE = ' ';

export const MeanwhileJump = memo(function MeanwhileJump({ t: year, span }: { t: number; span: number }) {
  const { lang, t } = useI18n();
  const view = useLists();
  const label = t('panel.meanwhile');
  const when = format(year, displayPrecision(span), lang);
  // The count only while the list shows rows: an empty, loading or failed list says so itself.
  const count = view.meanwhile.length > 0 ? t('lists.meanwhile.count', { n: view.meanwhile.length }) : null;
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
      {/*
        * The list's own heading is the one visible "Meanwhile" title, so the label is hidden here and the header shows the
        * count and the date. The name is "Go to", the label, then the visible words: it says where the button goes and
        * still holds what it shows (2.5.3).
        */}
      <span className="visually-hidden">
        {t('lists.meanwhile.goto')}
        {SPACE}
        {label}
        {SPACE}
      </span>
      {count !== null && <span className="panel-jump-count" data-testid="meanwhile-jump-count">{count}</span>}
      {count !== null && SPACE}
      <span className="panel-jump-when" data-testid="meanwhile-jump-when">{when}</span>
    </button>
  );
});
