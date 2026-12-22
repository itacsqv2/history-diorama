import type { HistoricalEvent, Verification } from './types';

/**
 * How sure the sources are of something the app draws (design of #272, owner-approved). One rule for every view of it:
 * - `certain`: the date is given to the year or finer and a person reviewed it or a second source matched it;
 * - `estimate`: a coarser date, or nobody has checked it, or the sources disagree;
 * - `reconstruction`: a model drew it. Plate-model positions, paleogeography slices, fossil bins and the scholarly
 *   redrawn borders of Cliopatria are all this, whatever their data says.
 */
export type Certainty = 'certain' | 'estimate' | 'reconstruction';

/** The statuses "verified only" keeps (#156): a person reviewed the event, or a second source matched it. */
export const VERIFIED_STATUSES: readonly Verification[] = ['reviewed', 'cross-checked'];

/** What `certaintyOf` reads: an event or a list row, or a mark that the thing is a model's drawing. */
export type CertaintySubject = Pick<HistoricalEvent, 'precisionYears' | 'verification'> | { readonly reconstructed: true };

/**
 * The certainty of `subject`, from fields the data already holds. A precision of one year or finer counts as a
 * year: a day-precise date is at least as exact. `disputed` is an estimate, never certain, even when reviewed.
 */
export function certaintyOf(subject: CertaintySubject): Certainty {
  if ('reconstructed' in subject) return 'reconstruction';
  return subject.precisionYears <= 1 && VERIFIED_STATUSES.includes(subject.verification) ? 'certain' : 'estimate';
}
