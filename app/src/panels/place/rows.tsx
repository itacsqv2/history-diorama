import type { LookupOut } from '../../data/protocol';
import { useI18n } from '../../i18n/I18n';
import { eventWhen } from '../event/format';
import { SourceText } from '../SourceText';

/**
 * Event rows as buttons (#58): the date at the event's precision, then its title through `SourceText`.
 * The place history and the polity's related events share it, so both read the same. `testId` names
 * each row's button and `whenTestId` its date.
 */
export function EventRows({ events, onOpen, testId, whenTestId }: { events: readonly LookupOut[]; onOpen: (id: string) => void; testId: string; whenTestId: string }) {
  const { lang, t } = useI18n();
  return (
    <ul className="event-related-list">
      {events.map((e) => (
        <li key={e.id}>
          <button type="button" className="event-related-button" data-testid={testId} data-id={e.id} onClick={() => onOpen(e.id)}>
            <span className="event-note" data-testid={whenTestId}>{eventWhen(e, lang, t).text}</span>
            {e.title !== null && e.titleLang !== null ? <SourceText text={{ [e.titleLang]: e.title }} /> : t('event.untitled')}
          </button>
        </li>
      ))}
    </ul>
  );
}
