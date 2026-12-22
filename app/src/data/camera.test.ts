import { afterEach, describe, expect, it, vi } from 'vitest';
import { cameraTo, provideCamera, readCamera, releaseCamera, subscribeCamera, watchCamera, withdrawCamera, type CameraControl } from './camera';

const make = (lon = 1): CameraControl => ({
  to: vi.fn(),
  release: vi.fn(),
  read: () => ({ center: [lon, 2], zoom: 3 }),
  watch: vi.fn(() => () => {}),
});

describe('the camera the map provides (#271)', () => {
  const cleanup: (() => void)[] = [];
  afterEach(() => {
    for (const c of cleanup.splice(0)) c();
  });

  it('does nothing and reads nothing while there is no map', () => {
    expect(cameraTo({ center: [0, 0], zoom: 1 }, true)).toBe(false);
    expect(readCamera()).toBeNull();
    expect(() => releaseCamera(true)).not.toThrow();
    expect(watchCamera(() => {})()).toBeUndefined();
  });

  it('moves, reads and watches the camera provided', () => {
    const camera = make();
    provideCamera(camera);
    cleanup.push(() => withdrawCamera(camera));
    expect(cameraTo({ center: [5, 6], zoom: 7 }, false)).toBe(true);
    expect(camera.to).toHaveBeenCalledWith({ center: [5, 6], zoom: 7 }, false, undefined);
    expect(cameraTo({ center: [5, 6], zoom: 7 }, true, { top: 120, bottom: 70 })).toBe(true);
    expect(camera.to).toHaveBeenLastCalledWith({ center: [5, 6], zoom: 7 }, true, { top: 120, bottom: 70 });
    releaseCamera(true);
    expect(camera.release).toHaveBeenCalledWith(true);
    expect(readCamera()).toEqual({ center: [1, 2], zoom: 3 });
    watchCamera(() => {});
    expect(camera.watch).toHaveBeenCalledOnce();
  });

  it('tells the listeners on every provide and withdraw, as when the map is recreated', () => {
    const onChange = vi.fn();
    cleanup.push(subscribeCamera(onChange));
    const first = make(1);
    provideCamera(first);
    expect(onChange).toHaveBeenCalledTimes(1);
    withdrawCamera(first);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(readCamera()).toBeNull();
    const second = make(9);
    provideCamera(second);
    cleanup.push(() => withdrawCamera(second));
    expect(onChange).toHaveBeenCalledTimes(3);
    expect(readCamera()?.center[0]).toBe(9);
  });

  it('keeps a newer camera when an older one withdraws late, and tells nobody', () => {
    const old = make(1);
    const fresh = make(2);
    provideCamera(old);
    provideCamera(fresh);
    cleanup.push(() => withdrawCamera(fresh));
    const onChange = vi.fn();
    cleanup.push(subscribeCamera(onChange));
    withdrawCamera(old);
    expect(onChange).not.toHaveBeenCalled();
    expect(readCamera()?.center[0]).toBe(2);
  });

  it('stops telling a listener that unsubscribed', () => {
    const onChange = vi.fn();
    subscribeCamera(onChange)();
    const camera = make();
    provideCamera(camera);
    withdrawCamera(camera);
    expect(onChange).not.toHaveBeenCalled();
  });
});
