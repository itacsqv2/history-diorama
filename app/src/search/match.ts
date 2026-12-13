import { SEARCH_STOPWORDS, searchTokens } from '@diorama/schema';

/**
 * Matching and ranking for the search UI (#155, design 3.8). The search worker runs it on the bucket the
 * query looks in (`search.worker.ts`); it is pure, so Vitest checks it directly.
 *
 * A name matches when it has a run of consecutive words in which every query word but the last equals
 * the name's word and the last is a prefix of its word. The names of a record are its `n` values and its
 * `alt` names. Results are ranked by match class, then the name's language, then the folded name's
 * length, then `id`.
 */

/** One `SearchEntry` as `search/<bucket>.json` holds it (#150, `SearchEntrySchema`). */
export interface SearchRecord {
  id: string;
  /** An index into `DETAIL_KINDS`: 0 event, 1 entity (polity), 2 place, 3 person. */
  k: number;
  n: Readonly<Record<string, string>>;
  alt?: readonly string[];
  f?: number;
  t?: number;
  p?: number;
  x?: readonly [number, number];
}

/** A name ready to match: its words after folding, and the language it is in (null for an `alt` name). */
export interface PreparedName {
  text: string;
  lang: string | null;
  tokens: readonly string[];
  /** The words joined by one space: its length ranks a shorter name first. */
  folded: string;
  /** The index of its first word that is not a stopword, or 0 when every word is one. */
  lead: number;
}

export interface PreparedRecord {
  record: SearchRecord;
  names: readonly PreparedName[];
}

/** A ranked result: the record, the name that matched and the keys it was ranked by. */
export interface SearchResult {
  record: SearchRecord;
  /** The name that matched, as the index holds it. */
  name: string;
  /** Its language code, or null for an `alt` name. */
  nameLang: string | null;
  /**
   * 0: the whole name, past its leading stopwords, equals the query; 1: the run starts at the name's start
   * (its first word, or the first after its leading stopwords); 2: it starts at a later word.
   */
  matchClass: 0 | 1 | 2;
}

const STOP = new Set(SEARCH_STOPWORDS);

function leadIndex(tokens: readonly string[]): number {
  const i = tokens.findIndex((t) => !STOP.has(t));
  return i === -1 ? 0 : i;
}

function prepareName(text: string, lang: string | null): PreparedName | null {
  const tokens = searchTokens(text);
  if (!tokens.length) return null;
  return { text, lang, tokens, folded: tokens.join(' '), lead: leadIndex(tokens) };
}

/** Folds every name of `records` once, so each query only compares words. */
export function prepareBucket(records: readonly SearchRecord[]): PreparedRecord[] {
  return records.map((record) => {
    const names: PreparedName[] = [];
    for (const [lang, text] of Object.entries(record.n)) {
      const name = prepareName(text, lang);
      if (name) names.push(name);
    }
    for (const text of record.alt ?? []) {
      const name = prepareName(text, null);
      if (name) names.push(name);
    }
    return { record, names };
  });
}

/**
 * The match class of `name` for the query words `query`, or null when it does not match. A run that
 * starts at the name's first word, or right after its leading stopwords ("La Scala" for "scala"), counts
 * as the name's start.
 */
export function matchClass(name: PreparedName, query: readonly string[]): 0 | 1 | 2 | null {
  const words = name.tokens;
  const last = query.length - 1;
  if (last < 0) return null;
  let best: 0 | 1 | 2 | null = null;
  for (let start = 0; start + last < words.length; start++) {
    let ok = true;
    for (let j = 0; j < last && ok; j++) ok = words[start + j] === query[j];
    if (!ok || !words[start + last].startsWith(query[last])) continue;
    const atStart = start <= name.lead;
    if (atStart && start + last === words.length - 1 && words[start + last] === query[last]) return 0;
    const cls = atStart ? 1 : 2;
    if (best === null || cls < best) best = cls;
  }
  return best;
}

/** The rank of a name's language for a reader: theirs, then `en`, then `mul`, then any other, then `alt`. */
export function langRank(lang: string | null, reader: string): number {
  if (lang === null) return 4;
  if (lang === reader) return 0;
  if (lang === 'en') return 1;
  if (lang === 'mul') return 2;
  return 3;
}

interface Ranked extends SearchResult {
  lang: number;
  length: number;
}

/** Negative when `a` ranks before `b`. Code-point order on `id` makes the order total. */
function compare(a: Ranked, b: Ranked): number {
  return a.matchClass - b.matchClass || a.lang - b.lang || a.length - b.length || (a.record.id < b.record.id ? -1 : a.record.id > b.record.id ? 1 : 0);
}

/**
 * The records of a prepared bucket that match the query words `query`, ranked, at most `limit` of them,
 * and how many matched in all. `reader` is the reader's language.
 */
export function searchBucket(bucket: readonly PreparedRecord[], query: readonly string[], reader: string, limit: number): { results: SearchResult[]; total: number } {
  if (!query.length) return { results: [], total: 0 };
  const ranked: Ranked[] = [];
  for (const { record, names } of bucket) {
    let best: Ranked | null = null;
    for (const name of names) {
      const cls = matchClass(name, query);
      if (cls === null) continue;
      const candidate: Ranked = { record, name: name.text, nameLang: name.lang, matchClass: cls, lang: langRank(name.lang, reader), length: name.folded.length };
      if (best === null || compare(candidate, best) < 0) best = candidate;
    }
    if (best) ranked.push(best);
  }
  ranked.sort(compare);
  const results = ranked.slice(0, limit).map(({ record, name, nameLang, matchClass: cls }) => ({ record, name, nameLang, matchClass: cls }));
  return { results, total: ranked.length };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The search index envelope's error: the bucket is treated as a failed load. */
export class SearchFormatError extends Error {}

/**
 * The records of `search/<bucket>.json`, or throws `SearchFormatError` unless `doc` is a `SearchEntry`
 * envelope whose records have the shape the search reads.
 */
export function checkBucket(doc: unknown, bucket: string): SearchRecord[] {
  if (!isObject(doc) || doc.kind !== 'SearchEntry' || doc.schemaVersion !== 1 || !Array.isArray(doc.records)) {
    throw new SearchFormatError(`search/${bucket}.json is not a SearchEntry envelope`);
  }
  doc.records.forEach((r: unknown, i) => {
    const ok =
      isObject(r) && typeof r.id === 'string' && r.id !== '' &&
      Number.isInteger(r.k) && (r.k as number) >= 0 && (r.k as number) <= 3 &&
      isObject(r.n) && Object.keys(r.n).length > 0 && Object.values(r.n).every((v) => typeof v === 'string') &&
      (r.alt === undefined || (Array.isArray(r.alt) && r.alt.every((v) => typeof v === 'string'))) &&
      (r.f === undefined || isFiniteNumber(r.f)) && (r.t === undefined || isFiniteNumber(r.t)) && (r.p === undefined || isFiniteNumber(r.p)) &&
      (r.x === undefined || (Array.isArray(r.x) && r.x.length === 2 && r.x.every(isFiniteNumber)));
    if (!ok) throw new SearchFormatError(`search/${bucket}.json: record ${i} does not have the shape the search reads`);
  });
  return doc.records as SearchRecord[];
}
