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
});
