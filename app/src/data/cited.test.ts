import { afterEach, describe, expect, it } from 'vitest';
import { getCited, setCited } from './cited';

describe('the polities a journey cites (#271)', () => {
  afterEach(() => setCited([]));

  it('starts empty and holds what was set', () => {
    expect(getCited()).toEqual([]);
    setCited(['wd:Q1', 'wd:Q2']);
    expect(getCited()).toEqual(['wd:Q1', 'wd:Q2']);
  });

  it('keeps the same array while the list is the same, so a hook does not render again', () => {
    setCited(['wd:Q1']);
    const first = getCited();
    setCited(['wd:Q1']);
    expect(getCited()).toBe(first);
    setCited([]);
    const none = getCited();
    setCited([]);
    expect(getCited()).toBe(none);
  });

  it('cannot be changed by the caller after it was set', () => {
    const ids = ['wd:Q1'];
    setCited(ids);
    ids.push('wd:Q9');
    expect(getCited()).toEqual(['wd:Q1']);
    expect(Object.isFrozen(getCited())).toBe(true);
  });
});
