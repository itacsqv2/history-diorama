import { hashWith, numberValue } from '../state/hash';
import { clampView, DEFAULT_SPAN, DEFAULT_T } from './scale';

/**
 * The timeline's part of the URL hash (design 3.8): `t` (the date) and `s` (the window width),
 * both in years. The rest of the view state is in `app/src/state/`, which also writes the hash.
 */
export interface TimeView {
  t: number;
  span: number;
}

/**
 * `t` and `s` from the hash. A missing or invalid field falls back to its default on its own;
 * the window is then widened, if needed, to the narrowest allowed at that date.
 */
export function timeFromHash(hash: string): TimeView {
  const t = numberValue(hash, 't');
  const span = numberValue(hash, 's');
  return clampView(t ?? DEFAULT_T, span === null || span <= 0 ? DEFAULT_SPAN : span);
}

/** Whether an edit of the hash changes the date: a hand edit or a pasted link that moves `t` stops Play (#339). */
export function dateEdited(before: string, after: string): boolean {
  return timeFromHash(before).t !== timeFromHash(after).t;
}

/** Plain decimal text, never exponent notation (the hash parser does not read it). */
function decimal(value: number, maxFractionDigits: number): string {
  return value.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: maxFractionDigits });
}

/**
 * `t` to about a minute below 100,000 years of magnitude, whole years beyond; `s` to 6 significant
 * digits. Beyond 100,000 years the narrowest window is 1,000 years, so rounding `t` moves it by
 * at most 1/2000 of the window, and the rounded `s` stays within 5 parts per million.
 */
export function encodeTime({ t, span }: TimeView): { t: string; s: string } {
  return {
    t: decimal(t, Math.abs(t) >= 1e5 ? 0 : 6),
    s: decimal(Number(span.toPrecision(6)), 12),
  };
}

/** Returns the hash with `t` and `s` set; other segments keep their text and position (`hashWith`). */
export function hashWithTime(hash: string, view: TimeView): string {
  return hashWith(hash, encodeTime(view));
}
