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

/** The pause after the last change before a screen reader hears it, so a drag, a held key or Play says one thing. */
export const ANNOUNCE_MS = 600;

/**
 * The sentence for the change from `before` to `after`, or null when nothing the reader perceives changed.
 * A date or window change says the date and the resolution; a projection change says the projection. Both
 * at once say both, the projection first.
 */
export function announcement(before: Settled, after: Settled, lang: Lang, t: Translate): string | null {
  const parts: string[] = [];
  if (before.projection !== after.projection) parts.push(t(`announce.projection.${after.projection}`));
  const resolution: Resolution = resolutionOf(after.span);
  if (before.t !== after.t || resolutionOf(before.span) !== resolution) {
    const date = format(after.t, displayPrecision(after.span), lang);
    parts.push(t('announce.date', { date, resolution: t(`timeline.res.${resolution}`) }));
  }
  return parts.length ? parts.join('. ') : null;
}

/**
 * What a journey asks the announcer to say (#271): one sentence for each step, through the same live region as the date.
 * `applying` holds the date announcement back while a step moves the date, and `text` says the step once its title is known.
 * `seq` is new for each sentence, so the same words are said again.
 */
export interface StepAnnouncement {
  applying: boolean;
  text: string | null;
  seq: number;
}
