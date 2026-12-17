import { describe, expect, it } from 'vitest';
import { catalogues, markup } from '../panels/testing';
import { Credits } from './Credits';

/** Issue #208: the credits say, in both languages, that DIORAMA does not track. */
describe('credits privacy line', () => {
  for (const lang of ['en', 'it'] as const) {
    it(`shows the no-tracking, no-cookies line (${lang})`, () => {
      const html = markup(lang, <Credits onClose={() => {}} />);
      expect(html).toContain(`data-testid="credits-privacy">${catalogues[lang]['credits.privacy']}</p>`);
    });
  }

  it('says no tracking and no cookies in each language', () => {
    expect(catalogues.en['credits.privacy']).toMatch(/^No tracking, no cookies/);
    expect(catalogues.it['credits.privacy']).toMatch(/^Nessun tracciamento, nessun cookie/);
  });
});
