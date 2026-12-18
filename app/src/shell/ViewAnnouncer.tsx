import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/I18n';
import { ANNOUNCE_MS, announcement, type Settled } from './announce';

/**
 * A polite live region that says the date, the resolution and the projection after they change (#206).
 * It waits `ANNOUNCE_MS` after the last change, so Play, a drag or a held arrow key says the final date once.
 * It says nothing on load and nothing for a language switch.
 */
export function ViewAnnouncer({ view }: { view: Settled }) {
  const { lang, t } = useI18n();
  const [text, setText] = useState('');
  const said = useRef(view);
  const latest = useRef({ lang, t });
  useEffect(() => {
    latest.current = { lang, t };
  });
  const { t: date, span, projection } = view;
  useEffect(() => {
    const timer = setTimeout(() => {
      const before = said.current;
      const after = { t: date, span, projection };
      said.current = after;
      const sentence = announcement(before, after, latest.current.lang, latest.current.t);
      if (sentence) setText(sentence);
    }, ANNOUNCE_MS);
    return () => clearTimeout(timer);
  }, [date, span, projection]);
  return (
    <div role="status" aria-live="polite" className="visually-hidden" data-testid="view-announce">
      {text}
    </div>
  );
}
