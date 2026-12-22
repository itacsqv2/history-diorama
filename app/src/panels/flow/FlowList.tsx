import { useId } from 'react';
import { useI18n } from '../../i18n/I18n';
import type { Flow } from '../../map/flows';

/**
 * The voyages active at the date, as buttons (#270 PR 2). A line on the map is reached by a click or a tap; this list reaches the
 * same detail from the keyboard and a screen reader (WCAG 2.1.1). A button selects the voyage like a click on its line does.
 */
export default function FlowList({ flows, selected, onPick }: { flows: Flow[]; selected: string | null; onPick(flow: Flow): void }) {
  const { t, lang } = useI18n();
  const headingId = useId();
  return (
    <section className="panel-section" aria-labelledby={headingId} data-testid="flow-list">
      <h2 id={headingId} className="event-head">
        {t('flow.list')}
      </h2>
      <ul className="flow-list">
        {flows.map((f) => {
          const name = lang === 'it' && f.names.it ? f.names.it : f.names.en;
          return (
            <li key={f.id}>
              <button type="button" className="event-related-button" aria-pressed={f.id === selected} data-testid="flow-list-item" onClick={() => onPick(f)}>
                {name}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
