/**
 * The state of an open journey (#271, design 2): the step the reader is on and whether Play is running.
 * Play starts off and only the reader turns it on. It stops by itself on the last step. It never runs
 * in a one-step journey or with reduced motion, where the reader moves by hand.
 */
export interface JourneyState {
  /** The step, from 0. */
  index: number;
  count: number;
  playing: boolean;
}

export type JourneyAction =
  | { type: 'go'; index: number }
  | { type: 'next' }
  | { type: 'back' }
  | { type: 'play'; allowed: boolean }
  | { type: 'pause' }
  | { type: 'toggle'; allowed: boolean }
  /** The dwell on the current step ended while Play ran. */
  | { type: 'dwelled' };

/** How long Play stays on a step, in milliseconds (design 2). */
export const DWELL_MS = 7000;

export function initialJourney(count: number, index = 0): JourneyState {
  return { index: clampStep(index, count), count, playing: false };
}

export function clampStep(index: number, count: number): number {
  return Math.min(Math.max(Math.trunc(index) || 0, 0), Math.max(count - 1, 0));
}

export function reduceJourney(state: JourneyState, action: JourneyAction): JourneyState {
  const last = state.count - 1;
  switch (action.type) {
    case 'go':
      return clampStep(action.index, state.count) === state.index ? state : { ...state, index: clampStep(action.index, state.count) };
    case 'next':
      return state.index >= last ? state : { ...state, index: state.index + 1, playing: state.playing && state.index + 1 < last };
    case 'back':
      return state.index <= 0 ? state : { ...state, index: state.index - 1 };
    case 'play':
      // Pressing Play on the last step starts again from the first.
      return action.allowed && state.count > 1 ? { ...state, index: state.index >= last ? 0 : state.index, playing: true } : state;
    case 'pause':
      return state.playing ? { ...state, playing: false } : state;
    case 'toggle':
      return reduceJourney(state, state.playing ? { type: 'pause' } : { type: 'play', allowed: action.allowed });
    case 'dwelled':
      return state.playing ? reduceJourney(state, { type: 'next' }) : state;
  }
}
