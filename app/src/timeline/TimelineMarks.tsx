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
  if (marks.length === 0 || width <= 0) return null;
  const x = detailScale(t, span, width);
  const placed = placeMarks(marks, (year) => x(year), width);
  if (placed.length === 0) return null;
  return (
    <div className="tl-marks" role="group" aria-label={msg('timeline.marks')} data-testid="timeline-marks">
      {placed.map(({ mark, x: centre }) => (
        <button
          key={mark.id}
          type="button"
          className="tl-mark"
          style={{ left: Math.min(Math.max(centre - MARK_PX / 2, 0), width - MARK_PX) }}
          aria-label={mark.label}
          aria-current={mark.current ? 'true' : undefined}
          data-testid="timeline-mark"
          data-current={mark.current}
          onClick={mark.onActivate}
        />
      ))}
    </div>
  );
}
