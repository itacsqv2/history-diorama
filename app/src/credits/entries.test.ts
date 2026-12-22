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

  it('says what each dataset is used for, in artifact order, with its notes last (#157)', () => {
    const [clio, naturalEarth, wikidata] = parseSources(withoutCitation);
    const noaa = { ...naturalEarth, id: 'src:noaa-ncei-earthquakes', title: 'NCEI/WDS Global Significant Earthquake Database' };
    const uses = Object.fromEntries(creditEntries([clio, naturalEarth, wikidata, noaa]).datasets.map((d) => [d.id, d.uses]));
    expect(uses).toEqual({
      'src:cliopatria': ['credits.artifact.borders', 'credits.artifact.details', 'credits.artifact.search'],
      'src:naturalearth': ['credits.artifact.basemap', 'credits.artifact.regions'],
      'src:wikidata': ['credits.artifact.borders', 'credits.artifact.events', 'credits.artifact.details',
        'credits.artifact.search', 'credits.artifact.places', 'credits.artifact.redirects', 'credits.artifact.journeys', 'credits.artifact.life', 'credits.note.wikipediaRevisions'],
      'src:noaa-ncei-earthquakes': ['credits.artifact.events', 'credits.artifact.details', 'credits.artifact.search',
        'credits.artifact.redirects'],
    });
    // A dataset the inventory does not list is still shown, without a use line.
    expect(creditEntries([{ ...clio, id: 'src:other' }]).datasets[0].uses).toBeUndefined();
  });

  it('credits the Met and Cleveland for the clothing pictures, with the scaled-copy note (#280)', () => {
    const [clio] = parseSources(withoutCitation);
    const museum = (id: string, title: string) => ({ ...clio, id, title, license: 'CC0-1.0', changes: ['object_images_resized' as const] });
    const { datasets } = creditEntries([museum('src:met-open-access', 'The Metropolitan Museum of Art'), museum('src:cleveland-open-access', 'The Cleveland Museum of Art')]);
    expect(datasets.map((d) => [d.id, d.uses])).toEqual([
      ['src:met-open-access', ['credits.artifact.dress']],
      ['src:cleveland-open-access', ['credits.artifact.dress']],
    ]);
    expect(datasets.every((d) => d.changes?.includes('object_images_resized'))).toBe(true);
    for (const catalogue of [en, itCatalogue] as Record<string, string>[]) {
      expect(catalogue['credits.artifact.dress']).toBeTruthy();
      expect(catalogue['credits.change.object_images_resized']).toMatch(/960/);
    }
  });

  it('lists the curated ranking signals from the inventory, even without sources.json (#157)', () => {
    const { signals } = creditEntries([]);
    expect(signals.map((s) => s.id)).toEqual(['signal:P1343', 'signal:P1435', 'signal:noaa-significant']);
    expect(signals.map((s) => s.name)).toEqual(['described by source (P1343)', 'heritage designation (P1435)',
      'NCEI/WDS Global Significant Earthquake Database']);
    expect(signals[0].licence).toEqual({ name: 'CC0 1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' });
    expect(signals[2].licence.url).toBe(
      'https://www.ncei.noaa.gov/sites/default/files/2023-12/NCEI%20PD-10-2-02%20-%20Open%20Data%20Policy%20Signed.pdf');
    expect(signals.map((s) => [s.via, s.how])).toEqual([
      ['Wikidata', 'credits.signal.P1343'], ['Wikidata', 'credits.signal.P1435'],
      ['NOAA National Centers for Environmental Information', 'credits.signal.noaa-significant']]);
    expect(signals.every((s) => s.attribution === undefined && s.uses === undefined && s.url?.startsWith('https://'))).toBe(true);
  });

  it('has a key in both catalogues for every artifact, note and signal of the inventory (#157)', () => {
    const keys = [
      ...INVENTORY.artifacts.map((a) => `credits.artifact.${a.id}`),
      ...INVENTORY.datasets.flatMap((d) => (d.notes ?? []).map((code) => `credits.note.${code}`)),
      ...INVENTORY.signals.map((s) => `credits.signal.${s.id}`),
      'credits.uses', 'credits.signals', 'credits.signalsIntro', 'credits.via', 'credits.how',
    ];
    expect(keys.length).toBeGreaterThan(12);
    for (const [lang, catalogue] of [['en', en], ['it', itCatalogue]] as const) {
      expect(keys.filter((key) => !(key in catalogue)), `${lang}.json`).toEqual([]);
    }
  });

  it('names Cliopatria with its licence, and NOAA NCEI, in the compact map line of both languages (#157)', () => {
    for (const catalogue of [en, itCatalogue]) {
      expect(catalogue['attribution.compact']).toContain('Cliopatria (CC BY 4.0)');
      expect(catalogue['attribution.compact']).toContain('NOAA NCEI');
    }
  });
});
