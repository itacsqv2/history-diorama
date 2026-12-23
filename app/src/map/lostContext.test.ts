import { describe, expect, it } from 'vitest';
import { contextLost } from './lostContext';

/** Runs the event as React does: a report outside `flush` unmounts in a later task, one inside it at once. */
function lose(style: unknown): string[] {
  const steps: string[] = [];
  let flushing = false;
  const later: (() => void)[] = [];
  const unmount = () => steps.push('unmount');
  contextLost(
    { style },
    () => (flushing ? unmount() : later.push(unmount)),
    (fn) => {
      flushing = true;
      fn();
      flushing = false;
    },
  );
  steps.push('event ends');
  for (const run of later) run();
  return steps;
}

describe('contextLost (#329)', () => {
  it('unmounts a map without a style before anything else can read its camera', () => {
    expect(lose(null)).toEqual(['unmount', 'event ends']);
    expect(lose(undefined)).toEqual(['unmount', 'event ends']);
  });

  it('lets MapLibre finish a worker restart, which rebuilds the style after the event, before the unmount', () => {
    expect(lose({})).toEqual(['event ends', 'unmount']);
  });
});
