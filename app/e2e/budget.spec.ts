import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { jump, mapIdle, politiesAt, setDate } from './map-helpers';

/**
 * Border budgets (design 3.9, AC-14 border part, issue #17).
 *
 * Two modes, chosen by `DIORAMA_DATA`:
 * - `full`: the build serves the output of `npm run data` (the locked snapshot). The budgets are
 *   enforced on `desktop-gpu`; `mobile` (software rendering) records its numbers without enforcing them.
 *   Run it with `DIORAMA_DATA=full npx playwright test --project=desktop-gpu app/e2e/budget.spec.ts`.
 * - unset (`npm run verify`): the build serves the fixtures. On `desktop-gpu` each measurement's p50 must
 *   stay within 25% of `fixtures/baseline.json`, a regression guard. The budgets themselves are not
 *   checked on fixtures: simplified data proves nothing about production (design 3.5).
 *
 * Every test checks which data the build serves and fails on a mismatch, so fixture numbers can never
 * be reported as full-data numbers. Label fades are off while the date moves (`app/src/map/fades.ts`),
 * which is the "fades off" condition of the budget, so the app runs with its defaults.
 *
 * Each budget measurement runs `RUNS` times on a fresh page. The result is the median of the runs'
 * p50s and the worst of their p95s, so one noisy run on a laptop decides nothing.
 */

const FULL = process.env.DIORAMA_DATA === 'full';
const BASELINE_FILE = 'fixtures/baseline.json';
/** A fixture p50 more than this factor above its baseline fails verify. */
const REGRESSION = 1.25;
const STEP_BUDGET = { p50: 100, p95: 250 };
const DRAG_BUDGET_MS = 400;
/** The view of the spike measurements (design 3.6): Europe at zoom 3.2. */
const EUROPE: [number, number] = [15, 42];
const ZOOM = 3.2;

type Mode = 'budget' | 'record' | 'regression';

interface Quantiles {
  n: number;
  p50: number;
  p95: number;
  max: number;
}

interface Baseline {
  /** Fixture p50 in ms for each measurement, keyed by its name below. */
  p50: Record<string, number>;
}

const quantiles = (xs: number[]): Quantiles => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]);
  return { n: s.length, p50: q(0.5), p95: q(0.95), max: q(1) };
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

function report(name: string, value: unknown) {
  const line = `[perf ${test.info().project.name}${FULL ? ' full' : ' fixtures'}] ${name}: ${JSON.stringify(value)}`;
  test.info().annotations.push({ type: 'perf', description: line });
  console.log(line);
}

/** What each project does in each data mode; null skips the test. */
function modeFor(project: string): Mode | null {
  if (project === 'desktop-gpu') return FULL ? 'budget' : 'regression';
  if (project === 'mobile' && FULL) return 'record';
  return null;
}

/** True when the build serves the full snapshot output: no source carries the fixture-cut change code (issue #34). */
async function servesFullData(page: Page): Promise<boolean> {
  const doc = (await (await page.request.get('/data/sources.json')).json()) as { records: { changes?: string[] }[] };
  expect(doc.records.length).toBeGreaterThan(0);
  return !doc.records.some((s) => s.changes?.includes('fixture_cut'));
}

let mode: Mode;
test.beforeEach(async ({ page }, info) => {
  const m = modeFor(info.project.name);
  test.skip(m === null, FULL ? 'budgets run on desktop-gpu and are recorded on mobile' : 'the fixture regression check runs on desktop-gpu only');
  mode = m!;
  expect(await servesFullData(page), FULL ? 'DIORAMA_DATA=full but the build serves fixtures: run `npm run data` first' : 'the build serves full data: run `npm run data:fixtures`, or set DIORAMA_DATA=full').toBe(FULL);
  // Mobile renders in software and is recorded once; budget and regression runs repeat.
  test.setTimeout(mode === 'record' ? 900_000 : 600_000);
});

const runs = () => (mode === 'record' ? 1 : 3);

type PerfSamples = { filterSamples: number[]; crossSamples: number[]; swapIdleSamples: number[] };
const perf = (page: Page) => page.evaluate(() => (window as unknown as { __mapPerf: PerfSamples }).__mapPerf);

async function open(page: Page, hash: string): Promise<void> {
  await page.goto('about:blank'); // a hash change alone does not reload the app
  await page.goto(`/#${hash}&lang=en`);
  await mapIdle(page);
  await jump(page, EUROPE, ZOOM);
}

let changeYears: number[] | null = null;
async function changes(page: Page): Promise<number[]> {
  changeYears ??= (await (await page.request.get('/data/polities.changes.json')).json()) as number[];
  return changeYears;
}

/**
 * One scrub run: arrow steps of one year (2% of a 50-year window) from `from` to `to`. A step that
 * passes a documented change year changes the shown archive's filter; the app times that change to
 * the next idle frame (`__mapPerf.filterSamples`). Steps across an era boundary are crossings, timed
 * apart (`crossSamples`), so these samples are border changes inside one archive.
 */
async function scrubRun(page: Page, from: number, to: number): Promise<number[]> {
  const years = await changes(page);
  await open(page, `t=${from}&s=50`);
  const n0 = (await perf(page)).filterSamples.length;
  await page.getByTestId('timeline-axis').focus();
  for (let y = from + 1; y <= to; y++) {
    await page.keyboard.press('ArrowRight');
    // Wait only where a border changes, so no step overlaps the previous change's render.
    if (years.includes(y)) await politiesAt(page, y);
  }
  await politiesAt(page, to);
  return (await perf(page)).filterSamples.slice(n0);
}

/**
 * One crossing run: 30 steps back and forth across `boundary`, with the neighbour archive already
 * prefetched (design 3.6). Each sample runs from the date change to the idle frame after the swap.
 */
async function crossingRun(page: Page, boundary: number): Promise<number[]> {
  await open(page, `t=${boundary - 1}&s=50`);
  await prefetched(page, boundary);
  const n0 = (await perf(page)).crossSamples.length;
  await page.getByTestId('timeline-axis').focus();
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press(i % 2 === 0 ? 'ArrowRight' : 'ArrowLeft');
    await politiesAt(page, i % 2 === 0 ? boundary : boundary - 1);
  }
  const p = await perf(page);
  const cross = p.crossSamples.slice(n0);
  const idle = p.swapIdleSamples.slice(n0);
  expect(cross.length).toBe(30);
  expect(idle.length).toBe(30);
  return cross.map((c, i) => c + idle[i]);
}

/** Waits until the archive of `eraStart` is on the map, hidden, with its visible tiles loaded. */
async function prefetched(page: Page, eraStart: number): Promise<void> {
  await page.waitForFunction(
    (e) => {
      const map = window.__map as unknown as { getLayer(id: string): unknown; isSourceLoaded(id: string): boolean; getPaintProperty(id: string, p: string): unknown };
      return !!map.getLayer(`polity-fill@${e}`) && map.getPaintProperty(`polity-fill@${e}`, 'fill-opacity') === 0
        && map.isSourceLoaded(`polities@${e}`) && map.isSourceLoaded(`polity-labels@${e}`);
    },
    eraStart,
    { timeout: 60_000 },
  );
  await mapIdle(page);
}

/**
 * One drag run: the pointer drags the timeline axis 120 years forward, from `from`, over 3 seconds
 * (180 moves 16 ms apart). The result is the time from the pointer release to the first idle frame
 * that draws the polities of the final date, both read in the page.
 */
async function dragRun(page: Page, from: number): Promise<{ final: number; ms: number }> {
  await open(page, `t=${from}&s=200`);
  await page.evaluate(() => {
    type M = { on(t: string, f: () => void): void; getStyle(): { layers: { id: string; paint?: Record<string, unknown> }[] }; getFilter(id: string): unknown };
    const w = window as unknown as { __map: M; __released?: number; __idles: { at: number; layer: string; filter: string }[] };
    w.__idles = [];
    w.__released = undefined;
    window.addEventListener('mouseup', () => (w.__released = performance.now()), { capture: true, once: true });
    w.__map.on('idle', () => {
      const shown = w.__map.getStyle().layers.find((l) => l.id.startsWith('polity-fill@') && l.paint?.['fill-opacity'] === 1);
      const f = shown ? (w.__map.getFilter(shown.id) as unknown[]) : null;
      w.__idles.push({ at: performance.now(), layer: shown?.id ?? '', filter: JSON.stringify(f?.[1] ?? null) });
    });
  });
  const axis = page.getByTestId('timeline-axis');
  const box = (await axis.boundingBox())!;
  const px = (120 / 200) * box.width;
  const y = box.y + box.height / 2;
  const x0 = box.x + box.width / 2 + px / 2;
  await page.mouse.move(x0, y);
  await page.mouse.down();
  const steps = 180;
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(x0 - (px * i) / steps, y);
    await page.waitForTimeout(16);
  }
  await page.mouse.up();
  const final = Math.floor(Number(await axis.getAttribute('aria-valuenow')));
  // Dragging left moves the date forward (Timeline.tsx): 120 years, up to rounding of the last move.
  expect(Math.abs(final - (from + 120))).toBeLessThanOrEqual(1);
  await politiesAt(page, final);
  // The filter `politiesAt` waited for: the last change year at or before `final`, never before its era.
  const years = await changes(page);
  const index = (await (await page.request.get('/data/polities/index.json')).json()) as { eras: { start: number; end: number }[] };
  const era = index.eras.find((e) => e.start <= final && final < e.end)!;
  const key = Math.max(years.filter((v) => v <= final).at(-1) ?? final, era.start);
  const want = JSON.stringify(['<=', ['get', 'f'], key]);
  const { released, idles } = await page.evaluate(() => {
    const w = window as unknown as { __released: number; __idles: { at: number; layer: string; filter: string }[] };
    return { released: w.__released, idles: w.__idles };
  });
  expect(released).toBeGreaterThan(0);
  const settled = idles.find((i) => i.layer === `polity-fill@${era.start}` && i.filter === want && i.at >= released);
  // An idle frame before the release that already drew the final borders means nothing was left to settle.
  const already = [...idles].reverse().find((i) => i.at < released);
  const ms = settled ? settled.at - released : already && already.layer === `polity-fill@${era.start}` && already.filter === want ? 0 : NaN;
  expect(Number.isNaN(ms), `an idle frame drew the borders of ${final}`).toBe(false);
  return { final, ms: Math.round(ms) };
}

/** Repeats `run`, reports the median p50 and the worst p95, and returns them. */
async function repeated(name: string, run: () => Promise<number[]>, minSamples: number): Promise<{ p50: number; p95: number }> {
  const all: Quantiles[] = [];
  for (let r = 0; r < runs(); r++) {
    const samples = await run();
    expect(samples.length, `${name}: samples in run ${r + 1}`).toBeGreaterThanOrEqual(minSamples);
    all.push(quantiles(samples));
  }
  const result = { p50: median(all.map((q) => q.p50)), p95: Math.max(...all.map((q) => q.p95)) };
  report(`${name}, ${all.length} run(s): median p50 / worst p95`, { ...result, runs: all });
  return result;
}

function readBaseline(): Baseline {
  return JSON.parse(readFileSync(BASELINE_FILE, 'utf8')) as Baseline;
}

/** On fixtures, fails when `p50` is more than 25% above its baseline. */
function checkRegression(key: string, p50: number) {
  const base = readBaseline().p50[key];
  expect(base, `${BASELINE_FILE} has no p50 for "${key}"`).toBeGreaterThan(0);
  report(`${key} vs baseline`, { p50, baseline: base, limit: Math.round(base * REGRESSION * 10) / 10 });
  expect(p50, `${key}: p50 ${p50} ms is more than 25% above the baseline ${base} ms`).toBeLessThanOrEqual(base * REGRESSION);
}

function checkStep(name: string, r: { p50: number; p95: number }) {
  if (mode !== 'budget') return;
  expect(r.p50, `${name}: p50 under ${STEP_BUDGET.p50} ms`).toBeLessThan(STEP_BUDGET.p50);
  expect(r.p95, `${name}: p95 under ${STEP_BUDGET.p95} ms`).toBeLessThan(STEP_BUDGET.p95);
}

test.describe('border budgets (design 3.9)', () => {
  test('scrub step inside the 1000-1500 and 1500-1800 archives, 1400 to 1600', async ({ page }) => {
    // On full data 1400-1600 holds 36 change years; one is the boundary itself, a crossing.
    const r = await repeated('scrub step ms, 1400-1600 (filter change -> idle)', () => scrubRun(page, 1400, 1600), FULL ? 30 : 5);
    // The GPU the browser drew with, for the reference-machine record (TESTING.md).
    report('WebGL renderer', await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      const ext = gl?.getExtension('WEBGL_debug_renderer_info');
      return gl && ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
    }));
    checkStep('scrub 1400-1600', r);
    if (mode === 'regression') checkRegression('scrub 1400-1600', r.p50);
  });

  test('scrub step inside the 1800-2025 archive', async ({ page }) => {
    test.skip(!FULL, 'the fixtures hold no polities after 1600');
    const r = await repeated('scrub step ms, 1800-2025 (filter change -> idle)', () => scrubRun(page, 1800, 2024), 30);
    checkStep('scrub 1800-2025', r);
  });

  test('scrub step across 1500, neighbour prefetched: date change to the idle frame after the swap', async ({ page }) => {
    const r = await repeated('crossing ms, across 1500 (date change -> swap -> idle, prefetched)', () => crossingRun(page, 1500), 30);
    checkStep('across 1500', r);
    if (mode === 'regression') checkRegression('across 1500', r.p50);
  });

  test('continuous drag: 3 s across 120 years, release to idle frame', async ({ page }) => {
    test.skip(mode === 'record', 'mouse drag is not a phone gesture; the real-phone check (D8) covers touch');
    const starts = FULL ? [1440, 1840] : [1440];
    for (const from of starts) {
      const results: { final: number; ms: number }[] = [];
      for (let r = 0; r < runs(); r++) results.push(await dragRun(page, from));
      const ms = median(results.map((x) => x.ms));
      report(`drag ms, ${from} -> ${from + 120} (release -> idle), median of ${results.length}`, { ms, runs: results });
      if (mode === 'budget') expect(ms, `drag from ${from}: under ${DRAG_BUDGET_MS} ms`).toBeLessThan(DRAG_BUDGET_MS);
      if (mode === 'regression') checkRegression(`drag ${from}`, ms);
    }
  });
});

test.describe('recorded, not budgeted', () => {
  test.beforeEach(() => {
    test.skip(!FULL, 'recorded on full data only');
  });

  test('scrub step across 1800, neighbour prefetched', async ({ page }) => {
    await repeated('crossing ms, across 1800 (date change -> swap -> idle, prefetched)', () => crossingRun(page, 1800), 30);
  });

  test('crossing without prefetch: 1450 -> 1550 by the date field, date change to swap', async ({ page }) => {
    const samples: number[] = [];
    for (let i = 0; i < 5; i++) {
      await open(page, 't=1450&s=200');
      const n0 = (await perf(page)).crossSamples.length;
      await setDate(page, '1550');
      await politiesAt(page, 1550);
      samples.push(...(await perf(page)).crossSamples.slice(n0));
    }
    expect(samples.length).toBe(5);
    report('crossing ms, 1450 -> 1550 cold (date change -> swap frame), 5 page loads', quantiles(samples));
  });
});
