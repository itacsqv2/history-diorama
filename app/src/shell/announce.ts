import { format } from '@diorama/time';
import type { Lang } from '../state/lang';
import type { Translate } from '../i18n/catalogue';
import type { Projection } from '../state/view';
import { displayPrecision, resolutionOf, type Resolution } from '../timeline/scale';

/** What the reader can see of the view, apart from the language: the date, the window's resolution, the projection. */
export interface Settled {
  t: number;
  span: number;
  projection: Projection;
}

/** The pause after the last change before a screen reader hears it, so a drag or a held key says one thing. */
export const ANNOUNCE_MS = 600;

/** What the announcer keeps between sentences: the view it said last, and whether Play ran since (#336). */
export interface Memory {
  said: Settled;
  ran: boolean;
}

/**
 * Runs `say` once the view has rested for `ANNOUNCE_MS`, and returns the cancel function for the next change.
 * While Play runs nothing is scheduled (#336): a slow frame, or the 1 s step with reduced motion, outlasts the
 * pause. It notes the run instead, and the call with `playing` false, after the last step, says the final date once.
 */
export function sayWhenSettled(memory: Memory, playing: boolean, say: () => void): (() => void) | undefined {
  if (playing) {
    memory.ran = true;
    return undefined;
  }
  const timer = setTimeout(say, ANNOUNCE_MS);
  return () => clearTimeout(timer);
}

/**
 * The sentence for the view `after`, which becomes the last one said. A Play run since the last sentence says the date
 * even when it equals that one: Play can end on the date it began from (#336).
 */
export function takeSentence(memory: Memory, after: Settled, lang: Lang, t: Translate): string | null {
  const sentence = announcement(memory.said, after, lang, t, memory.ran);
  memory.said = after;
  memory.ran = false;
  return sentence;
}

/**
 * The sentence for the change from `before` to `after`, or null when nothing the reader perceives changed.
 * A date or window change says the date and the resolution; a projection change says the projection. Both
 * at once say both, the projection first. `sayDate` says the date even when it did not change.
 */
export function announcement(before: Settled, after: Settled, lang: Lang, t: Translate, sayDate = false): string | null {
  const parts: string[] = [];
  if (before.projection !== after.projection) parts.push(t(`announce.projection.${after.projection}`));
  const resolution: Resolution = resolutionOf(after.span);
  if (sayDate || before.t !== after.t || resolutionOf(before.span) !== resolution) {
    const date = format(after.t, displayPrecision(after.span), lang);
    parts.push(t('announce.date', { date, resolution: t(`timeline.res.${resolution}`) }));
  }
  return parts.length ? parts.join('. ') : null;
}

/**
 * What a journey asks the announcer to say (#271): one sentence for each step, through the same live region as the date.
 * `applying` holds the date announcement back while a step moves the date, and `text` says the step once its title is known.
 * `seq` grows with each sentence, across journeys too (#338), so the same words are said again.
 */
export interface StepAnnouncement {
  applying: boolean;
  text: string | null;
  seq: number;
}

/** The date sentence last said, and the number of the step sentence it came after. */
export interface Spoken {
  text: string;
  afterStep: number;
}

/**
 * What the live region shows, and what it keeps of the date sentence. A step sentence newer than the date sentence shows
 * in its place and drops it: an old date must not come back while the next step's title loads, or after the journey is
 * left (#342). `keep` is `spoken` itself when nothing is dropped.
 */
export function regionContent(spoken: Spoken, stepText: string | null, stepSeq: number): { shown: string; keep: Spoken } {
  if (stepText === null || stepSeq <= spoken.afterStep) return { shown: spoken.text, keep: spoken };
  return { shown: stepText, keep: spoken.text ? { text: '', afterStep: spoken.afterStep } : spoken };
}
