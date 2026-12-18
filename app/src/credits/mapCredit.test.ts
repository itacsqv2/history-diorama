import { describe, expect, it } from 'vitest';
import { BORDERS_CREDIT, creditOf, sameCredit } from './mapCredit';

describe('the map credit (#201)', () => {
  it('names the political data in the political view and the placeholders', () => {
    expect(creditOf('political', null)).toEqual(BORDERS_CREDIT);
    expect(creditOf('placeholder', null)).toEqual(BORDERS_CREDIT);
  });

  it('names no Cliopatria in prehistory', () => {
    expect(creditOf('prehistory', null)).toEqual({ kind: 'noBorders' });
  });

  it('names the plate model of the slice on screen, and no model before the first slice is drawn', () => {
    expect(creditOf('paleogeography', 'Merdith et al. 2021')).toEqual({ kind: 'paleo', model: 'Merdith et al. 2021' });
    expect(creditOf('paleogeography', null)).toEqual({ kind: 'noBorders' });
  });

  it('names no data beside the schematic sphere, which draws none', () => {
    expect(creditOf('schematic', null)).toEqual({ kind: 'none' });
    expect(creditOf('schematic', 'Merdith et al. 2021')).toEqual({ kind: 'none' });
    expect(sameCredit({ kind: 'none' }, { kind: 'none' })).toBe(true);
  });

  it('compares credits by kind and model', () => {
    expect(sameCredit({ kind: 'paleo', model: 'A' }, { kind: 'paleo', model: 'A' })).toBe(true);
    expect(sameCredit({ kind: 'paleo', model: 'A' }, { kind: 'paleo', model: 'B' })).toBe(false);
    expect(sameCredit(BORDERS_CREDIT, { kind: 'noBorders' })).toBe(false);
    expect(sameCredit(BORDERS_CREDIT, BORDERS_CREDIT)).toBe(true);
  });
});
