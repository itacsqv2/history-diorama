import { describe, expect, it } from 'vitest';
import { playGate, startPlay, STEP_MS, type PlayHost } from './play';
import { DEFAULT_T, TIMELINE_END, TIMELINE_START } from './scale';
import { dateEdited } from './url';

/** A fake animation-frame clock: `frame(ms)` runs the pending callback `ms` after the last frame. */
function fakeFrames(span: number) {
  let now = 0;
  let pending: ((t: number) => void) | null = null;
  const dates: number[] = [];
  let ended = 0;
  const host: PlayHost = {
    span: () => span,
    setT: (t) => dates.push(t),
    onEnd: () => ended++,
    now: () => now,
    raf: (cb) => {
      pending = cb;
      return 1;
    },
    caf: () => {
      pending = null;
    },
  };
  return {
    host,
    dates,
    ended: () => ended,
    frame(ms: number) {
      now += ms;
      const cb = pending;
      pending = null;
      cb?.(now);
    },
  };
}

describe('play (design 2, "Timeline"): 1/12 of the window per second', () => {
  it('moves 10 years per second on a 120-year window', () => {
    const f = fakeFrames(120);
    startPlay(1500, f.host);
    for (let i = 0; i < 60; i++) f.frame(1000 / 60);
    expect(f.dates.at(-1)).toBeCloseTo(1510, 6);
  });

  it('loses no time when frames are long or uneven (the map busy on the main thread)', () => {
    const f = fakeFrames(120);
    startPlay(1500, f.host);
    for (const ms of [16, 500, 16, 300, 168]) f.frame(ms);
    expect(f.dates.at(-1)).toBeCloseTo(1510, 6);
  });

  it('integrates from its own position, not from the date the host last rendered', () => {
    // The host never re-reads the date: a stale render cannot pull play back.
    const f = fakeFrames(120);
    startPlay(1500, f.host);
    f.frame(500);
    f.frame(500);
    expect(f.dates).toEqual([1505, 1510]);
  });

  it('never moves back on a first frame stamped before play was pressed, and counts no time twice', () => {
    // A frame's timestamp is when the frame started, which can be before `now()` at the press.
    const f = fakeFrames(120);
    startPlay(1500, f.host);
    f.frame(-7);
    expect(f.dates).toEqual([1500]);
    f.frame(1007);
    expect(f.dates.at(-1)).toBeCloseTo(1510, 6);
  });

  it('stops where the borders end and calls onEnd once', () => {
    const f = fakeFrames(120);
    startPlay(DEFAULT_T - 1, f.host);
    f.frame(1000);
    f.frame(1000);
    expect(f.ended()).toBe(1);
    expect(f.dates).toEqual([DEFAULT_T]);
  });

  it.each([
    ['on the last day', DEFAULT_T],
    ['on a rounded link to the last day', 2024.997],
    ['after it', 2026],
    ['at the end of the axis', TIMELINE_END],
  ])('pressed %s, starts again one window earlier and runs to the last day (#330)', (_, start) => {
    const f = fakeFrames(120);
    startPlay(start, f.host);
    expect(f.dates).toEqual([DEFAULT_T - 120]);
    for (let i = 0; i < 13; i++) f.frame(1000);
    expect(f.dates.at(-1)).toBe(DEFAULT_T);
    expect(Math.max(...f.dates)).toBe(DEFAULT_T);
    expect(f.ended()).toBe(1);
  });

  it('pressed before the last day, goes on from where it is (#330)', () => {
    const f = fakeFrames(120);
    startPlay(2000, f.host);
    expect(f.dates).toEqual([]);
    f.frame(1000);
    expect(f.dates).toEqual([2010]);
  });

  it('starts again no earlier than the start of the axis', () => {
    const f = fakeFrames(2 * -TIMELINE_START);
    startPlay(DEFAULT_T, f.host);
    expect(f.dates).toEqual([TIMELINE_START]);
  });

  it('with reduced motion it steps once per second by the same amount and moves nothing between steps (#206)', () => {
    const f = fakeFrames(120);
    startPlay(1500, f.host, true);
    for (let i = 0; i < 59; i++) f.frame(1000 / 60);
    expect(f.dates).toEqual([]);
    f.frame(1000 / 60 + 1);
    expect(f.dates).toEqual([1510]);
    for (let i = 0; i < 30; i++) f.frame(1000 / 60);
    expect(f.dates).toEqual([1510]);
    f.frame(STEP_MS);
    expect(f.dates).toEqual([1510, 1520]);
  });

  it('with reduced motion it follows the same start and stop (#206, #330)', () => {
    const f = fakeFrames(120);
    startPlay(DEFAULT_T, f.host, true);
    expect(f.dates).toEqual([DEFAULT_T - 120]);
    for (let i = 0; i < 13; i++) f.frame(STEP_MS);
    expect(f.dates.at(-1)).toBe(DEFAULT_T);
    expect(f.ended()).toBe(1);
  });

  it('stop cancels the next frame', () => {
    const f = fakeFrames(120);
    const stop = startPlay(1500, f.host);
    f.frame(100);
    stop();
    f.frame(100);
    expect(f.dates).toHaveLength(1);
  });
});

describe('only Play moves the date while it runs (#339)', () => {
  /** Play wired as the timeline wires it, on the fake clock. */
  function playing() {
    const f = fakeFrames(120);
    const gate = playGate(f.host.setT);
    const stop = startPlay(1500, { ...f.host, setT: gate.playDate });
    let stopped = 0;
    const release = gate.hold(() => {
      stopped++;
      stop();
    });
    return { f, gate, release, stopped: () => stopped };
  }

  it('stops Play before another date is set, so no later frame writes over it', () => {
    const { f, gate, stopped } = playing();
    f.frame(1000);
    gate.setDate(1789);
    f.frame(1000);
    f.frame(1000);
    expect(f.dates).toEqual([1510, 1789]);
    expect(stopped()).toBe(1);
  });

  it('leaves Play running for its own frames, and stops nothing after the release', () => {
    const { f, gate, release, stopped } = playing();
    f.frame(1000);
    f.frame(1000);
    expect(f.dates).toEqual([1510, 1520]);
    release();
    gate.setDate(1789);
    expect(stopped()).toBe(0);
  });

  it('takes an edit of the hash as a new date only when `t` changes', () => {
    expect(dateEdited('#t=1500&s=20', '#t=1450&s=20')).toBe(true);
    expect(dateEdited('#t=1500&s=20', '#t=1500&s=200&j=fixture-voyage.2')).toBe(false);
    expect(dateEdited('#t=1400', '#lang=en')).toBe(true);
  });
});
