import { useLayoutEffect, useMemo, useRef } from 'react';
import { useI18n } from '../i18n/I18n';
import { windowOf } from '../timeline/scale';
import { layoutTicks, tickJump, TICK_PX } from './life';
import { tickLabel } from './lifeText';
import { useLife } from './useLife';

interface Props {
  t: number;
  span: number;
  width: number;
  /** Moves the needle and the window, as a jump from the geologic bar does. */
  onJump: (view: { t: number; span: number }) => void;
}

/**
 * The mass extinction events on the timeline (#247, design 3.75): one tick for each event inside the window, at the ICS
 * boundary the event falls on, in a row under the geologic bar. Events too close to tell apart at this width form one tick
 * with their count. Each tick is a button of at least 24 px; a click goes to the event, and focus stays in the row when the
 * jump re-lays it out (AC-16). Nothing is drawn until the file has loaded, and nothing when it failed: the card says so.
 */
export function LifeTicks({ t, span, width, onJump }: Props) {
  const { lang, t: tr } = useI18n();
  const { life } = useLife();
  const { start, end } = windowOf(t, span);
  const ticks = useMemo(() => (life ? layoutTicks(life.extinctions, start, end, width) : []), [life, start, end, width]);
  const row = useRef<HTMLDivElement>(null);
  const keep = useRef<string | null>(null);
  useLayoutEffect(() => {
    const id = keep.current;
    if (!id) return;
    keep.current = null;
    const root = row.current;
    if (!root || root.contains(document.activeElement)) return;
    root.querySelector<HTMLElement>(`[data-event="${id}"]`)?.focus();
  }, [ticks]);
  // The row's room is reserved while it shows (--tl-h), so it stays an empty row, not a jump, until there is something to draw.
  if (ticks.length === 0) return <div className="tl-life" aria-hidden="true" />;
  return (
    <div ref={row} className="tl-life" role="group" aria-label={tr('timeline.life')} data-testid="timeline-life">
      {ticks.map((tick) => {
        const first = tick.events[0]!;
        const label = tickLabel(tick.events, lang, tr);
        const x = Math.min(Math.max(tick.x, TICK_PX / 2), width - TICK_PX / 2);
        return (
          <button
            key={tick.events.map((e) => e.id).join(' ')}
            type="button"
            className="tl-life-tick"
            style={{ left: x - TICK_PX / 2, width: TICK_PX }}
            aria-label={label}
            title={label}
            data-testid="life-tick"
            data-event={first.id}
            data-count={tick.events.length}
            onClick={() => {
              keep.current = first.id;
              onJump(tickJump(tick, span));
            }}
          >
            <span className="tl-life-mark" aria-hidden="true">
              {tick.events.length > 1 ? tick.events.length : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
