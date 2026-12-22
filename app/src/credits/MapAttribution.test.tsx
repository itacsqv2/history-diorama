import { describe, expect, it } from 'vitest';
import { markup } from '../panels/testing';
import { MapAttribution, ODBL_URL, OSM_ATTRIBUTION, OSM_COPYRIGHT_URL } from './MapAttribution';

/** #61 map PR B: OpenStreetMap is credited on the map only while the modern reference shows (ODbL 1.0, 4.3). */
describe('map attribution', () => {
  const open = () => {};

  it('names no OpenStreetMap data while the reference does not show', () => {
    for (const lang of ['en', 'it'] as const) {
      const html = markup(lang, <MapAttribution reference={false} onOpen={open} />);
      expect(html).not.toMatch(/OpenStreetMap|ODbL|attribution-reference/);
    }
  });

  it('credits OpenStreetMap contributors and ODbL, each linked, while it shows', () => {
    const html = markup('en', <MapAttribution reference onOpen={open} />);
    expect(html).toContain(
      `<span data-testid="attribution-reference">Modern reference: <a href="${OSM_COPYRIGHT_URL}" target="_blank" rel="noopener noreferrer" lang="en">${OSM_ATTRIBUTION}</a>` +
        ` (<a href="${ODBL_URL}" target="_blank" rel="noopener noreferrer" lang="en">ODbL</a>)</span>`,
    );
    expect(OSM_COPYRIGHT_URL).toBe('https://www.openstreetmap.org/copyright');
    expect(ODBL_URL).toBe('https://opendatacommons.org/licenses/odbl/1-0/');
    expect(OSM_ATTRIBUTION).toBe('© OpenStreetMap contributors');
  });

  it('translates the label and keeps the attribution word for word in Italian', () => {
    const html = markup('it', <MapAttribution reference onOpen={open} />);
    expect(html).toContain('Riferimento moderno: <a href="https://www.openstreetmap.org/copyright"');
    expect(html).toContain('>© OpenStreetMap contributors</a>');
  });

  it('names Itiner-e (CC BY 4.0) only while the Roman roads are on the map (#270 PR 3)', () => {
    expect(markup('en', <MapAttribution reference={false} onOpen={open} />)).not.toContain('Itiner-e');
    const en = markup('en', <MapAttribution reference={false} onOpen={open} roads />);
    expect(en).toContain('data-testid="attribution-roads">Roman roads: Itiner-e (CC BY 4.0)<');
    expect(en).toContain('Cliopatria');
    expect(markup('it', <MapAttribution reference={false} onOpen={open} roads />)).toContain('>Strade romane: Itiner-e (CC BY 4.0)<');
  });

  it('names Cliopatria in the political view, and the plate model alone beside a paleogeography slice (#201, CC BY)', () => {
    const political = markup('en', <MapAttribution reference={false} onOpen={open} />);
    expect(political).toContain('Data: Cliopatria (CC BY 4.0), Natural Earth, Wikidata, NOAA NCEI');
    const paleo = markup('en', <MapAttribution reference={false} onOpen={open} credit={{ kind: 'paleo', model: 'Merdith et al. 2021', fossils: false }} />);
    expect(paleo).toContain('Data: Merdith et al. 2021 (CC BY 4.0)');
    expect(paleo).not.toContain('Paleobiology');
    expect(paleo).not.toContain('Cliopatria');
    const italian = markup('it', <MapAttribution reference={false} onOpen={open} credit={{ kind: 'paleo', model: 'Müller et al. 2019', fossils: false }} />);
    expect(italian).toContain('Dati: Müller et al. 2019 (CC BY 4.0)');
    expect(italian).not.toContain('Cliopatria');
  });

  it('names the Paleobiology Database (CC0) beside the plate model while fossil cells are drawn (#203)', () => {
    const en = markup('en', <MapAttribution reference={false} onOpen={open} credit={{ kind: 'paleo', model: 'Müller et al. 2019', fossils: true }} />);
    expect(en).toContain('Data: Müller et al. 2019 (CC BY 4.0); fossils: Paleobiology Database (CC0)');
    const it = markup('it', <MapAttribution reference={false} onOpen={open} credit={{ kind: 'paleo', model: 'Müller et al. 2019', fossils: true }} />);
    expect(it).toContain('Dati: Müller et al. 2019 (CC BY 4.0); fossili: Paleobiology Database (CC0)');
  });

  it('names no data beside the schematic sphere, and keeps the credits button', () => {
    for (const lang of ['en', 'it'] as const) {
      const html = markup(lang, <MapAttribution reference={false} onOpen={open} credit={{ kind: 'none' }} />);
      expect(html).not.toContain('attribution-data');
      expect(html).not.toMatch(/Cliopatria|Natural Earth|CC BY/);
      expect(html).toContain('<button');
    }
  });

  it('drops Cliopatria where no polity is drawn, and keeps the other data', () => {
    for (const [lang, line] of [['en', 'Data: Natural Earth, Wikidata, NOAA NCEI'], ['it', 'Dati: Natural Earth, Wikidata, NOAA NCEI']] as const) {
      const html = markup(lang, <MapAttribution reference={false} onOpen={open} credit={{ kind: 'noBorders' }} />);
      expect(html).toContain(line);
      expect(html).not.toContain('Cliopatria');
    }
  });
});
