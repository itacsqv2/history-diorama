import { useId } from 'react';
import { format } from '@diorama/time';
import { useI18n } from '../../i18n/I18n';
import { activePeriods, isFoundation, isTrade, type Flow } from '../../map/flows';
import { nameOf, voyageYears } from './FlowPanel';

/** How many foundations the list shows before "Show earlier foundations". */
export const LIST_LENGTH = 8;

/**
 * The flows on the map at the date, as buttons (#270): the voyages, then the monasteries founded in the last 100 years, newest first,
 * then the Dutch East India voyages of the decade at the date (`t`, `span`), the busiest first. A line
 * on the map is reached by a click or a tap; this list reaches the same detail from the keyboard and a screen reader (WCAG 2.1.1).
 * A button selects the flow like a click on its line does. There can be more than a hundred foundations, so all but the first eight of each kind are folded.
 */
export default function FlowList({ flows, t: date, span, selected, onPick }: { flows: Flow[]; t: number; span: number; selected: string | null; onPick(flow: Flow): void }) {
  const { t, lang } = useI18n();
  const id = useId();
  const voyages = flows.filter((f) => !isFoundation(f) && !isTrade(f));
  // The file is in time order.
  const foundations = flows.filter(isFoundation).reverse();
  const trade = flows
    .filter(isTrade)
    .map((flow) => {
      const now = activePeriods(flow.segments[0]!, date, span);
      return { flow, count: now.reduce((sum, p) => sum + p[2], 0), t0: Math.min(...now.map((p) => p[0])), t1: Math.max(...now.map((p) => p[1])) };
    })
    .filter((x) => x.count > 0)
    .sort((a, b) => b.count - a.count);
  const button = (f: Flow, testId: string, detail?: string) => (
    <li key={f.id}>
      <button type="button" className="event-related-button" aria-pressed={f.id === selected} data-testid={testId} onClick={() => onPick(f)}>
        {nameOf(f.names, lang).text}
        {detail && <span className="road-list-km"> {detail}</span>}
      </button>
    </li>
  );
  const founded = (f: Flow) => button(f, 'foundation-list-item', t('flow.foundation.item', { year: format(f.segments[0]!.t0, 1, lang), from: nameOf(f.from.names, lang).text }));
  const sailed = ({ flow, count, t0, t1 }: (typeof trade)[number]) =>
    button(flow, 'trade-list-item', t('flow.trade.item', { years: voyageYears(t0, t1, lang, (a, b) => t('event.when.range', { from: a, to: b })), count: String(count) }));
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
      {trade.length > 0 && (
        <section className="panel-section" aria-labelledby={`${id}-trade`} data-testid="trade-list">
          <h2 id={`${id}-trade`} className="event-head">
            {t('flow.trade.list')}
          </h2>
          <ul className="flow-list">{trade.slice(0, LIST_LENGTH).map(sailed)}</ul>
          {trade.length > LIST_LENGTH && (
            <details className="flow-more">
              <summary data-testid="trade-list-more">{t('flow.trade.more', { count: String(trade.length - LIST_LENGTH) })}</summary>
              <ul className="flow-list">{trade.slice(LIST_LENGTH).map(sailed)}</ul>
            </details>
          )}
        </section>
      )}
    </>
  );
}
