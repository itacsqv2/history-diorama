import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MapCredit } from '../credits/mapCredit';
import { DEFAULT_LAYERS } from '../state/layers';
import { watchFirstMap } from './basemap';
import { followsAtOnce, PaneReports, PLAY_FOLLOW_MS, RIGHT_START_MS, RightDate, startAnyway, STILL_MS } from './panes';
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

describe('RightDate (#158): when the right map takes the page\'s date', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const at = (t: number) => ({ t, span: 200 });
  function setup() {
    const drawn: number[] = [];
    const map = { busy: false };
    return { drawn, map, date: new RightDate(at(1500), (v) => drawn.push(v.t), () => map.busy) };
  }

  it('waits for stillness in a scrub by hand: every step starts the wait again', () => {
    const { drawn, date } = setup();
    for (let t = 1501; t <= 1520; t++) {
      date.update(at(t), false);
      vi.advanceTimersByTime(STILL_MS - 1);
    }
    expect(drawn).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(drawn).toEqual([1520]);
  });

  it('draws nothing when the scrub comes back to the date on screen', () => {
    const { drawn, date } = setup();
    date.update(at(1501), false);
    date.update(at(1500), false);
    vi.advanceTimersByTime(STILL_MS * 2);
    expect(drawn).toEqual([]);
  });

  it('follows Play once per interval with the newest date, and once more when Play stops', () => {
    const { drawn, date } = setup();
    // 2.5 intervals in steps of 100 ms, one year a step.
    for (let i = 0; i < (2.5 * PLAY_FOLLOW_MS) / 100; i++) {
      date.update(at(1500 + i), true);
      vi.advanceTimersByTime(100);
    }
    expect(drawn).toEqual([1509, 1519]);
    date.update(at(1525), false);
    expect(drawn).toEqual([1509, 1519, 1525]);
    vi.advanceTimersByTime(5 * PLAY_FOLLOW_MS);
    expect(drawn).toHaveLength(3);
  });

  it('skips the turn while the map is still drawing, and does not make it up in between', () => {
    const { drawn, map, date } = setup();
    date.update(at(1501), true);
    map.busy = true;
    vi.advanceTimersByTime(PLAY_FOLLOW_MS);
    expect(drawn).toEqual([]);
    map.busy = false;
    date.update(at(1510), true);
    vi.advanceTimersByTime(PLAY_FOLLOW_MS - 1);
    expect(drawn).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(drawn).toEqual([1510]);
    // The last date is never skipped.
    map.busy = true;
    date.update(at(1511), false);
    expect(drawn).toEqual([1510, 1511]);
  });

  it('follows at once into another renderer, and the next turn of Play is a whole interval later', () => {
    const { drawn, date } = setup();
    expect(followsAtOnce(at(1500), at(1501))).toBe(false);
    date.update(at(1501), true);
    vi.advanceTimersByTime(PLAY_FOLLOW_MS - 100);
    date.update(at(-10_000_000), true);
    expect(drawn).toEqual([-10_000_000]);
    date.update(at(-9_999_999), true);
    vi.advanceTimersByTime(PLAY_FOLLOW_MS - 1);
    expect(drawn).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(drawn).toEqual([-10_000_000, -9_999_999]);
  });

  it('draws nothing after dispose', () => {
    const { drawn, date } = setup();
    date.update(at(1501), false);
    date.dispose();
    vi.advanceTimersByTime(STILL_MS * 2);
    expect(drawn).toEqual([]);
  });
});

describe('the start of the right map when the left one never settles (#158)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('comes from its own wait: the first-map signal never fires on a map that is never idle', () => {
    const [done, start] = [vi.fn(), vi.fn()];
    watchFirstMap({ on: () => {}, off: () => {}, loaded: () => false, getZoom: () => 5 }, () => false, done);
    startAnyway(start);
    vi.advanceTimersByTime(RIGHT_START_MS - 1);
    expect(start).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(start).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(60_000);
    expect(done).not.toHaveBeenCalled();
  });

  it('is cancelled when the first map is done, or the comparison closes, before that', () => {
    const start = vi.fn();
    startAnyway(start)();
    vi.advanceTimersByTime(RIGHT_START_MS * 2);
    expect(start).not.toHaveBeenCalled();
  });
});
