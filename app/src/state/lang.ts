import type { Lang } from '@diorama/time';
import { urlWriter } from './writer';

export type { Lang };

/** Interface languages, in the order the switch shows them (design 3.10). */
export const LANGS: readonly Lang[] = ['en', 'it'];

export function isLang(value: unknown): value is Lang {
  return typeof value === 'string' && (LANGS as readonly string[]).includes(value);
}

/** Browser default: any `it*` tag gives Italian, anything else English (PRD-I18N-01). */
export function defaultLang(navigatorLanguage: string | undefined): Lang {
  return navigatorLanguage?.toLowerCase().startsWith('it') ? 'it' : 'en';
}

/**
 * Reads `lang` from a URL hash such as `#t=1500&lang=it`.
 * Returns null when the key is missing or its value is not a known language.
 */
export function langFromHash(hash: string): Lang | null {
  for (const part of hash.replace(/^#/, '').split('&')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq) === 'lang') {
      const value = part.slice(eq + 1);
      return isLang(value) ? value : null;
    }
  }
  return null;
}

/**
 * Returns the hash with `lang` set. Every other non-empty segment keeps its exact text and
 * position; empty segments (`&&`, a leading or trailing `&`) are dropped. The rest of the
 * view state belongs to the URL state task (#15).
 */
export function hashWithLang(hash: string, lang: Lang): string {
  const parts = hash.replace(/^#/, '').split('&').filter((p) => p !== '');
  let found = false;
  const next = parts.flatMap((part) => {
    if (part !== 'lang' && !part.startsWith('lang=')) return [part];
    if (found) return [];
    found = true;
    return [`lang=${lang}`];
  });
  if (!found) next.push(`lang=${lang}`);
  return `#${next.join('&')}`;
}

/** URL language if valid, else the browser's (design 3.10). */
export function initialLang(hash: string, navigatorLanguage: string | undefined): Lang {
  return langFromHash(hash) ?? defaultLang(navigatorLanguage);
}

/** Writes `lang` into the current URL hash without adding a history entry or reloading. */
export function writeLangToUrl(lang: Lang): void {
  const before = window.location.hash;
  const hash = hashWithLang(before, lang);
  if (hash !== before) {
    window.history.replaceState(window.history.state, '', hash);
    urlWriter.replaced(before, window.location.hash);
  }
}
