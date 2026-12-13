import { describe, expect, it } from 'vitest';
import { SpatiotemporalEngine, type ViewQuery } from './engine';
import { BENCH_QUERY, mixedEvents, seededEvents } from './fixtures';

/**
 * Design 3.9 engine budget: one query on a fixed seeded fixture of 50,000 events, all in view,
 * takes under 8 ms. The median of 60 timed queries must be under budget; p95 and max are printed.
 * The globe test with the horizon cap takes the median of 7 round medians; its comment says why.
 * Each query moves the needle by 1e-4 years, so the memo never answers it.
 * Every budgeted query gives the centre's region, so the timed path includes the "here" and
 * "meanwhile" lists (#149), as design 3.9 asks.
 */
const BUDGET_MS = 8;
const EVENTS = 50_000;
/** The world view with the centre's region, so the lists are built. */
const WORLD = { ...BENCH_QUERY, region: 'europe' as const };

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
    const r = time(engine, WORLD, 60);
    process.stdout.write(`[perf engine] world z2, ${EVENTS} events in view: p50 ${fmt(r.p50)} ms, p95 ${fmt(r.p95)} ms, max ${fmt(r.max)} ms, ${r.markers} markers\n`);
    expect(r.p50).toBeLessThan(BUDGET_MS);
  });

  it(`answers a globe world view with the horizon cap on ${EVENTS} events in under ${BUDGET_MS} ms (#56)`, () => {
    // The app's globe query at the opening view: the whole sphere as bbox, the hemisphere facing (20°E, 30°N) as cap.
    const globe = { ...WORLD, bbox: [-180, -90, 180, 90] as const, cap: { lon: 20, lat: 30, radius: 90 } };
    // This check failed at 8.1 and 8.6 ms while other processes loaded the machine, and passed alone (#56).
    // So it times 7 rounds, each with its own warm-up and 60 queries, and holds the median of the 7 round
    // medians to the same 8 ms. A burst of load slows a few rounds but moves the median of 7 little;
    // a regression that slows most rounds still fails. Each round moves t by 0.01 years, beyond
    // its 70 queries at 1e-4 apart, so no round is answered from the previous round's memo.
    const rounds = Array.from({ length: 7 }, (_, k) => time(engine, { ...globe, t: globe.t + k * 0.01 }, 60));
    const sorted = [...rounds].sort((a, b) => a.p50 - b.p50);
    const r = sorted[3];
    process.stdout.write(
      `[perf engine] globe z2 with cap, ${EVENTS} events, median of 7 round medians: p50 ${fmt(r.p50)} ms, p95 ${fmt(r.p95)} ms, max ${fmt(r.max)} ms, ${r.markers} markers; round p50s ${rounds.map((x) => fmt(x.p50)).join(' ')} ms\n`,
    );
    expect(r.p50).toBeLessThan(BUDGET_MS);
  });

  it(`answers the world view on ${EVENTS} events with mixed regions and domains in under ${BUDGET_MS} ms (#126)`, () => {
    // The seeded fixture is all one region and one domain, so its world view runs balance pass 2 in full.
    // Here the regions and domains vary, so pass 1 meets the caps.
    const mixed = new SpatiotemporalEngine(mixedEvents(EVENTS));
    const r = time(mixed, WORLD, 60);
    process.stdout.write(`[perf engine] world z2 mixed regions and domains, ${EVENTS} events in view: p50 ${fmt(r.p50)} ms, p95 ${fmt(r.p95)} ms, max ${fmt(r.max)} ms, ${r.markers} markers\n`);
    expect(r.p50).toBeLessThan(BUDGET_MS);
  });

  it('reports the worst case: every event disclosed and in its own cell', () => {
    const r = time(engine, { ...BENCH_QUERY, zoom: 24 }, 20);
    process.stdout.write(`[perf engine] world z24 (stress, not budgeted), ${EVENTS} events: p50 ${fmt(r.p50)} ms, p95 ${fmt(r.p95)} ms, max ${fmt(r.max)} ms, ${r.markers} markers\n`);
    expect(r.markers).toBeGreaterThan(0);
  });
});
