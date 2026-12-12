import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../i18n/en.json';
import itCatalogue from '../i18n/it.json';
import withCitation from './fixtures/sources-with-citation.json';
import { CHANGE_CODES, creditEntries, INVENTORY, loadSources, parseSources, safeUrl } from './entries';

/** Issue #14, AC-15: the credits view model. */

const withoutCitation = {
  ...withCitation,
  records: withCitation.records.map(({ citation: _drop, ...r }: { citation?: string }) => r),
};

describe('credits (AC-15)', () => {
  it('lists every dataset of sources.json with its licence link, attribution and change codes', () => {
    const { datasets } = creditEntries(parseSources(withoutCitation));
    expect(datasets.map((d) => d.id)).toEqual(['src:cliopatria', 'src:naturalearth', 'src:wikidata']);
    const clio = datasets[0];
    expect(clio.name).toBe('Cliopatria, Seshat Global History Databank');
    expect(clio.licence).toEqual({ name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' });
    expect(clio.url).toBe('https://github.com/Seshat-Global-History-Databank/cliopatria/tree/v0.2.2');
    expect(clio.attribution).toContain('Creative Commons Attribution 4.0');
    expect(clio.changes).toEqual(withCitation.records[0].changes);
    expect(clio.modified).toBeUndefined();
    expect(datasets[1].licence.name).toBe('Public domain');
    expect(datasets[2].licence.name).toBe('CC0 1.0');
  });

  it('shows the citation when sources.json has one (#29) and none when it has not', () => {
    const cited = creditEntries(parseSources(withCitation)).datasets;
    expect(cited[0].citation).toBe('Bennett et al. (2025), Scientific Data 12, 247, https://doi.org/10.1038/s41597-025-04516-9');
    expect(cited.slice(1).map((d) => d.citation)).toEqual([undefined, undefined]);
    expect(creditEntries(parseSources(withoutCitation)).datasets.map((d) => d.citation)).toEqual([undefined, undefined, undefined]);
  });

  it('has a credits.change key in both catalogues for every Source.changes code of the schema (#34)', () => {
    const schema = JSON.parse(readFileSync(join(import.meta.dirname, '../../../packages/schema/json/Source.schema.json'), 'utf8'));
    const codes: string[] = schema.properties.changes.items.enum;
    expect(codes.length).toBeGreaterThan(0);
    expect([...CHANGE_CODES]).toEqual(codes);
    for (const [lang, catalogue] of [['en', en], ['it', itCatalogue]] as const) {
      const missing = codes.filter((code) => !(`credits.change.${code}` in catalogue));
      expect(missing, `${lang}.json`).toEqual([]);
    }
  });

  it('drops unknown and repeated codes, and falls back to the legacy modified note only without known codes (#34)', () => {
    const [record] = withoutCitation.records;
    const legacy = { ...record, modified: 'Legacy note', changes: undefined };
    const parse = (r: object) => creditEntries(parseSources({ kind: 'Source', records: [r] })).datasets[0];
    expect(parse({ ...record, modified: 'Legacy note', changes: ['reprojected', 'tiled', 'tiled', 7] })).toMatchObject({
      changes: ['tiled'],
      modified: undefined,
    });
    expect(parse(legacy)).toMatchObject({ changes: undefined, modified: 'Legacy note' });
    expect(parse({ ...legacy, changes: ['reprojected'] })).toMatchObject({ changes: undefined, modified: 'Legacy note' });
    expect(parse({ ...legacy, changes: 'tiled' })).toMatchObject({ changes: undefined, modified: 'Legacy note' });
    expect(parse({ ...record, changes: [] })).toMatchObject({ changes: undefined, modified: undefined });
  });

  it('lists the shipped fonts and leaves planned entries out', () => {
    const { fonts } = creditEntries([]);
    expect(fonts.map((f) => f.name)).toEqual(['Cormorant Garamond', 'Inter']);
    expect(fonts.every((f) => f.licence.name === 'SIL Open Font License 1.1' && f.licence.url)).toBe(true);
    expect(fonts.map((f) => f.id)).not.toContain('font:noto-sans-glyphs');
    expect(INVENTORY.fonts.some((f) => f.status === 'planned')).toBe(true);
  });

  it('shows an unknown licence by its ID without a link, and drops links that are not https', () => {
    const [record] = parseSources(withoutCitation);
    const [entry] = creditEntries([{ ...record, license: 'LicenseRef-Unknown', url: 'javascript:alert(1)' }]).datasets;
    expect(entry.licence).toEqual({ name: 'LicenseRef-Unknown' });
    expect(entry.url).toBeUndefined();
    expect(safeUrl('http://example.org/')).toBeUndefined();
    expect(safeUrl('https://example.org/x')).toBe('https://example.org/x');
    expect(safeUrl(42)).toBeUndefined();
  });

  it('links a public-domain source to its own terms when the inventory names them (#52)', () => {
    const [, naturalEarth] = parseSources(withoutCitation);
    const noaa = { ...naturalEarth, id: 'src:noaa-ncei-earthquakes', title: 'NCEI/WDS Global Significant Earthquake Database' };
    const [ne, eq] = creditEntries([naturalEarth, noaa]).datasets;
    expect(ne.licence).toEqual({ name: 'Public domain', url: 'https://www.naturalearthdata.com/about/terms-of-use/' });
    expect(eq.licence).toEqual({
      name: 'Public domain',
      url: 'https://www.ncei.noaa.gov/sites/default/files/2023-12/NCEI%20PD-10-2-02%20-%20Open%20Data%20Policy%20Signed.pdf',
    });
  });

  it('credits an OpenStreetMap extract with the ODbL 1.0 link and the area_extract text in EN and IT (#61, pending owner confirmation)', () => {
    // A record shaped as PR A's lock entry will be; no such record ships until the owner confirms the licence handling.
    const [record] = parseSources({
      kind: 'Source',
      records: [{
        id: 'src:osm-protomaps',
        title: 'OpenStreetMap, Protomaps basemap extract (Milan metropolitan area)',
        url: 'https://build.protomaps.com/20261211.pmtiles',
        license: 'ODbL-1.0',
        attribution: '© OpenStreetMap contributors',
        version: '20261211',
        changes: ['area_extract'],
      }],
    });
    const [osm] = creditEntries([record]).datasets;
    expect(osm.licence).toEqual({ name: 'ODbL 1.0', url: 'https://opendatacommons.org/licenses/odbl/1-0/' });
    expect(osm.attribution).toBe('© OpenStreetMap contributors');
    expect(osm.changes).toEqual(['area_extract']);
    expect(en['credits.change.area_extract']).toBe('Cut to one area and a range of zoom levels; the tiles are otherwise unchanged.');
    expect(itCatalogue['credits.change.area_extract']).toBe(
      "Ritagliato a un'area e a un intervallo di livelli di zoom; per il resto le tessere sono invariate.",
    );
    expect(INVENTORY.datasets.map((d) => d.id)).not.toContain('src:osm-protomaps');
  });

  it('rejects a document that is not a Source document or has a record without a required field', () => {
    expect(() => parseSources(null)).toThrow();
    expect(() => parseSources({ kind: 'Media', records: [] })).toThrow(/not a Source document/);
    const [record] = withoutCitation.records;
    expect(() => parseSources({ kind: 'Source', records: [{ ...record, attribution: ' ' }] })).toThrow(/attribution/);
  });

  it('loadSources rejects on an HTTP error and parses a good response', async () => {
    const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
    await expect(loadSources('/x', reply(404, {}))).rejects.toThrow(/404/);
    await expect(loadSources('/x', reply(200, withCitation))).resolves.toHaveLength(3);
  });
});
