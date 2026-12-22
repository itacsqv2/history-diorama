import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { emitSchemas } from './emit';
import {
  findDuplicateIds, hasForbiddenChars, intervalEnd, intervalsIntersect, isGeoId, isId, KINDS, MAX_REDIRECT_HOPS,
  normalizeText, PLACE_TILE_MIN_ZOOM, RECORD_SCHEMAS, resolveId, sha256, shardKey, toTimeInterval, wdId, wdPropertyId,
  type DetailRecordOf, type DetailShard, type Envelope, type HistoricalEntity, type HistoricalEvent, type HistoricalPerson,
  type HistoricalPlace, type TemporalGeometry,
} from './index';
import { validateDocument, validatePlaceTileProperties } from './validate';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, '..');
const read = <T>(...parts: string[]): T => JSON.parse(readFileSync(join(pkg, ...parts), 'utf8')) as T;
const list = (dir: string) => readdirSync(join(pkg, dir)).filter((f) => f.endsWith('.json')).sort();

describe('the JSON copies match the TypeScript schemas', () => {
  it('packages/schema/json is what `npm run schema:emit` writes (run it after editing schemas.ts)', () => {
    const emitted = emitSchemas();
    expect(list('json')).toEqual(Object.keys(emitted).sort());
    for (const [name, content] of Object.entries(emitted)) {
      // git may check the files out with CRLF on Windows.
      expect(readFileSync(join(pkg, 'json', name), 'utf8').replaceAll('\r\n', '\n'), name).toBe(content);
    }
  });

  it('KINDS lists every record schema', () => {
    expect([...KINDS].sort()).toEqual(Object.keys(RECORD_SCHEMAS).sort());
  });
});

describe('shared fixtures give the same result as the Python validator', () => {
  const valid = list('fixtures/valid');
  const invalid = list('fixtures/invalid');

  it('every kind has a valid fixture', () => {
    expect(new Set(valid.map((f) => read<Envelope>('fixtures/valid', f).kind))).toEqual(new Set(KINDS));
  });

  it.each(valid)('valid/%s passes', (f) => {
    expect(validateDocument(read('fixtures/valid', f))).toEqual([]);
  });

  it.each(invalid)('invalid/%s fails with its expected error kinds', (f) => {
    const { expect: kinds, document } = read<{ expect: string[]; document: unknown }>('fixtures/invalid', f);
    expect([...new Set(validateDocument(document).map((e) => e.kind))].sort()).toEqual([...kinds].sort());
  });

  it('a code check points at the field (AC-25: non-https URLs are rejected)', () => {
    const { document } = read<{ document: unknown }>('fixtures/invalid', 'url-http.json');
    expect(validateDocument(document).map((e) => [e.kind, e.path])).toEqual([['url-not-https', '/records/0/url']]);
  });
});

describe('M2 file contracts (design 3.5, 3.7, decision B4)', () => {
  it('a detail record must carry the detail ID, and the error points at it', () => {
    const { document } = read<{ document: unknown }>('fixtures/invalid', 'detail-id-mismatch.json');
    expect(validateDocument(document).map((e) => [e.kind, e.path])).toEqual([['detail-id-mismatch', '/records/0/record/id']]);
  });

  it('an event chunk is an Envelope<HistoricalEvent>', () => {
    const chunk: Envelope<'HistoricalEvent'> = read<Envelope<'HistoricalEvent'>>('fixtures/valid', 'HistoricalEvent.json');
    expect(validateDocument(chunk)).toEqual([]);
  });

  it('the DetailShard type pairs kind with its record', () => {
    const details = read<Envelope<'DetailShard'>>('fixtures/valid', 'DetailShard.json').records;
    const event = details.find((d) => d.kind === 'event')!;
    const person = details.find((d) => d.kind === 'person')!;
    // @ts-expect-error a place detail cannot hold a person record
    const wrong: DetailShard = { ...event, kind: 'place', record: person.record };
    expect(wrong.id).toBe(event.id);
  });

  it('the DetailShard type follows the schema (compile-time check)', () => {
    expectTypeOf<DetailRecordOf['event']>().toEqualTypeOf<HistoricalEvent>();
    expectTypeOf<DetailRecordOf['entity']>().toEqualTypeOf<HistoricalEntity>();
    expectTypeOf<DetailRecordOf['place']>().toEqualTypeOf<HistoricalPlace>();
    expectTypeOf<DetailRecordOf['person']>().toEqualTypeOf<HistoricalPerson>();
    expectTypeOf<DetailShard['kind']>().toEqualTypeOf<'event' | 'entity' | 'place' | 'person'>();
  });

  const tiles = read<{ note: string; expect: string[]; properties: unknown }[]>('fixtures', 'tiles', 'places.json');
  it.each(tiles)('tile fixtures give the expected error kinds: $note', ({ expect: kinds, properties }) => {
    expect([...new Set(validatePlaceTileProperties(properties).map((e) => e.kind))].sort()).toEqual([...kinds].sort());
  });

  it.each([NaN, Infinity])('a non-finite tile year %s is an interval-order error', (bad) => {
    const props = { id: 'test:place-dated', n: 'Dated place (fixture)', type: 'fixture-place', f: bad };
    expect(validatePlaceTileProperties(props).map((e) => e.kind)).toContain('interval-order');
  });

  it.each([['redirect-self.json', 'redirect-self'], ['redirect-chain.json', 'redirect-chain']])(
    'the redirect map rejects %s, and the error points at the target (AC-21)', (f, kind) => {
      const { document } = read<{ document: unknown }>('fixtures/invalid', f);
      expect(validateDocument(document).map((e) => [e.kind, e.path])).toEqual([[kind, '/records/0/to']]);
    });

  it('places draw from zoom 11 (B4)', () => {
    expect(PLACE_TILE_MIN_ZOOM).toBe(11);
  });
});

describe('detail shard keys (design 3.5)', () => {
  const shards = read<{ keys: { id: string; key: string }[]; invalid: string[] }>('fixtures', 'shards.json');

  it('shardKey matches the shared fixture and node:crypto', () => {
    for (const { id, key } of shards.keys) {
      expect(shardKey(id), id).toBe(key);
      expect(createHash('sha256').update(id, 'utf8').digest('hex').slice(0, 2), id).toBe(key);
    }
    expect(shards.keys.map((c) => c.id)).toEqual(expect.arrayContaining(['wd:Q244952#P571', 'test:Caf%C3%A9']));
  });

  it('sha256 matches node:crypto for every length across three blocks', () => {
    for (let n = 0; n <= 200; n++) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 131 + n) & 0xff);
      expect(Buffer.from(sha256(bytes)).toString('hex'), `length ${n}`).toBe(createHash('sha256').update(bytes).digest('hex'));
    }
  });

  it.each(shards.invalid)('%j is not a record ID and throws', (id) => {
    expect(() => shardKey(id)).toThrow(RangeError);
  });
});

describe('border status (D1, design 3.3)', () => {
  it('a Cliopatria row leaves approximate only with a cited statusSource', () => {
    const rows = read<Envelope<'TemporalGeometry'>>('fixtures/valid', 'TemporalGeometry.json').records;
    const override = rows.find((r) => r.provenance.dataset === 'cliopatria' && r.status !== 'approximate')!;
    const doc = (r: unknown) => ({ schemaVersion: 1, kind: 'TemporalGeometry', records: [r] });
    expect(validateDocument(doc(override))).toEqual([]);
    const { statusSource: _dropped, ...withoutSource } = override;
    expect(new Set(validateDocument(doc(withoutSource)).map((e) => e.kind))).toEqual(new Set(['schema']));
  });
});

describe('open intervals (design 3.3)', () => {
  it('an open-ended geometry row validates and has the pinned open key (#23)', () => {
    const ids = read<{ geoOpen: { key: string }[] }>('fixtures', 'ids.json');
    const rows = read<Envelope<'TemporalGeometry'>>('fixtures/valid', 'TemporalGeometry.json').records;
    const open = rows.filter((r) => r.validity.end === undefined);
    expect(open.map((r) => r.id)).toEqual([ids.geoOpen[0]!.key]);
    expect(open[0]!.provenance.rowKey).toMatch(/\|open$/);
    expect(validateDocument({ schemaVersion: 1, kind: 'TemporalGeometry', records: open })).toEqual([]);
    expect(intervalEnd(open[0]!.validity)).toBe(Infinity);
  });

  it('a missing end is ongoing and counts as +∞', () => {
    expect(intervalEnd({ start: 1463 })).toBe(Infinity);
    expect(intervalEnd({ start: 1463, end: 1464 })).toBe(1464);
    expect(toTimeInterval({ start: 1463 })).toEqual({ start: 1463, end: Infinity });
    expect(intervalsIntersect({ start: 1463 }, { start: 3000, end: 3001 })).toBe(true);
    expect(intervalsIntersect({ start: 1463 }, { start: 1000 })).toBe(true);
    expect(intervalsIntersect({ start: 1463 }, { start: 1000, end: 1463 })).toBe(false);
    expect(intervalsIntersect({ start: 1401, end: 1501 }, { start: 1500, end: 1501 })).toBe(true);
    expect(intervalsIntersect({ start: 1401, end: 1501 }, { start: 1501 })).toBe(false);
  });
});

describe('non-finite numbers are rejected', () => {
  // JSON.parse cannot produce them, but validateDocument may get objects built in code.
  const event = read<Envelope<'HistoricalEvent'>>('fixtures/valid', 'HistoricalEvent.json').records[0]!;
  const kinds = (changes: Record<string, unknown>) =>
    new Set(validateDocument({ schemaVersion: 1, kind: 'HistoricalEvent', records: [{ ...event, ...changes }] }).map((e) => e.kind));
  it.each([NaN, Infinity, -Infinity])('%s is reported with the kind of its field', (bad) => {
    expect(kinds({ geometry: { type: 'Point', coordinates: [bad, 45] } })).toContain('coordinate-range');
    expect(kinds({ interval: { start: bad, end: 1464 } })).toContain('interval-order');
    expect(kinds({ interval: { start: 1463, end: bad } })).toContain('interval-order');
    expect(kinds({ minZoom: bad })).toContain('schema');
  });
});

describe('types come from the schemas', () => {
  it('a typed record compiles only with the schema fields', () => {
    const event: HistoricalEvent = read<Envelope<'HistoricalEvent'>>('fixtures/valid', 'HistoricalEvent.json').records[0]!;
    // @ts-expect-error domain is an enum
    const badDomain: HistoricalEvent = { ...event, domain: 'sport' };
    // @ts-expect-error unknown fields are not allowed
    const extra: HistoricalEvent = { ...event, nickname: 'x' };
    const geometry: TemporalGeometry['status'] = 'approximate';
    expect([badDomain.id, extra.id, geometry]).toEqual([event.id, event.id, 'approximate']);
  });
});

describe('text is stored raw (AC-25)', () => {
  const cases = read<{ note: string; input: string; output: string; forbidden: boolean }[]>('fixtures', 'text.json');
  it.each(cases)('$note', ({ input, output, forbidden }) => {
    expect(normalizeText(input)).toBe(output);
    expect(hasForbiddenChars(input)).toBe(forbidden);
    expect(normalizeText(output)).toBe(output);
  });
});

describe('identifiers (AC-21, INV-7)', () => {
  const ids = read<{
    geo: { key: string }[];
    geoOpen: { key: string }[];
    wd: { qid: string; property?: string; id: string }[];
    wdInvalid: { qid: string; property?: string }[];
    local: { id: string }[];
    validIds: string[];
    invalidIds: string[];
  }>('fixtures', 'ids.json');
  const make = (c: { qid: string; property?: string }) => (c.property ? wdPropertyId(c.qid, c.property) : wdId(c.qid));

  it('builds Wikidata IDs and derived event IDs', () => {
    for (const c of ids.wd) expect(make(c)).toBe(c.id);
    for (const c of ids.wdInvalid) expect(() => make(c)).toThrow(RangeError);
  });

  it('accepts the pinned geometry keys by shape only (the pipeline computes them)', () => {
    for (const { key } of ids.geo) expect(isGeoId(key) && isId(key)).toBe(true);
  });

  it('accepts the pinned open geometry keys by shape only (#23)', () => {
    expect(ids.geoOpen.length).toBeGreaterThanOrEqual(4);
    for (const { key } of ids.geoOpen) expect(isGeoId(key) && isId(key)).toBe(true);
  });

  it('accepts the percent-encoded local IDs that the pipeline builds', () => {
    for (const { id } of ids.local) expect(isId(id), id).toBe(true);
  });

  it.each(ids.validIds)('%j is an ID', (id) => expect(isId(id)).toBe(true));
  it.each(ids.invalidIds)('%j is not an ID', (id) => expect(isId(id)).toBe(false));

  it('reports every colliding pair', () => {
    const records = [{ id: 'a:1' }, { id: 'a:2' }, { id: 'a:1' }, {}, { id: 'a:1' }, { id: 'a:2' }];
    expect(findDuplicateIds(records)).toEqual([
      { id: 'a:1', first: 0, second: 2 },
      { id: 'a:1', first: 0, second: 4 },
      { id: 'a:1', first: 2, second: 4 },
      { id: 'a:2', first: 1, second: 5 },
    ]);
    expect(findDuplicateIds([{ id: 'a:1' }, { id: 'a:2' }])).toEqual([]);
  });
});

describe('a merged QID resolves through the redirect map (AC-21)', () => {
  const chain = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`wd:Q${i + 1}`, `wd:Q${i + 2}`]));

  it('follows a chain to its target', () => {
    expect(resolveId('wd:Q1', { 'wd:Q1': 'wd:Q2', 'wd:Q2': 'wd:Q3' })).toBe('wd:Q3');
    expect(resolveId('wd:Q2', { 'wd:Q1': 'wd:Q2' })).toBe('wd:Q2');
  });

  it('returns null on a cycle', () => {
    expect(resolveId('wd:Q1', { 'wd:Q1': 'wd:Q2', 'wd:Q2': 'wd:Q3', 'wd:Q3': 'wd:Q1' })).toBeNull();
    expect(resolveId('wd:Q1', { 'wd:Q1': 'wd:Q1' })).toBeNull();
  });

  it(`stops after ${MAX_REDIRECT_HOPS} hops`, () => {
    expect(resolveId('wd:Q1', chain(MAX_REDIRECT_HOPS))).toBe(`wd:Q${MAX_REDIRECT_HOPS + 1}`);
    expect(resolveId('wd:Q1', chain(MAX_REDIRECT_HOPS + 1))).toBeNull();
  });

  it('returns null when the final ID is not a known record', () => {
    const known = new Set(['wd:Q3']);
    expect(resolveId('wd:Q1', { 'wd:Q1': 'wd:Q3' }, (id) => known.has(id))).toBe('wd:Q3');
    expect(resolveId('wd:Q1', { 'wd:Q1': 'wd:Q2' }, (id) => known.has(id))).toBeNull();
  });

  it('ignores inherited object keys', () => {
    expect(resolveId('toString', {})).toBe('toString');
  });
});

describe('the app entry stays browser-safe', () => {
  /** Bare specifiers the entry may reach, and only through type-only imports (erased from the bundle). */
  const TYPE_ONLY_PACKAGES = new Set(['json-schema-to-ts']);
  const STATIC = /^\s*(import|export)\s+(type\s+)?[^;]*?\bfrom\s*(['"])([^'"]+)\3/gmu;
  const SIDE_EFFECT = /^\s*import\s*(['"])([^'"]+)\1/gmu;
  const DYNAMIC = /\bimport\s*\(\s*(['"])([^'"]+)\1\s*\)/gu;
  const OPAQUE = /\bimport\s*\(\s*[^'"\s)]|\brequire\s*\(/u;

  it('index.ts reaches only local modules and type-only json-schema-to-ts', () => {
    const seen = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const source = readFileSync(file, 'utf8');
      expect(OPAQUE.test(source), `${file} has a computed import or require`).toBe(false);
      const specs: { spec: string; typeOnly: boolean }[] = [
        ...[...source.matchAll(STATIC)].map((m) => ({ spec: m[4]!, typeOnly: Boolean(m[2]) })),
        ...[...source.matchAll(SIDE_EFFECT)].map((m) => ({ spec: m[2]!, typeOnly: false })),
        ...[...source.matchAll(DYNAMIC)].map((m) => ({ spec: m[2]!, typeOnly: false })),
      ];
      for (const { spec, typeOnly } of specs) {
        if (spec.startsWith('.')) {
          visit(resolve(dirname(file), spec.endsWith('.ts') ? spec : `${spec}.ts`));
        } else {
          expect(TYPE_ONLY_PACKAGES.has(spec) && typeOnly, `${file} imports ${spec}`).toBe(true);
        }
      }
    };
    visit(join(here, 'index.ts'));
    expect([...seen].map((f) => f.slice(here.length + 1)).sort()).toEqual(
      ['certainty.ts', 'checks.ts', 'ids.ts', 'index.ts', 'intervals.ts', 'labels.ts', 'regionGrid.ts', 'schemas.ts', 'search.ts', 'shard.ts', 'text.ts', 'types.ts'],
    );
  });

  it('the scanner catches both quote styles, dynamic imports and value imports of allowed packages', () => {
    const probe = `import a from "ajv";\nimport 'node:fs';\nconst m = import("node:crypto");\nimport { FromSchema } from 'json-schema-to-ts';\n`;
    expect([...probe.matchAll(STATIC)].map((m) => [m[4], Boolean(m[2])])).toEqual([['ajv', false], ['json-schema-to-ts', false]]);
    expect([...probe.matchAll(SIDE_EFFECT)].map((m) => m[2])).toEqual(['node:fs']);
    expect([...probe.matchAll(DYNAMIC)].map((m) => m[2])).toEqual(['node:crypto']);
    expect(OPAQUE.test('const x = import(name);')).toBe(true);
  });
});

describe('verify fails loudly without Python', () => {
  it('test:py exits non-zero with the setup instructions when the interpreter is missing', () => {
    const root = resolve(pkg, '../..');
    const out = spawnSync(process.execPath, [join(root, 'scripts', 'test-py.mjs')], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, DIORAMA_PYTHON: join(root, 'no-such-dir', 'python.exe') },
    });
    expect(out.status).toBe(1);
    expect(out.stderr).toContain('test:py FAILED');
    expect(out.stderr).toContain('python -m venv .venv');
    expect(out.stderr).toContain('pip install -r pipeline/requirements.txt');
  });
});
