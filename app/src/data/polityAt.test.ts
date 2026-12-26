import { describe, expect, it } from 'vitest';
import type { PolityDetail, Selected } from '../panels/polity/store';
import { keepAnswer, type PolityHere } from './polityAt';

const DETAIL: PolityDetail = { id: 'geo:1', e: 'wd:Q153529', agg: false, name: { n: 'Duchy of Milan' }, years: { start: 1497, last: 1501 }, status: 'approximate', ds: 'cliopatria', v: '1' };
/** A new object at each call, as the map's probe returns. */
const milan = (change: Partial<Selected> = {}): PolityHere => ({
  kind: 'polity',
  selected: { e: 'wd:Q153529', agg: false, rowId: 'geo:1', name: { n: 'Duchy of Milan', nIt: 'Ducato di Milano' }, detail: { ...DETAIL }, ...change },
});

describe('keepAnswer: an idle map that says the same again changes no state (#368)', () => {
  it('keeps the last state when the point and the answer are the same', () => {
    for (const value of [milan, () => milan({ detail: null }), () => ({ kind: 'none' }) as const, () => ({ kind: 'off' }) as const]) {
      const last = { key: '9,45', value: value() };
      expect(keepAnswer(last, { key: '9,45', value: value() })).toBe(last);
    }
  });

  it('takes the first answer, an answer for another point, and every answer that differs', () => {
    const last = { key: '9,45', value: milan() };
    const first = { key: '9,45', value: milan() };
    expect(keepAnswer(null, first)).toBe(first);
    const moved = { key: '10,45', value: milan() };
    expect(keepAnswer(last, moved)).toBe(moved);
    const others: PolityHere[] = [
      { kind: 'none' },
      { kind: 'off' },
      milan({ e: 'wd:Q1' }),
      milan({ agg: true }),
      milan({ rowId: 'geo:2' }),
      milan({ name: { n: 'Milan', nIt: 'Ducato di Milano' } }),
      milan({ name: { n: 'Duchy of Milan' } }),
      milan({ detail: null }),
    ];
    for (const value of others) {
      const next = { key: '9,45', value };
      expect(keepAnswer(last, next)).toBe(next);
    }
    const none = { key: '9,45', value: { kind: 'none' } as const };
    const off = { key: '9,45', value: { kind: 'off' } as const };
    expect(keepAnswer(none, off)).toBe(off);
  });
});
