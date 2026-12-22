import { certaintyOf, type Certainty } from '@diorama/schema/certainty';

/**
 * What the journey card says about how sure the sources are (#271, design 4). Computed from the cited record, never typed by
 * the curator. The overall words are the app's one rule (`certaintyOf`, #272); the card adds the date's own reading, so a
 * reader sees why.
 */

/** How exact the date is: a day or a month, a year, or an estimate (a wider precision, or a converted calendar). */
export type DateReading = 'exact' | 'year' | 'estimate';

export interface DatedRecord {
  /** Years: below 1 is a month or a day. */
  precisionYears: number;
  calendarNote?: string | undefined;
}

export function dateReading(record: DatedRecord): DateReading {
  if (record.calendarNote !== undefined) return 'estimate';
  if (record.precisionYears < 1) return 'exact';
  return record.precisionYears === 1 ? 'year' : 'estimate';
}

/**
 * How sure the borders are: `administered` is certain; an `approximate` status is a scholar's redrawing, which the app calls a
 * reconstruction everywhere (`certaintyOf`); the others (`claimed`, `contested`, `unknown`) are estimates.
 */
export function bordersCertainty(status: string): Certainty {
  if (status === 'administered') return 'certain';
  if (status === 'approximate') return certaintyOf({ reconstructed: true });
  return 'estimate';
}

/** The words for a certainty: `certain` and `estimate` are the journey's, `reconstruction` is the app's. */
export const CERTAINTY_KEYS = {
  certain: 'journey.cert.certain',
  estimate: 'journey.cert.estimate',
  reconstruction: 'certainty.reconstruction',
} as const satisfies Record<Certainty, string>;

export const DATE_KEYS = {
  exact: 'journey.cert.date.exact',
  year: 'journey.cert.date.year',
  estimate: 'journey.cert.date.estimate',
} as const satisfies Record<DateReading, string>;
