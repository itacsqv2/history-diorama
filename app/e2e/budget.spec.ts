import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { jump, mapIdle, politiesAt, serveReference, serveStandins, setDate } from './map-helpers';

/**
 * Border budgets (design 3.9, AC-14 border part, issue #17).
 *
 * Two modes, chosen by `DIORAMA_DATA`:
 * - `full`: the build serves the output of `npm run data` (the locked snapshot). The budgets are
 *   enforced on `desktop-gpu`; `mobile` (software rendering) records its numbers without enforcing them.
 *   Run it with `DIORAMA_DATA=full npx playwright test --project=desktop-gpu app/e2e/budget.spec.ts`.
 * - unset (`npm run verify`): the build serves the fixtures. On `desktop-gpu` each measurement's p50 must
 *   stay under max(baseline × 1.25, baseline + floor), where the floor is two frames or the measured
 *   spread of the baseline runs, whichever is wider (`fixtures/baseline.json`). The budgets themselves are
 *   not checked on fixtures: simplified data proves nothing about production (design 3.5).
 *
 * In both modes on `desktop-gpu` a test fails when the browser draws in software (SwiftShader, WARP,
 * Microsoft Basic Render, llvmpipe), because such numbers say nothing about the GPU budgets.
 *
 * Every test checks which data the build serves and fails on a mismatch, so fixture numbers can never
 * be reported as full-data numbers. Label fades are off while the date moves (`app/src/map/fades.ts`),
 * which is the "fades off" condition of the budget, so the app runs with its defaults.
 *
 * Each budget measurement runs 3 times, each on a fresh page load with no warm-up step, so every run
 * starts cold. The result is the median of the runs' p50s and the worst of their p95s, so one noisy run
 * on a laptop decides nothing.
 *
 * Event markers (#56): in full mode every border run also checks that the map drew event markers, so a
 * build without events cannot pass as proof that the budgets hold with markers on. The fixture build has
 * no events until #53, so the fixture regression runs are unchanged. "Event markers while scrubbing"
 * records the marker timings, with the stand-in chunks routed in on fixtures; design 3.9 sets no marker
 * budget, so nothing there is enforced.
 */

const FULL = process.env.DIORAMA_DATA === 'full';
const BASELINE_FILE = 'fixtures/baseline.json';
/** A fixture p50 above max(baseline × REGRESSION, baseline + floor) fails verify. */
const REGRESSION = 1.25;
/** Renderers that draw in software: no budget or regression number counts on them. */
const SOFTWARE = /SwiftShader|WARP|Basic Render|llvmpipe/i;
const STEP_BUDGET = { p50: 100, p95: 250 };
const DRAG_BUDGET_MS = 400;
/** The view of the spike measurements (design 3.6): Europe at zoom 3.2. */
const EUROPE: [number, number] = [15, 42];
const ZOOM = 3.2;
/** Santa Maria delle Grazie, Milan (wd:Q244952): the place-square view of #58. */
const MILAN: [number, number] = [9.17111, 45.46583];
/** Milan's centre, inside the synthetic reference archive (#61). */
const MILAN_CITY: [number, number] = [9.19, 45.4642];

type Mode = 'budget' | 'record' | 'regression';

interface Quantiles {
  n: number;
  p50: number;
  p95: number;
  max: number;
}

interface Baseline {
  /** The WebGL renderer the baseline was measured on. */
  renderer: string;
  /** Per measurement, keyed by its name below: the baseline p50 and the floor of the allowed slowdown, in ms. */
  scenarios: Record<string, { p50: number; floorMs: number }>;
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
  if (mode !== 'record') {
    renderer ??= await webglRenderer(page);
    expect(renderer, 'the WebGL renderer must be readable').not.toBe('unknown');
    expect(renderer, 'desktop-gpu must draw on a GPU, not in software').not.toMatch(SOFTWARE);
  }
});

let renderer: string | undefined;
/** The renderer string of a fresh WebGL2 context (`WEBGL_debug_renderer_info`). */
async function webglRenderer(page: Page): Promise<string> {
  return page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return gl && ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unknown';
  });
}

const runs = () => (mode === 'record' ? 1 : 3);

type PerfSamples = { filterSamples: number[]; crossSamples: number[]; swapIdleSamples: number[] };
const perf = (page: Page) => page.evaluate(() => (window as unknown as { __mapPerf: PerfSamples }).__mapPerf);

type EventsPerf = { queryToDrawn: number[]; drawnToIdle: number[]; drawWait: number[] };
const eventsPerf = (page: Page) => page.evaluate(() => (window as unknown as { __eventsPerf: EventsPerf }).__eventsPerf);

/** In full mode, fails when the map drew no event marker: the budgets must hold with markers on (#56). */
async function markersDrawn(page: Page): Promise<void> {
  if (!FULL) return;
  const n = await page.evaluate(() => (window as unknown as { __events?: { markers: unknown[] } }).__events?.markers.length ?? 0);
  expect(n, 'full mode: the map must draw event markers during a budget run').toBeGreaterThan(0);
}


/** The camera of a run: Europe at zoom 3.2 unless a test asks for another view. */
type View = { center: [number, number]; zoom: number };
const EUROPE_VIEW: View = { center: EUROPE, zoom: ZOOM };

async function open(page: Page, hash: string, view: View = EUROPE_VIEW): Promise<void> {
  await page.goto('about:blank'); // a hash change alone does not reload the app
  await page.goto(`/#${hash}&lang=en`);
  await mapIdle(page);
  await jump(page, view.center, view.zoom);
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
 * apart (`crossSamples`). The app reports a filter change only for the shown archive, and the archive
 * a crossing swaps in is already filtered to the new year, so a crossing adds no sample here: these
 * samples are border changes inside one archive.
 */
async function scrubRun(page: Page, from: number, to: number, view: View = EUROPE_VIEW, setup?: () => Promise<void>): Promise<number[]> {
  const years = await changes(page);
  await open(page, `t=${from}&s=50`, view);
  await setup?.();
  const n0 = (await perf(page)).filterSamples.length;
  await page.getByTestId('timeline-axis').focus();
  for (let y = from + 1; y <= to; y++) {
    await page.keyboard.press('ArrowRight');
    // Wait only where a border changes, so no step overlaps the previous change's render.
    if (years.includes(y)) await politiesAt(page, y);
  }
  await politiesAt(page, to);
  // A city view can hold no event in the last year of the run (Milan at zoom 11 in 1600 holds none on the full
  // data), so only the Europe view must show markers; the other views record without imposing it.
  if (view === EUROPE_VIEW) await markersDrawn(page);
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
  await markersDrawn(page);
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
  await markersDrawn(page);
  return { final, ms: Math.round(ms) };
}

/**
 * One paleo swap run (#201): 30 steps of 4 Ma (PageDown and PageUp on a 20 Ma window) between 1, 5 and 9 Ma ago,
 * where the nearest slice is the 0, 5 or 10 Ma slice of Müller 2019: the three slices the fixture build holds for
 * 0 to 250 Ma (the Merdith slices are 260 and 270 Ma). Each step changes the slice, in the cycle 5, 10, 5, 0, and
 * the neighbours are already prefetched. Each sample runs from the key press to the first idle frame that draws the
 * new slice, both read in the page.
 *
 * With `life` the fossil layer is on (#203): the dates then fall in the fixture stages Calabrian (1 Ma, slice 0), Zanclean
 * (5 Ma, slice 5) and Tortonian (9 Ma, slice 10), and a sample ends at the first idle frame that draws both the new slice
 * and the new fossil set (the stage's cells on that slice).
 */
async function paleoRun(page: Page, life = false): Promise<number[]> {
  await page.goto('about:blank');
  await page.goto(`/#t=${2000 - 1e6}&s=20000000&lang=en&c=${EUROPE[0]},${EUROPE[1]}&z=1.5${life ? '&l=life' : ''}`);
  await mapIdle(page);
  const shownNow = () =>
    page.evaluate(() => {
      type M = { getStyle(): { layers: { id: string }[] }; getPaintProperty(id: string, p: string): unknown };
      const map = window.__map as unknown as M;
      return map.getStyle().layers.filter((l) => l.id.startsWith('paleo-fill@') && map.getPaintProperty(l.id, 'fill-opacity') === 1).map((l) => l.id);
    });
  await expect.poll(shownNow, { timeout: 60_000 }).toEqual(['paleo-fill@muller2019-0']);
  const fossilsNow = () =>
    page.evaluate(() => {
      type M = { getStyle(): { layers: { id: string }[] }; getPaintProperty(id: string, p: string): unknown };
      const map = window.__map as unknown as M;
      return map.getStyle().layers.filter((l) => l.id.startsWith('fossil-fill@') && map.getPaintProperty(l.id, 'fill-opacity') === 0.8).map((l) => l.id);
    });
  if (life) await expect.poll(fossilsNow, { timeout: 60_000 }).toEqual(['fossil-fill@gts:age:calabrian@0']);
  // The neighbour slices are loaded hidden once the map has been idle; the 10 Ma slice follows the 5 Ma slice.
  await page.waitForFunction(
    () => {
      const map = window.__map as unknown as { getLayer(id: string): unknown; isSourceLoaded(id: string): boolean };
      return !!map.getLayer('paleo-fill@muller2019-5') && map.isSourceLoaded('paleo@muller2019-5');
    },
    null,
    { timeout: 60_000 },
  );
  await mapIdle(page);
  await page.evaluate(() => {
    type M = { on(t: string, f: () => void): void; getStyle(): { layers: { id: string }[] }; getPaintProperty(id: string, p: string): unknown };
    const w = window as unknown as { __map: M; __key: number; __paleoIdles: { at: number; shown: string; fossils: string }[] };
    w.__paleoIdles = [];
    w.__key = 0;
    window.addEventListener('keydown', () => (w.__key = performance.now()), { capture: true });
    w.__map.on('idle', () => {
      const shown = w.__map.getStyle().layers.filter((l) => l.id.startsWith('paleo-fill@') && w.__map.getPaintProperty(l.id, 'fill-opacity') === 1).map((l) => l.id);
      const fossils = w.__map.getStyle().layers.filter((l) => l.id.startsWith('fossil-fill@') && w.__map.getPaintProperty(l.id, 'fill-opacity') === 0.8).map((l) => l.id);
      w.__paleoIdles.push({ at: performance.now(), shown: shown.join(','), fossils: fossils.join(',') });
    });
  });
  await page.getByTestId('timeline-axis').focus();
  const samples: number[] = [];
  for (let i = 0; i < 30; i++) {
    // 1 Ma ago (0 Ma slice) -> 5 Ma ago (5) -> 9 Ma ago (10) -> 5 Ma ago (5) -> 1 Ma ago (0).
    const phase = i % 4;
    await page.keyboard.press(phase < 2 ? 'PageDown' : 'PageUp');
    const want = ['paleo-fill@muller2019-5', 'paleo-fill@muller2019-10', 'paleo-fill@muller2019-5', 'paleo-fill@muller2019-0'][phase];
    // The fossil set of the stage on that slice: Zanclean on 5, Tortonian on 10, Zanclean on 5, Calabrian on 0.
    const wantFossils = life ? ['fossil-fill@gts:age:zanclean@5', 'fossil-fill@gts:age:tortonian@10', 'fossil-fill@gts:age:zanclean@5', 'fossil-fill@gts:age:calabrian@0'][phase] : null;
    const ms = await page.waitForFunction(
      ([id, fossils]) => {
        const w = window as unknown as { __key: number; __paleoIdles: { at: number; shown: string; fossils: string }[] };
        const hit = w.__paleoIdles.find((x) => x.at >= w.__key && x.shown === id && (fossils === null || x.fossils === fossils));
        return hit ? hit.at - w.__key : false;
      },
      [want, wantFossils] as const,
      { timeout: 30_000 },
    );
    samples.push(Math.round((await ms.jsonValue()) as number));
    await page.waitForTimeout(150); // the next neighbour loads hidden before the next step, as it does for a reader who pauses
  }
  return samples;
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

/** On fixtures, fails when `p50` is above max(baseline × 1.25, baseline + floor). */
function checkRegression(key: string, p50: number) {
  const baseline = readBaseline();
  const s = baseline.scenarios[key];
  expect(s?.p50, `${BASELINE_FILE} has no p50 for "${key}"`).toBeGreaterThan(0);
  const limit = Math.round(Math.max(s.p50 * REGRESSION, s.p50 + s.floorMs) * 10) / 10;
  const sameRenderer = renderer === baseline.renderer;
  report(`${key} vs baseline`, { p50, baseline: s.p50, limit, renderer: sameRenderer ? 'as baseline' : `MISMATCH: ${renderer} (baseline ${baseline.renderer})` });
  expect(p50, `${key}: p50 ${p50} ms is above the limit ${limit} ms (baseline ${s.p50} ms)`).toBeLessThanOrEqual(limit);
}

function checkStep(name: string, r: { p50: number; p95: number }) {
  if (mode !== 'budget') return;
  expect(r.p50, `${name}: p50 under ${STEP_BUDGET.p50} ms`).toBeLessThan(STEP_BUDGET.p50);
  expect(r.p95, `${name}: p95 under ${STEP_BUDGET.p95} ms`).toBeLessThan(STEP_BUDGET.p95);
}

test.describe('border budgets (design 3.9)', () => {
  test('scrub step inside the 1000-1500 and 1500-1800 archives, 1400 to 1600', async ({ page }) => {
    // Full data and fixtures both hold 37 change years in 1401-1600, and 1500 is not one of them: the
    // step onto 1500 is a crossing (prefetched archive already at its first year), so it adds no filter
    // sample, and every sample is a change inside the shown archive.
    const r = await repeated('scrub step ms, 1400-1600 (filter change -> idle)', () => scrubRun(page, 1400, 1600), FULL ? 30 : 5);
    // The GPU the browser drew with, and the data versions, for the record (TESTING.md).
    report('WebGL renderer', renderer);
    const sources = (await (await page.request.get('/data/sources.json')).json()) as { records: { id: string; version?: string; retrieved?: string }[] };
    report('data sources', sources.records.map((x) => `${x.id} ${x.version ?? ''} retrieved ${x.retrieved ?? '?'}`));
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

  test('paleo slice swap: 30 steps across the 0, 5 and 10 Ma slices, key press to the idle frame after the swap (#201)', async ({ page }) => {
    const r = await repeated('paleo swap ms, 0/5/10 Ma slices (key press -> swap -> idle, prefetched)', () => paleoRun(page), 30);
    checkStep('paleo swap', r);
    if (mode === 'regression') checkRegression('paleo swap', r.p50);
  });

  test('fossil swap: the same 30 steps with the fossil layer on, key press to the idle frame with the slice and its cells (#203)', async ({ page }) => {
    const r = await repeated('fossil swap ms, 0/5/10 Ma slices with the fossil layer on (key press -> swap -> idle)', () => paleoRun(page, true), 30);
    checkStep('fossil swap', r);
    if (mode === 'regression') checkRegression('fossil swap', r.p50);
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

test.describe('event markers, recorded (#56)', () => {
  test('event markers while scrubbing 1400-1600: query to drawn, drawn to idle', async ({ page, context }) => {
    if (!FULL) await serveStandins(context);
    // `scrubRun` loads the page afresh, so the samples below are this run's only.
    await scrubRun(page, 1400, 1600);
    const { queryToDrawn, drawnToIdle, drawWait } = await eventsPerf(page);
    expect(queryToDrawn.length, 'the scrub drew event markers').toBeGreaterThan(0);
    report('event markers ms, scrub 1400-1600: query -> drawn', quantiles(queryToDrawn));
    report('event markers ms, scrub 1400-1600: drawn -> idle', quantiles(drawnToIdle));
    // The time a reply waits for the previous draw's tile reload (`EventLayer.apply`); 0 when none was in flight.
    report('event markers ms, scrub 1400-1600: reply -> drawn (wait for an in-flight reload)', quantiles(drawWait));
  });
});

test.describe('place squares, recorded (#58)', () => {
  test('scrub step 1400-1600 at Milan zoom 11, with the place squares drawn: recorded, never enforced', async ({ page }) => {
    // Design 3.9 sets no budget at city zoom, and fixtures/baseline.json has no entry for it: this run only
    // logs its numbers (#58 lead condition 2). The fixture guard above stays at zoom 3.2, below any place tile.
    const samples = await scrubRun(page, 1400, 1600, { center: MILAN, zoom: 11 });
    expect(samples.length, 'border changes were timed').toBeGreaterThan(0);
    // The place filter follows the date through its own throttle: wait until it reaches 1600.
    await page.waitForFunction(() => (window as unknown as { __places?: { year: number | null } }).__places?.year === 1600, null, { timeout: 30_000 });
    await mapIdle(page);
    const places = await page.evaluate(() => ({ ...(window as unknown as { __places: { added: boolean; year: number | null; failed: boolean } }).__places }));
    expect(places, 'the place layers are on the map at zoom 11').toEqual({ added: true, year: 1600, failed: false });
    const squares = await page.evaluate(() => (window.__map as unknown as { queryRenderedFeatures(g: unknown, o: { layers: string[] }): unknown[] })
      .queryRenderedFeatures(undefined, { layers: ['place-square'] }).length);
    expect(squares, 'squares are drawn at the end of the scrub').toBeGreaterThan(0);
    report('scrub step ms, 1400-1600 at Milan zoom 11 with place squares (filter change -> idle), 1 run, recorded only', { ...quantiles(samples), squares });
  });
});

test.describe('cosmological view, recorded (#198)', () => {
  test('scrub across 4.54 Ga both ways: map to scene and scene back to an idle map, recorded, never enforced', async ({ page }) => {
    // The plan promised a measure, not a budget, and fixtures/baseline.json has no entry for it. Each run is three
    // key presses (1e7 years each on a 1 Ga window) past the boundary and three back. The map is rebuilt on the way
    // back, so that time is the cost of the unmount (owner decision 2). Playwright's round trips are in the numbers.
    const earth = 2000 - 4.54e9;
    await open(page, `t=${earth + 2e7}&s=1000000000`);
    await page.getByTestId('timeline-axis').focus();
    const toScene: number[] = [];
    const toMap: number[] = [];
    for (let run = 0; run < 5; run++) {
      let start = performance.now();
      for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft');
      await page.getByTestId('cosmos-date').waitFor();
      toScene.push(Math.round(performance.now() - start));
      start = performance.now();
      for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
      await page.getByTestId('map-canvas').waitFor();
      await mapIdle(page);
      toMap.push(Math.round(performance.now() - start));
    }
    report('cross 4.54 Ga, map -> scene (3 key presses -> scene shown), 5 runs, recorded only', quantiles(toScene));
    report('cross 4.54 Ga, scene -> map (3 key presses -> map rebuilt and idle), 5 runs, recorded only', quantiles(toMap));
  });
});

test.describe('"Here" and "Meanwhile" panels open, recorded (#154)', () => {
  test('scrub step 1400-1600 with the panel open and both lists filled: recorded, never enforced', async ({ page }) => {
    // Lead's ruling D5 on #154: no new budget; this run logs the scrub with the lists rendering beside it.
    const samples = await scrubRun(page, 1400, 1600, EUROPE_VIEW, async () => {
      await page.getByTestId('panel-toggle').click();
      await expect(page.getByTestId('list-row').first()).toBeVisible({ timeout: 30_000 });
    });
    const rows = await page.getByTestId('list-row').count();
    // The sheet also draws the ten region bands (#272); every date step redraws them beside the lists.
    const bands = await page.getByTestId('band-row').count();
    expect(samples.length, 'border changes were timed').toBeGreaterThan(0);
    expect(rows, 'the lists show rows at the end of the scrub').toBeGreaterThan(0);
    expect(bands, 'the sheet shows the ten region strips at the end of the scrub').toBe(10);
    report('scrub step ms, 1400-1600 with the panel open, lists and ten region bands (filter change -> idle), 1 run, recorded only', { ...quantiles(samples), rows, bands });
  });
});

test.describe('modern reference, recorded (#61)', () => {
  test('scrub step 1400-1600 at Milan zoom 13 with the modern reference drawn: recorded against 100/250 ms, never enforced', async ({ page, context }) => {
    // Lead condition (b) on #61: one desktop-gpu scrub run at Milan zoom 13 against the scrub budget. On
    // fixtures the reference is the SYNTHETIC archive (not OpenStreetMap data), routed in, so the run only
    // logs its numbers and whether they fall inside 100/250 ms. Full mode is skipped until a snapshot holds the extract.
    test.skip(FULL, 'no snapshot holds the extract yet (#61)');
    const served = await serveReference(context);
    const samples = await scrubRun(page, 1400, 1600, { center: MILAN_CITY, zoom: 13 });
    expect(samples.length, 'border changes were timed').toBeGreaterThan(0);
    const ref = await page.evaluate(() => ({ ...(window as unknown as { __reference: { state: string; shown: boolean } }).__reference }));
    expect(ref, 'the reference is drawn during the scrub').toEqual({ state: 'ready', shown: true, legend: true });
    const q = quantiles(samples);
    report('scrub step ms, 1400-1600 at Milan zoom 13 with the synthetic modern reference (filter change -> idle), 1 run, recorded only', {
      ...q,
      withinBudget: q.p50 < STEP_BUDGET.p50 && q.p95 < STEP_BUDGET.p95,
      referenceRequests: served.ranges.length,
    });
  });
});

/** Opens Europe in both maps of compare mode, and waits for the right one. */
async function openTwo(page: Page, hash: string): Promise<void> {
  await open(page, `${hash}&cmp=${EUROPE.join(',')},${ZOOM}`);
  await rightIdle(page);
}

const rightIdle = (page: Page) =>
  page.waitForFunction(() => {
    const map = (window as unknown as { __mapB?: { loaded(): boolean; areTilesLoaded(): boolean; isStyleLoaded(): boolean } }).__mapB;
    return !!map && map.loaded() && map.areTilesLoaded() && map.isStyleLoaded();
  }, null, { timeout: 60_000 });

/**
 * Presses `keys` one at a time and times each from the press until both maps are idle with the borders the left one
 * shows. The right map waits for 150 ms of stillness first, and that wait is part of the number.
 */
async function twoMapSteps(page: Page, keys: string[], counts: (i: number) => boolean): Promise<number[]> {
  const samples: number[] = [];
  await page.getByTestId('timeline-axis').focus();
  for (const [i, key] of keys.entries()) {
    if (!counts(i)) {
      await page.keyboard.press(key);
      await page.waitForTimeout(20);
      continue;
    }
    // The page starts the measurement, and its listener is in place when this call returns: only then comes the key.
    await page.evaluate(() => {
      type M = { loaded(): boolean; areTilesLoaded(): boolean; getStyle(): { layers: { id: string; paint?: Record<string, unknown> }[] }; getFilter(id: string): unknown };
      const w = window as unknown as { __map: M; __mapB: M; __timed: Promise<number> };
      const drawn = (m: M) => {
        const fill = m.getStyle().layers.find((l) => l.id.startsWith('polity-fill@') && l.paint?.['fill-opacity'] === 1);
        return fill ? `${fill.id} ${JSON.stringify(m.getFilter(fill.id))}` : '';
      };
      w.__timed = (async () => {
        const before = drawn(w.__mapB);
        const start = await new Promise<number>((done) => window.addEventListener('keydown', () => done(performance.now()), { capture: true, once: true }));
        const frame = () => new Promise<number>(requestAnimationFrame);
        for (;;) {
          await frame();
          const now = performance.now();
          const right = drawn(w.__mapB);
          if (right !== before && right === drawn(w.__map) && w.__map.loaded() && w.__map.areTilesLoaded() && w.__mapB.loaded() && w.__mapB.areTilesLoaded()) return now - start;
          // No border changed in this step: nothing to time.
          if (now - start > 5_000) return -1;
        }
      })();
    });
    await page.keyboard.press(key);
    samples.push(await page.evaluate(() => (window as unknown as { __timed: Promise<number> }).__timed));
  }
  return samples.filter((ms) => ms >= 0);
}

test.describe('compare mode, recorded (#158)', () => {
  test.beforeEach(({ page: _page }, info) => {
    test.skip(!FULL, 'recorded on full data only');
    test.skip(info.project.name !== 'desktop-gpu', 'a phone shows one map');
  });

  test('two maps: scrub step and era crossing', async ({ page }) => {
    const years = await changes(page);
    await openTwo(page, 't=1400&s=50');
    const steps = Array.from({ length: 200 }, (_, i) => 1401 + i);
    // An era boundary is a crossing, timed apart below.
    const scrub = await twoMapSteps(page, steps.map(() => 'ArrowRight'), (i) => years.includes(steps[i]) && steps[i] !== 1500);
    expect(scrub.length).toBeGreaterThan(0);
    report('compare: scrub step ms, 1400-1600, two panes', quantiles(scrub));

    await openTwo(page, 't=1499&s=50');
    await prefetched(page, 1500);
    await page.waitForTimeout(2_000); // the right map prefetches on its own
    const cross = await twoMapSteps(page, Array.from({ length: 30 }, (_, i) => (i % 2 === 0 ? 'ArrowRight' : 'ArrowLeft')), () => true);
    expect(cross.length).toBeGreaterThan(0);
    report('compare: crossing ms, across 1500, two panes (prefetched)', quantiles(cross));
  });

  test('two maps: a 3 s drag, release to idle of both', async ({ page }) => {
    await openTwo(page, 't=1500&s=200');
    const box = (await page.getByTestId('timeline-axis').boundingBox())!;
    const px = (120 / 200) * box.width;
    const [x, y] = [box.x + box.width / 2 + px / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    // As in `twoMapSteps`: the listener is in place before the drag starts, so the count runs from the release itself.
    await page.evaluate(() => {
      type M = { loaded(): boolean; areTilesLoaded(): boolean; getStyle(): { layers: { id: string; paint?: Record<string, unknown> }[] }; getFilter(id: string): unknown };
      const w = window as unknown as { __map: M; __mapB: M; __timed: Promise<number> };
      const drawn = (m: M) => {
        const fill = m.getStyle().layers.find((l) => l.id.startsWith('polity-fill@') && l.paint?.['fill-opacity'] === 1);
        return fill ? `${fill.id} ${JSON.stringify(m.getFilter(fill.id))}` : '';
      };
      w.__timed = (async () => {
        const start = await new Promise<number>((done) => window.addEventListener('mouseup', () => done(performance.now()), { capture: true, once: true }));
        for (;;) {
          await new Promise(requestAnimationFrame);
          if (drawn(w.__mapB) === drawn(w.__map) && [w.__map, w.__mapB].every((m) => m.loaded() && m.areTilesLoaded())) return performance.now() - start;
        }
      })();
    });
    await page.mouse.down();
    for (let i = 1; i <= 180; i++) {
      await page.mouse.move(x - (px * i) / 180, y);
      await page.waitForTimeout(16);
    }
    await page.mouse.up();
    const settled = await page.evaluate(() => (window as unknown as { __timed: Promise<number> }).__timed);
    report('compare: drag 3 s across 120 years, release to idle of both panes', { ms: Math.round(settled) });
  });

  test('two maps: heap and the border archive\'s range reads against one map', async ({ page }) => {
    const heap = () => page.evaluate(() => Math.round(((performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0) / 1e6));
    let ranges = 0;
    page.on('request', (r) => {
      if (/\/data\/polities\/.*\.pmtiles$/.test(r.url())) ranges++;
    });
    await open(page, 't=1500&s=200');
    const one = { heapMB: await heap(), ranges };
    ranges = 0;
    await openTwo(page, 't=1500&s=200');
    report('compare: heap and border range reads, one map and two', { one, two: { heapMB: await heap(), ranges } });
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
