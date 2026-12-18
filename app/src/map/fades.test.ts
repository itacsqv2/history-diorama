import { describe, expect, it } from 'vitest';
import { fadeControl, REST_MS } from './fades';

function fakeTimers() {
  let now = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let next = 1;
  return {
    set: (fn: () => void, ms: number) => {
      timers.set(next, { at: now + ms, fn });
      return next++;
    },
    clear: (id: unknown) => void timers.delete(id as number),
    advance(ms: number) {
      now += ms;
      for (const [id, t] of [...timers]) if (t.at <= now) {
        timers.delete(id);
        t.fn();
      }
    },
  };
}

describe('label fades are off while the date moves, back when it rests (design 3.6)', () => {
  it('turns the fade off at once and restores it REST_MS after the last change', () => {
    const map = { _fadeDuration: 300 };
    const clock = fakeTimers();
    const fades = fadeControl(map, clock);
    fades.quiet();
    expect(map._fadeDuration).toBe(0);
    clock.advance(REST_MS - 50);
    fades.quiet(); // the reader keeps scrubbing
    clock.advance(REST_MS - 50);
    expect(map._fadeDuration).toBe(0);
    clock.advance(100);
    expect(map._fadeDuration).toBe(300);
  });

  it('with reduced motion the fade is off from the start and never comes back (#206)', () => {
    const map = { _fadeDuration: 300 };
    const clock = fakeTimers();
    const fades = fadeControl(map, clock, () => true);
    expect(map._fadeDuration).toBe(0);
    fades.quiet();
    clock.advance(REST_MS + 1);
    expect(map._fadeDuration).toBe(0);
    fades.dispose();
    expect(map._fadeDuration).toBe(0);
  });

  it('dispose restores the fade', () => {
    const map = { _fadeDuration: 300 };
    const fades = fadeControl(map, fakeTimers());
    fades.quiet();
    fades.dispose();
    expect(map._fadeDuration).toBe(300);
  });

  it('does nothing when MapLibre has no such field (a renamed private field never breaks the map)', () => {
    const map: Record<string, unknown> = {};
    const fades = fadeControl(map, fakeTimers());
    fades.quiet();
    fades.dispose();
    expect(map).toEqual({});
  });
});
