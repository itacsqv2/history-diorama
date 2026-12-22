import { describe, expect, it } from 'vitest';
import valid from '../../../../packages/schema/fixtures/files/valid/DressShard.json' with { type: 'json' };
import e2e from '../../../e2e/fixtures/dress/europe-1500-1800.json' with { type: 'json' };
import { dressEra, parseDress, thumbSize, MIN_ITEMS } from './shard';

/** #280: the app's guard for a clothing shard, on the shared valid fixture, the e2e shard and one change at a time. */

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
type Doc = { items: Array<Record<string, unknown>> } & Record<string, unknown>;
const shard = (): Doc => clone(e2e) as unknown as Doc;
const parse = (doc: unknown) => parseDress(doc, 'europe', '1500-1800');

describe('dressEra', () => {
  it.each([
    [-3000, 'before-0'], [-1, 'before-0'], [0, '0-1000'], [999, '0-1000'], [1000, '1000-1500'], [1499, '1000-1500'],
    [1500, '1500-1800'], [1799, '1500-1800'], [1800, '1800-on'], [2026, '1800-on'],
  ])('puts %i in %s', (year, era) => {
    expect(dressEra(year)).toBe(era);
  });
});

describe('parseDress', () => {
  it('accepts the shared valid fixture and the e2e shard', () => {
    expect(parseDress(valid.document, 'europe', '1500-1800')?.items).toHaveLength(3);
    const got = parse(e2e);
    expect(got?.items.map((i) => i.id)).toEqual(['cleveland:2001', 'cleveland:2002', 'met:1001', 'met:1002']);
    expect(got?.eligible).toBe(4210);
    expect(got?.items[0]).toMatchObject({ certainty: 'artefact', maker: 'Fixture Workshop', licenseName: 'CC0 1.0', date: 'ca. 1600' });
    expect(got?.items[1]!.maker).toBeNull();
  });

  it('is not the file asked for when the region or the era differ', () => {
    expect(parseDress(e2e, 'oceania', '1500-1800')).toBeNull();
    expect(parseDress(e2e, 'europe', '1800-on')).toBeNull();
  });

  it('shows nothing under 3 good items', () => {
    const doc = shard();
    doc.items = doc.items.slice(0, MIN_ITEMS - 1);
    expect(parse(doc)).toBeNull();
    const bad = shard();
    bad.items[0]!.objectUrl = 'http://clevelandart.org/art/1';
    bad.items[1]!.title = '';
    expect(parse(bad)).toBeNull(); // 2 good items left
  });

  it.each([
    ['an http museum link', { objectUrl: 'http://www.metmuseum.org/art/collection/search/1001' }],
    ['a link to another host', { objectUrl: 'https://example.org/art/collection/search/1001' }],
    ['the other museum\'s host', { objectUrl: 'https://clevelandart.org/art/1001' }],
    ['a javascript link', { objectUrl: 'javascript:alert(1)' }],
    ['a non-commercial licence', { license: 'CC-BY-NC-4.0', licenseUrl: 'https://creativecommons.org/licenses/by-nc/4.0/' }],
    ['CC BY, which the pipeline never admits here', { license: 'CC-BY-4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/' }],
    ['a licence page that is not the licence\'s', { licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/' }],
    ['an image of another object', { image: 'img/met-9-960.webp' }],
    ['a thumbnail path that climbs out', { thumb: 'img/../../x-240.webp' }],
    ['an image on another host', { image: 'https://example.org/met-1001-960.webp' }],
    ['a certainty the app does not know', { certainty: 'guess' }],
    ['an empty title', { title: ' ' }],
    ['a width over 960', { width: 1200 }],
    ['an empty maker', { maker: '' }],
  ])('leaves out an item with %s', (_name, change) => {
    const doc = shard();
    Object.assign(doc.items[2]!, change);
    expect(parse(doc)?.items.map((i) => i.id)).toEqual(['cleveland:2001', 'cleveland:2002', 'met:1002']);
  });

  it('keeps a public-domain item with its own page and leaves out a duplicate id', () => {
    const doc = shard();
    Object.assign(doc.items[3]!, { license: 'LicenseRef-PublicDomain', licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/' });
    doc.items.push(clone(doc.items[0]!));
    const got = parse(doc);
    expect(got?.items).toHaveLength(4);
    expect(got?.items[3]).toMatchObject({ licenseName: 'Public domain' });
  });

  it('falls back when eligible is not a sane count, and rejects non-objects', () => {
    const doc = shard();
    doc.eligible = 1;
    expect(parse(doc)?.eligible).toBe(4);
    expect(parse(null)).toBeNull();
    expect(parse('x')).toBeNull();
    expect(parse([])).toBeNull();
    expect(parse({ ...shard(), schemaVersion: 2 })).toBeNull();
  });
});

describe('thumbSize', () => {
  it('scales the longer side to 240 and keeps the shape', () => {
    expect(thumbSize(640, 960)).toEqual({ width: 160, height: 240 });
    expect(thumbSize(960, 720)).toEqual({ width: 240, height: 180 });
    expect(thumbSize(1, 960)).toEqual({ width: 1, height: 240 });
  });
});
