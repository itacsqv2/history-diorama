import { describe, expect, it } from 'vitest';
import { catalogues, markup } from '../panels/testing';
import { MapLoading } from './MapArea';

describe('MapLoading: where a map will be (#158)', () => {
  it.each(['en', 'it'] as const)('says so in a status (%s)', (lang) => {
    const html = markup(lang, <MapLoading />);
    expect(html).toContain('role="status"');
    expect(html).toContain(catalogues[lang]['map.loading']);
  });
});
