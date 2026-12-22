import { afterEach, describe, expect, it, vi } from 'vitest';
import { goTo, provideGoTo, withdrawGoTo, type GoTo } from './camera';

const stop: GoTo[] = [];
afterEach(() => {
  for (const move of stop.splice(0)) withdrawGoTo(move);
});
const provide = (move: GoTo, now?: number) => {
  stop.push(move);
  provideGoTo(move, now);
};

describe('goTo', () => {
  it('asks the map that is there', () => {
    const move = vi.fn();
    provide(move);
    goTo([10, 20], 2.4);
    expect(move).toHaveBeenCalledWith([10, 20], 2.4);
  });

  it('keeps the last request made before the map loaded and runs it when the map arrives', () => {
    goTo([1, 2], 3, 1000);
    goTo([10, 20], 2.4, 2000);
    const move = vi.fn();
    provide(move, 3000);
    expect(move).toHaveBeenCalledTimes(1);
    expect(move).toHaveBeenCalledWith([10, 20], 2.4);
    const later = vi.fn();
    provide(later, 3500);
    expect(later).not.toHaveBeenCalled();
  });

  it('drops a request that waited more than 10 s', () => {
    goTo([10, 20], 2.4, 1000);
    const move = vi.fn();
    provide(move, 12_000);
    expect(move).not.toHaveBeenCalled();
  });

  it('does nothing after the map withdraws, and waits for the next one', () => {
    const first = vi.fn();
    provide(first);
    withdrawGoTo(first);
    goTo([5, 6], 2, 100);
    const second = vi.fn();
    provide(second, 200);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith([5, 6], 2);
  });
});
