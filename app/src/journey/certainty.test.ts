import { describe, expect, it } from 'vitest';
import { bordersCertainty, dateReading } from './certainty';

describe('the date reading (#271, design 4)', () => {
  it('reads a day or a month as exact, a year as year only, anything wider as an estimate', () => {
    expect(dateReading({ precisionYears: 1 / 365 })).toBe('exact');
    expect(dateReading({ precisionYears: 1 / 12 })).toBe('exact');
    expect(dateReading({ precisionYears: 1 })).toBe('year');
    expect(dateReading({ precisionYears: 10 })).toBe('estimate');
    expect(dateReading({ precisionYears: 100 })).toBe('estimate');
  });

  it('reads a converted calendar as an estimate, whatever the precision', () => {
    expect(dateReading({ precisionYears: 1 / 365, calendarNote: 'julian' })).toBe('estimate');
    expect(dateReading({ precisionYears: 1, calendarNote: 'julian' })).toBe('estimate');
  });
});

describe('the borders certainty', () => {
  it('is certain for administered borders, a reconstruction for scholarly redrawn ones, an estimate for the rest', () => {
    expect(bordersCertainty('administered')).toBe('certain');
    expect(bordersCertainty('approximate')).toBe('reconstruction');
    for (const s of ['claimed', 'contested', 'unknown', 'something-new']) expect(bordersCertainty(s)).toBe('estimate');
  });
});
