import { describe, expect, it } from 'vitest';
import { BIG_BANG, PRESENT } from '@diorama/time';
import { DEFAULT_SPAN, DEFAULT_T, MAX_SPAN, MIN_SPAN, minSpanAt, TIMELINE_END } from './scale';
import { encodeTime, hashWithTime, timeFromHash } from './url';

describe('date and window in the URL hash (design 3.8)', () => {
  it('opens on the last date of the borders with a 200-year window when the hash has no time', () => {
    expect(timeFromHash('')).toEqual({ t: DEFAULT_T, span: DEFAULT_SPAN });
    expect(timeFromHash('#lang=it')).toEqual({ t: DEFAULT_T, span: 200 });
  });

  it('reads t and s among other keys', () => {
    expect(timeFromHash('#t=-43&lang=en&s=50&z=3')).toEqual({ t: -43, span: 50 });
    expect(timeFromHash('t=1492.5&s=0.25')).toEqual({ t: 1492.5, span: 0.25 });
  });

  it('falls back field by field on an invalid value, and clamps to the axis', () => {
    expect(timeFromHash('#t=abc&s=50')).toEqual({ t: DEFAULT_T, span: 50 });
    expect(timeFromHash('#t=1600&s=')).toEqual({ t: 1600, span: 200 });
    expect(timeFromHash('#t=1e3&s=0')).toEqual({ t: DEFAULT_T, span: 200 });
    expect(timeFromHash('#t=9999&s=1')).toEqual({ t: TIMELINE_END, span: 1 });
    expect(timeFromHash('#t=-99999999999&s=99999999999')).toEqual({ t: BIG_BANG, span: MAX_SPAN });
    expect(timeFromHash('#t=1500&s=0.0001')).toEqual({ t: 1500, span: MIN_SPAN });
  });

  it('keeps a link made while the Big Bang was 13.787 Ga ago, and clamps a date before the new start, 13.797 Ga ago', () => {
    expect(BIG_BANG).toBe(PRESENT - 13.797e9);
    expect(timeFromHash(`#t=${PRESENT - 13.787e9}&s=1000000000`)).toEqual({ t: PRESENT - 13.787e9, span: 1e9 });
    expect(timeFromHash(`#t=${PRESENT - 13.8e9}&s=1000000000`)).toEqual({ t: BIG_BANG, span: 1e9 });
  });

  it('round-trips the date and window without exponent notation', () => {
    for (const view of [
      { t: 1500, span: 200 },
      { t: -43, span: 10 },
      { t: 1500.123456, span: MIN_SPAN },
      { t: PRESENT - 66e6, span: 1e8 },
      { t: BIG_BANG, span: MAX_SPAN },
    ]) {
      const { t, s } = encodeTime(view);
      expect(`${t}${s}`).not.toMatch(/e/i);
      const back = timeFromHash(hashWithTime('', view));
      expect(back.t).toBeCloseTo(view.t, 5);
      expect(back.span / view.span).toBeCloseTo(1, 5);
    }
  });

  it('keeps a shared view inside its own window after rounding (review I1)', () => {
    const ages = [1e4, 99_999, 1e5 + 0.5, 66e6 + 0.5, 1e9 + 0.4, 13.786e9];
    for (const age of ages) {
      const view = { t: PRESENT - age, span: minSpanAt(PRESENT - age) };
      const back = timeFromHash(hashWithTime('', view));
      expect(Math.abs(back.t - view.t)).toBeLessThan(view.span / 1000);
      expect(Math.abs(back.span / view.span - 1)).toBeLessThan(1e-5);
    }
  });

  it('widens a shared window that is too narrow for its date', () => {
    expect(timeFromHash('#t=-65998000&s=200')).toEqual({ t: -65998000, span: 1e6 });
  });

  it('sets t and s and keeps every other key in place', () => {
    expect(hashWithTime('#lang=it', { t: 1450, span: 100 })).toBe('#lang=it&t=1450&s=100');
    expect(hashWithTime('#t=1500&lang=en&z=3', { t: 1450, span: 100 })).toBe('#t=1450&lang=en&z=3&s=100');
    expect(hashWithTime('#s=5&t=1&t=2&&lang=en', { t: 1450, span: 100 })).toBe('#s=100&t=1450&lang=en');
    expect(hashWithTime('', { t: -43, span: 10 })).toBe('#t=-43&s=10');
  });
});
