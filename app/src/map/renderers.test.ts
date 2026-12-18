import { describe, expect, it } from 'vitest';
import { BIG_BANG, EARTH_FORMS, PRESENT } from '@diorama/time';
import { RANGES, legendFor, rangeAt, rendererAt, rendererHides } from './renderers';

const id = (t: number) => rangeAt(t).id;

describe('era registry (PRD-DTM-04)', () => {
  it('covers the axis with six contiguous ranges', () => {
    expect(RANGES.map((r) => r.id)).toEqual(['cosmos', 'deep', 'precambrian', 'phanerozoic', 'prehistory', 'history']);
    expect(RANGES[0]!.start).toBe(BIG_BANG);
    for (let i = 1; i < RANGES.length; i++) expect(RANGES[i]!.start).toBe(RANGES[i - 1]!.end);
  });

  it('puts each boundary in the later range and the instant before it in the earlier one', () => {
    for (let i = 1; i < RANGES.length; i++) {
      const b = RANGES[i]!.start;
      expect(id(b)).toBe(RANGES[i]!.id);
      expect(id(b - 1e-6 * Math.max(1, Math.abs(b) / 1e9))).toBe(RANGES[i - 1]!.id);
    }
    expect(id(BIG_BANG)).toBe('cosmos');
    expect(id(EARTH_FORMS)).toBe('deep');
    expect(id(1 - 3400)).toBe('history');
    expect(id(-3399.5)).toBe('prehistory');
  });

  it('classifies deep-time values in the time unit of the project', () => {
    expect(id(-4.54e9)).toBe('cosmos'); // 2000 years before Earth forms at 2000 - 4.54e9
    expect(id(-4.54e9 + 2000)).toBe('deep');
    expect(id(PRESENT - 1e9)).toBe('precambrian');
    expect(id(PRESENT - 1e9 - 1)).toBe('deep');
    expect(id(PRESENT - 4.6e9)).toBe('cosmos');
    expect(id(PRESENT - 66e6)).toBe('phanerozoic');
    expect(id(-66e6)).toBe('phanerozoic');
    expect(id(PRESENT - 538.8e6)).toBe('phanerozoic');
    expect(id(PRESENT - 600e6)).toBe('precambrian');
    expect(id(PRESENT - 300e3)).toBe('prehistory');
    expect(id(PRESENT - 300e3 - 1)).toBe('phanerozoic');
    expect(id(1500)).toBe('history');
    expect(id(2026)).toBe('history');
  });

  it('uses the political renderer in history, the prehistory renderer before it paleogeography from 1 Ga, the schematic view to 4.54 Ga and the cosmological view before', () => {
    expect(rendererAt(1500)).toBe('political');
    expect(rendererAt(-5000)).toBe('prehistory');
    expect(rendererAt(-3399)).toBe('political');
    expect(rendererAt(-3399.5)).toBe('prehistory');
    expect(rendererAt(PRESENT - 300e3)).toBe('prehistory');
    expect(rendererAt(PRESENT - 66e6)).toBe('paleogeography');
    expect(rendererAt(PRESENT - 600e6)).toBe('paleogeography');
    expect(rendererAt(PRESENT - 1e9)).toBe('paleogeography');
    expect(rendererAt(PRESENT - 1e9 - 1)).toBe('schematic');
    expect(rendererAt(PRESENT - 1.5e9)).toBe('schematic');
    expect(rendererAt(PRESENT - 3.8e9)).toBe('schematic');
    expect(rendererAt(EARTH_FORMS)).toBe('schematic');
    expect(rendererAt(EARTH_FORMS - 1)).toBe('cosmos');
    expect(rendererAt(PRESENT - 4.6e9)).toBe('cosmos');
    expect(rendererAt(PRESENT - 13e9)).toBe('cosmos');
    expect(rendererAt(PRESENT - 300e3)).toBe('prehistory');
    expect(rendererAt(PRESENT - 300e3 - 1)).toBe('paleogeography');
    expect(rendererAt(BIG_BANG)).toBe('cosmos');
  });

  it('handles invalid and out-of-range input without throwing', () => {
    expect(id(Number.NaN)).toBe('history');
    expect(id(Number.POSITIVE_INFINITY)).toBe('history');
    expect(id(Number.NEGATIVE_INFINITY)).toBe('cosmos');
    expect(id(BIG_BANG - 1e9)).toBe('cosmos');
    expect(id(1e9)).toBe('history');
  });

  it('hides borders, places and the modern reference under the paleogeography renderer only', () => {
    expect(rendererHides('paleogeography')).toEqual(['borders', 'places', 'reference']);
    expect(rendererHides('schematic')).toEqual(['borders', 'places', 'reference', 'life']);
    expect(rendererHides('cosmos')).toEqual(['borders', 'places', 'reference', 'life']);
    expect(rendererHides('political')).toEqual(['life']);
    expect(rendererHides('prehistory')).toEqual(['life']);
  });

  it('names in the legend only what the renderer draws', () => {
    expect(legendFor('political')).toEqual({ unrecorded: true, aggregate: true, fossils: false });
    // Prehistory keeps the stipple of land with no polity, but groups of polities draw nowhere.
    expect(legendFor('prehistory')).toEqual({ unrecorded: true, aggregate: false, fossils: false });
    expect(legendFor('paleogeography')).toEqual({ unrecorded: false, aggregate: false, fossils: false });
    expect(legendFor('schematic')).toEqual({ unrecorded: false, aggregate: false, fossils: false });
    expect(legendFor('cosmos')).toEqual({ unrecorded: false, aggregate: false, fossils: false });
    // The fossil classes are named only under the paleogeography renderer, and only while cells are drawn (#203).
    expect(legendFor('paleogeography', true)).toEqual({ unrecorded: false, aggregate: false, fossils: true });
    for (const r of ['political', 'prehistory', 'schematic', 'cosmos'] as const) expect(legendFor(r, true).fossils, r).toBe(false);
  });
});
