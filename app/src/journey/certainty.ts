import { certaintyOf, type Certainty } from '@diorama/schema/certainty';
import type { MessageKey } from '../i18n/catalogue';

/**
 * What the journey card says about how sure the sources are (#271, design 4). Computed from the record the step opens
 * (`step.select`) and from the borders dataset, never typed by the curator. Each badge pairs a mark with a short word; the
 * words are lowercase and of one kind per group, so the three read alike.
 */

/** The shape of a badge's mark: `certain` solid, `plain` open, `estimate` open and dashed, `reconstruction` striped. */
export type Mark = 'certain' | 'plain' | 'estimate' | 'reconstruction';

export interface Badge {
  group: 'date' | 'record' | 'borders';
  mark: Mark;
  /** The i18n key of the word. */
  word: MessageKey;
}

/** The fields of a record the badges read. */
export interface BadgeRecord {
  /** Years: below 1 is a month or a day. */
  precisionYears: number;
  verification: string;
}

/** The fields of the borders dataset's row the badge reads (`RowFields` in `map/eras.ts`). */
export interface BordersRow {
  status: string;
  ds: string;
}

/**
 * How exact the date is, from the precision alone: a day or a month is exact, a year is a year, anything wider is an
 * estimate. A date converted from another calendar is exact when its precision is: the conversion adds no doubt.
 */
export function dateBadge(precisionYears: number): Badge {
  if (precisionYears < 1) return { group: 'date', mark: 'certain', word: 'journey.cert.date.exact' };
  if (precisionYears === 1) return { group: 'date', mark: 'plain', word: 'journey.cert.date.year' };
  return { group: 'date', mark: 'estimate', word: 'journey.cert.date.estimate' };
}

const RECORD: Readonly<Record<string, Pick<Badge, 'mark' | 'word'>>> = {
  unreviewed: { mark: 'plain', word: 'journey.cert.record.unreviewed' },
  'cross-checked': { mark: 'certain', word: 'journey.cert.record.cross-checked' },
  reviewed: { mark: 'certain', word: 'journey.cert.record.reviewed' },
  disputed: { mark: 'estimate', word: 'journey.cert.record.disputed' },
};

/** The record's verification; a value this build does not know gets no badge, rather than a wrong one. */
export function recordBadge(verification: string): Badge | null {
  const known = Object.hasOwn(RECORD, verification) ? RECORD[verification] : undefined;
  return known ? { group: 'record', ...known } : null;
}

/**
 * How sure the borders are. Cliopatria's are a scholar's redrawing of the past, so they are a reconstruction whatever the
 * status of a row says: the app's one rule (`certaintyOf`, #272). Borders from another dataset are certain when administered
 * and an estimate otherwise.
 */
export function bordersCertainty(row: BordersRow): Certainty {
  if (row.ds.startsWith('cliopatria')) return certaintyOf({ reconstructed: true });
  return row.status === 'administered' ? 'certain' : 'estimate';
}

const BORDERS: Readonly<Record<Certainty, Pick<Badge, 'mark' | 'word'>>> = {
  certain: { mark: 'certain', word: 'journey.cert.certain' },
  estimate: { mark: 'estimate', word: 'journey.cert.estimate' },
  reconstruction: { mark: 'reconstruction', word: 'journey.cert.reconstruction' },
};

export function bordersBadge(row: BordersRow): Badge {
  return { group: 'borders', ...BORDERS[bordersCertainty(row)] };
}

/**
 * The badges for one step: the date and the record when the step's event is open, the borders when the step cites polities
 * and the borders dataset is known. `borders` is null while the era index loads, or while the reader has moved off the step.
 */
export function badgesFor(record: BadgeRecord | null, borders: BordersRow | null): Badge[] {
  const out: Badge[] = [];
  if (record) {
    out.push(dateBadge(record.precisionYears));
    const verification = recordBadge(record.verification);
    if (verification) out.push(verification);
  }
  if (borders) out.push(bordersBadge(borders));
  return out;
}
