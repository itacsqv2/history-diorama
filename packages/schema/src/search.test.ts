import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DETAIL_KINDS, foldSearch, SEARCH_APOSTROPHES, SEARCH_BUCKETS, SEARCH_FOLD_MAP, SEARCH_MAX_GZ_BYTES, SEARCH_STOPWORDS, searchNameBuckets, searchQueryBucket, searchQueryTokens,
  searchTokenBucket, searchTokens,
} from './index';

/** The cases `python -m pipeline.publish.search --write-table` writes; pytest fails while they are stale. */
type Case = { in: string; fold: string; tokens: string[]; queryBucket: string | null; nameBuckets: string[] };
const table = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'search-fold.json'), 'utf8')) as {
  buckets: string[];
  stopwords: string[];
  foldMap: Record<string, string>;
  apostrophes: string;
  maxGzBytes: number;
  cases: Case[];
};

describe('search folding agrees with the pipeline (#150)', () => {
  it('uses the same buckets, stopwords, fold map, apostrophes and bucket limit', () => {
    expect(table.buckets).toEqual([...SEARCH_BUCKETS]);
    expect(table.stopwords).toEqual([...SEARCH_STOPWORDS]);
    expect(table.foldMap).toEqual(SEARCH_FOLD_MAP);
    expect(table.apostrophes).toBe(SEARCH_APOSTROPHES);
    expect(table.maxGzBytes).toBe(SEARCH_MAX_GZ_BYTES);
    expect(DETAIL_KINDS).toEqual(['event', 'entity', 'place', 'person']); // `k` indexes this list
  });

  it('the table holds the fixed cases and the fixture build characters', () => {
    expect(table.cases.length).toBeGreaterThan(100);
    expect(table.cases.map((c) => c.in)).toContain('Repubblica di Firenze');
  });

  it.each(table.cases.map((c) => [JSON.stringify(c.in), c] as const))('%s folds, splits and buckets as in Python', (_, c) => {
    expect(foldSearch(c.in)).toBe(c.fold);
    expect(searchTokens(c.in)).toEqual(c.tokens);
    expect(searchQueryBucket(c.in)).toBe(c.queryBucket);
    expect(searchNameBuckets(c.in)).toEqual(c.nameBuckets);
  });
});

describe('search rules (#150)', () => {
  it('a word belongs to the bucket of its first letter, digit or neither', () => {
    expect(['firenze', '1556', 'σοφοκλησ', 'ŋ'].map(searchTokenBucket)).toEqual(['f', '0', '_', '_']);
  });

  it('a query drops its leading stopwords, unless it is only stopwords', () => {
    expect(searchQueryTokens("L'Aquila")).toEqual(['aquila']);
    expect(searchQueryTokens('la scala')).toEqual(['scala']);
    expect(searchQueryTokens('la')).toEqual(['la']);
    expect(searchQueryBucket('Firenze')).toBe('f');
    expect(searchQueryBucket(' - ')).toBeNull();
  });

  it('modifier-letter apostrophes do not split or start a word (#150 review)', () => {
    expect(searchTokens('Aḥmad ʿOrābī')).toEqual(['ahmad', 'orabi']);
    expect(searchNameBuckets('ʿAyn Temūshent')).toEqual(['a', 't']);
    expect(searchTokens('Adolʹfovich')).toEqual(['adolfovich']);
  });

  it('Italian names put a record into the bucket of each word that is not a stopword', () => {
    expect(searchNameBuckets('Repubblica di Firenze')).toEqual(['f', 'r']);
    expect(searchNameBuckets('Ducato di Milano')).toEqual(['d', 'm']);
  });
});
