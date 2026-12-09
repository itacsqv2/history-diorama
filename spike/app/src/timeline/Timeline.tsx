import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BIG_BANG, EARTH_FORMS, PRESENT, type Resolution, formatYear, resolutionForSpan } from '../engine/time';
import { clampSpan, clampTime } from '../state';

interface Props {
  t: number;
  span: number;
  changeYears: number[];
  eventStarts: Float64Array; // sorted
  onTime: (t: number) => void;
  onSpan: (span: number) => void;
}

const MAX_AGO = PRESENT - BIG_BANG;

/** Overview axis: log of "years before present", so 13.8 Ga, 66 Ma and 1500 CE all get room. */
function overviewX(t: number, w: number): number {
  const ago = Math.max(1, PRESENT + 30 - t);
  return w * (1 - Math.log10(ago) / Math.log10(MAX_AGO + 30));
}
function overviewT(x: number, w: number): number {
  const ago = Math.pow(10, (1 - x / w) * Math.log10(MAX_AGO + 30));
  return PRESENT + 30 - ago;
}

/** Era bands on the overview strip. Boundaries: Planck 2018 (age), ICS chart via Macrostrat (CC BY 4.0). */
const BANDS = [
  { from: BIG_BANG, to: EARTH_FORMS, label: 'Cosmos', color: '#2c3140' },
  { from: EARTH_FORMS, to: PRESENT - 538.8e6, label: 'Precambrian Earth', color: '#8a6f5a' },
  { from: PRESENT - 538.8e6, to: PRESENT - 66e6, label: 'Paleozoic · Mesozoic', color: '#7d8f6a' },
  { from: PRESENT - 66e6, to: PRESENT - 300e3, label: 'Cenozoic', color: '#b39a5c' },
  { from: PRESENT - 300e3, to: -3400, label: 'Prehistory', color: '#b88a66' },
  { from: -3400, to: PRESENT + 30, label: 'History', color: '#b4472f' },
];

function niceStep(span: number, target: number): number {
  const raw = span / target;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

const RES_LABEL: Record<Resolution, string> = {
  eon: 'eons',
  period: 'geological periods',
  millennium: 'millennia',
  century: 'centuries',
  decade: 'decades',
  year: 'years',
  month: 'months',
  day: 'days',
};

export function Timeline({ t, span, changeYears, eventStarts, onTime, onSpan }: Props) {
  const ref = useRef<SVGSVGElement>(null);
  const [w, setW] = useState(1200);
  const [playing, setPlaying] = useState(false);
  const [editing, setEditing] = useState(false);
  const drag = useRef<{ x: number; t: number; moved: boolean } | null>(null);
  const live = useRef({ t, span });
  // Keep the latest values for gesture handlers; written after render, not during it.
  useLayoutEffect(() => {
    live.current = { t, span };
  });

  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width));
    if (ref.current) ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);

  // Play: the needle advances; the map never moves.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const next = live.current.t + (live.current.span / 12) * dt;
      if (next >= PRESENT + 26) setPlaying(false);
      onTime(clampTime(next));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, onTime]);

  // Wheel must be non-passive to stop page zoom.
  useEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      onSpan(clampSpan(live.current.span * Math.exp(e.deltaY * 0.0018)));
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [onSpan]);

  const res = resolutionForSpan(span);
  const t0 = t - span / 2;
  const x = (y: number) => ((y - t0) / span) * w;

  const ticks = useMemo(() => {
    const step = niceStep(span, Math.max(4, w / 110));
    const out: number[] = [];
    for (let v = Math.ceil(t0 / step) * step; v <= t0 + span; v += step) out.push(v);
    return { step, out };
  }, [t0, span, w]);

  const changes = useMemo(() => {
    if (span > 5000) return [];
    return changeYears.filter((y) => y >= t0 && y <= t0 + span);
  }, [changeYears, t0, span]);

  const density = useMemo(() => {
    const bins = Math.max(10, Math.floor(w / 6));
    const counts = new Array<number>(bins).fill(0);
    const lo = lowerBound(eventStarts, t0);
    const hi = lowerBound(eventStarts, t0 + span);
    for (let i = lo; i < hi; i++) counts[Math.min(bins - 1, Math.floor(((eventStarts[i] - t0) / span) * bins))]++;
    const max = Math.max(1, ...counts);
    return counts.map((c) => c / max);
  }, [eventStarts, t0, span, w]);

  const ov = overviewX(t, w);
  const ovL = overviewX(t0, w);
  const ovR = overviewX(t0 + span, w);

  const onPointerDown = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, t, moved: false };
    setPlaying(false);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    if (Math.abs(dx) > 3) d.moved = true;
    if (d.moved) onTime(clampTime(d.t - (dx / w) * span));
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (d && !d.moved) {
      const r = ref.current!.getBoundingClientRect();
      onTime(clampTime(t0 + ((e.clientX - r.left) / w) * span));
    }
  };

  const onOverviewClick = (e: React.MouseEvent) => {
    const r = (e.currentTarget as Element).getBoundingClientRect();
    const nt = clampTime(overviewT(e.clientX - r.left, w));
    const ago = Math.max(1, PRESENT - nt);
    onTime(nt);
    onSpan(clampSpan(ago * 0.4));
  };

  const onKey = (e: React.KeyboardEvent) => {
    const step = ticks.step / 5;
    if (e.key === 'ArrowRight') onTime(clampTime(t + step));
    else if (e.key === 'ArrowLeft') onTime(clampTime(t - step));
    else if (e.key === '+' || e.key === '=') onSpan(clampSpan(span / 1.5));
    else if (e.key === '-') onSpan(clampSpan(span * 1.5));
    else if (e.key === ' ') setPlaying((p) => !p);
    else return;
    e.preventDefault();
  };

  return (
    <div className="timeline" data-testid="timeline">
      <div className="tl-head">
        <button className="tl-play" aria-label={playing ? 'Pause' : 'Play'} onClick={() => setPlaying((p) => !p)} data-testid="play">
          {playing ? '❚❚' : '▶'}
        </button>
        {editing ? (
          <YearInput
            initial={formatYear(t, res === 'day' || res === 'month' ? 'year' : res)}
            onDone={(v) => {
              setEditing(false);
              if (v !== null) onTime(clampTime(v));
            }}
          />
        ) : (
          <button className="tl-year" onClick={() => setEditing(true)} data-testid="year" title="Type a year: 1500, 44 BCE, 66 Ma, 4.5 Ga">
            {formatYear(t, res)}
          </button>
        )}
        <span className="tl-res" data-testid="resolution">
          viewing {RES_LABEL[res]} · {formatSpan(span)} window
        </span>
      </div>

      <svg
        ref={ref}
        className="tl-svg"
        role="slider"
        tabIndex={0}
        aria-label="Timeline"
        aria-valuetext={formatYear(t, res)}
        aria-valuenow={t}
        aria-valuemin={BIG_BANG}
        aria-valuemax={PRESENT}
        onKeyDown={onKey}
        height={92}
      >
        {/* Overview: whole history of the universe, log scale. */}
        <g className="tl-overview" onClick={onOverviewClick} data-testid="overview">
          {BANDS.map((b) => {
            const x0 = overviewX(b.from, w);
            const x1 = overviewX(b.to, w);
            return (
              <g key={b.label}>
                <rect x={x0} y={2} width={Math.max(0, x1 - x0)} height={14} fill={b.color} opacity={0.85} />
                {x1 - x0 > 70 && (
                  <text x={x0 + 5} y={12.5} className="tl-band-label">
                    {b.label}
                  </text>
                )}
              </g>
            );
          })}
          <rect x={Math.min(ovL, ov - 1)} y={0} width={Math.max(2, ovR - ovL)} height={18} className="tl-bracket" />
        </g>

        {/* Detail axis: linear, centred on the needle. */}
        <g
          transform="translate(0,26)"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          style={{ cursor: 'grab', touchAction: 'none' }}
        >
          <rect x={0} y={0} width={w} height={64} className="tl-detail-bg" />
          {density.map((d, i) => (
            <rect key={i} x={(i * w) / density.length} y={44 - d * 16} width={w / density.length - 1} height={d * 16} className="tl-density" />
          ))}
          {changes.map((y) => (
            <line key={y} x1={x(y)} x2={x(y)} y1={46} y2={52} className="tl-change" />
          ))}
          {ticks.out.map((v) => (
            <g key={v} transform={`translate(${x(v)},0)`}>
              <line y1={50} y2={64} className="tl-tick" />
              <text y={62} x={4} className="tl-tick-label">
                {formatYear(v, res === 'month' || res === 'day' ? res : res === 'eon' || res === 'period' ? res : 'year')}
              </text>
            </g>
          ))}
          <rect x={w / 2 - (w / 40)} y={0} width={w / 20} height={64} className="tl-focus" />
          <line x1={w / 2} x2={w / 2} y1={-4} y2={64} className="tl-needle" />
        </g>
      </svg>
    </div>
  );
}

function YearInput({ initial, onDone }: { initial: string; onDone: (v: number | null) => void }) {
  const [v, setV] = useState(initial);
  return (
    <input
      className="tl-year-input"
      autoFocus
      value={v}
      aria-label="Go to year"
      data-testid="year-input"
      onChange={(e) => setV(e.target.value)}
      onBlur={() => onDone(null)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onDone(parseYear(v));
        if (e.key === 'Escape') onDone(null);
      }}
    />
  );
}

/** "1500", "44 BCE", "-43", "66 Ma", "4.5 Ga", "13.8 billion years ago". Returns astronomical year. */
export function parseYear(s: string): number | null {
  const x = s.trim().toLowerCase().replace(/,/g, '');
  let m = /^([\d.]+)\s*(ga|billion years ago|bya)$/.exec(x);
  if (m) return PRESENT - Number(m[1]) * 1e9;
  m = /^([\d.]+)\s*(ma|million years ago|mya)$/.exec(x);
  if (m) return PRESENT - Number(m[1]) * 1e6;
  m = /^([\d.]+)\s*(ka|thousand years ago)$/.exec(x);
  if (m) return PRESENT - Number(m[1]) * 1e3;
  m = /^(\d+)\s*(bce|bc|a\.?c\.?)$/.exec(x);
  if (m) return 1 - Number(m[1]) + 0.5;
  m = /^(-?\d+)\s*(ce|ad|d\.?c\.?)?$/.exec(x);
  if (m) return Number(m[1]) + 0.5;
  return null;
}

function formatSpan(span: number): string {
  if (span >= 1e9) return `${(span / 1e9).toFixed(1)} billion-year`;
  if (span >= 1e6) return `${Math.round(span / 1e6)} million-year`;
  if (span >= 1e4) return `${Math.round(span / 1e3)} thousand-year`;
  if (span >= 2) return `${Math.round(span)}-year`;
  if (span >= 2 / 12) return `${Math.round(span * 12)}-month`;
  return `${Math.round(span * 365.25)}-day`;
}

function lowerBound(a: Float64Array, v: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (a[m] < v) lo = m + 1;
    else hi = m;
  }
  return lo;
}
