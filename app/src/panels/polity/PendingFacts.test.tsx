import { describe, expect, it } from 'vitest';
import { BordersContext } from '../../state/layers';
import { catalogues, markup } from '../testing';
import { PendingFacts } from './PolityPanel';

/** #62 review S1: with borders hidden no polity tile loads, so the facts never come; the panel says why. */
describe('polity facts while they wait', () => {
  for (const lang of ['en', 'it'] as const) {
    it(`say "pending" with borders on, and that the borders are hidden with them off (${lang})`, () => {
      const c = catalogues[lang];
      expect(markup(lang, <PendingFacts />)).toBe(`<p data-testid="polity-pending">${c['polity.pending']}</p>`);
      expect(markup(lang, <BordersContext value={false}><PendingFacts /></BordersContext>)).toBe(
        `<p data-testid="polity-borders-hidden">${c['layers.bordersHidden']}</p>`,
      );
    });
  }
});
