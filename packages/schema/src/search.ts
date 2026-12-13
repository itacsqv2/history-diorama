import { SEARCH_BUCKETS } from './schemas';

/**
 * Folding and bucket rules of the static search index (#150, design 3.5). `pipeline/publish/search.py`
 * repeats them; `fixtures/search-fold.json` holds cases both must agree on, and pytest fails while it is
 * stale. This file is browser-safe.
 *
 * Folding, in this order: Unicode NFKD; remove every mark (`\p{M}`) and every `SEARCH_APOSTROPHES`
 * character; lower case; then `SEARCH_FOLD_MAP`, the letters NFKD does not split. A word ("token") is a maximal run of letters and digits (`\p{L}\p{N}`), so
 * spaces, apostrophes, hyphens and punctuation split words: `L'Aquila` gives `l` and `aquila`.
 */

export type SearchBucket = (typeof SEARCH_BUCKETS)[number];

/** Letters NFKD leaves whole, and the final sigma, after lower-casing. */
export const SEARCH_FOLD_MAP: Readonly<Record<string, string>> = {
  'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'ø': 'o', 'đ': 'd', 'ð': 'd', 'ł': 'l', 'ı': 'i', 'þ': 'th', 'ħ': 'h', 'ς': 'σ',
};

/**
 * Articles, prepositions and name particles (Italian, English, then common ones of other languages). A name
 * word in this list adds no bucket unless it starts the name, and the client drops leading ones from a
 * query, so "la scala" looks in `s`.
 */
export const SEARCH_STOPWORDS: readonly string[] = [
  'il', 'lo', 'la', 'i', 'gli', 'le', 'l', 'un', 'uno', 'una', 'di', 'del', 'dello', 'della', 'dei', 'degli', 'delle',
  'da', 'dal', 'dalla', 'dai', 'dalle', 'a', 'al', 'alla', 'ai', 'alle', 'in', 'nel', 'nella', 'e', 'ed',
  'the', 'an', 'of', 'and', 'at', 'on',
  'de', 'du', 'des', 'd', 'von', 'van', 'der', 'den', 'y', 'el', 'los', 'las', 'et',
];
const STOP = new Set(SEARCH_STOPWORDS);

/**
 * Modifier letters used as apostrophes, primes and stress marks in transliterations: U+02B9 to U+02BF and
 * U+02C8. They are letters (Lm) with no NFKD decomposition, so they would stay inside a word ("ʿOrābī",
 * "Adolʹfovich"); folding deletes them, so "orabi" finds "Aḥmad ʿOrābī".
 */
export const SEARCH_APOSTROPHES = '\u02B9\u02BA\u02BB\u02BC\u02BD\u02BE\u02BF\u02C8';
const APOSTROPHE = new RegExp(`[${SEARCH_APOSTROPHES}]`, 'gu');

/** `text` folded for search: NFKD, marks and `SEARCH_APOSTROPHES` removed, lower case, then `SEARCH_FOLD_MAP`. */
export function foldSearch(text: string): string {
  const lower = text.normalize('NFKD').replace(/\p{M}/gu, '').replace(APOSTROPHE, '').toLowerCase();
  return Array.from(lower, (c) => SEARCH_FOLD_MAP[c] ?? c).join('');
}

/** The words of `text` after folding. */
export function searchTokens(text: string): string[] {
  return foldSearch(text).match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** The bucket a folded word belongs to: its first letter `a` to `z`, `0` for an ASCII digit, else `_`. */
export function searchTokenBucket(token: string): SearchBucket {
  const c = token[0];
  if (c >= 'a' && c <= 'z') return c as SearchBucket;
  if (c >= '0' && c <= '9') return '0';
  return '_';
}

/** The index of the first word that is not a stopword, or 0 when every word is one. */
function leadIndex(tokens: readonly string[]): number {
  const i = tokens.findIndex((t) => !STOP.has(t));
  return i === -1 ? 0 : i;
}

/**
 * The words a query matches with: its words without the leading stopwords, unless every word is one.
 * The bucket to load is that of the first of them (`searchQueryBucket`).
 */
export function searchQueryTokens(query: string): string[] {
  const tokens = searchTokens(query);
  return tokens.slice(leadIndex(tokens));
}

/** The bucket a query looks in, or null for a query without a letter or digit. */
export function searchQueryBucket(query: string): SearchBucket | null {
  const tokens = searchQueryTokens(query);
  return tokens.length ? searchTokenBucket(tokens[0]) : null;
}

/**
 * The buckets one name puts its record in: its first word, its first word that is not a stopword, and
 * every later word that is not a stopword and has two or more characters.
 */
export function searchNameBuckets(name: string): SearchBucket[] {
  const tokens = searchTokens(name);
  if (!tokens.length) return [];
  const words = [tokens[0], tokens[leadIndex(tokens)], ...tokens.slice(1).filter((t) => !STOP.has(t) && [...t].length > 1)];
  return [...new Set(words.map(searchTokenBucket))].sort();
}
