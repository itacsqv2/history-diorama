import { describe, expect, it } from 'vitest';
import { eraAt, loadEraIndex, parseEraIndex } from './eras';

/** The shape `pipeline/polities/era.py` writes, with the fixtures' empty first era. */
const INDEX = {
  boundaries: [-3399, 0, 1000, 1500],
  eras: [
    { start: 1000, end: 1500, rows: 1004, labels: 'polities/era_1000_1500.labels.json', tiles: 'polities/era_1000_1500.pmtiles' },
    { start: -3399, end: 0, rows: 0, labels: 'polities/era_-3399_0.labels.json' },
    { start: 0, end: 1000, rows: 1, labels: 'polities/era_0_1000.labels.json', tiles: 'polities/era_0_1000.pmtiles' },
  ],
  layer: 'polities',
  maxzoom: 7,
  minzoom: 0,
  row: { ds: 'cliopatria', status: 'approximate', v: 'v0.2.2' },
  source: 'src:cliopatria',
};

describe('polity era index (design 3.6)', () => {
  const index = parseEraIndex(INDEX)!;

  it('reads eras sorted, with paths under /data/', () => {
    expect(index.layer).toBe('polities');
    expect(index.eras.map((e) => e.start)).toEqual([-3399, 0, 1000]);
    expect(index.eras[2].tiles).toBe('/data/polities/era_1000_1500.pmtiles');
    expect(index.eras[2].labels).toBe('/data/polities/era_1000_1500.labels.json');
  });

  it('reads the fields every row shares (#107)', () => {
    expect(index.row).toEqual({ status: 'approximate', ds: 'cliopatria', v: 'v0.2.2' });
  });

  it.each([
    ['missing', undefined],
    ['without a version', { ds: 'cliopatria', status: 'approximate' }],
    ['with an empty status', { ds: 'cliopatria', status: '', v: 'v0.2.2' }],
  ])('keeps the borders when the shared row fields are %s, with no fields for the panel', (_, row) => {
    const parsed = parseEraIndex({ ...INDEX, row });
    expect(parsed?.eras).toHaveLength(3);
    expect(parsed?.row).toBeNull();
  });

  it('keeps an empty era without tiles', () => {
    expect(index.eras[0]).toMatchObject({ rows: 0, tiles: null });
  });

  it('picks the era whose [start, end) holds the year', () => {
    expect(eraAt(index, 1450)?.start).toBe(1000);
    expect(eraAt(index, 1000)?.start).toBe(1000);
    expect(eraAt(index, 999.99)?.start).toBe(0);
    expect(eraAt(index, -0.5)?.start).toBe(-3399); // 1 BCE is 0, -0.5 is in year -1
    expect(eraAt(index, 1500)).toBeNull();
    expect(eraAt(index, -5000)).toBeNull();
  });

  it.each([
    ['not an object', 5],
    ['no layer', { eras: [] }],
    ['an absolute path', { ...INDEX, eras: [{ start: 0, end: 1, rows: 1, labels: '/etc/x.json' }] }],
    ['a parent segment', { ...INDEX, eras: [{ start: 0, end: 1, rows: 1, labels: 'a/../../x.json' }] }],
    ['a URL', { ...INDEX, eras: [{ start: 0, end: 1, rows: 1, labels: 'x', tiles: 'https://e.com/x.pmtiles' }] }],
    ['start after end', { ...INDEX, eras: [{ start: 2, end: 1, rows: 1, labels: 'x.json' }] }],
  ])('rejects %s', (_, doc) => {
    expect(parseEraIndex(doc)).toBeNull();
  });

  it('loadEraIndex rejects on an HTTP error and on a wrong shape', async () => {
    const respond = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
    await expect(loadEraIndex('/x', respond(404, {}) as typeof fetch)).rejects.toThrow('HTTP 404');
    await expect(loadEraIndex('/x', respond(200, []) as typeof fetch)).rejects.toThrow('not a polity era index');
    await expect(loadEraIndex('/x', respond(200, INDEX) as typeof fetch)).resolves.toMatchObject({ layer: 'polities' });
  });
});
