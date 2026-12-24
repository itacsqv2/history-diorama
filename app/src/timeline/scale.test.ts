import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BIG_BANG, EARTH_FORMS, format, PRECISION, PRESENT } from '@diorama/time';
import {
  BORDERS_END,
  DEFAULT_SPAN,
  DEFAULT_T,
  clampSpan,
  clampTime,
  clampView,
  detailScale,
  detailTicks,
  displayPrecision,
  ERA_BANDS,
  eraAt,
  eraTarget,
  ERAS,
  focusOf,
  MAX_SPAN,
  MIN_BAND_PX,
  MIN_SPAN,
  minSpanAt,
  overviewBands,
  overviewSpan,
  overviewT,
  overviewX,
  resolutionOf,
  TIMELINE_END,
  TIMELINE_START,
  typedSpan,
  windowOf,
} from './scale';

const labels = (t: number, span: number, count: number, lang: 'en' | 'it' = 'en') =>
  detailTicks(t, span, count).map((tick) => format(tick.value, tick.precision, lang));

describe('the opening date (design 2)', () => {
  it('follows the last era boundary of the border data', () => {
    const era = readFileSync(new URL('../../../pipeline/polities/era.py', import.meta.url), 'utf8');
    const boundaries = /^BOUNDARIES = \((.*)\)$/m.exec(era)?.[1];
    expect(Number(boundaries?.split(',').at(-1))).toBe(BORDERS_END);
  });

  it('is 31 December 2024', () => {
    expect(format(DEFAULT_T, PRECISION.day, 'en')).toBe('31 December 2024');
    expect(format(DEFAULT_T, displayPrecision(DEFAULT_SPAN), 'en')).toBe('2024');
  });
});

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

  it('inverts its own positions, on a desktop and on a phone', () => {
    for (const w of [W, 374]) {
      for (const t of [BIG_BANG / 2, EARTH_FORMS + 1e6, PRESENT - 66e6, -3399, 1500, 2000]) {
        expect(overviewT(overviewX(t, w), w)).toBeCloseTo(t, -Math.log10(Math.abs(t)) + 9);
      }
    }
  });

  it('gives every band at least the 24 px WCAG 2.2 target size, and fills the strip without gaps (I2)', () => {
    for (const w of [1408, 374, 200]) {
      const bands = overviewBands(w);
      expect(bands.cosmos.left).toBe(0);
      expect(bands.history.right).toBeCloseTo(w, 9);
      for (let i = 0; i < ERAS.length; i++) {
        const { left, right } = bands[ERAS[i]];
        expect(right - left).toBeGreaterThanOrEqual(MIN_BAND_PX - 1e-9);
        if (i > 0) expect(left).toBeCloseTo(bands[ERAS[i - 1]].right, 9);
      }
      // Band edges are where the era boundaries are drawn.
      expect(overviewX(EARTH_FORMS, w)).toBeCloseTo(bands.precambrian.left, 9);
    }
    // On a 374 px phone overview, the Cosmos band would be about 18 px on a pure log scale.
    expect(overviewBands(374).cosmos.right).toBe(MIN_BAND_PX);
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

describe('a typed date in another era (#249)', () => {
  it('finds the era of a date, at the band edges too', () => {
    expect(eraAt(1500)).toBe('history');
    expect(eraAt(PRESENT - 270e6)).toBe('paleoMesozoic');
    expect(eraAt(PRESENT - 66e6)).toBe('cenozoic');
    expect(eraAt(PRESENT - 66e6 - 1)).toBe('paleoMesozoic');
    expect(eraAt(1 - 3400)).toBe('history');
    expect(eraAt(BIG_BANG)).toBe('cosmos');
    expect(eraAt(TIMELINE_END)).toBe('history');
    for (const era of ERAS) expect(eraAt(eraTarget(era))).toBe(era);
  });

  it('opens the default window of the era the date is in, and keeps the width inside one era', () => {
    const deep = (TIMELINE_END - (PRESENT - 270e6)) * 0.4;
    // From 270 Ma, typing 1500: the width of the history era, as a click on its band gives.
    expect(typedSpan(PRESENT - 270e6, deep, 1500)).toBe(overviewSpan(1500));
    expect(typedSpan(PRESENT - 270e6, deep, 1500)).toBeLessThan(1000);
    // Inside History the width stays, whatever the reader chose.
    expect(typedSpan(1200, 40, 1500)).toBe(40);
    expect(typedSpan(1200, 40, 1 - 3400)).toBe(40);
    // Back from History to deep time: the deep-time default.
    expect(typedSpan(1500, 40, PRESENT - 270e6)).toBe(overviewSpan(PRESENT - 270e6));
  });
});

describe('narrowest window in deep time (review I1)', () => {
  it('is two days in history and a tenth of the order of magnitude of the age in deep time', () => {
    expect(minSpanAt(1500)).toBe(MIN_SPAN);
    expect(minSpanAt(PRESENT - 9999)).toBe(MIN_SPAN);
    expect(minSpanAt(PRESENT - 1e4)).toBe(1e3);
    expect(minSpanAt(PRESENT - 66e6)).toBe(1e6);
    expect(minSpanAt(PRESENT - 1e9)).toBe(1e8);
    expect(minSpanAt(BIG_BANG)).toBe(1e9);
  });

  it('widens a window that is too narrow for its date, and leaves a valid one alone', () => {
    expect(clampView(BIG_BANG, MIN_SPAN)).toEqual({ t: BIG_BANG, span: 1e9 });
    expect(clampView(PRESENT - 66e6, 200)).toEqual({ t: PRESENT - 66e6, span: 1e6 });
    expect(clampView(1500, 200)).toEqual({ t: 1500, span: 200 });
    expect(clampView(-1e12, 1e12)).toEqual({ t: BIG_BANG, span: MAX_SPAN });
  });

  it('keeps tick labels in one window distinct, at any width (BIG_BANG, 1 Ga, 66 Ma, 10 ka)', () => {
    for (const t of [BIG_BANG, PRESENT - 1e9, PRESENT - 66e6, PRESENT - 1e4]) {
      const { span } = clampView(t, MIN_SPAN);
      for (const count of [2, 3, 9, 17, 30]) {
        for (const lang of ['en', 'it'] as const) {
          const shown = labels(t, span, count, lang);
          expect(shown.length, `${t} ${count}`).toBeGreaterThan(0);
          expect(new Set(shown).size, `${t} ${count} ${shown.join(' | ')}`).toBe(shown.length);
        }
      }
      // The readout changes when the needle moves by a tenth of the window.
      const p = displayPrecision(span);
      expect(format(t + span / 10, p, 'en')).not.toBe(format(t, p, 'en'));
    }
  });

  it('draws no tick outside the axis', () => {
    const ticks = detailTicks(BIG_BANG, 1e9, 9);
    expect(ticks.every((tick) => tick.value >= BIG_BANG)).toBe(true);
  });
});

describe('detail axis ticks', () => {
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
