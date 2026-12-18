import { PRESENT } from '@diorama/time';
import { useLayoutEffect, useMemo, useRef } from 'react';
import { useI18n } from '../i18n/I18n';
import {
  bandJump,
  barVisible,
  formatAge,
  GEOLOGIC_START,
  inkOn,
  intervalName,
  jumpChangesView,
  layoutScale,
  nameFits,
  type GeoInterval,
} from './geologic';
import { windowOf } from './scale';

interface Props {
  intervals: readonly GeoInterval[];
  t: number;
  span: number;
  width: number;
  /** Moves the needle and the window, as a jump from the overview does. */
  onJump: (view: { t: number; span: number }) => void;
}

/**
 * The geologic time scale bar under the detail axis (issue #199). It shows the intervals of the finest rank that
 * fits the window in at most 12 bands, in Macrostrat's colours. A band wide enough is a button: a click or Enter
 * jumps to it. It is absent when the window holds no geologic time.
 */
export function GeologicBar({ intervals, t, span, width, onJump }: Props) {
  const { lang, t: msg } = useI18n();
  const { start, end } = windowOf(t, span);
  const visible = intervals.length > 0 && width > 0 && barVisible(start, end);
  const { rank, bands } = useMemo(
    () => (visible ? layoutScale(intervals, start, end, width) : { rank: 'eon' as const, bands: [] }),
    [visible, intervals, start, end, width],
  );
  // A jump re-lays the bar out, often at a finer rank, and the button that was pressed may go. Focus then moves to the
  // band holding the new date, so a keyboard user never loses their place (AC-16).
  const bar = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    const root = bar.current;
    if (!root || root.contains(document.activeElement)) return;
    const target = bands.find((b) => b.interactive && b.start <= t && t < b.end) ?? bands.find((b) => b.interactive);
    root.querySelector<HTMLElement>(`[data-testid="geo-${target?.interval.id}"]`)?.focus();
  }, [bands, t]);
  if (!visible || bands.length === 0) return null;
  return (
    <div ref={bar} className="tl-geo" role="group" aria-label={msg('timeline.geologic')} data-testid="timeline-geologic" data-rank={rank}>
      {bands.map((b) => {
        const name = intervalName(b.interval, lang);
        const style = { left: b.left, width: b.right - b.left, background: b.interval.color, color: inkOn(b.interval.color) };
        if (!b.interactive) return <span key={b.interval.id} className="tl-geo-band tl-geo-thin" style={style} aria-hidden="true" />;
        const note = b.clamped
          ? msg('timeline.geologicHadean', { ics: formatAge(b.interval.bAge, lang), start: formatAge((PRESENT - GEOLOGIC_START) / 1e6, lang) })
          : undefined;
        const label = msg('timeline.geologicBand', { name, from: formatAge(b.interval.bAge, lang), to: formatAge(b.interval.tAge, lang) });
        const fits = nameFits(b.right - b.left, name);
        return (
          <button
            key={b.interval.id}
            type="button"
            className="tl-geo-band"
            style={style}
            title={note}
            aria-label={note ? `${label} ${note}` : label}
            data-testid={`geo-${b.interval.id}`}
            onClick={() => {
              const jump = bandJump(b);
              // Only a jump that changes the view re-lays the bar out, and only a press made inside the bar owes focus.
              refocus.current = jumpChangesView(jump, { t, span }) && !!bar.current?.contains(document.activeElement);
              onJump(jump);
            }}
          >
            {fits ? name : null}
          </button>
        );
      })}
    </div>
  );
}
