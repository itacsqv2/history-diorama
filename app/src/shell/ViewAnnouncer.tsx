import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/I18n';
import { regionContent, sayWhenSettled, takeSentence, type Memory, type Settled, type Spoken, type StepAnnouncement } from './announce';

/**
 * A polite live region that says the date, the resolution and the projection after they change (#206).
 * It waits `ANNOUNCE_MS` after the last change, so a drag or a held arrow key says the final date once.
 * Play empties the region and holds the sentence back. Each run ends with one date sentence, even for an unchanged date (#336).
 * It says nothing on load and nothing for a language switch.
 * A guided journey says its steps here too (#271): one sentence for each step, and no date sentence while a step moves the date.
 */
export function ViewAnnouncer({ view, playing, step = null }: { view: Settled; playing: boolean; step?: StepAnnouncement | null }) {
  const { lang, t } = useI18n();
  // The date sentence, and the step's sentence it came after: a newer step sentence shows in its place.
  const [spoken, setSpoken] = useState<Spoken>({ text: '', afterStep: 0 });
  const memory = useRef<Memory>({ said: view, ran: false });
  const latest = useRef({ lang, t, view, applying: false, stepSeq: 0 });
  useEffect(() => {
    latest.current = { lang, t, view, applying: step?.applying ?? false, stepSeq: step?.seq ?? 0 };
  });
  const { t: date, span, projection } = view;
  const stepText = step?.text ?? null;
  const stepSeq = step?.seq ?? 0;
  // Play empties the region: a screen reader does not say a text that did not change, so a second run on the same date
  // would be silent. Done while rendering, so the old sentence cannot come back when Play stops.
  const [wasPlaying, setWasPlaying] = useState(playing);
  if (playing !== wasPlaying) {
    setWasPlaying(playing);
    if (playing) setSpoken({ text: '', afterStep: stepSeq });
  }
  const { shown, keep } = regionContent(spoken, stepText, stepSeq);
  if (keep !== spoken) setSpoken(keep);
  // A step's sentence says the date already: the date sentence that would follow it is taken as said.
  useEffect(() => {
    if (stepText === null) return;
    memory.current.said = latest.current.view;
    memory.current.ran = false;
  }, [stepText, stepSeq]);
  useEffect(
    () =>
      sayWhenSettled(memory.current, playing, () => {
        const sentence = takeSentence(memory.current, { t: date, span, projection }, latest.current.lang, latest.current.t);
        if (latest.current.applying) return;
        if (sentence) setSpoken({ text: sentence, afterStep: latest.current.stepSeq });
      }),
    [date, span, projection, playing],
  );
  return (
    <div role="status" aria-live="polite" className="visually-hidden" data-testid="view-announce">
      {shown}
    </div>
  );
}
