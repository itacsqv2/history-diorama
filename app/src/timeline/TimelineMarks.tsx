import { useEffect, useRef } from 'react';
import { useTimelineMarks } from '../data/timelineMarks';
import { useI18n } from '../i18n/I18n';
import { placeMarks, MARK_PX } from './marks';
import { detailScale } from './scale';

/**
 * The marks an overlay pins on the detail axis (#298), such as a guided journey's steps. They are drawn in a strip over the top
 * 24 px of the axis and stand after it in the tab order. The strip lets pointer events through, so a drag anywhere but on a
 * mark scrubs as before. With no marks it draws nothing.
 */
export function TimelineMarks({ t, span, width }: { t: number; span: number; width: number }) {
  const { t: msg } = useI18n();
  const marks = useTimelineMarks();
  const group = useRef<HTMLDivElement>(null);
  const shown = marks.length > 0 && width > 0;
  // The marks stand beside the axis, not inside it, so a wheel turn over a dot would miss d3-zoom. Hand it to the axis.
  useEffect(() => {
    const el = group.current;
    if (!el) return;
    const forward = (e: WheelEvent) => {
      const axis = el.parentElement?.querySelector('[data-testid="timeline-axis"]');
      if (!axis) return;
      e.preventDefault();
      axis.dispatchEvent(new WheelEvent('wheel', e));
    };
    el.addEventListener('wheel', forward, { passive: false });
    return () => el.removeEventListener('wheel', forward);
  }, [shown]);
  if (marks.length === 0 || width <= 0) return null;
  const x = detailScale(t, span, width);
  const placed = placeMarks(marks, (year) => x(year), width);
  if (placed.length === 0) return null;
  return (
    <div ref={group} className="tl-marks" role="group" aria-label={msg('timeline.marks')} data-testid="timeline-marks">
      {placed.map(({ mark, x: centre }) => (
        <button
          key={mark.id}
          type="button"
          className="tl-mark"
          style={{ left: centre - MARK_PX / 2 }}
          aria-label={mark.label}
          aria-current={mark.current ? 'step' : undefined}
          data-testid="timeline-mark"
          data-current={mark.current}
          onClick={mark.onActivate}
        />
      ))}
    </div>
  );
}
