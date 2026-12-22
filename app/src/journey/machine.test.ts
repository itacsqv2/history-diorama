import { describe, expect, it } from 'vitest';
import { clampStep, DWELL_MS, initialJourney, reduceJourney, type JourneyAction, type JourneyState } from './machine';

const run = (state: JourneyState, ...actions: JourneyAction[]) => actions.reduce(reduceJourney, state);

describe('the journey state machine (#271)', () => {
  it('opens on the step of the link, with Play off', () => {
    expect(initialJourney(9, 3)).toEqual({ index: 3, count: 9, playing: false });
    expect(initialJourney(9)).toMatchObject({ index: 0, playing: false });
  });

  it('keeps a link whose step is out of range on the nearest step', () => {
    expect(initialJourney(9, 40).index).toBe(8);
    expect(initialJourney(9, -2).index).toBe(0);
    expect(clampStep(Number.NaN, 5)).toBe(0);
    expect(clampStep(2.7, 5)).toBe(2);
    expect(clampStep(3, 0)).toBe(0);
  });

  it('moves forward and back and stops at both ends', () => {
    const s = initialJourney(3);
    expect(run(s, { type: 'back' })).toBe(s);
    expect(run(s, { type: 'next' }, { type: 'next' }).index).toBe(2);
    const end = run(s, { type: 'next' }, { type: 'next' });
    expect(run(end, { type: 'next' })).toBe(end);
    expect(run(end, { type: 'back' }).index).toBe(1);
  });

  it('goes to a step, and does nothing when it is already there', () => {
    const s = initialJourney(5, 2);
    expect(run(s, { type: 'go', index: 2 })).toBe(s);
    expect(run(s, { type: 'go', index: 4 }).index).toBe(4);
    expect(run(s, { type: 'go', index: 99 }).index).toBe(4);
  });

  it('plays only when allowed and when there is more than one step', () => {
    expect(run(initialJourney(3), { type: 'play', allowed: true }).playing).toBe(true);
    expect(run(initialJourney(3), { type: 'play', allowed: false }).playing).toBe(false);
    expect(run(initialJourney(1), { type: 'play', allowed: true }).playing).toBe(false);
    expect(run(initialJourney(3), { type: 'toggle', allowed: false }).playing).toBe(false);
  });

  it('toggles Play and pauses', () => {
    const playing = run(initialJourney(3), { type: 'toggle', allowed: true });
    expect(playing.playing).toBe(true);
    expect(run(playing, { type: 'toggle', allowed: true }).playing).toBe(false);
    expect(run(playing, { type: 'pause' }).playing).toBe(false);
    const paused = initialJourney(3);
    expect(run(paused, { type: 'pause' })).toBe(paused);
  });

  it('advances at the end of a dwell, and stops on the last step', () => {
    let s = run(initialJourney(3), { type: 'play', allowed: true });
    s = reduceJourney(s, { type: 'dwelled' });
    expect(s).toMatchObject({ index: 1, playing: true });
    s = reduceJourney(s, { type: 'dwelled' });
    expect(s).toMatchObject({ index: 2, playing: false });
    expect(reduceJourney(s, { type: 'dwelled' })).toBe(s);
  });

  it('ignores a dwell that ends after a pause', () => {
    const s = initialJourney(3);
    expect(reduceJourney(s, { type: 'dwelled' })).toBe(s);
  });

  it('keeps Play running when the reader steps forward by hand, and stops it on the last step', () => {
    let s = run(initialJourney(3), { type: 'play', allowed: true }, { type: 'next' });
    expect(s).toMatchObject({ index: 1, playing: true });
    s = reduceJourney(s, { type: 'next' });
    expect(s).toMatchObject({ index: 2, playing: false });
  });

  it('starts again from the first step when Play is pressed on the last', () => {
    const end = initialJourney(3, 2);
    expect(run(end, { type: 'play', allowed: true })).toMatchObject({ index: 0, playing: true });
  });

  it('dwells 7 seconds', () => {
    expect(DWELL_MS).toBe(7000);
  });
});
