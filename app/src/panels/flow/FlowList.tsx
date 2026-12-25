import { useId } from 'react';
import { format } from '@diorama/time';
import { useI18n } from '../../i18n/I18n';
import { isFoundation, type Flow } from '../../map/flows';
import { nameOf } from './FlowPanel';

/** How many foundations the list shows before "Show earlier foundations". */
export const LIST_LENGTH = 8;

/**
 * The flows on the map at the date, as buttons (#270): the voyages, then the monasteries founded in the last 100 years, newest first. A line
 * on the map is reached by a click or a tap; this list reaches the same detail from the keyboard and a screen reader (WCAG 2.1.1).
 * A button selects the flow like a click on its line does. There can be more than a hundred foundations, so all but the newest are folded.
 */
export default function FlowList({ flows, selected, onPick }: { flows: Flow[]; selected: string | null; onPick(flow: Flow): void }) {
  const { t, lang } = useI18n();
  const id = useId();
  const voyages = flows.filter((f) => !isFoundation(f));
  // The file is in time order.
  const foundations = flows.filter(isFoundation).reverse();
  const button = (f: Flow, testId: string, detail?: string) => (
    <li key={f.id}>
      <button type="button" className="event-related-button" aria-pressed={f.id === selected} data-testid={testId} onClick={() => onPick(f)}>
        {nameOf(f.names, lang).text}
        {detail && <span className="road-list-km"> {detail}</span>}
      </button>
    </li>
  );
  const founded = (f: Flow) => button(f, 'foundation-list-item', t('flow.foundation.item', { year: format(f.segments[0]!.t0, 1, lang), from: nameOf(f.from.names, lang).text }));
  return (
    <>
      {voyages.length > 0 && (
        <section className="panel-section" aria-labelledby={`${id}-voyages`} data-testid="flow-list">
          <h2 id={`${id}-voyages`} className="event-head">
            {t('flow.list')}
          </h2>
          <ul className="flow-list">{voyages.map((f) => button(f, 'flow-list-item'))}</ul>
        </section>
      )}
      {foundations.length > 0 && (
        <section className="panel-section" aria-labelledby={`${id}-foundations`} data-testid="foundation-list">
          <h2 id={`${id}-foundations`} className="event-head">
            {t('flow.foundation.list')}
          </h2>
          <ul className="flow-list">{foundations.slice(0, LIST_LENGTH).map(founded)}</ul>
          {foundations.length > LIST_LENGTH && (
            <details className="flow-more">
              <summary data-testid="foundation-list-more">{t('flow.foundation.more', { count: String(foundations.length - LIST_LENGTH) })}</summary>
              <ul className="flow-list">{foundations.slice(LIST_LENGTH).map(founded)}</ul>
            </details>
          )}
        </section>
      )}
    </>
  );
}
