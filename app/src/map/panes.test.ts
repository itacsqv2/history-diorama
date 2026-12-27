import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MapCredit } from '../credits/mapCredit';
import { POINTS_SOURCE } from '../life/mapPoints';
import { DEFAULT_LAYERS } from '../state/layers';
import { watchFirstMap } from './basemap';
import { EVENT_SOURCE } from './events';
import { FLOW_END_SOURCE, FLOW_SOURCE, FLOW_TICK_SOURCE, type Flow } from './flows';
import { fossilIds } from './fossils';
import { sliceIds, type Slice } from './paleo';
import { PLACE_SOURCE } from './places';
import { followsAtOnce, MAX_SKIPPED_TURNS, PaneReports, PLAY_FOLLOW_MS, RIGHT_START_MS, RightDate, startAnyway, STILL_MS, stillDrawing } from './panes';
import { ROAD_SOURCE, type Road } from './roads';
import { polityIds } from './style';

const paleo = (fossils: boolean): MapCredit => ({ kind: 'paleo', model: 'M', fossils }) as MapCredit;
const roads = (id: string) => [{ id }] as unknown as Road[];
const out = { onReference: vi.fn(), onCredit: vi.fn(), onDrawn: vi.fn(), onFlows: vi.fn(), onRoads: vi.fn() };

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

  it('lists the flows of the page\'s date, and names the daughter houses when either map\'s file holds one (#270)', () => {
    const flows = (id: string) => [{ id }] as unknown as Flow[];
    const r = new PaneReports(out);
    r.a.onFlows(flows('1'), true, false);
    expect(out.onFlows.mock.calls).toEqual([[flows('1'), true, false]]);
    r.focus('b', true);
    // Both have the file, and no flow is of the left map's date.
    r.a.onFlows([], false, false);
    r.b.onFlows(flows('2'), true, false);
    expect(out.onFlows).toHaveBeenLastCalledWith([], true, false);
    expect([r.a.clearsFlow(), r.b.clearsFlow()]).toEqual([true, false]);
    // The left map has no file: the right one's flows are listed, and it clears the ones its date leaves behind.
    r.a.onFlows(null, false, false);
    expect(out.onFlows).toHaveBeenLastCalledWith(flows('2'), true, false);
    expect([r.a.clearsFlow(), r.b.clearsFlow()]).toEqual([true, true]);
    // The left map's retry brings it back.
    r.a.onFlows(flows('3'), true, false);
    expect(out.onFlows).toHaveBeenLastCalledWith(flows('3'), true, false);
    expect(r.b.clearsFlow()).toBe(false);
    r.a.onFlows(null, false, false);
    r.focus('a', false);
    expect(out.onFlows).toHaveBeenLastCalledWith([], false, false);
  });

  it('names the Dutch East India voyages when either map\'s file holds one, and stops when the right map closes (#270)', () => {
    const r = new PaneReports(out);
    r.a.onFlows([], false, true);
    expect(out.onFlows).toHaveBeenLastCalledWith([], false, true);
    r.focus('a', true);
    // The left map has no file, the right one has: the legend keeps its line.
    r.a.onFlows(null, false, false);
    r.b.onFlows([], false, true);
    expect(out.onFlows).toHaveBeenLastCalledWith([], false, true);
    r.focus('a', false);
    expect(out.onFlows).toHaveBeenLastCalledWith([], false, false);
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

  it('follows anyway after MAX_SKIPPED_TURNS in a row, then counts again: a source that never loads does not hold Play', () => {
    const { drawn, map, date } = setup();
    map.busy = true;
    date.update(at(1501), true);
    vi.advanceTimersByTime(MAX_SKIPPED_TURNS * PLAY_FOLLOW_MS);
    expect(drawn).toEqual([]);
    vi.advanceTimersByTime(PLAY_FOLLOW_MS);
    expect(drawn).toEqual([1501]);
    date.update(at(1502), true);
    vi.advanceTimersByTime(MAX_SKIPPED_TURNS * PLAY_FOLLOW_MS);
    expect(drawn).toEqual([1501]);
    vi.advanceTimersByTime(PLAY_FOLLOW_MS);
    expect(drawn).toEqual([1501, 1502]);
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

  it('comes from its own wait, because the first-map signal needs an idle map', () => {
    const [done, start] = [vi.fn(), vi.fn()];
    let idle = () => {};
    const map = { on: (_: string, fn: () => void) => void (idle = fn), off: () => {}, loaded: () => false, getZoom: () => 5 };
    const gate = watchFirstMap(map, () => true, done);
    startAnyway(false, true, start);
    vi.advanceTimersByTime(RIGHT_START_MS - 1);
    gate.check();
    expect(start).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(start).toHaveBeenCalledOnce();
    expect(done).not.toHaveBeenCalled();
    // The same gate does release once the map is idle.
    map.loaded = () => true;
    idle();
    expect(done).toHaveBeenCalledOnce();
  });

  it('waits for nothing before the left map has loaded or once the first map is done, and is cancelled in between', () => {
    const start = vi.fn();
    expect(startAnyway(false, false, start)).toBeUndefined();
    expect(startAnyway(true, true, start)).toBeUndefined();
    startAnyway(false, true, start)?.(); // the first map is done, or the page's map goes, during the wait
    vi.advanceTimersByTime(RIGHT_START_MS * 2);
    expect(start).not.toHaveBeenCalled();
  });
});

describe('stillDrawing (#158): what holds a turn of Play back', () => {
  const dated = ['polities@1500', 'polity-labels@1500', 'paleo@m@200', 'fossil-src@s@200', EVENT_SOURCE, PLACE_SOURCE, ROAD_SOURCE, FLOW_SOURCE, FLOW_END_SOURCE, POINTS_SOURCE];
  /** One layer per source, each loaded unless named in `loading`. */
  const map = (loading: string[]) => {
    const sources = ['land', ...dated, FLOW_TICK_SOURCE, 'selected-item'];
    return {
      getLayersOrder: () => ['background', ...sources.map((s) => `layer-${s}`)],
      getLayer: (id: string) => (id === 'background' ? {} : { source: id.slice('layer-'.length) }),
      isSourceLoaded: (id: string) => !loading.includes(id),
    };
  };

  it('is held up by what the date changes', () => {
    expect(stillDrawing(map([]))).toBe(false);
    for (const s of dated) expect(stillDrawing(map([s])), s).toBe(true);
  });

  it('is not held up by the moving tick of a voyage, or by what the date does not change', () => {
    expect(stillDrawing(map([FLOW_TICK_SOURCE, 'selected-item', 'land']))).toBe(false);
  });

  it('knows the real sources: the borders and names of an archive follow the date, the tick does not', () => {
    const ids = polityIds(1500);
    for (const s of [ids.source, ids.labels]) expect(s).toContain('@');
    expect(sliceIds({ ageMa: 200 } as Slice).source).toContain('@');
    expect(fossilIds('s@200').source).toContain('@');
    expect(FLOW_TICK_SOURCE).not.toContain('@');
  });
});
