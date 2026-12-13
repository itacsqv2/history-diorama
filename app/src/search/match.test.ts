import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { searchNameBuckets, searchQueryBucket, searchQueryTokens } from '@diorama/schema';
import { checkBucket, langRank, matchClass, prepareBucket, searchBucket, SearchFormatError, type SearchRecord } from './match';

/** The fold table pytest keeps in step with `pipeline/publish/search.py` (#150). */
type Case = { in: string; fold: string; tokens: string[]; queryBucket: string | null; nameBuckets: string[] };
const table = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'packages', 'schema', 'fixtures', 'search-fold.json'), 'utf8'),
) as { cases: Case[] };

const rec = (id: string, n: Record<string, string>, extra: Partial<SearchRecord> = {}): SearchRecord => ({ id, k: 0, n, ...extra });
const ids = (bucket: SearchRecord[], query: string, reader = 'en') =>
  searchBucket(prepareBucket(bucket), searchQueryTokens(query), reader, 20).results.map((r) => r.record.id);

describe('the matcher folds names as the pipeline does (#150 table)', () => {
  it.each(table.cases.filter((c) => c.tokens.length > 0).map((c) => [JSON.stringify(c.in), c] as const))('%s', (_, c) => {
    const [prepared] = prepareBucket([rec('wd:Q1', { en: c.in })]);
    expect(prepared.names[0].tokens).toEqual(c.tokens);
    // The name is found by itself, in the bucket the query looks in, which the pipeline put it in.
    const query = searchQueryTokens(c.in);
    expect(matchClass(prepared.names[0], query)).toBe(0);
    expect(c.nameBuckets).toContain(searchQueryBucket(c.in));
  });

  it('"orabi" finds "Aḥmad ʿOrābī" through the modifier-letter apostrophe', () => {
    expect(ids([rec('wd:Q1', { en: 'Aḥmad ʿOrābī' })], 'orabi')).toEqual(['wd:Q1']);
    expect(searchQueryBucket('orabi')).toBe('o');
    expect(searchNameBuckets('Aḥmad ʿOrābī')).toContain('o');
  });
});

describe('matching (#155)', () => {
  const bucket = [
    rec('wd:Q148540', { it: 'Repubblica di Firenze', en: 'Republic of Florence' }, { k: 1 }),
    rec('wd:Q2252973', { it: 'Ducato di Firenze', en: 'Duchy of Florence' }),
    rec('wd:Q2044', { it: 'Firenze', en: 'Florence' }, { k: 2 }),
    rec('wd:Q5', { en: 'La Scala' }, { k: 2 }),
    rec('wd:Q6', { en: 'Malcolm X' }, { k: 3, t: 1965 }),
    rec('wd:Q7', { en: 'Lan Na' }, { k: 1, alt: ['Lan Na Kingdom'] }),
  ];

  it('the last query word is a prefix; the words before it are whole', () => {
    expect(ids(bucket, 'firenze')).toEqual(['wd:Q2044', 'wd:Q2252973', 'wd:Q148540']);
    expect(ids(bucket, 'repubblica di f')).toEqual(['wd:Q148540']);
    expect(ids(bucket, 'repubblica f')).toEqual([]);
    expect(ids(bucket, 'repub di firenze')).toEqual([]);
    expect(ids(bucket, 'FIRÉNZE')).toEqual(ids(bucket, 'firenze'));
  });

  it('a query drops its leading stopwords', () => {
    expect(ids(bucket, 'di firenze')).toEqual(ids(bucket, 'firenze'));
    expect(ids(bucket, 'scala')).toEqual(['wd:Q5']);
    expect(ids(bucket, 'la scala')).toEqual(['wd:Q5']);
  });

  it('matches `alt` names', () => {
    expect(ids(bucket, 'lan na king')).toEqual(['wd:Q7']);
  });

  it('a later single-letter word matches when the bucket holds the name (the index keeps it out of the `x` bucket)', () => {
    expect(ids(bucket, 'malcolm x')).toEqual(['wd:Q6']);
    expect(searchNameBuckets('Malcolm X')).toEqual(['m']);
  });

  it('a query with no words matches nothing', () => {
    expect(searchBucket(prepareBucket(bucket), [], 'en', 20)).toEqual({ results: [], total: 0 });
  });
});

describe('ranking (#155): class, then language, then length, then id', () => {
  it('ranks by match class first', () => {
    const bucket = [
      rec('wd:Q3', { en: 'Old Milano' }), // a later word: class 2
      rec('wd:Q2', { en: 'Milano Centrale' }), // the first word: class 1
      rec('wd:Q1', { en: 'Milano' }), // the whole name: class 0
    ];
    const { results } = searchBucket(prepareBucket(bucket), ['milano'], 'en', 20);
    expect(results.map((r) => [r.record.id, r.matchClass])).toEqual([['wd:Q1', 0], ['wd:Q2', 1], ['wd:Q3', 2]]);
  });

  it('then by the language of the name that matched: the reader\'s, en, mul, other, alt', () => {
    const bucket = [
      rec('wd:Q5', { fr: 'Roma x' }, { k: 1, alt: ['Roma y'] }),
      rec('wd:Q4', { fr: 'Roma a' }),
      rec('wd:Q3', { mul: 'Roma b' }),
      rec('wd:Q2', { en: 'Roma c' }),
      rec('wd:Q1', { it: 'Roma d' }),
    ];
    expect(ids(bucket, 'roma', 'it')).toEqual(['wd:Q1', 'wd:Q2', 'wd:Q3', 'wd:Q4', 'wd:Q5']);
    expect(ids(bucket, 'roma', 'en')).toEqual(['wd:Q2', 'wd:Q3', 'wd:Q1', 'wd:Q4', 'wd:Q5']);
    expect([null, 'it', 'en', 'mul', 'fr'].map((l) => langRank(l, 'it'))).toEqual([4, 0, 1, 2, 3]);
  });

  it('then by a shorter folded name, then by id in code-point order', () => {
    const bucket = [rec('wd:Q20', { en: 'Pisa long' }), rec('wd:Q3', { en: 'Pisa b' }), rec('wd:Q10', { en: 'Pisa a' })];
    expect(ids(bucket, 'pisa')).toEqual(['wd:Q10', 'wd:Q3', 'wd:Q20']);
  });

  it('a record ranks by its best name and appears once', () => {
    const bucket = [rec('wd:Q1', { it: 'Venezia', en: 'Republic of Venice' }), rec('wd:Q2', { en: 'Venezia Giulia' })];
    const { results, total } = searchBucket(prepareBucket(bucket), ['venezia'], 'en', 20);
    expect(results.map((r) => [r.record.id, r.name, r.nameLang])).toEqual([['wd:Q1', 'Venezia', 'it'], ['wd:Q2', 'Venezia Giulia', 'en']]);
    expect(total).toBe(2);
  });

  it('returns at most `limit` results and the total', () => {
    const bucket = Array.from({ length: 30 }, (_, i) => rec(`wd:Q${i + 1}`, { en: `Sana ${i}` }));
    const { results, total } = searchBucket(prepareBucket(bucket), ['sana'], 'en', 20);
    expect(results).toHaveLength(20);
    expect(total).toBe(30);
  });
});

describe('every name of a bucket is findable by itself (#155)', () => {
  const bucket = [
    rec('wd:Q148540', { it: 'Repubblica di Firenze', en: 'Republic of Florence' }, { k: 1, alt: ['Florentine Republic'] }),
    rec('wd:Q1', { en: 'The Hague' }),
    rec('wd:Q2', { it: "L'Aquila" }),
    rec('wd:Q3', { en: '1556 Shaanxi earthquake' }),
    rec('wd:Q4', { mul: 'Σοφοκλῆς' }, { k: 3, t: -405 }),
  ];
  const prepared = prepareBucket(bucket);
  for (const { record, names } of prepared) {
    for (const name of names) {
      it(`${record.id} by "${name.text}"`, () => {
        const { results } = searchBucket(prepared, searchQueryTokens(name.text), 'en', 20);
        const found = results.find((r) => r.record.id === record.id);
        expect(found?.matchClass).toBe(0);
      });
    }
  }
});

describe('checkBucket (#155)', () => {
  const ok = { kind: 'SearchEntry', schemaVersion: 1, records: [{ id: 'wd:Q1', k: 0, n: { en: 'A' }, f: 1500, p: 1, x: [9.19, 45.46] }] };

  it('reads a SearchEntry envelope', () => {
    expect(checkBucket(ok, 'a')).toEqual(ok.records);
  });

  it.each([
    ['not an envelope', null],
    ['another kind', { ...ok, kind: 'DetailShard' }],
    ['another schema version', { ...ok, schemaVersion: 2 }],
    ['records not an array', { ...ok, records: {} }],
    ['a kind out of range', { ...ok, records: [{ id: 'wd:Q1', k: 4, n: { en: 'A' } }] }],
    ['no names', { ...ok, records: [{ id: 'wd:Q1', k: 0, n: {} }] }],
    ['a bad point', { ...ok, records: [{ id: 'wd:Q1', k: 0, n: { en: 'A' }, x: [1] }] }],
    ['a bad alt', { ...ok, records: [{ id: 'wd:Q1', k: 1, n: { en: 'A' }, alt: [1] }] }],
  ])('rejects %s', (_, doc) => {
    expect(() => checkBucket(doc, 'a')).toThrow(SearchFormatError);
  });
});
