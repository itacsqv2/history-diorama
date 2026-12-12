import { expect, test, type Page } from '@playwright/test';
import { FILL, jump, mapIdle, pageErrors, politiesAt, rendered, setDate, shot, shownEra } from './map-helpers';

/**
 * Issue #11: crossing an era boundary (design 3.6 "Rendering", AC-22, INV-9). Near a boundary the
 * neighbour archive loads hidden; across it the old borders stay until the new archive is loaded,
 * then the two swap in one frame. No frame is empty and no frame draws two archives.
 */

const EUROPE: [number, number] = [14, 48];
const ARCHIVE_1500 = /\/data\/polities\/era_1500_1800\./;
const ARCHIVE_1800 = /\/data\/polities\/era_1800_2025\./;
const DELAY_MS = 500;

interface Frame {
  at: number;
  /** Eras of the archives drawn in this frame (fill opacity 1). */
  shown: number[];
  /** Distinct geometry IDs drawn. */
  count: number;
}

/**
 * Records, on every animation frame, which archives are drawn and what they draw (read-only queries).
 * "Drawn" reads the declared fill opacity. That is what reaches the screen only because no paint
 * property ever transitions: `app/src/map/style.test.ts` ("turns every paint transition off") locks
 * every transition at 0 ms. Each archive holds exactly one copy of a row for any year (INV-9, pipeline
 * test), so one archive drawn per frame is what proves no polygon is drawn twice.
 */
async function startFrames(page: Page): Promise<void> {
  await page.evaluate(() => {
    type M = {
      getLayersOrder(): string[];
      getPaintProperty(id: string, p: string): unknown;
      queryRenderedFeatures(g: undefined, o: object): { properties: { i?: number } }[];
    };
    const map = window.__map as unknown as M;
    const w = window as unknown as { __frames: Frame[]; __sampling: boolean };
    w.__frames = [];
    w.__sampling = true;
    const tick = () => {
      if (!w.__sampling) return;
      const fills = map.getLayersOrder().filter((id) => id.startsWith('polity-fill@') && map.getPaintProperty(id, 'fill-opacity') === 1);
      // A fill row's `i` is its label point's position, one per row of the archive (#107).
      const ids = new Set(fills.length ? map.queryRenderedFeatures(undefined, { layers: fills }).map((f) => f.properties.i) : []);
      w.__frames.push({ at: performance.now(), shown: fills.map((id) => parseInt(id.split('@')[1], 10)), count: ids.size });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function stopFrames(page: Page): Promise<Frame[]> {
  return page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __sampling: boolean };
    w.__sampling = false;
    return w.__frames;
  });
}

const now = (page: Page) => page.evaluate(() => performance.now());

/** Every frame draws exactly one archive, and it draws polities (AC-22). */
function expectWhole(frames: Frame[], { emptyOk = [] as number[] } = {}) {
  expect(frames.length).toBeGreaterThan(5);
  for (const [i, f] of frames.entries()) {
    expect(f.shown, `frame ${i}: one archive drawn`).toHaveLength(1);
    if (!emptyOk.includes(f.shown[0])) expect(f.count, `frame ${i}: polities drawn`).toBeGreaterThan(0);
  }
}

/** The eras shown, in order, with consecutive repeats collapsed. */
const sequence = (frames: Frame[]) => frames.map((f) => f.shown[0]).filter((e, i, a) => i === 0 || e !== a[i - 1]);

async function delay(page: Page, pattern: RegExp, ms: number): Promise<string[]> {
  const urls: string[] = [];
  await page.route(pattern, async (route) => {
    urls.push(route.request().url());
    await new Promise((r) => setTimeout(r, ms));
    await route.continue();
  });
  return urls;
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
    { timeout: 30_000 },
  );
  await mapIdle(page);
}

/** The polity archives on the map, shown or hidden. */
const polityArchives = (page: Page) =>
  page.evaluate(() => {
    const map = window.__map as unknown as { getStyle(): { sources: Record<string, unknown> } };
    return Object.keys(map.getStyle().sources).filter((s) => s.startsWith('polities@')).sort();
  });

test('without prefetch, crossing 1500 with tiles delayed 500 ms keeps the old borders until the new ones are loaded (AC-22)', async ({ page }) => {
  const errors = pageErrors(page);
  await page.goto('/#t=1450&s=200&lang=en');
  await mapIdle(page);
  await jump(page, EUROPE, 3.2);
  expect(await polityArchives(page)).toEqual(['polities@1000']); // 50 years from 1500 is beyond 10% of 200
  const requests = await delay(page, ARCHIVE_1500, DELAY_MS);
  await startFrames(page);
  const t0 = await now(page);
  await setDate(page, '1500');
  await politiesAt(page, 1500);
  const frames = await stopFrames(page);
  expect(requests.length).toBeGreaterThan(0);
  expectWhole(frames);
  expect(sequence(frames)).toEqual([1000, 1500]);
  // The old archive stayed drawn for the whole delay after the date changed.
  const firstNew = frames.find((f) => f.shown[0] === 1500)!;
  expect(firstNew.at - t0).toBeGreaterThanOrEqual(DELAY_MS - 50);
  expect(errors).toEqual([]);
});

for (const dir of ['forward', 'backward'] as const) {
  test(`${dir}: near 1500 the neighbour archive loads hidden, and crossing swaps it in with no new request (AC-22)`, async ({ page }, info) => {
    const errors = pageErrors(page);
    const [from, to, neighbour, own] = dir === 'forward' ? [1499, 1500, 1500, 1000] : [1500, 1499, 1000, 1500];
    const requests = await delay(page, dir === 'forward' ? ARCHIVE_1500 : /\/data\/polities\/era_1000_1500\./, DELAY_MS);
    await page.goto(`/#t=${from}&s=200&lang=en`);
    await mapIdle(page);
    await jump(page, EUROPE, 3.2);
    await prefetched(page, neighbour);
    expect(await shownEra(page)).toBe(own);
    await shot(page, info, `eraswitch-${dir}-${from}-en`);
    const before = requests.length;
    await startFrames(page);
    await setDate(page, String(to));
    await politiesAt(page, to);
    const frames = await stopFrames(page);
    expectWhole(frames);
    expect(sequence(frames)).toEqual([own, neighbour]);
    // The tiles were already loaded and parsed: crossing needed no delayed request.
    expect(requests.length).toBe(before);
    await shot(page, info, `eraswitch-${dir}-${to}-en`);
    expect(errors).toEqual([]);
  });
}

test('fast scrubbing across several eras never draws a stale archive, and settles on the last date', async ({ page }) => {
  const errors = pageErrors(page);
  await page.goto('/#t=1450&s=200&lang=en');
  await mapIdle(page);
  await jump(page, EUROPE, 3.2);
  // 1800-2025 arrives long after the reader has left it.
  const late = await delay(page, ARCHIVE_1800, 1500);
  await startFrames(page);
  for (const d of ['1520', '1850', '1300', '1650']) await setDate(page, d);
  await politiesAt(page, 1650);
  await page.waitForTimeout(2000); // past the late archive's arrival
  const frames = await stopFrames(page);
  expect(late.length).toBeGreaterThan(0);
  // 1800-2025 holds four fixture rows, none in Europe: frames showing it may be empty, but it never shows.
  expectWhole(frames);
  const seq = sequence(frames);
  expect(seq).not.toContain(1800);
  expect(seq.at(-1)).toBe(1500);
  expect(await polityArchives(page)).toEqual(['polities@1500']);
  expect(errors).toEqual([]);
});

test('a failed prefetch does not break the crossing: the archive loads again when the date enters its era', async ({ page }) => {
  const errors = pageErrors(page);
  let aborted = 0;
  await page.route(ARCHIVE_1500, (route) => {
    aborted++;
    return route.abort('failed');
  });
  await page.goto('/#t=1490&s=200&lang=en');
  await mapIdle(page);
  await jump(page, EUROPE, 3.2);
  await expect.poll(() => aborted).toBeGreaterThan(0);
  await page.unroute(ARCHIVE_1500);
  await setDate(page, '1500');
  await politiesAt(page, 1500);
  expect(await shownEra(page)).toBe(1500);
  expect((await rendered(page, [FILL], 'rk')).length).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('an archive that never loads keeps the old borders drawn, and the date can move on and back (INV-3)', async ({ page }) => {
  const errors = pageErrors(page);
  let aborted = 0;
  await page.route(ARCHIVE_1500, (route) => {
    aborted++;
    return route.abort('failed');
  });
  await page.goto('/#t=1450&s=200&lang=en');
  await mapIdle(page);
  await jump(page, EUROPE, 3.2);
  await startFrames(page);
  await setDate(page, '1550');
  await expect.poll(() => aborted).toBeGreaterThan(0);
  await mapIdle(page);
  await page.waitForTimeout(1000);
  // MapLibre reports a failed source as loaded. Swapping it in would stipple recorded land; the
  // crossing only does so once MapLibre's error event names the source, so this also proves it does.
  const frames = await stopFrames(page);
  expectWhole(frames);
  expect(sequence(frames)).toEqual([1000]);
  await setDate(page, '1450');
  await politiesAt(page, 1450);
  expect(await shownEra(page)).toBe(1000);
  expect((await rendered(page, [FILL], 'rk')).length).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('one failed tile does not hold the old borders: the new archive swaps in (#12 marks the tile)', async ({ page }) => {
  const errors = pageErrors(page);
  await page.goto('/#t=1450&s=200&lang=en');
  await mapIdle(page);
  await jump(page, EUROPE, 3.2);
  // Records the map's error events as MapLibre fires them (observation only).
  await page.evaluate(() => {
    const w = window as unknown as { __mapErrors: { sourceId?: string; tile: boolean }[] };
    w.__mapErrors = [];
    const map = window.__map as unknown as { on(t: string, f: (e: { sourceId?: string; tile?: unknown }) => void): void };
    map.on('error', (e) => w.__mapErrors.push({ sourceId: e.sourceId, tile: e.tile !== undefined }));
  });
  // The header and root directory come from the request at byte 0; fail the first request after it.
  let failed = 0;
  await page.route(/\/data\/polities\/era_1500_1800\.pmtiles/, (route) => {
    const range = route.request().headers()['range'] ?? '';
    if (failed === 0 && !/^bytes=0-/.test(range)) {
      failed++;
      return route.abort('failed');
    }
    return route.continue();
  });
  await setDate(page, '1550');
  await politiesAt(page, 1550);
  expect(failed).toBe(1);
  expect(await shownEra(page)).toBe(1500);
  const mapErrors = await page.evaluate(() => (window as unknown as { __mapErrors: { sourceId?: string; tile: boolean }[] }).__mapErrors);
  expect(mapErrors).toContainEqual({ sourceId: 'polities@1500', tile: true });
  expect(errors).toEqual([]);
});

/**
 * Design 3.9 on desktop-gpu, information only: `budget.spec.ts` enforces the budgets (#17). The scrub-step budget is
 * under 100 ms p50 and 250 ms p95 from the change to the next idle frame.
 */
test.describe('perf (information only)', () => {
  test.beforeEach(({ page: _page }, info) => {
    test.skip(info.project.name !== 'desktop-gpu', 'perf is recorded on desktop-gpu only');
  });

  function report(name: string, value: unknown) {
    const line = `[perf ${test.info().project.name}] ${name}: ${JSON.stringify(value)}`;
    test.info().annotations.push({ type: 'perf', description: line });
    console.log(line);
  }

  const quantiles = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    const q = (p: number) => Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]);
    return { n: s.length, p50: q(0.5), p95: q(0.95), max: q(1) };
  };

  type Perf = { crossSamples: number[]; swapIdleSamples: number[] };
  const perf = (page: Page) => page.evaluate(() => (window as unknown as { __mapPerf: Perf }).__mapPerf);

  test('crossing step: 1499 <-> 1500 at Europe zoom 3.2, prefetched, date change to swap and to idle', async ({ page }) => {
    await page.goto('/#t=1499&s=50&lang=en');
    await mapIdle(page);
    await jump(page, [15, 42], 3.2);
    await prefetched(page, 1500);
    const n0 = (await perf(page)).crossSamples.length;
    await page.getByTestId('timeline-axis').focus();
    for (let i = 0; i < 30; i++) {
      // One arrow step is 2% of the window: one year at s=50.
      await page.keyboard.press(i % 2 === 0 ? 'ArrowRight' : 'ArrowLeft');
      await politiesAt(page, i % 2 === 0 ? 1500 : 1499);
    }
    const p = await perf(page);
    const cross = p.crossSamples.slice(n0);
    const idle = p.swapIdleSamples.slice(n0);
    expect(cross.length).toBe(30);
    report('crossing ms, date change -> swap frame (prefetched, fixtures)', quantiles(cross));
    report('crossing ms, swap -> idle', quantiles(idle));
    report('crossing ms, date change -> idle', quantiles(cross.map((c, i) => c + idle[i])));
  });

  test('crossing without prefetch: 1450 -> 1550 by the date field, date change to swap', async ({ page }) => {
    const samples: number[] = [];
    for (let i = 0; i < 5; i++) {
      await page.goto('about:blank'); // a new page load each time: a hash change alone does not reload
      await page.goto('/#t=1450&s=200&lang=en');
      await mapIdle(page);
      await jump(page, [15, 42], 3.2);
      const n0 = (await perf(page)).crossSamples.length;
      await setDate(page, '1550');
      await politiesAt(page, 1550);
      samples.push(...(await perf(page)).crossSamples.slice(n0));
    }
    report('crossing ms, date change -> swap frame (cold, fixtures, vite preview)', quantiles(samples));
  });

  test('frame cost of the hidden archive: synchronous redraw at Europe zoom 3.2, with and without it', async ({ page }) => {
    const redraw = async (hash: string, hidden: boolean) => {
      await page.goto('about:blank'); // a new page load: a hash change alone does not reload
      await page.goto(`/${hash}`);
      await mapIdle(page);
      await jump(page, [15, 42], 3.2);
      if (hidden) await prefetched(page, 1500);
      expect(await polityArchives(page)).toEqual(hidden ? ['polities@1000', 'polities@1500'] : ['polities@1000']);
      return page.evaluate(() => {
        const map = window.__map as unknown as { redraw(): void };
        const xs: number[] = [];
        for (let i = 0; i < 120; i++) {
          const t = performance.now();
          map.redraw();
          xs.push(performance.now() - t);
        }
        return xs;
      });
    };
    // Same date and view; the window decides whether 1500 is within reach (10% of 200 = 20 years, of 50 = 5).
    const without = await redraw('#t=1490&s=50&lang=en', false);
    const withHidden = await redraw('#t=1490&s=200&lang=en', true);
    const q = (xs: number[]) => {
      const s = [...xs].sort((a, b) => a - b);
      return { n: s.length, p50: +s[Math.floor(s.length / 2)].toFixed(2), p95: +s[Math.floor(s.length * 0.95)].toFixed(2) };
    };
    report('redraw ms (CPU), one archive', q(without));
    report('redraw ms (CPU), plus the hidden neighbour', q(withHidden));
  });
});
