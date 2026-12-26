import { afterEach, describe, expect, it, vi } from 'vitest';
import { provideCamera, setActiveRightCamera, withdrawCamera, type CameraControl } from './camera';
import { goTo } from './regionGoTo';

const provided: CameraControl[] = [];
afterEach(() => {
  for (const camera of provided.splice(0)) withdrawCamera(camera);
});

function fake(zoom = 5) {
  const to = vi.fn();
  const camera: CameraControl = { to, read: () => ({ center: [0, 0], zoom }), watch: () => () => {} };
  provided.push(camera);
  return { camera, to };
}

describe('goTo', () => {
  it('moves the map that is there, keeping the zoom unless it is above the limit', () => {
    const { camera, to } = fake(5);
    provideCamera(camera);
    goTo([10, 20], 2.4);
    expect(to).toHaveBeenCalledWith({ center: [10, 20], zoom: 2.4 }, true);
    const low = fake(1.5);
    provideCamera(low.camera);
    goTo([10, 20], 2.4);
    expect(low.to).toHaveBeenCalledWith({ center: [10, 20], zoom: 1.5 }, true);
  });

  it('moves the right map, at its own zoom, while that is the active one (#158)', () => {
    const [left, right] = [fake(5), fake(1.5)];
    provideCamera(left.camera);
    setActiveRightCamera(right.camera);
    goTo([10, 20], 2.4);
    setActiveRightCamera(null);
    expect(left.to).not.toHaveBeenCalled();
    expect(right.to).toHaveBeenCalledWith({ center: [10, 20], zoom: 1.5 }, true);
  });

  it('waits for the map and runs the last request when it arrives', () => {
    goTo([1, 2], 3);
    goTo([10, 20], 2.4);
    const { camera, to } = fake(5);
    provideCamera(camera);
    expect(to).toHaveBeenCalledTimes(1);
    expect(to).toHaveBeenCalledWith({ center: [10, 20], zoom: 2.4 }, true);
    const later = fake(5);
    provideCamera(later.camera);
    expect(later.to).not.toHaveBeenCalled();
  });

  it('drops a request that waited more than 10 s', () => {
    let clock = 1000;
    goTo([10, 20], 2.4, () => clock);
    clock = 12_000;
    const { camera, to } = fake();
    provideCamera(camera);
    expect(to).not.toHaveBeenCalled();
    const next = fake();
    provideCamera(next.camera);
    expect(next.to).not.toHaveBeenCalled();
  });
});
