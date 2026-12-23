import { describe, expect, it } from 'vitest';
import { catalogues, markup } from '../panels/testing';
import { DEFAULT_LAYERS, MAP_LAYER_IDS } from '../state/layers';
import { LayersMenu } from './Layers';

/** #62: the menu lists the four layers with a checkbox each, then "Verified only" (#156), in both languages, closed at first. */
describe('layer menu', () => {
  const toggle = () => {};

  for (const lang of ['en', 'it'] as const) {
    it(`lists borders, events, places and the modern reference, all on, in ${lang}`, () => {
      const c = catalogues[lang] as Record<string, string>;
      const html = markup(lang, <LayersMenu layers={DEFAULT_LAYERS} onToggle={toggle} onGuide={() => {}} />);
      expect(html).toMatch(/<button type="button" class="topbar-button" aria-expanded="false" aria-controls="([^"]+)"[^>]*>/);
      expect(html).toContain(`<span class="layers-text">${c['layers.open']}</span></button>`);
      expect(html).toMatch(/<svg class="layers-icon"[^>]*aria-hidden="true"/);
      expect(html).toMatch(/<fieldset id="[^"]+" class="layers-menu" hidden=""/);
      expect(html).toContain(`<legend>${c['layers.label']}</legend>`);
      for (const id of MAP_LAYER_IDS.filter((l) => l !== 'life' && l !== 'flows' && l !== 'roads')) {
        expect(html).toContain(`<input type="checkbox" data-testid="layer-${id}" checked=""/>${c[`layers.${id}`]}`);
      }
      // The fossil layer is off by default, and its checkbox is described by the line saying where it applies (#203).
      const life = html.match(/<p id="([^"]+)" class="layers-hint" data-testid="layer-life-hint">([^<]+)<\/p>/);
      expect(life?.[2]).toBe(c['layers.lifeHint']);
      expect(html).toContain(`<input type="checkbox" data-testid="layer-life" aria-describedby="${life?.[1]}"/>${c['layers.life']}`);
      // The voyage layer is off by default (#270).
      expect(html).toContain(`<input type="checkbox" data-testid="layer-flows"/>${c['layers.flows']}`);
      // The Roman roads are off by default, under the voyages (#270 PR 3).
      expect(html).toContain(`<input type="checkbox" data-testid="layer-roads"/>${c['layers.roads']}`);
      expect(html.indexOf('layer-flows')).toBeLessThan(html.indexOf('layer-roads'));
      // "Verified only" is off, and its checkbox is described by the line saying what it keeps.
      const hint = html.match(/<p id="([^"]+)" class="layers-hint" data-testid="layer-verified-hint">([^<]+)<\/p>/);
      expect(hint?.[2]).toBe(c['layers.verifiedHint']);
      expect(html).toContain(`<input type="checkbox" data-testid="layer-verified" aria-describedby="${hint?.[1]}"/>${c['layers.verified']}`);
    });
  }

  it('shows a turned-off layer unchecked', () => {
    const html = markup('en', <LayersMenu layers={{ ...DEFAULT_LAYERS, events: false }} onToggle={toggle} onGuide={() => {}} />);
    expect(html).toContain('<input type="checkbox" data-testid="layer-events"/>Events');
    expect(html).toContain('<input type="checkbox" data-testid="layer-borders" checked=""/>Borders');
  });

  it('shows "Verified only" checked when it is on (#156)', () => {
    const html = markup('en', <LayersMenu layers={{ ...DEFAULT_LAYERS, verified: true }} onToggle={toggle} onGuide={() => {}} />);
    expect(html).toMatch(/<input type="checkbox" data-testid="layer-verified" aria-describedby="[^"]+" checked=""\/>Verified only/);
  });
});
