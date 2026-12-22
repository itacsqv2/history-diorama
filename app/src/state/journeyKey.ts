import { hashValue } from './hash';

/**
 * The guided journey's part of the URL hash (#271, design 2): `j=<id>.<n>`, the path and its step, counted from 1.
 * The shape check is all the initial JS knows of journeys, like `sel`'s (`view.ts`); the path file itself is read,
 * and checked in full, by the journey chunk (`journey/file.ts`).
 */
export interface JourneyLink {
  id: string;
  /** The step, from 1. */
  n: number;
}

/** A slug (`JourneySchema.id`), a dot and a step of one or two digits; the real limit, 12, is the chunk's. */
const KEY = /^([a-z0-9]+(?:-[a-z0-9]+)*)\.([1-9][0-9]?)$/;
export const MAX_JOURNEY_ID_LENGTH = 60;

/** The link in `j`, or null when the key is missing or not of that shape. */
export function journeyFromHash(hash: string): JourneyLink | null {
  const value = hashValue(hash, 'j');
  const m = value === null || value.length > MAX_JOURNEY_ID_LENGTH + 3 ? null : KEY.exec(value);
  return m && m[1].length <= MAX_JOURNEY_ID_LENGTH ? { id: m[1], n: Number(m[2]) } : null;
}

/** The text of `j` for a link, or null for none (which removes the key). */
export function encodeJourney(link: JourneyLink | null): { j: string | null } {
  return { j: link === null ? null : `${link.id}.${link.n}` };
}

/** Whether the page opened with a view of its own: a link that carries `t` is the reader's view of the step, kept as it is. */
export function ownViewAtOpen(hash: string): boolean {
  return hashValue(hash, 't') !== null;
}

/** A later edit of the hash is a view of its own only when the same edit changed `t`. */
export function ownViewOnEdit(oldHash: string, hash: string): boolean {
  return hashValue(oldHash, 't') !== hashValue(hash, 't');
}
