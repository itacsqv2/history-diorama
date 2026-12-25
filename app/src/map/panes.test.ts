import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MapCredit } from '../credits/mapCredit';
import { DEFAULT_LAYERS } from '../state/layers';
import { followsAtOnce, PaneReports } from './panes';
import type { Road } from './roads';

const paleo = (fossils: boolean): MapCredit => ({ kind: 'paleo', model: 'M', fossils }) as MapCredit;
const roads = (id: string) => [{ id }] as unknown as Road[];
const out = { onReference: vi.fn(), onCredit: vi.fn(), onDrawn: vi.fn(), onRoads: vi.fn() };

describe('PaneReports (#158): what the page credits with two maps', () => {
  beforeEach(() => vi.clearAllMocks());

  it('passes every report of the only map straight through', () => {
    const r = new PaneReports(out);
    const credit = paleo(false);
    r.a.onReference({ shown: true, legend: true });
    r.a.onCredit(credit);
    r.a.onDrawn(DEFAULT_LAYERS);
    r.a.onRoads(roads('1'));
    expect(out.onReference).toHaveBeenCalledWith({ shown: true, legend: true });
    expect(out.onCredit.mock.calls).toEqual([[credit]]);
    expect(out.onDrawn.mock.calls).toEqual([[DEFAULT_LAYERS]]);
    expect(out.onRoads.mock.calls).toEqual([[roads('1'), true]]);
  });

  it('credits a source that either map draws, and drops it when the right map closes', () => {
    const r = new PaneReports(out);
    r.focus('a', true);
    r.a.onReference({ shown: false, legend: false });
    r.b.onReference({ shown: true, legend: true });
    expect(out.onReference).toHaveBeenLastCalledWith({ shown: true, legend: true });
    r.a.onCredit(paleo(false));
    r.b.onCredit(paleo(true));
    expect(out.onCredit).toHaveBeenLastCalledWith(paleo(true));
    r.focus('a', false);
    expect(out.onReference).toHaveBeenLastCalledWith({ shown: false, legend: false });
    expect(out.onCredit).toHaveBeenLastCalledWith(paleo(false));
  });

  it('reports the layers drawn only when both maps have drawn them, or when the right one closes', () => {
    const r = new PaneReports(out);
    const off = { ...DEFAULT_LAYERS, reference: !DEFAULT_LAYERS.reference };
    r.focus('a', true);
    r.b.onDrawn(DEFAULT_LAYERS);
    r.a.onDrawn(off);
    expect(out.onDrawn).not.toHaveBeenCalled();
    r.b.onDrawn({ ...off });
    expect(out.onDrawn.mock.calls).toEqual([[off]]);
    r.a.onDrawn(DEFAULT_LAYERS);
    r.focus('a', false);
    expect(out.onDrawn).toHaveBeenLastCalledWith(DEFAULT_LAYERS);
  });

  it('lists the roads of the active map, and says a road is drawn when either map draws one', () => {
    const r = new PaneReports(out);
    r.focus('a', true);
    r.a.onRoads([]);
    r.b.onRoads(roads('2'));
    expect(out.onRoads).toHaveBeenLastCalledWith([], true);
    r.focus('b', true);
    expect(out.onRoads).toHaveBeenLastCalledWith(roads('2'), true);
    r.focus('a', false);
    expect(out.onRoads).toHaveBeenLastCalledWith([], false);
  });
});

describe('the right map\'s date', () => {
  it('waits for stillness inside a renderer and follows at once into another', () => {
    expect(followsAtOnce({ t: 1500, span: 200 }, { t: 1501, span: 200 })).toBe(false);
    expect(followsAtOnce({ t: 1500, span: 200 }, { t: -10_000_000, span: 200 })).toBe(true);
  });
});
