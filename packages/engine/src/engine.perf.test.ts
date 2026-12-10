import { describe, expect, it } from 'vitest';
import { SpatiotemporalEngine, type ViewQuery } from './engine';
import { BENCH_QUERY, seededEvents } from './fixtures';

/**
 * Design 3.9 engine budget: one query on a fixed seeded fixture of 50,000 events, all in view,
 * takes under 8 ms. The median of 60 timed queries must be under budget; p95 and max are printed.
 * Each query moves the needle by 1e-4 years, so the memo never answers it.
 */
const BUDGET_MS = 8;
const EVENTS = 50_000;

function time(engine: SpatiotemporalEngine, base: ViewQuery, runs: number): { p50: number; p95: number; max: number; markers: number } {
  for (let k = 0; k < 10; k++) engine.query({ ...base, t: base.t - (k + 1) * 1e-4 });
  const ms: number[] = [];
  let markers = 0;
  for (let k = 0; k < runs; k++) {
    const q = { ...base, t: base.t + k * 1e-4 };
    const t0 = performance.now();
    markers = engine.query(q).markers.length;
    ms.push(performance.now() - t0);
  }
  ms.sort((a, b) => a - b);
  return { p50: ms[Math.floor(runs / 2)], p95: ms[Math.floor(runs * 0.95)], max: ms[runs - 1], markers };
}

const fmt = (x: number) => x.toFixed(2);

describe('engine budget (design 3.9)', () => {
  const events = seededEvents(EVENTS);
  const engine = new SpatiotemporalEngine(events);

  it('has every fixture event in view and in the focus window of the benchmark query', () => {
    // At zoom 24 nothing is held back by minZoom and a cell is about a metre, so markers plus their hidden counts cover every event.
    const all = engine.query({ ...BENCH_QUERY, zoom: 24 });
    expect(all.markers.reduce((n, m) => n + 1 + m.hidden, 0)).toBe(EVENTS);
  });

  it(`answers the world view on ${EVENTS} events in under ${BUDGET_MS} ms`, () => {
    const r = time(engine, BENCH_QUERY, 60);
    process.stdout.write(`[perf engine] world z2, ${EVENTS} events in view: p50 ${fmt(r.p50)} ms, p95 ${fmt(r.p95)} ms, max ${fmt(r.max)} ms, ${r.markers} markers\n`);
    expect(r.p50).toBeLessThan(BUDGET_MS);
  });

  it(`answers a globe world view with the horizon cap on ${EVENTS} events in under ${BUDGET_MS} ms (#56)`, () => {
    // The app's globe query at the opening view: the whole sphere as bbox, the hemisphere facing (20°E, 30°N) as cap.
    const r = time(engine, { ...BENCH_QUERY, bbox: [-180, -90, 180, 90], cap: { lon: 20, lat: 30, radius: 90 } }, 60);
    process.stdout.write(`[perf engine] globe z2 with cap, ${EVENTS} events: p50 ${fmt(r.p50)} ms, p95 ${fmt(r.p95)} ms, max ${fmt(r.max)} ms, ${r.markers} markers\n`);
    expect(r.p50).toBeLessThan(BUDGET_MS);
  });

  it('reports the worst case: every event disclosed and in its own cell', () => {
    const r = time(engine, { ...BENCH_QUERY, zoom: 24 }, 20);
    process.stdout.write(`[perf engine] world z24 (stress, not budgeted), ${EVENTS} events: p50 ${fmt(r.p50)} ms, p95 ${fmt(r.p95)} ms, max ${fmt(r.max)} ms, ${r.markers} markers\n`);
    expect(r.markers).toBeGreaterThan(0);
  });
});
