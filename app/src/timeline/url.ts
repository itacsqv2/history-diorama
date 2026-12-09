import { clampView, DEFAULT_SPAN, DEFAULT_T } from './scale';

/**
 * The timeline's part of the URL hash (design 3.8): `t` (the date) and `s` (the window width),
 * both in years. This is a minimal slice of the view-state task (#15), which owns the full
 * hash, its 150 ms write limit for every key, and restoring the view on a hand-edited hash.
 */
export interface TimeView {
  t: number;
  span: number;
}

const NUMBER = /^-?\d+(\.\d+)?$/;

function hashValue(hash: string, key: string): string | null {
  for (const part of hash.replace(/^#/, '').split('&')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq) === key) return part.slice(eq + 1);
  }
  return null;
}

function numberAt(hash: string, key: string): number | null {
  const raw = hashValue(hash, key);
  return raw !== null && NUMBER.test(raw) ? Number(raw) : null;
}

/**
 * `t` and `s` from the hash. A missing or invalid field falls back to its default on its own;
 * the window is then widened, if needed, to the narrowest allowed at that date.
 */
export function timeFromHash(hash: string): TimeView {
  const t = numberAt(hash, 't');
  const span = numberAt(hash, 's');
  return clampView(t ?? DEFAULT_T, span === null || span <= 0 ? DEFAULT_SPAN : span);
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

/**
 * Returns the hash with `t` and `s` set. Other non-empty segments keep their text and position,
 * as `hashWithLang` does; a key that is new is appended.
 */
export function hashWithTime(hash: string, view: TimeView): string {
  const values: Record<string, string> = encodeTime(view);
  const seen = new Set<string>();
  const parts = hash
    .replace(/^#/, '')
    .split('&')
    .filter((p) => p !== '')
    .flatMap((part) => {
      const key = part.includes('=') ? part.slice(0, part.indexOf('=')) : part;
      if (!(key in values)) return [part];
      if (seen.has(key)) return [];
      seen.add(key);
      return [`${key}=${values[key]}`];
    });
  for (const key of Object.keys(values)) if (!seen.has(key)) parts.push(`${key}=${values[key]}`);
  return `#${parts.join('&')}`;
}

/** Writes `t` and `s` into the current URL without a history entry or a reload. */
export function writeTimeToUrl(view: TimeView): void {
  const hash = hashWithTime(window.location.hash, view);
  if (hash !== window.location.hash) window.history.replaceState(window.history.state, '', hash);
}
