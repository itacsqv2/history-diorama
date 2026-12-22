import { PRESENT } from '@diorama/time';
import { pickRank, RANKS, type GeoInterval, type Rank } from '../../timeline/geologic';
import { windowOf } from '../../timeline/scale';

/** One step of the ladder: the interval of a rank that holds the date. */
export interface Step {
  interval: GeoInterval;
  /** The rank the timeline's scale bar shows for its current window. */
  zoomed: boolean;
}

/**
 * The geologic position of `t`, coarse to fine: the interval of each rank that holds the date, such as Phanerozoic,
 * Paleozoic, Permian, Guadalupian, Roadian. A rank with no interval there (the Hadean has no era) is left out. An
 * interval holds the dates after its end and up to its start, so a boundary date belongs to the younger one, as in the
 * scale bar. `zoomed` marks the rank the scale bar shows for the window `span`, if the date has one.
 */
export function ladderAt(intervals: readonly GeoInterval[], t: number, span: number): Step[] {
  const ageMa = (PRESENT - t) / 1e6;
  const zoomed: Rank = (() => {
    const w = windowOf(t, span);
    return pickRank(intervals, w.start, w.end);
  })();
  const steps: Step[] = [];
  for (const rank of RANKS) {
    const interval = intervals.find((i) => i.rank === rank && ageMa <= i.bAge && (ageMa > i.tAge || (i.tAge === 0 && ageMa === 0)));
    if (interval) steps.push({ interval, zoomed: rank === zoomed });
  }
  return steps;
}
