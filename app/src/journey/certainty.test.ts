import { describe, expect, it } from 'vitest';
import { badgesFor, bordersBadge, bordersCertainty, dateBadge, recordBadge } from './certainty';

describe('the date badge (#271, design 4)', () => {
  it('reads a day or a month as exact, a year as year only, anything wider as an estimate', () => {
    expect(dateBadge(1 / 365).word).toBe('journey.cert.date.exact');
    expect(dateBadge(1 / 12).word).toBe('journey.cert.date.exact');
    expect(dateBadge(1).word).toBe('journey.cert.date.year');
    expect(dateBadge(10).word).toBe('journey.cert.date.estimate');
    expect(dateBadge(100).mark).toBe('estimate');
  });

  it('does not read a date converted from another calendar as less sure: the conversion is exact', () => {
    // The record's `calendarNote` is not an input: a precise date stays exact.
    const record = { precisionYears: 1 / 365, verification: 'unreviewed', calendarNote: 'julian' };
    expect(badgesFor(record, null)[0]?.word).toBe('journey.cert.date.exact');
  });
});

describe('the record badge', () => {
  it('has a short word for each known verification', () => {
    expect(recordBadge('unreviewed')).toEqual({ group: 'record', mark: 'plain', word: 'journey.cert.record.unreviewed' });
    expect(recordBadge('cross-checked')?.mark).toBe('certain');
    expect(recordBadge('reviewed')?.mark).toBe('certain');
    expect(recordBadge('disputed')?.mark).toBe('estimate');
  });

  it('gives a value this build does not know no badge, and not "unreviewed"', () => {
    expect(recordBadge('audited')).toBeNull();
    expect(recordBadge('toString')).toBeNull();
    expect(badgesFor({ precisionYears: 1, verification: 'audited' }, null).map((b) => b.group)).toEqual(['date']);
  });
});

describe('the borders badge', () => {
  it('is a reconstruction for Cliopatria whatever the status says', () => {
    for (const status of ['administered', 'claimed', 'contested', 'approximate', 'unknown']) {
      expect(bordersCertainty({ ds: 'cliopatria', status })).toBe('reconstruction');
      expect(bordersBadge({ ds: 'cliopatria', status }).word).toBe('journey.cert.reconstruction');
    }
  });

  it('is certain only for administered borders of another dataset, an estimate for the rest', () => {
    expect(bordersCertainty({ ds: 'other', status: 'administered' })).toBe('certain');
    for (const status of ['claimed', 'contested', 'approximate', 'unknown']) expect(bordersCertainty({ ds: 'other', status })).toBe('estimate');
  });
});

describe('the badges of a step', () => {
  it('lists date, record and borders in that order, and drops what is not known', () => {
    const record = { precisionYears: 1, verification: 'unreviewed' };
    const borders = { ds: 'cliopatria', status: 'approximate' };
    expect(badgesFor(record, borders).map((b) => b.group)).toEqual(['date', 'record', 'borders']);
    expect(badgesFor(null, borders).map((b) => b.group)).toEqual(['borders']);
    expect(badgesFor(record, null).map((b) => b.group)).toEqual(['date', 'record']);
    expect(badgesFor(null, null)).toEqual([]);
  });
});
