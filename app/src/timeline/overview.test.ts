import { describe, expect, it } from 'vitest';
import { eraNameShown } from './overview';

const band = { left: 300, right: 390 };
const STORIA = 6;

describe('era band names (lead decision on #37: the bracket never covers a name)', () => {
  it('shows the name when nothing crosses it', () => {
    expect(eraNameShown(band, STORIA, { bracketL: 370, bracketR: 385, needle: 378 })).toBe(true);
  });
  it('hides the name when the bracket edge crosses it (phone, window 1400-1600 on "STORIA")', () => {
    expect(eraNameShown(band, STORIA, { bracketL: 320, bracketR: 330, needle: 325 })).toBe(false);
  });
  it('hides the name when the needle crosses it', () => {
    expect(eraNameShown(band, STORIA, { bracketL: 200, bracketR: 380, needle: 310 })).toBe(false);
  });
  it('keeps the name when the bracket encloses it without crossing', () => {
    expect(eraNameShown(band, STORIA, { bracketL: 290, bracketR: 395, needle: 392 })).toBe(true);
  });
  it('hides the name when the band is too narrow', () => {
    expect(eraNameShown({ left: 0, right: 40 }, STORIA, { bracketL: 500, bracketR: 510, needle: 505 })).toBe(false);
  });
});
