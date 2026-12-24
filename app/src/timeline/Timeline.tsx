import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { select } from 'd3-selection';
import { zoom, zoomIdentity, type ZoomTransform } from 'd3-zoom';
import { format, PRECISION, PRESENT } from '@diorama/time';
import { useI18n } from '../i18n/I18n';
import { changesInWindow, changeYearsOnce } from './changes';
import { DateField } from './DateField';
import { densityBars, densityOnce, densityPaths, type Bucket } from './density';
import { LazyChunk } from '../life/LazyChunk';
import { GeologicBar } from './GeologicBar';
import { TimelineMarks } from './TimelineMarks';
import { barVisible, geologicOnce, type GeoInterval } from './geologic';
import { eraNameShown } from './overview';
import { usePrefersReducedMotion } from '../state/motion';
import { startPlay } from './play';
import {
  clampView,
  detailScale,
  detailTicks,
  displayPrecision,
  eraTarget,
  ERAS,
  focusOf,
  overviewBands,
  overviewSpan,
  typedSpan,
  overviewT,
  overviewX,
  resolutionOf,
  TIMELINE_END,
  TIMELINE_START,
  windowOf,
  type Era,
} from './scale';
import type { TimeControls } from './useTimeView';

/** Keyboard steps: arrows move 1/50 of the window, Page keys 1/5; + and - zoom by 1.5. */
const ARROW_STEP = 1 / 50;
const PAGE_STEP = 1 / 5;
const ZOOM_FACTOR = 1.5;
/** Detail axis height in px, and the space each tick label needs. */
const AXIS_H = 52;
const TICK_PX = 150;
/** On a phone (the CSS breakpoint, the same query the stylesheet uses) deep-time tick labels use short units: "610 Ma" (#232). */
const COMPACT_QUERY = '(max-width: 760px)';
/** The density strip stands on y = 34, above the tick lines, and is at most 20 px tall. */
const DENSITY_BASE = 34;
const DENSITY_H = 20;
/** Approximate width of one era-name character (9 px uppercase with letter spacing, rounded down). */

function useChangeYears(): readonly number[] {
  const [years, setYears] = useState<readonly number[]>([]);
  useEffect(() => {
    let live = true;
    changeYearsOnce().then((y) => live && setYears(y));
    return () => {
      live = false;
    };
  }, []);
  return years;
}

function useDensity(): readonly Bucket[] {
  const [buckets, setBuckets] = useState<readonly Bucket[]>([]);
  useEffect(() => {
    let live = true;
    densityOnce().then((b) => live && setBuckets(b));
    return () => {
      live = false;
    };
  }, []);
  return buckets;
}

function useCompact(): boolean {
  const [compact, setCompact] = useState(() => window.matchMedia(COMPACT_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(COMPACT_QUERY);
    const on = () => setCompact(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return compact;
}

/** The extinction ticks (#247) are a lazy chunk: it loads, with its data file, only when the window holds Phanerozoic time under the geologic bar. */
const loadTicks = () => import('../life/LifeTicks').then((m) => ({ default: m.LifeTicks }));
/** The row's room is kept while its chunk loads or when it failed (`data-life-row`), so the axis never jumps. */
const EMPTY_LIFE_ROW = <div className="tl-life" aria-hidden="true" />;
const PHANEROZOIC_START = PRESENT - 541e6;
function lifeTicksShown(t: number, span: number, width: number): boolean {
  const { start, end } = windowOf(t, span);
  return width > 0 && barVisible(start, end) && end > PHANEROZOIC_START;
}

function useGeologic(): readonly GeoInterval[] {
  const [intervals, setIntervals] = useState<readonly GeoInterval[]>([]);
  useEffect(() => {
    let live = true;
    geologicOnce().then((i) => live && setIntervals(i));
    return () => {
      live = false;
    };
  }, []);
  return intervals;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/**
 * The always-visible timeline (design 2, "Timeline"): the date, an overview of 13.8 billion
 * years with era bands, and a detail axis with a fixed needle. It changes only the date and
 * the window, through `setT` and `setSpan` (INV-1).
 */
export function Timeline({ view, setT, setSpan, playDate, holdPlay, onPlaying }: TimeControls & { onPlaying: (playing: boolean) => void }) {
  const { lang, t: msg } = useI18n();
  const { t, span } = view;
  const [playing, setPlaying] = useState(false);
  const reduced = usePrefersReducedMotion();
  // The announcer holds the date back while Play runs (#336).
  useEffect(() => {
    if (!playing) return;
    onPlaying(true);
    return () => onPlaying(false);
  }, [playing, onPlaying]);
  const [editing, setEditing] = useState(false);
  const [axisRef, width] = useWidth<HTMLDivElement>();
  const compact = useCompact();
  const [overviewRef, overviewWidth] = useWidth<HTMLDivElement>();
  const dateButton = useRef<HTMLButtonElement>(null);
  const keysId = useId();
  const dateHintId = useId();
  const years = useChangeYears();
  const lifeRow = lifeTicksShown(t, span, width);
  // The extinction row's 28 px come out of the page's timeline height, not out of the axis (styles.css, `data-life-row`).
  useLayoutEffect(() => {
    if (!lifeRow) return;
    document.documentElement.dataset.lifeRow = '';
    return () => {
      delete document.documentElement.dataset.lifeRow;
    };
  }, [lifeRow]);
  const jumpView = (to: { t: number; span: number }) => {
    setPlaying(false);
    setT(to.t);
    setSpan(to.span);
  };
  const buckets = useDensity();
  const geologic = useGeologic();
  const densityId = useId();

  // Latest values for gesture and animation handlers, written after render.
  const live = useRef({ view, setT, setSpan, playDate });
  useLayoutEffect(() => {
    live.current = { view, setT, setSpan, playDate };
  });

  const precision = displayPrecision(span);
  const dateText = format(t, precision, lang);

  // Play: the needle advances 1/12 of the window per second and stops where the borders end (`startPlay`). With reduced
  // motion it steps once per second instead of gliding (#206).
  useEffect(() => {
    if (!playing) return;
    const stop = startPlay(
      live.current.view.t,
      {
        span: () => live.current.view.span,
        setT: (t) => live.current.playDate(t),
        onEnd: () => setPlaying(false),
        now: () => performance.now(),
        raf: (cb) => requestAnimationFrame(cb),
        caf: (id) => cancelAnimationFrame(id),
      },
      reduced,
    );
    const release = holdPlay(() => {
      stop();
      setPlaying(false);
    });
    return () => {
      release();
      stop();
    };
  }, [playing, reduced, holdPlay]);

  // Drag, wheel and pinch through d3-zoom. The needle is fixed, so a zoom changes only the
  // window and a drag only the date; d3's own transform is a delta source, reset after each gesture.
  useEffect(() => {
    const el = axisRef.current;
    if (!el) return;
    let last: ZoomTransform = zoomIdentity;
    let resetting = false;
    const behaviour = zoom<HTMLDivElement, unknown>()
      .on('start', () => {
        if (!resetting) setPlaying(false);
      })
      .on('zoom', (event: { transform: ZoomTransform }) => {
        if (resetting) return;
        const next = event.transform;
        const { view: v, setT: move, setSpan: resize } = live.current;
        // More movements can arrive before the next render, so each one leaves the view it made for the one after it (#350).
        if (next.k !== last.k) {
          const to = v.span * (last.k / next.k);
          resize(to);
          live.current.view = clampView(v.t, to);
        } else if (next.x !== last.x) {
          const to = v.t - ((next.x - last.x) / Math.max(1, el.clientWidth)) * v.span;
          move(to);
          live.current.view = clampView(to, v.span);
        }
        last = next;
      })
      .on('end', () => {
        // The reset is itself a zoom gesture with its own start, zoom and end events.
        if (resetting) return;
        resetting = true;
        behaviour.transform(select(el), zoomIdentity);
        resetting = false;
        last = zoomIdentity;
      });
    const selection = select(el).call(behaviour).on('dblclick.zoom', null);
    return () => {
      selection.on('.zoom', null);
    };
  }, [axisRef]);

  const onKeyDown = (e: KeyboardEvent) => {
    const step = (fraction: number) => setT(t + span * fraction);
    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowUp':
        step(ARROW_STEP);
        break;
      case 'ArrowLeft':
      case 'ArrowDown':
        step(-ARROW_STEP);
        break;
      case 'PageUp':
        step(PAGE_STEP);
        break;
      case 'PageDown':
        step(-PAGE_STEP);
        break;
      case 'Home':
        setT(TIMELINE_START);
        break;
      case 'End':
        setT(TIMELINE_END);
        break;
      case '+':
      case '=':
        setSpan(span / ZOOM_FACTOR);
        break;
      case '-':
      case '_':
        setSpan(span * ZOOM_FACTOR);
        break;
      case ' ':
        setPlaying((p) => !p);
        return e.preventDefault();
      default:
        return;
    }
    e.preventDefault();
    setPlaying(false);
  };

  const jumpTo = (target: number) => {
    setPlaying(false);
    setT(target);
    setSpan(overviewSpan(target));
  };

  const onEraClick = (era: Era) => (e: MouseEvent) => {
    // A pointer click jumps to the point clicked; a keyboard press (detail 0) to the band's middle.
    if (e.detail === 0 || !overviewRef.current) return jumpTo(eraTarget(era));
    const box = overviewRef.current.getBoundingClientRect();
    jumpTo(overviewT(e.clientX - box.left, box.width));
  };

  const axis = useMemo(() => {
    if (width <= 0) return { ticks: [], changes: [], focusX: 0, focusW: 0 };
    const x = detailScale(t, span, width);
    const { start, end } = windowOf(t, span);
    const ticks = detailTicks(t, span, width / TICK_PX).map((tick) => ({
      value: tick.value,
      x: x(tick.value),
      label: format(tick.value, tick.precision, lang, compact),
    }));
    // One red tick per pixel at most.
    const seen = new Set<number>();
    const changes: number[] = [];
    for (const year of changesInWindow(years, start, end)) {
      const px = Math.round(x(year));
      if (seen.has(px)) continue;
      seen.add(px);
      changes.push(px);
    }
    const focus = focusOf(t, span);
    return { ticks, changes, focusX: x(focus.start), focusW: x(focus.end) - x(focus.start) };
  }, [t, span, width, years, lang, compact]);

  const density = useMemo(() => {
    const { start, end } = windowOf(t, span);
    return densityPaths(densityBars(buckets, start, end, width, DENSITY_H), DENSITY_BASE);
  }, [buckets, t, span, width]);
  // The strip's description is read only while the window has bars.
  const hasBars = density.some(Boolean);

  const { start, end } = windowOf(t, span);
  const bracketL = overviewX(start, overviewWidth);
  const bracketR = overviewX(end, overviewWidth);
  const needleX = overviewX(t, overviewWidth);
  const bands = overviewBands(overviewWidth);

  return (
    <div className="tl" data-testid="timeline">
      <div className="tl-head">
        <button
          type="button"
          className="tl-play"
          aria-label={playing ? msg('timeline.pause') : msg('timeline.play')}
          data-testid="timeline-play"
          onClick={() => setPlaying((p) => !p)}
        >
          <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
            {playing ? <path d="M2 1h3v10H2zM7 1h3v10H7z" /> : <path d="M2 1l9 5-9 5z" />}
          </svg>
        </button>
        {editing ? (
          <DateField
            initial={format(t, Math.max(precision, PRECISION.year), lang)}
            onDone={(value) => {
              setEditing(false);
              if (value !== null) {
                setPlaying(false);
                setT(value);
                // Another era than the window's: that era's default width, as on the era bar (#249).
                const next = typedSpan(t, span, value);
                if (next !== span) setSpan(next);
              }
              requestAnimationFrame(() => dateButton.current?.focus());
            }}
          />
        ) : (
          <button
            type="button"
            ref={dateButton}
            className="tl-date"
            title={msg('timeline.dateHint')}
            aria-describedby={dateHintId}
            data-testid="timeline-date"
            onClick={() => setEditing(true)}
          >
            {dateText}
          </button>
        )}
        <span id={dateHintId} className="visually-hidden">
          {msg('timeline.dateHint')}
        </span>
        <span className="tl-res" data-testid="timeline-resolution">
          {msg(`timeline.res.${resolutionOf(span)}`)}
        </span>
      </div>

      <div className="tl-overview" ref={overviewRef} role="group" aria-label={msg('timeline.eras')} data-testid="timeline-overview">
        {ERAS.map((era) => {
          const { left, right } = bands[era];
          const name = msg(`era.${era}`);
          const fits = eraNameShown({ left, right }, name.length, { bracketL, bracketR, needle: needleX });
          return (
            <button
              key={era}
              type="button"
              className={`tl-era tl-era-${era}`}
              style={{ left, width: Math.max(0, right - left) }}
              aria-label={name}
              data-testid={`era-${era}`}
              onClick={onEraClick(era)}
            >
              {fits ? name : null}
            </button>
          );
        })}
        <div className="tl-bracket" style={{ left: bracketL, width: Math.max(2, bracketR - bracketL) }} aria-hidden="true" />
        <div className="tl-overview-needle" style={{ left: needleX }} aria-hidden="true" />
      </div>

      <div className="tl-axis-wrap">
        <div
          ref={axisRef}
          className="tl-axis"
          role="slider"
          tabIndex={0}
          aria-label={msg('timeline.slider')}
          aria-describedby={hasBars ? `${keysId} ${densityId}` : keysId}
          aria-orientation="horizontal"
          aria-valuemin={TIMELINE_START}
          aria-valuemax={TIMELINE_END}
          aria-valuenow={t}
          aria-valuetext={dateText}
          data-testid="timeline-axis"
          onKeyDown={onKeyDown}
        >
          <span id={keysId} className="visually-hidden">
            {msg('timeline.keys')}
          </span>
          {hasBars && (
            <span id={densityId} className="visually-hidden">
              {msg('timeline.density')}
            </span>
          )}
          <svg width={width} height={AXIS_H} aria-hidden="true">
            <rect className="tl-axis-bg" x={0} y={0} width={width} height={AXIS_H} />
            {/* Event density strip from the precomputed histogram (#60): one path per relevance band, low to high. */}
            <g className="tl-density" data-testid="timeline-density">
              {density.map((d, band) => (d ? <path key={band} className={`tl-density-${band}`} d={d} data-band={band} /> : null))}
            </g>
            <rect className="tl-focus" x={axis.focusX} y={0} width={axis.focusW} height={AXIS_H} data-testid="timeline-focus" />
            <g data-testid="timeline-changes">
              {axis.changes.map((px) => (
                <line key={px} className="tl-change" x1={px} x2={px} y1={24} y2={34} />
              ))}
            </g>
            {axis.ticks.map((tick) => (
              <g key={tick.value} transform={`translate(${tick.x},0)`}>
                <line className="tl-tick" y1={36} y2={AXIS_H} />
                <text className="tl-tick-label" x={4} y={AXIS_H - 6}>
                  {tick.label}
                </text>
              </g>
            ))}
            <line className="tl-needle" x1={width / 2} x2={width / 2} y1={0} y2={AXIS_H} />
          </svg>
        </div>
        <TimelineMarks t={t} span={span} width={width} />
      </div>

      <GeologicBar intervals={geologic} t={t} span={span} width={width} onJump={jumpView} />
      {lifeRow && <LazyChunk load={loadTicks} props={{ t, span, width, onJump: jumpView }} pending={EMPTY_LIFE_ROW} fallback={() => EMPTY_LIFE_ROW} />}
    </div>
  );
}
