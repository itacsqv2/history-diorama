import { describe, expect, it } from 'vitest';
import { changeKey, filterYear, throttleLatest } from './timing';

const YEARS = [1402, 1407, 1415, 1450, 1453, 1497, 1502];

describe('changeKey: the filter changes only at a documented change year (design 3.6)', () => {
  it('gives the last change year at or before the date', () => {
    expect(changeKey(YEARS, 1450)).toBe(1450);
    expect(changeKey(YEARS, 1451.9)).toBe(1450);
    expect(changeKey(YEARS, 1452.99)).toBe(1450);
    expect(changeKey(YEARS, 1453)).toBe(1453);
    expect(changeKey(YEARS, 1600)).toBe(1502);
  });
  it('uses the year itself before the first change year and without change years', () => {
    expect(changeKey(YEARS, 1300.5)).toBe(1300);
    expect(changeKey([], 1450.5)).toBe(1450);
  });
});

describe('filterYear', () => {
  it('never goes before the era start, where clipped copies begin', () => {
    expect(filterYear(YEARS, 1500.5, 1500)).toBe(1500); // key 1497 < era start 1500
    expect(filterYear(YEARS, 1499, 1000)).toBe(1497);
  });
});

function fakeClock() {
  let now = 0;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let next = 1;
  return {
    now: () => now,
    set: (fn: () => void, ms: number) => {
      timers.push({ at: now + ms, fn, id: next });
      return next++;
    },
    clear: (id: unknown) => {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const t = timers[0];
        if (!t || t.at > end) break;
        timers.shift();
        now = t.at;
        t.fn();
      }
      now = end;
    },
  };
}

describe('throttleLatest: at most one filter change per 120 ms while dragging, final date applies', () => {
  it('applies the first value at once', () => {
    const clock = fakeClock();
    const applied: number[] = [];
    const th = throttleLatest<number>((v) => applied.push(v), 120, clock);
    th.push(1);
    expect(applied).toEqual([1]);
  });

  it('applies at most once per interval during a drag, and always the last value', () => {
    const clock = fakeClock();
    const applied: [number, number][] = [];
    const th = throttleLatest<number>((v) => applied.push([clock.now(), v]), 120, clock);
    // A drag: a new year every 16 ms for one second.
    for (let i = 0; i < 60; i++) {
      th.push(1400 + i);
      clock.advance(16);
    }
    clock.advance(500);
    const times = applied.map(([t]) => t);
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(120);
    expect(applied.at(-1)![1]).toBe(1459);
    expect(applied.length).toBeLessThanOrEqual(Math.ceil(60 * 16 / 120) + 1);
  });

  it('cancel drops the pending value', () => {
    const clock = fakeClock();
    const applied: number[] = [];
    const th = throttleLatest<number>((v) => applied.push(v), 120, clock);
    th.push(1);
    th.push(2);
    th.cancel();
    clock.advance(500);
    expect(applied).toEqual([1]);
  });
});
