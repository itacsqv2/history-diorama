import { describe, expect, it } from 'vitest';
import { encodeCamera } from '../state/view';
import { driftedFrom, stepTime, type ViewNow } from './drift';
import type { JourneyStep } from './file';

const step: JourneyStep = { t: 1498, span: 20, view: { center: [32.58, -25.92], zoom: 4 }, select: 'wd:Q889394', polities: [], note: null, cites: [] };
const at: ViewNow = { t: 1498, span: 20, camera: { center: [32.58, -25.92], zoom: 4 }, selected: 'wd:Q889394' };

describe('"Back to step": has the reader left the step? (#271)', () => {
  it('is not drift at the step', () => {
    expect(driftedFrom(step, at)).toBe(false);
  });

  it('is drift when the date or the window changed', () => {
    expect(driftedFrom(step, { ...at, t: 1499 })).toBe(true);
    expect(driftedFrom(step, { ...at, span: 40 })).toBe(true);
  });

  it('is drift when the camera moved or zoomed past the tolerance', () => {
    expect(driftedFrom(step, { ...at, camera: { center: [33, -25.92], zoom: 4 } })).toBe(true);
    expect(driftedFrom(step, { ...at, camera: { center: [32.58, -25.92], zoom: 5 } })).toBe(true);
  });

  it('is not drift for what the hash rounds', () => {
    // `c` keeps 5 decimals and `z` 3, so a link opens within a hundredth of a degree and of a zoom level.
    const round = (s: string) => s.split(',').map(Number);
    const { c, z } = encodeCamera({ center: [32.581234567, -25.921234567], zoom: 4.0004 });
    expect(driftedFrom(step, { ...at, camera: { center: round(c) as [number, number], zoom: Number(z) } })).toBe(false);
  });

  it('is drift when another event is selected, and not while the selection is loading or empty', () => {
    expect(driftedFrom(step, { ...at, selected: 'wd:Q1' })).toBe(true);
    expect(driftedFrom(step, { ...at, selected: null })).toBe(false);
  });

  it('does not judge the camera while there is no map', () => {
    expect(driftedFrom(step, { ...at, camera: null })).toBe(false);
    expect(driftedFrom(step, { ...at, camera: null, t: 1400 })).toBe(true);
  });

  it('compares with the window the timeline holds, widened where the date needs it', () => {
    // 100,000,000 years back the narrowest window is wider than 20 years.
    const deep: JourneyStep = { ...step, t: -100_000_000, span: 20 };
    const wanted = stepTime(deep);
    expect(wanted.span).toBeGreaterThan(20);
    expect(driftedFrom(deep, { ...at, t: wanted.t, span: wanted.span, selected: deep.select, camera: null })).toBe(false);
  });
});
