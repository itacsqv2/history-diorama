import { afterEach, describe, expect, it } from 'vitest';
import { HISTORY_START, PRESENT } from '@diorama/time';
import { reportDeepFossils, type DeepFossils } from '../../data/deepTime';
import { catalogues, markup } from '../testing';
import { DeepTime, isDeepTime } from './DeepTime';
import { HandleArea } from './Lists';

/** #272: the panel before 3400 BCE. `react-dom/server` runs no effect, so the geologic ladder (loaded in an effect) is proven in the browser (`app/e2e/deeptime.spec.ts`). */

const ma = (n: number) => PRESENT - n * 1e6;
const SPAN = 20e6;
const FOSSILS: DeepFossils = { stage: { name: 'Telychian', bAge: 438.5, tAge: 433.4 }, occurrences: 511, cells: 10, classes: [1, 3, 4, 2, 0] };
const show = (lang: 'en' | 'it', t: number, life: boolean) => markup(lang, <DeepTime t={t} span={SPAN} life={life} onFossils={() => {}} />);

describe('isDeepTime: the switch between this panel and the two lists', () => {
  it('is false from 3400 BCE on and true just before it', () => {
    expect(isDeepTime(HISTORY_START)).toBe(false);
    expect(isDeepTime(HISTORY_START + 1e-6)).toBe(false);
    expect(isDeepTime(HISTORY_START - 1e-6)).toBe(true);
    expect(isDeepTime(1500)).toBe(false);
    expect(isDeepTime(PRESENT)).toBe(false);
  });

  it('is true in every deep view: prehistory, the paleo slices, the plain sphere and the cosmos', () => {
    for (const t of [HISTORY_START - 1, PRESENT - 299e3, ma(10), ma(270), ma(900), ma(2000), ma(4400), ma(10e3)]) expect(isDeepTime(t)).toBe(true);
  });
});

describe('the deep-time panel', () => {
  afterEach(() => reportDeepFossils(null));
  const REGION_WORDS = Object.entries(catalogues.en).filter(([k]) => k.startsWith('region.'));

  for (const lang of ['en', 'it'] as const) {
    const c = catalogues[lang];

    it(`shows the stage, the numbers and a bar per count class with the layer on, and no region (${lang})`, () => {
      reportDeepFossils(FOSSILS);
      const html = show(lang, ma(270), true);
      expect(html).toContain('<span lang="en">Telychian</span>');
      expect(html).toContain('data-testid="deep-occurrences">511<');
      expect(html).toContain('data-testid="deep-cells">10<');
      expect(html.split('data-testid="deep-bar"').length - 1).toBe(5);
      expect(html).toContain('width:100%');
      expect(html).not.toContain('deep-show-fossils');
      for (const [key] of REGION_WORDS) expect(html).not.toContain(c[key as keyof typeof c]);
      expect(html).not.toContain('list-row');
    });

    it(`offers one "Show fossils" button with the layer off, inside the last 538.8 million years only (${lang})`, () => {
      expect(show(lang, ma(66), false)).toContain(`data-testid="deep-show-fossils">${c['panel.deep.showFossils']}</button>`);
      expect(show(lang, ma(66), false)).not.toContain('deep-fossils"');
      expect(show(lang, ma(600), false)).not.toContain('deep-show-fossils');
      expect(show(lang, ma(2000), false)).not.toContain('deep-show-fossils');
    });

    it(`says "reconstruction" with its badge for a model's drawing only, with no sentence (${lang})`, () => {
      const html = show(lang, ma(270), false);
      expect(html).toContain(`data-certainty="reconstruction"`);
      expect(html).toContain(c['certainty.reconstruction']);
      expect(html).toContain('<svg');
      for (const t of [HISTORY_START - 1, ma(2000), ma(10e3)]) expect(show(lang, t, false)).not.toContain('deep-certainty');
    });

    it(`holds the era chip while the scale has not loaded, and never the old sentences (${lang})`, () => {
      const html = show(lang, ma(10e3), true);
      expect(html).toContain(`>${c['era.cosmos']}</span>`);
      expect(html).not.toContain('deep-fossils"');
      expect(html).not.toContain(c['map.prehistory.note']);
    });
  }

  it('shows no fossil numbers outside the paleogeography range, even if the map reported some', () => {
    reportDeepFossils(FOSSILS);
    expect(show('en', ma(2000), true)).not.toContain('deep-fossils"');
    expect(show('en', HISTORY_START - 1, true)).not.toContain('deep-fossils"');
  });

  it('shows no area on the handle in deep time, whatever the last reply said', () => {
    expect(markup('en', <HandleArea eventsOn deep />)).not.toContain('panel-area');
  });
});
