import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../i18n/en.json';
import { catalogues, markup } from '../panels/testing';
import { Legend, MapLoading } from './MapArea';

describe('MapLoading: where a map will be (#158)', () => {
  it.each(['en', 'it'] as const)('says so in a status (%s)', (lang) => {
    const html = markup(lang, <MapLoading />);
    expect(html).toContain('role="status"');
    expect(html).toContain(catalogues[lang]['map.loading']);
  });
});

describe('the flows in the legend (#270)', () => {
  beforeEach(() => void vi.stubGlobal('window', { ...globalThis.window, matchMedia: () => ({ matches: true }) }));
  afterEach(() => vi.unstubAllGlobals());
  const legend = (flows: boolean, foundations: boolean, trade = false) =>
    markup('en', <Legend borders={false} reference={false} renderer="political" fossils={false} flows={flows} foundations={foundations} trade={trade} roads={false} />);

  it('names the voyages alone when the loaded file holds no foundation', () => {
    const html = legend(true, false);
    expect(html).toContain(en['legend.flows']);
    expect(html).not.toContain('legend-foundations');
  });

  it('names the daughter houses when the file holds one, and neither line with the layer off', () => {
    expect(legend(true, true)).toContain(en['legend.foundations']);
    const off = legend(false, true);
    expect(off).not.toContain('legend-foundations');
    expect(off).not.toContain('legend-flows');
  });

  it('names the Dutch East India voyages only when the file holds one and the layer is on', () => {
    expect(legend(true, true, true)).toContain(en['legend.trade']);
    expect(legend(true, true)).not.toContain('legend-trade');
    expect(legend(false, true, true)).not.toContain('legend-trade');
  });
});
