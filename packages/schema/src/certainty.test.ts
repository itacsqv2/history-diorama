import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { certaintyOf, VERIFIED_STATUSES } from './certainty';
import { VERIFICATION } from './schemas';
import type { Verification } from './types';

/** The certainty rule of #272: one function for every view that draws it. */
describe('certaintyOf', () => {
  it('is certain for a year-precise event a person reviewed or a second source matched', () => {
    expect(certaintyOf({ precisionYears: 1, verification: 'reviewed' })).toBe('certain');
    expect(certaintyOf({ precisionYears: 1, verification: 'cross-checked' })).toBe('certain');
  });

  it('counts a date finer than a year as a year', () => {
    expect(certaintyOf({ precisionYears: 1 / 365, verification: 'reviewed' })).toBe('certain');
  });

  it('is an estimate when the date is coarser than a year, at the edge and well past it', () => {
    expect(certaintyOf({ precisionYears: 1.0001, verification: 'reviewed' })).toBe('estimate');
    expect(certaintyOf({ precisionYears: 10, verification: 'cross-checked' })).toBe('estimate');
    expect(certaintyOf({ precisionYears: 1000, verification: 'reviewed' })).toBe('estimate');
  });

  it('is an estimate when nobody checked the event or the sources disagree, whatever the precision', () => {
    expect(certaintyOf({ precisionYears: 1, verification: 'unreviewed' })).toBe('estimate');
    expect(certaintyOf({ precisionYears: 1, verification: 'disputed' })).toBe('estimate');
  });

  it('is a reconstruction for what a model drew: plate positions, paleo slices, fossil bins, Cliopatria borders', () => {
    expect(certaintyOf({ reconstructed: true })).toBe('reconstruction');
  });

  it('answers every verification value the schema knows, and keeps exactly the two verified ones certain', () => {
    const certain = VERIFICATION.filter((verification) => certaintyOf({ precisionYears: 1, verification }) === 'certain');
    expect([...certain].sort()).toEqual(['cross-checked', 'reviewed']);
    expect([...VERIFIED_STATUSES].sort()).toEqual(['cross-checked', 'reviewed']);
  });
});

/** The Python pipeline counts certain and estimate events per region (`is_certain`); both read this table. */
describe('certaintyOf and the shared table', () => {
  const table = JSON.parse(readFileSync(new URL('../fixtures/certainty.json', import.meta.url), 'utf8')) as {
    cases: { precisionYears: number; verification: Verification; certainty: string }[];
  };
  it.each(table.cases)('$verification at $precisionYears years is $certainty', ({ certainty, ...subject }) => {
    expect(certaintyOf(subject)).toBe(certainty);
  });
});
