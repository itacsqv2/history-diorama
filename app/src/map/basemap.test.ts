import { afterEach, describe, expect, it, vi } from 'vitest';
import { FIRST_MAP_TIMEOUT_MS, loadFullBasemap, PREVIEW_BELOW_ZOOM, startsWithPreview, watchFirstMap } from './basemap';
import { bordersSettled, LOADED, type BorderLoad } from './failures';
import { BASEMAP, baseStyle } from './style';

/** #240: the first frame of a world view draws a coarse land outline, and the full basemap follows. */
describe('basemap preview', () => {
  it('starts a world view with the preview and a link at a closer zoom with the full files', () => {
    expect(startsWithPreview(undefined)).toBe(true);
    expect(startsWithPreview(null)).toBe(true);
    expect(startsWithPreview(PREVIEW_BELOW_ZOOM - 0.1)).toBe(true);
    expect(startsWithPreview(PREVIEW_BELOW_ZOOM)).toBe(false);
    expect(startsWithPreview(11)).toBe(false);
  });

  it('points the style at the preview land and empty lakes and rivers, and at the full files by default', () => {
    const full = baseStyle({}).sources as Record<string, { data: unknown }>;
    expect(full.land.data).toBe(BASEMAP.land);
    expect(full.lakes.data).toBe(BASEMAP.lakes);
    expect(full.rivers.data).toBe(BASEMAP.rivers);
    const preview = baseStyle({}, 'preview').sources as Record<string, { data: unknown }>;
    expect(preview.land.data).toBe(BASEMAP.landPreview);
    expect(preview.lakes.data).toEqual({ type: 'FeatureCollection', features: [] });
    expect(preview.rivers.data).toEqual({ type: 'FeatureCollection', features: [] });
  });

  it('keeps the same layers, in the same order, whichever way it starts', () => {
    expect(baseStyle({}, 'preview').layers).toEqual(baseStyle({}).layers);
  });

  it('swaps each source to its full file with setData, and skips a source the map does not have', () => {
    const setData = vi.fn();
    const sources: Record<string, { setData: typeof setData } | undefined> = { land: { setData }, lakes: { setData }, rivers: undefined };
    expect(loadFullBasemap({ getSource: (id) => sources[id] })).toBe(2);
    expect(setData.mock.calls).toEqual([[BASEMAP.land], [BASEMAP.lakes]]);
  });
});

/** A map for the gate: idle listeners, `loaded` and the zoom are set by the test. */
function gateMap(zoom = 1) {
  const listeners = new Set<() => void>();
  const map = {
    zoom,
    isLoaded: true,
    on: (_: 'idle', f: () => void) => void listeners.add(f),
    off: (_: 'idle', f: () => void) => void listeners.delete(f),
    loaded: () => map.isLoaded,
    getZoom: () => map.zoom,
  };
  const idle = () => [...listeners].forEach((f) => f());
  return { map, idle, listeners };
}

describe('watchFirstMap (#240): the preview and the held neighbours never stay for the session', () => {
  afterEach(() => vi.useRealTimers());

  it('(a) releases at the first idle after the borders of the current date are settled, once, and stops listening', () => {
    const { map, idle, listeners } = gateMap();
    let settled = false;
    const done = vi.fn();
    const gate = watchFirstMap(map, () => settled, done);
    idle();
    expect(done).not.toHaveBeenCalled();
    settled = true;
    gate.check(); // the page tells the gate the state changed: the map is idle now
    expect(done).toHaveBeenCalledTimes(1);
    idle();
    gate.check();
    expect(done).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
  });

  it('(a) follows the date at the time, not the date at mount: settled can turn true for a later date', () => {
    const { map, idle } = gateMap();
    const state = { target: 'era-a-never-loads' as string | null, shown: false };
    const done = vi.fn();
    watchFirstMap(map, () => state.target === null || state.shown, done);
    idle();
    expect(done).not.toHaveBeenCalled();
    state.target = null; // the reader moves to a date with no archive before the first one shows
    idle();
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('does not release from a map that is not idle, only at the next idle', () => {
    const { map, idle } = gateMap();
    const done = vi.fn();
    const gate = watchFirstMap(map, () => true, done);
    map.isLoaded = false;
    gate.check();
    expect(done).not.toHaveBeenCalled();
    map.isLoaded = true;
    idle();
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('(b) releases at the first idle when the map is at zoom 4 or closer, even with borders still loading', () => {
    const { map, idle } = gateMap(PREVIEW_BELOW_ZOOM - 0.1);
    const done = vi.fn();
    watchFirstMap(map, () => false, done);
    idle();
    expect(done).not.toHaveBeenCalled();
    map.zoom = PREVIEW_BELOW_ZOOM; // the reader zooms in before the borders load
    idle();
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('(c) releases 4 s after the first idle when the borders never settle, and not before', () => {
    vi.useFakeTimers();
    const { map, idle } = gateMap();
    const done = vi.fn();
    watchFirstMap(map, () => false, done);
    vi.advanceTimersByTime(60_000); // no idle yet: the timer has not started
    expect(done).not.toHaveBeenCalled();
    idle();
    idle(); // a second idle does not restart the timer
    vi.advanceTimersByTime(FIRST_MAP_TIMEOUT_MS - 1);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('a release by settling cancels the timeout, and stop() ends everything', () => {
    vi.useFakeTimers();
    const a = gateMap();
    const doneA = vi.fn();
    watchFirstMap(a.map, () => true, doneA);
    a.idle();
    vi.advanceTimersByTime(60_000);
    expect(doneA).toHaveBeenCalledTimes(1);
    const b = gateMap();
    const doneB = vi.fn();
    const gate = watchFirstMap(b.map, () => false, doneB);
    b.idle();
    gate.stop();
    vi.advanceTimersByTime(60_000);
    b.idle();
    expect(doneB).not.toHaveBeenCalled();
    expect(b.listeners.size).toBe(0);
  });
});

describe('bordersSettled', () => {
  const none = { kind: 'none' } as const satisfies BorderLoad;
  const loaded = LOADED;
  const index = { layer: 'x' };

  it('is false while the era index loads, true when it failed (no archive will ever show)', () => {
    expect(bordersSettled({ loaded: null, target: { start: 1500 }, shownStart: null, load: loaded })).toBe(false);
    expect(bordersSettled({ loaded: 'failed', target: { start: 1500 }, shownStart: null, load: loaded })).toBe(true);
  });

  it('is true for a date without an archive, outside every era or in an era with no tiles', () => {
    expect(bordersSettled({ loaded: index, target: null, shownStart: null, load: loaded })).toBe(true);
  });

  it('is true once the archive of the current date is shown, false while it loads or when another era is shown', () => {
    expect(bordersSettled({ loaded: index, target: { start: 1500 }, shownStart: null, load: loaded })).toBe(false);
    expect(bordersSettled({ loaded: index, target: { start: 1500 }, shownStart: 1000, load: loaded })).toBe(false);
    expect(bordersSettled({ loaded: index, target: { start: 1500 }, shownStart: 1500, load: loaded })).toBe(true);
  });

  it('is true when the archive of the date failed, with nothing shown or with an older archive shown', () => {
    expect(bordersSettled({ loaded: index, target: { start: 1500 }, shownStart: null, load: none })).toBe(true);
    expect(bordersSettled({ loaded: index, target: { start: 1500 }, shownStart: 1000, load: { kind: 'stale', shownYear: 1400, tiles: [] } })).toBe(true);
  });

  it('follows the date: loading for one date, settled once the reader moves to a date with no archive', () => {
    expect(bordersSettled({ loaded: index, target: { start: 1500 }, shownStart: null, load: loaded })).toBe(false);
    expect(bordersSettled({ loaded: index, target: null, shownStart: null, load: loaded })).toBe(true);
  });
});
