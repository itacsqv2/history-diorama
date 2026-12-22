import { useId } from 'react';
import { useI18n } from '../../i18n/I18n';
import type { Road } from '../../map/roads';

/**
 * The longest Roman roads in the map view at the date, as buttons (#270 PR 3). A road line is reached by a click or a tap; this list
 * reaches the same detail from the keyboard and a screen reader (WCAG 2.1.1). The file holds 14,000 roads, so the list names the
 * longest few in view and changes as the reader moves the map or the date; a button selects the road like a click on its line does.
 */
export default function RoadList({ roads, selected, onPick }: { roads: Road[]; selected: string | null; onPick(road: Road): void }) {
  const { t } = useI18n();
  const headingId = useId();
  return (
    <section className="panel-section" aria-labelledby={headingId} data-testid="road-list">
      <h2 id={headingId} className="event-head">
        {t('road.list')}
      </h2>
      <ul className="flow-list">
        {roads.map((r) => (
          <li key={r.id}>
            <button type="button" className="event-related-button" aria-pressed={r.id === selected} data-testid="road-list-item" onClick={() => onPick(r)}>
              {r.name}
              <span className="road-list-km"> {t('road.km', { km: String(Math.round(r.km)) })}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
