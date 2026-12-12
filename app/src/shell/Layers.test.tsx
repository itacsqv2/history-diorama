import { describe, expect, it } from 'vitest';
import { catalogues, markup } from '../panels/testing';
import { DEFAULT_LAYERS, LAYER_IDS } from '../state/layers';
import { LayersMenu } from './Layers';

/** #62: the menu lists the four layers with a checkbox each, in both languages, closed at first. */
describe('layer menu', () => {
  const toggle = () => {};

  for (const lang of ['en', 'it'] as const) {
    it(`lists borders, events, places and the modern reference, all on, in ${lang}`, () => {
      const c = catalogues[lang] as Record<string, string>;
      const html = markup(lang, <LayersMenu layers={DEFAULT_LAYERS} onToggle={toggle} />);
      expect(html).toMatch(/<button type="button" class="topbar-button" aria-expanded="false" aria-controls="([^"]+)"[^>]*>/);
      expect(html).toContain(`<span class="layers-text">${c['layers.open']}</span></button>`);
      expect(html).toMatch(/<svg class="layers-icon"[^>]*aria-hidden="true"/);
      expect(html).toMatch(/<fieldset id="[^"]+" class="layers-menu" hidden=""/);
      expect(html).toContain(`<legend>${c['layers.label']}</legend>`);
      for (const id of LAYER_IDS) {
        expect(html).toContain(`<input type="checkbox" data-testid="layer-${id}" checked=""/>${c[`layers.${id}`]}`);
      }
    });
  }

  it('shows a turned-off layer unchecked', () => {
    const html = markup('en', <LayersMenu layers={{ ...DEFAULT_LAYERS, events: false }} onToggle={toggle} />);
    expect(html).toContain('<input type="checkbox" data-testid="layer-events"/>Events');
    expect(html).toContain('<input type="checkbox" data-testid="layer-borders" checked=""/>Borders');
  });
});
