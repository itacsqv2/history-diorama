import { yearLabel, type Lang } from '@diorama/time';
import type { Translate } from '../../i18n/catalogue';
import type { PolityName } from './store';

/**
 * How the panel writes a selected polity (issue #13). Kept apart from `app/src/map/selection.ts` so the
 * panel, which is in the initial JS, does not pull the map style into it (design 3.9).
 */

/** "1497 – 1501", "14 BCE – 1 BCE", or one year when the shape lasts one year. No JS Date (INV-2). */
export function formatYears(years: { start: number; last: number }, lang: Lang, t: Translate): string {
  if (years.start === years.last) return yearLabel(years.start, lang);
  return t('polity.years.range', { from: yearLabel(years.start, lang), to: yearLabel(years.last, lang) });
}

/**
 * The name in the reader's language (design 3.10). English is Cliopatria's `n`. Italian is the
 * Wikidata label `n_it`; without one the panel shows `n` and marks it as English (`fallback`).
 */
export function nameIn(name: PolityName, lang: Lang): { text: string; fallback: Lang | null } {
  if (lang === 'it' && name.nIt) return { text: name.nIt, fallback: null };
  return { text: name.n, fallback: lang === 'en' ? null : 'en' };
}

/** The Wikidata page of a `wd:Q…` entity, always `https:`; null for any other entity key. */
export function wikidataUrl(e: string): string | null {
  const m = /^wd:(Q[1-9]\d*)$/.exec(e);
  return m ? `https://www.wikidata.org/wiki/${m[1]}` : null;
}
