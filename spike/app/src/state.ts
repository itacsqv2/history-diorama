/**
 * View state. Space (center, zoom, projection) and time (t, span) are separate fields that
 * are only ever changed by their own controls. The URL hash mirrors the whole state.
 */
import { BIG_BANG, PRESENT } from './engine/time';

export interface ViewState {
  t: number; // current instant, astronomical decimal year
  span: number; // visible timeline span in years (temporal zoom)
  center: [number, number];
  zoom: number;
  projection: 'globe' | 'mercator';
  selected: string | null;
}

export const MIN_SPAN = 2 / 365.25; // two days
export const MAX_SPAN = PRESENT - BIG_BANG;

export const DEFAULT_VIEW: ViewState = {
  t: 1500.5,
  span: 200,
  center: [20, 30],
  zoom: 1.6,
  projection: 'globe',
  selected: null,
};

export function clampTime(t: number): number {
  return Math.min(PRESENT + 26, Math.max(BIG_BANG, t));
}

export function clampSpan(s: number): number {
  return Math.min(MAX_SPAN, Math.max(MIN_SPAN, s));
}

export function toHash(v: ViewState): string {
  const p = new URLSearchParams();
  p.set('t', fmt(v.t));
  p.set('s', fmt(v.span));
  p.set('c', `${v.center[0].toFixed(4)},${v.center[1].toFixed(4)}`);
  p.set('z', v.zoom.toFixed(2));
  if (v.projection !== 'globe') p.set('p', v.projection);
  if (v.selected) p.set('sel', v.selected);
  return '#' + p.toString();
}

export function fromHash(hash: string): ViewState {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  const num = (k: string, d: number) => {
    const x = Number(p.get(k));
    return p.has(k) && Number.isFinite(x) ? x : d;
  };
  const c = (p.get('c') ?? '').split(',').map(Number);
  return {
    t: clampTime(num('t', DEFAULT_VIEW.t)),
    span: clampSpan(num('s', DEFAULT_VIEW.span)),
    center: c.length === 2 && c.every(Number.isFinite) ? [c[0], c[1]] : DEFAULT_VIEW.center,
    zoom: Math.min(18, Math.max(0, num('z', DEFAULT_VIEW.zoom))),
    projection: p.get('p') === 'mercator' ? 'mercator' : 'globe',
    selected: p.get('sel'),
  };
}

function fmt(x: number): string {
  return Math.abs(x) >= 1e5 ? x.toExponential(6) : Number(x.toFixed(4)).toString();
}
