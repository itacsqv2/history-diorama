import { afterEach, describe, expect, it } from 'vitest';
import { HISTORY_START, PRESENT } from '@diorama/time';
import { reportDeepCard } from '../../data/deepTime';
import { catalogues, markup } from '../testing';
import { DeepTime, isDeepTime } from './DeepTime';
import { HandleArea } from './Lists';

/** #272: the panel before 3400 BCE. The browser proves the whole path at 270 Ma (`app/e2e/deeptime.spec.ts`). */

const ma = (n: number) => PRESENT - n * 1e6;
/** What `renderToStaticMarkup` writes for an apostrophe. */
const esc = (text: string) => text.replaceAll("'", '&#x27;');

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
  afterEach(() => reportDeepCard(null));
  const REGION_WORDS = Object.entries(catalogues.en).filter(([k]) => k.startsWith('region.'));

  for (const lang of ['en', 'it'] as const) {
    const c = catalogues[lang];

    it(`names the era and the slice, the stage and its fossil counts, and no region (${lang})`, () => {
      reportDeepCard({
        live: ['Slice line', 'Kind line'],
        fossils: [{ before: '', stage: 'Telychian', after: ' (438 to 433 million years ago). Fossil occurrences: 12.' }],
      });
      const html = markup(lang, <DeepTime t={ma(270)} life />);
      expect(html).toContain(`data-testid="panel-deep">${esc(c['panel.deep'])}</h2>`);
      expect(html).toContain(`data-testid="deep-era">${c['era.paleoMesozoic']}</p>`);
      expect(html).toContain('Slice line');
      expect(html).toContain('<span lang="en">Telychian</span>');
      expect(html).not.toContain('deep-life-hint');
      for (const [key] of REGION_WORDS) expect(html).not.toContain(c[key as keyof typeof c]);
      expect(html).not.toContain('list-row');
    });

    it(`points to the fossil layer when it is off (${lang})`, () => {
      expect(markup(lang, <DeepTime t={ma(270)} life={false} />)).toContain(`data-testid="deep-life-hint">${esc(c['panel.deep.life'])}</p>`);
    });

    it(`says the sources hold no borders in prehistory, and that no land is drawn beyond 1 Ga (${lang})`, () => {
      expect(markup(lang, <DeepTime t={HISTORY_START - 1} life={false} />)).toContain(esc(c['map.prehistory.note']));
      const deep = markup(lang, <DeepTime t={ma(2000)} life={false} />);
      expect(deep).toContain(esc(c['map.deep.label']));
      expect(deep).not.toContain('deep-life-hint');
    });

    it(`says there is no map in the cosmos and shows no slice left from an earlier view (${lang})`, () => {
      reportDeepCard({ live: ['Stale slice'], fossils: [] });
      const html = markup(lang, <DeepTime t={ma(10e3)} life />);
      expect(html).toContain(esc(c['panel.deep.cosmos']));
      expect(html).not.toContain('Stale slice');
    });
  }

  it('shows no area on the handle in deep time, whatever the last reply said', () => {
    expect(markup('en', <HandleArea eventsOn deep />)).not.toContain('panel-area');
  });
});
