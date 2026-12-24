import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/I18n';
import { announcement, sayWhenSettled, type Settled, type StepAnnouncement } from './announce';

/**
 * A polite live region that says the date, the resolution and the projection after they change (#206).
 * It waits `ANNOUNCE_MS` after the last change, so a drag or a held arrow key says the final date once.
 * While Play runs it holds the sentence back, and says the final date once when Play stops (#336).
 * It says nothing on load and nothing for a language switch.
 * A guided journey says its steps here too (#271): one sentence for each step, and no date sentence while a step moves the date.
 */
export function ViewAnnouncer({ view, playing, step = null }: { view: Settled; playing: boolean; step?: StepAnnouncement | null }) {
  const { lang, t } = useI18n();
  // The date sentence, and the step's sentence it came after: a newer step sentence shows in its place.
  const [spoken, setSpoken] = useState({ text: '', afterStep: 0 });
  const said = useRef(view);
  const latest = useRef({ lang, t, view, applying: false, stepSeq: 0 });
  useEffect(() => {
    latest.current = { lang, t, view, applying: step?.applying ?? false, stepSeq: step?.seq ?? 0 };
  });
  const { t: date, span, projection } = view;
  const stepText = step?.text ?? null;
  const stepSeq = step?.seq ?? 0;
  // A step's sentence says the date already: the date sentence that would follow it is taken as said.
  useEffect(() => {
    if (stepText === null) return;
    said.current = latest.current.view;
  }, [stepText, stepSeq]);
  useEffect(
    () =>
      sayWhenSettled(playing, () => {
        const before = said.current;
        const after = { t: date, span, projection };
        said.current = after;
        if (latest.current.applying) return;
        const sentence = announcement(before, after, latest.current.lang, latest.current.t);
        if (sentence) setSpoken({ text: sentence, afterStep: latest.current.stepSeq });
      }),
    [date, span, projection, playing],
  );
  return (
    <div role="status" aria-live="polite" className="visually-hidden" data-testid="view-announce">
      {stepText !== null && stepSeq > spoken.afterStep ? stepText : spoken.text}
    </div>
  );
}
