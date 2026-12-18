import { describe, expect, it, vi } from 'vitest';
import { afterFirstMap, loadFullBasemap, PREVIEW_BELOW_ZOOM, startsWithPreview } from './basemap';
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

const fakeMapState = { opacity: null as number | null };
const fakeLayers = (opacity: number | null) => (opacity === null ? [{ id: 'land' }] : [{ id: 'polity-fill@1500', paint: { 'fill-opacity': opacity } }]);

describe('afterFirstMap', () => {
  function setup(political: boolean) {
    const listeners = new Set<() => void>();
    const map = {
      on: (_: 'idle', f: () => void) => void listeners.add(f),
      off: (_: 'idle', f: () => void) => void listeners.delete(f),
      getStyle: () => ({ layers: fakeLayers(fakeMapState.opacity) }),
    };
    const fn = vi.fn();
    const stop = afterFirstMap(map, political, fn);
    const idle = () => [...listeners].forEach((f) => f());
    return { fn, idle, stop, listeners };
  }

  it('waits for an opaque polity fill on a political date, runs once, and stops listening', () => {
    const { fn, idle, listeners } = setup(true);
    fakeMapState.opacity = null;
    idle();
    fakeMapState.opacity = 0;
    idle();
    expect(fn).not.toHaveBeenCalled();
    fakeMapState.opacity = 1;
    idle();
    idle();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
  });

  it('runs at the first idle when the date draws no polity layer (deep time, prehistory)', () => {
    const { fn, idle } = setup(false);
    fakeMapState.opacity = null;
    idle();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('runs nothing after the cleanup', () => {
    const { fn, idle, stop } = setup(false);
    stop();
    idle();
    expect(fn).not.toHaveBeenCalled();
  });
});
