import type { Interval } from './types';

/** The end of a record interval; a missing `end` ("ongoing as of the snapshot") is +∞ (design 3.3). */
export const intervalEnd = (i: Interval): number => i.end ?? Infinity;

/** A record interval as `{ start, end }` numbers, the shape `@diorama/time` uses, with +∞ for a missing end. */
export const toTimeInterval = (i: Interval): { start: number; end: number } => ({ start: i.start, end: intervalEnd(i) });

/** Half-open intersection, as `intersects` in `@diorama/time`, with a missing end as +∞. */
export const intervalsIntersect = (a: Interval, b: Interval): boolean => a.start < intervalEnd(b) && b.start < intervalEnd(a);
