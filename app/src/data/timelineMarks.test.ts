import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearTimelineMarks, getTimelineMarks, setTimelineMarks, subscribeTimelineMarks, type TimelineMark } from './timelineMarks';

const mark = (id: string, t: number, current = false): TimelineMark => ({ id, t, label: id, current, onActivate: () => {} });

describe('the marks on the timeline axis (#298)', () => {
  afterEach(() => {
    clearTimelineMarks('a');
    clearTimelineMarks('b');
  });

  it('starts empty, and returns the marks of every owner in year order', () => {
    expect(getTimelineMarks()).toEqual([]);
    setTimelineMarks('a', [mark('a2', 1500), mark('a1', 1400)]);
    setTimelineMarks('b', [mark('b1', 1450)]);
    expect(getTimelineMarks().map((m) => m.id)).toEqual(['a1', 'b1', 'a2']);
  });

  it('keeps the marks of one owner when another sets or clears its own', () => {
    setTimelineMarks('a', [mark('a1', 1400)]);
    setTimelineMarks('b', [mark('b1', 1450)]);
    clearTimelineMarks('b');
    expect(getTimelineMarks().map((m) => m.id)).toEqual(['a1']);
    setTimelineMarks('a', [mark('a1', 1400), mark('a2', 1500)]);
    expect(getTimelineMarks()).toHaveLength(2);
  });

  it('replaces an owner\'s marks, and an empty list clears them', () => {
    setTimelineMarks('a', [mark('a1', 1400)]);
    setTimelineMarks('a', [mark('a9', 1600)]);
    expect(getTimelineMarks().map((m) => m.id)).toEqual(['a9']);
    setTimelineMarks('a', []);
    expect(getTimelineMarks()).toEqual([]);
  });

  it('keeps the same array while nothing changes, so a hook does not render again', () => {
    const press = () => {};
    const same = (): TimelineMark => ({ id: 'a1', t: 1400, label: 'x', current: false, onActivate: press });
    setTimelineMarks('a', [same()]);
    const first = getTimelineMarks();
    setTimelineMarks('a', [same()]);
    expect(getTimelineMarks()).toBe(first);
    setTimelineMarks('a', [{ ...same(), current: true }]);
    expect(getTimelineMarks()).not.toBe(first);
  });

  it('cannot be changed by the caller after it was set', () => {
    const list = [mark('a1', 1400)];
    setTimelineMarks('a', list);
    list.push(mark('a2', 1500));
    expect(getTimelineMarks()).toHaveLength(1);
    expect(Object.isFrozen(getTimelineMarks())).toBe(true);
  });

  it('tells the listeners when the marks change, and not when they do not', () => {
    const listener = vi.fn();
    const stop = subscribeTimelineMarks(listener);
    setTimelineMarks('a', [mark('a1', 1400)]);
    expect(listener).toHaveBeenCalledTimes(1);
    setTimelineMarks('a', [{ ...mark('a1', 1400) }]);
    expect(listener).toHaveBeenCalledTimes(2);
    clearTimelineMarks('b');
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    clearTimelineMarks('a');
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
