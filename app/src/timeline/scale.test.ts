import { describe, expect, it } from 'vitest';
import { BIG_BANG, EARTH_FORMS, format, PRECISION, PRESENT } from '@diorama/time';
import {
  clampSpan,
  clampTime,
  detailScale,
  detailTicks,
  displayPrecision,
  ERA_BANDS,
  eraTarget,
  ERAS,
  focusOf,
  MAX_SPAN,
  MIN_SPAN,
  overviewSpan,
  overviewT,
  overviewX,
  resolutionOf,
  TIMELINE_END,
  TIMELINE_START,
  windowOf,
} from './scale';

describe('window limits (PRD-NAV-04)', () => {
  it('runs from the Big Bang to the end of the axis, and from two days to the whole axis', () => {
    expect(TIMELINE_START).toBe(BIG_BANG);
    expect(clampTime(-1e12)).toBe(BIG_BANG);
    expect(clampTime(5000)).toBe(TIMELINE_END);
    expect(clampTime(1500)).toBe(1500);
    expect(MIN_SPAN).toBeCloseTo(2 / 365.2425, 12);
    expect(clampSpan(0)).toBe(MIN_SPAN);
    expect(clampSpan(1e12)).toBe(MAX_SPAN);
    expect(MAX_SPAN).toBe(TIMELINE_END - BIG_BANG);
  });

  it('centres the window on the needle, and the focus window is 1/20 of it', () => {
    expect(windowOf(1500, 200)).toEqual({ start: 1400, end: 1600 });
    expect(focusOf(1500, 200)).toEqual({ start: 1495, end: 1505 });
    const x = detailScale(1500, 200, 1000);
    expect(x(1500)).toBe(500);
    expect(x(1400)).toBe(0);
    expect(x(1600)).toBe(1000);
  });
});

describe('resolution label and date precision (PRD-NAV-04)', () => {
  it('names the resolution from the window width', () => {
    expect(resolutionOf(MAX_SPAN)).toBe('eons');
    expect(resolutionOf(1e8)).toBe('periods');
    expect(resolutionOf(1e5)).toBe('millennia');
    expect(resolutionOf(1000)).toBe('centuries');
    expect(resolutionOf(200)).toBe('decades');
    expect(resolutionOf(10)).toBe('years');
    expect(resolutionOf(0.5)).toBe('months');
    expect(resolutionOf(MIN_SPAN)).toBe('days');
  });

  it('writes the date at about 1/100 of the window, using the stored precisions', () => {
    expect(displayPrecision(200)).toBe(PRECISION.year);
    expect(displayPrecision(2000)).toBe(PRECISION.decade);
    expect(displayPrecision(10)).toBe(PRECISION.month);
    expect(displayPrecision(1)).toBe(PRECISION.day);
    expect(displayPrecision(MIN_SPAN)).toBe(PRECISION.day);
    expect(displayPrecision(1e8)).toBe(PRECISION.millionYears);
    expect(format(1500, displayPrecision(200), 'en')).toBe('1500');
    expect(format(PRESENT - 66e6, displayPrecision(1e8), 'en')).toBe('66 million years ago');
    expect(format(PRESENT - 66e6, displayPrecision(1e8), 'it')).toBe('66 milioni di anni fa');
  });
});

describe('overview strip (log scale, era bands)', () => {
  const W = 1000;

  it('spans the whole axis, oldest on the left', () => {
    expect(overviewX(BIG_BANG, W)).toBeCloseTo(0, 6);
    expect(overviewX(TIMELINE_END, W)).toBeCloseTo(W, 6);
    expect(overviewX(PRESENT - 66e6, W)).toBeLessThan(overviewX(1500, W));
  });

  it('inverts its own positions', () => {
    for (const t of [BIG_BANG / 2, PRESENT - 66e6, -3399, 1500, 2000]) {
      expect(overviewT(overviewX(t, W), W)).toBeCloseTo(t, -Math.log10(Math.abs(t)) + 9);
    }
  });

  it('has the six bands of design 2, in order and without gaps', () => {
    expect(ERAS).toEqual(['cosmos', 'precambrian', 'paleoMesozoic', 'cenozoic', 'prehistory', 'history']);
    expect(ERA_BANDS.cosmos.start).toBe(BIG_BANG);
    expect(ERA_BANDS.cosmos.end).toBe(EARTH_FORMS);
    expect(ERA_BANDS.history.start).toBe(-3399); // 3400 BCE
    expect(ERA_BANDS.history.end).toBe(TIMELINE_END);
    for (let i = 1; i < ERAS.length; i++) expect(ERA_BANDS[ERAS[i]].start).toBe(ERA_BANDS[ERAS[i - 1]].end);
  });

  it('jumps into each band, with a window that fits the era', () => {
    for (const era of ERAS) {
      const t = eraTarget(era);
      expect(t).toBeGreaterThan(ERA_BANDS[era].start);
      expect(t).toBeLessThan(ERA_BANDS[era].end);
    }
    expect(overviewSpan(1500)).toBeCloseTo((TIMELINE_END - 1500) * 0.4, 9);
    expect(overviewSpan(BIG_BANG)).toBe(MAX_SPAN * 0.4);
  });
});

describe('detail axis ticks', () => {
  const labels = (t: number, span: number, count: number, lang: 'en' | 'it' = 'en') =>
    detailTicks(t, span, count).map((tick) => format(tick.value, tick.precision, lang));

  it('puts round years on a 200-year window', () => {
    expect(labels(1500, 200, 8)).toEqual(['1400', '1420', '1440', '1460', '1480', '1500', '1520', '1540', '1560', '1580', '1600']);
  });

  it('puts round BCE years, not round astronomical years, before 1 CE', () => {
    // Window 951 BCE to 50 CE. Astronomical -800 would read "801 BCE"; the ticks sit on -799.
    expect(detailTicks(-450, 1000, 5).map((t) => t.value)).toEqual([-799, -599, -399, -199]);
    expect(labels(-450, 1000, 5)).toEqual(['800 BCE', '600 BCE', '400 BCE', '200 BCE']);
    expect(labels(-450, 1000, 5, 'it')).toEqual(['800 a.C.', '600 a.C.', '400 a.C.', '200 a.C.']);
    // No year 0: across the era boundary the ticks go from 1 BCE straight to 1 CE.
    expect(labels(0, 4, 4)).toEqual(['3 BCE', '2 BCE', '1 BCE', '1 CE', '2 CE']);
  });

  it('puts round ages in deep time', () => {
    expect(labels(PRESENT - 66e6, 1e7, 5)).toEqual([
      '70 million years ago',
      '68 million years ago',
      '66 million years ago',
      '64 million years ago',
      '62 million years ago',
    ]);
    expect(labels(PRESENT - 4.5e9, 4e9, 4, 'it')).toEqual(['6 miliardi di anni fa', '5 miliardi di anni fa', '4 miliardi di anni fa', '3 miliardi di anni fa']);
  });

  it('puts month starts on a window of months and day starts on a window of days', () => {
    expect(labels(1500.5, 1, 6)).toEqual(['January 1500', 'March 1500', 'May 1500', 'July 1500', 'September 1500', 'November 1500', 'January 1501']);
    expect(labels(1500.5, 4 * PRECISION.day, 6, 'it')).toEqual(['1 luglio 1500', '2 luglio 1500', '3 luglio 1500', '4 luglio 1500']);
  });

  it('keeps every tick inside the window', () => {
    for (const [t, span] of [[1500, 200], [1500.5, MIN_SPAN], [1500.5, 0.3], [PRESENT - 66e6, 1e7], [0, MAX_SPAN]]) {
      const { start, end } = windowOf(t, span);
      const ticks = detailTicks(t, span, 8);
      expect(ticks.length).toBeGreaterThan(0);
      for (const tick of ticks) {
        expect(tick.value).toBeGreaterThanOrEqual(start);
        expect(tick.value).toBeLessThanOrEqual(end);
      }
    }
  });
});
