import { describe, expect, it } from 'vitest';
import { DETAIL_KINDS } from '@diorama/schema';
import { kindOf, pickPlan, polityDate, SEARCH_KINDS } from './pick';

const view = { t: 1500, span: 200 };

describe('a search pick (#155, lead\'s D2 ruling)', () => {
  it('reads `k` as an index into DETAIL_KINDS', () => {
    expect(SEARCH_KINDS).toEqual(DETAIL_KINDS);
    expect([0, 1, 2, 3, 4].map((k) => kindOf({ k }))).toEqual(['event', 'entity', 'place', 'person', null]);
  });

  it('an event always sets the date to its start, keeps the window and reveals its point', () => {
    const e = { id: 'wd:Q1', k: 0, n: { en: 'E' }, f: 1494.6667, t: 1560, p: 1, x: [14.25, 40.83] as const };
    expect(pickPlan(e, view)).toEqual({ t: 1494.6667, span: null, reveal: [14.25, 40.83], select: { kind: 'item', id: 'wd:Q1' } });
    // Already at its start: the date is set all the same (literal rule; the "only if not shown" variant is parked).
    expect(pickPlan(e, { t: 1494.6667, span: 200 })?.t).toBe(1494.6667);
  });

  it('a coarse event widens the window to twice its precision, and never narrows it (D4)', () => {
    const e = { id: 'wd:Q1', k: 0, n: { en: 'E' }, f: 1401, p: 100, x: [0, 0] as const };
    expect(pickPlan(e, { t: 1500, span: 150 })?.span).toBe(200);
    expect(pickPlan(e, { t: 1500, span: 200 })?.span).toBeNull();
    expect(pickPlan(e, { t: 1500, span: 1000 })?.span).toBeNull();
  });

  it('a place keeps the date and the window and reveals its point', () => {
    expect(pickPlan({ id: 'wd:Q2', k: 2, n: { en: 'P' }, f: 1490, x: [9.17, 45.47] }, view)).toEqual({
      t: null, span: null, reveal: [9.17, 45.47], select: { kind: 'item', id: 'wd:Q2' },
    });
  });

  it('a person sets the date to the death, or the birth with no death; no point means the map stays', () => {
    expect(pickPlan({ id: 'wd:Q3', k: 3, n: { en: 'L' }, f: 1452.3, t: 1519.33, p: 1 / 365, x: [0.98, 47.4] }, view)).toEqual({
      t: 1519.33, span: null, reveal: [0.98, 47.4], select: { kind: 'item', id: 'wd:Q3' },
    });
    expect(pickPlan({ id: 'wd:Q3', k: 3, n: { en: 'L' }, t: 1519 }, view)).toEqual({ t: 1519, span: null, reveal: null, select: { kind: 'item', id: 'wd:Q3' } });
    expect(pickPlan({ id: 'wd:Q3', k: 3, n: { en: 'L' }, f: 1452 }, view)?.t).toBe(1452);
  });

  it('a polity is a span: the date stays inside its life, else goes to the nearest year inside', () => {
    const p = { id: 'wd:Q153529', k: 1, n: { en: 'Duchy of Milan' }, f: 1395, t: 1797, x: [9.19, 45.46] as const };
    // Inside: the date is kept (lead's ruling (b)).
    expect(pickPlan(p, view)).toEqual({ t: null, span: null, reveal: [9.19, 45.46], select: { kind: 'polity', e: 'wd:Q153529' } });
    // Before its start: its first year.
    expect(pickPlan(p, { t: 1200.5, span: 200 })?.t).toBe(1395);
    // After its end: the last year before `t`.
    expect(pickPlan(p, { t: 1900, span: 200 })?.t).toBe(1796);
    expect(pickPlan(p, { t: 1797, span: 200 })?.t).toBe(1796);
  });

  it('polityDate rounds a fractional start up and keeps open bounds open', () => {
    expect(polityDate(1395.5, 1797, 1300)).toBe(1396);
    expect(polityDate(1395, 1797.5, 1800)).toBe(1797);
    expect(polityDate(undefined, 1797, -500)).toBe(-500);
    expect(polityDate(1395, undefined, 2020)).toBe(2020);
  });

  it('an unknown kind plans nothing', () => {
    expect(pickPlan({ id: 'wd:Q9', k: 7, n: { en: 'X' } }, view)).toBeNull();
  });
});
