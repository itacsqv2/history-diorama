/**
 * When the polity filter changes (design 2 "Borders through time", 3.6 "Filtering").
 *
 * - The polity layer can differ between two years only at a documented change year, so the filter
 *   follows `changeKey`, not the date itself.
 * - While the reader drags, the filter changes at most once per `FILTER_INTERVAL_MS`, and the final
 *   value always applies (`throttleLatest`).
 */
export const FILTER_INTERVAL_MS = 120;

/**
 * The year whose polity state is shown at `t`: the largest change year at or before `floor(t)`.
 * Two dates with the same key show the same polities. Before the first change year the key is the
 * year itself. Without change years (the file failed to load) every year is its own key, which is
 * always correct, only slower.
 */
export function changeKey(changeYears: readonly number[], t: number): number {
  const year = Math.floor(t);
  if (changeYears.length === 0 || year < changeYears[0]) return year;
  let lo = 0;
  let hi = changeYears.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (changeYears[mid] <= year) lo = mid;
    else hi = mid - 1;
  }
  return changeYears[lo];
}

/**
 * The year the polity filter uses at `t` inside an era that starts at `eraStart`. Every row starts
 * and ends on a change year, so the key selects the same rows as `t`. Era copies are clipped to the
 * era (design 3.6), so the year is never earlier than the era start: a copy cut at 1500 has f = 1500
 * even when 1500 is not a change year.
 */
export function filterYear(changeYears: readonly number[], t: number, eraStart: number): number {
  return Math.max(changeKey(changeYears, t), eraStart);
}

export interface Throttled<T> {
  /** Offers a value. It applies now if the last one applied `interval` ms ago or more, else when that time is up. */
  push(value: T): void;
  /** Drops a pending value. */
  cancel(): void;
}

/**
 * Calls `apply` at most once per `interval` ms. A value pushed during the quiet time replaces any
 * pending one and applies when the quiet time ends, so the last value always applies.
 */
export function throttleLatest<T>(
  apply: (value: T) => void,
  interval: number = FILTER_INTERVAL_MS,
  clock: { now(): number; set(fn: () => void, ms: number): unknown; clear(id: unknown): void } = {
    now: () => performance.now(),
    set: (fn, ms) => window.setTimeout(fn, ms),
    clear: (id) => window.clearTimeout(id as number),
  },
): Throttled<T> {
  let last = Number.NEGATIVE_INFINITY;
  let timer: unknown = null;
  let pending: { value: T } | null = null;

  const flush = () => {
    timer = null;
    if (!pending) return;
    const { value } = pending;
    pending = null;
    last = clock.now();
    apply(value);
  };

  return {
    push(value) {
      pending = { value };
      if (timer !== null) return;
      const wait = last + interval - clock.now();
      if (wait <= 0) flush();
      else timer = clock.set(flush, wait);
    },
    cancel() {
      if (timer !== null) clock.clear(timer);
      timer = null;
      pending = null;
    },
  };
}
