import { describe, expect, it } from 'vitest';
import { badgesFor, bordersBadge, dateBadge, recordBadge } from './certainty';

describe('the date badge (#271, design 4)', () => {
  it('reads only a day as exact, a month as a month, a year as a year, anything wider as an estimate', () => {
    expect(dateBadge(1 / 365.2425).word).toBe('journey.cert.date.exact');
    expect(dateBadge(1 / 365.2425).mark).toBe('certain');
    expect(dateBadge(1 / 12)).toEqual({ group: 'date', mark: 'plain', word: 'journey.cert.date.month' });
    expect(dateBadge(1)).toEqual({ group: 'date', mark: 'plain', word: 'journey.cert.date.year' });
    expect(dateBadge(10).word).toBe('journey.cert.date.estimate');
    expect(dateBadge(100).mark).toBe('estimate');
  });

  it('does not read a date converted from another calendar as less sure: the conversion is exact', () => {
    // The record's `calendarNote` is not an input: a precise date stays exact.
    const record = { precisionYears: 1 / 365.2425, verification: 'unreviewed', calendarNote: 'julian' };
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
      expect(bordersBadge({ ds: 'cliopatria', status })).toEqual({ group: 'borders', mark: 'reconstruction', word: 'journey.cert.reconstruction' });
    }
  });

  it('is absent for any other dataset: no rule is decided for it', () => {
    for (const status of ['administered', 'claimed', 'approximate']) expect(bordersBadge({ ds: 'other', status })).toBeNull();
  });
});

describe('the badges of a step', () => {
  it('lists date, record and borders in that order, and drops what is not known', () => {
    const record = { precisionYears: 1, verification: 'unreviewed' };
    const borders = { ds: 'cliopatria', status: 'approximate' };
    expect(badgesFor(record, borders).map((b) => b.group)).toEqual(['date', 'record', 'borders']);
    expect(badgesFor(null, borders).map((b) => b.group)).toEqual(['borders']);
    expect(badgesFor(record, null).map((b) => b.group)).toEqual(['date', 'record']);
    expect(badgesFor(record, { ds: 'other', status: 'administered' }).map((b) => b.group)).toEqual(['date', 'record']);
    expect(badgesFor(null, null)).toEqual([]);
  });
});
