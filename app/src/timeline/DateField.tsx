import { useId, useState } from 'react';
import { parse } from '@diorama/time';
import { useI18n } from '../i18n/I18n';

interface Props {
  initial: string;
  /** The typed date as an astronomical year, or null when the reader cancels. */
  onDone: (value: number | null) => void;
}

/**
 * Typed date entry. Numbers use the active language's separators; era words and units are
 * read in both languages (`44 BCE`, `44 a.C.`, `66 Ma`), by `parse` from `@diorama/time`.
 * Enter accepts, Escape, leaving the field or Enter on unchanged text cancels. Text that is not a date keeps the
 * field open and says so.
 */
export function DateField({ initial, onDone }: Props) {
  const { lang, t } = useI18n();
  const [text, setText] = useState(initial);
  const [invalid, setInvalid] = useState(false);
  const errorId = useId();

  return (
    <span className="tl-date-field">
      <input
        className="tl-date-input"
        // The field opens on the reader's request, so moving focus into it is expected.
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        value={text}
        aria-label={t('timeline.dateInput')}
        aria-invalid={invalid}
        aria-describedby={invalid ? errorId : undefined}
        data-testid="timeline-date-input"
        onChange={(e) => {
          setText(e.target.value);
          setInvalid(false);
        }}
        onBlur={() => onDone(null)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onDone(null);
          if (e.key !== 'Enter') return;
          // Unchanged text means the reader did not pick a new date: keep the exact one on screen.
          if (text === initial) return onDone(null);
          const value = parse(text, lang);
          if (value === null) setInvalid(true);
          else onDone(value);
        }}
      />
      <span id={errorId} className="tl-date-error" role="status" data-testid="timeline-date-error">
        {invalid ? t('timeline.dateInvalid') : null}
      </span>
    </span>
  );
}
