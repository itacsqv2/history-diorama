import type { TimelineMark } from '../data/timelineMarks';

/** A mark's button is 24 px wide, and two marks stand at least this far apart (WCAG 2.5.8, target size and spacing). */
export const MARK_PX = 24;

export interface PlacedMark {
  mark: TimelineMark;
  /** The centre of the mark, in px from the axis's left edge. */
  x: number;
}

/**
 * Which marks the axis draws, and where (#298). A mark outside the window, or so near an edge that its 24 px button would not fit, is not drawn. Marks that crowd are thinned so every
 * button keeps its 24 px: the current mark goes first, then the rest from left to right, and a mark closer than `MARK_PX` to
 * one already kept is dropped. The result is in pixel order.
 */
export function placeMarks(marks: readonly TimelineMark[], x: (t: number) => number, width: number): PlacedMark[] {
  if (width <= 0) return [];
  const inside = marks
    .map((mark) => ({ mark, x: x(mark.t) }))
    .filter((p) => Number.isFinite(p.x) && p.x >= MARK_PX / 2 && p.x <= width - MARK_PX / 2);
  const order = [...inside.filter((p) => p.mark.current), ...inside.filter((p) => !p.mark.current).sort((a, b) => a.x - b.x)];
  const kept: PlacedMark[] = [];
  for (const candidate of order) {
    if (kept.every((k) => Math.abs(k.x - candidate.x) >= MARK_PX)) kept.push(candidate);
  }
  return kept.sort((a, b) => a.x - b.x);
}
