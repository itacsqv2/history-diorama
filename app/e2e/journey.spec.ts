import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { FALLBACK_MARKER, labelText } from '../src/map/style';
import { AGG, camera, FILL, grow, jump, LABEL, mapIdle, politiesAt, rendered, renderedKeys, rowsIn, setDate, shot, shownLayer, TILE_FIELDS, type Box } from './map-helpers';

/**
 * PRODUCT.md primary journey, steps 1, 3 and 6, on the fixture build (issue #10). Each step runs in
 * English and Italian on desktop and mobile, with screenshots in test-results/shots/. In Italian, each
 * step also checks that no English catalogue text is on the page (AC-30, issue #15).
 */

/**
 * The English catalogue text a page in Italian must not show: each English value that differs from
 * its Italian one, cut at its `{variables}`. Pieces shorter than 4 characters, or also found in an
 * Italian value (a name such as "Wikidata"), cannot tell the languages apart and are left out.
 */
const ENGLISH_ONLY: string[] = (() => {
  const itValues = Object.values(it as Record<string, string>);
  const pieces = Object.entries(en as Record<string, string>)
    .filter(([k, v]) => (it as Record<string, string>)[k] !== v)
    .flatMap(([, v]) => v.split(/\{\w+\}/))
    .map((piece) => piece.trim())
    .filter((piece) => piece.length >= 4 && !itValues.some((v) => v.includes(piece)));
  return [...new Set(pieces)];
})();

/** AC-30: with `lang=it` the page is in Italian, and no English catalogue text is in it. */
async function noEnglish(page: Page, lang: 'en' | 'it'): Promise<void> {
  if (lang !== 'it') return;
  await expect(page.locator('html')).toHaveAttribute('lang', 'it');
  // Text the page marks lang="en" (source data such as a dataset title, or a name with no Italian
  // label) is data, not catalogue text, so it is taken out before the check. The marked elements are
  // hidden while the text is read, so their own text goes, not the first copy of the same words.
  // The exemption trusts the lang="en" markup: catalogue text wrongly marked so would pass unseen.
  const text = await page.evaluate(() => {
    const marked = Array.from(document.body.querySelectorAll<HTMLElement>('[lang="en"]'));
    const before = marked.map((el) => el.style.display);
    for (const el of marked) el.style.display = 'none';
    try {
      return document.body.innerText;
    } finally {
      marked.forEach((el, i) => (el.style.display = before[i]));
    }
  });
  expect(ENGLISH_ONLY.length).toBeGreaterThan(50);
  expect(ENGLISH_ONLY.filter((piece) => text.includes(piece))).toEqual([]);
}

/** North Italy, well inside the Italy view at zoom 5.6 on both viewports. */
const NORTH_ITALY: Box = { w: 8.0, s: 44.5, e: 12.5, n: 46.0 };
const ITALY: { center: [number, number]; zoom: number } = { center: [10.25, 45.25], zoom: 5.6 };
const EUROPE: { center: [number, number]; zoom: number } = { center: [14, 48], zoom: 3.2 };
/**
 * Tolerance of the AC-4 comparison, in degrees. Tiles are clipped and simplified below zoom 7, and the
 * query box is the pixel box around the projected corners. So the rendered set must contain every row
 * that meets the box shrunk by this much, and nothing that misses the box grown by this much.
 */
const EDGE = 0.15;

async function northItaly(page: Page, year: number) {
  const fills = await rendered(page, [FILL], 'rk', NORTH_ITALY);
  const inner = rowsIn(year, grow(NORTH_ITALY, -EDGE)).filter((rk) => !rk.startsWith('('));
  const outer = rowsIn(year, grow(NORTH_ITALY, EDGE)).filter((rk) => !rk.startsWith('('));
  return { fills, inner, outer };
}

for (const lang of ['en', 'it'] as const) {
  test.describe(`journey (${lang})`, () => {
    test(`step 1: the world at 1500 shows real polities on stippled land (AC-3, AC-9) (${lang})`, async ({ page }, info) => {
      await page.goto(`/#lang=${lang}`);
      await mapIdle(page);
      await politiesAt(page, 1500);
      const names = await rendered(page, [FILL], 'n');
      expect(names.length, names.join(', ')).toBeGreaterThan(20);
      // Every drawn fill is a non-aggregate row valid in 1500.
      for (const rk of await rendered(page, [FILL], 'rk')) {
        const [, from, to] = rk.split('|').map(Number);
        expect(from <= 1500 && 1500 <= to, rk).toBe(true);
        expect(rk.startsWith('('), rk).toBe(false);
      }
      // The legend names the stipple, so unrecorded land never reads as empty land.
      const legend = page.getByTestId('map-legend');
      await expect(legend).toContainText(lang === 'en' ? 'No polity recorded in the sources' : 'Nessuna entità politica registrata nelle fonti');
      await noEnglish(page, lang);
      await shot(page, info, `journey-1-world-1500-${lang}`);

      await jump(page, EUROPE.center, EUROPE.zoom);
      expect((await rendered(page, [LABEL], 'n')).length).toBeGreaterThan(5);
      await shot(page, info, `journey-1-europe-1500-${lang}`);
    });

    test(`step 3: Italy at zoom 5.6 shows the Duchy of Milan and the Republic of Venice (AC-3) (${lang})`, async ({ page }, info) => {
      await page.goto(`/#lang=${lang}`);
      await mapIdle(page);
      await jump(page, ITALY.center, ITALY.zoom);
      await politiesAt(page, 1500);
      const names = await rendered(page, [FILL], 'n');
      expect(names).toEqual(expect.arrayContaining(['Duchy of Milan', 'Republic of Venice']));
      const labels = await rendered(page, [LABEL], lang === 'it' ? 'n_it' : 'n');
      expect(labels).toEqual(
        expect.arrayContaining(lang === 'it' ? ['Ducato di Milano', 'Repubblica di Venezia'] : ['Duchy of Milan', 'Republic of Venice']),
      );
      const field = await page.evaluate((id) => (window.__map as unknown as { getLayoutProperty(l: string, p: string): unknown }).getLayoutProperty(id, 'text-field'), await shownLayer(page, LABEL));
      expect(field).toEqual(labelText(lang));
      await noEnglish(page, lang);
      await shot(page, info, `journey-3-italy-1500-${lang}`);
      // The panel, open, with the Duchy of Milan selected from the keyboard at the centre of the map the
      // panel leaves clear (#65): on the phone, the middle of the map above the bottom sheet.
      await page.getByTestId('panel-toggle').click();
      await jump(page, [9.1388, 45.0565], ITALY.zoom); // the Duchy of Milan label point
      if (info.project.name === 'mobile') {
        const covered = await page.evaluate(() => {
          const canvas = (window.__map as unknown as { getCanvas(): HTMLCanvasElement }).getCanvas().getBoundingClientRect();
          return canvas.bottom - document.querySelector('[data-testid="panel"]')!.getBoundingClientRect().top;
        });
        await page.evaluate((dy) => (window.__map as unknown as { panBy(o: [number, number], a: { duration: number }): void }).panBy([0, dy], { duration: 0 }), covered / 2);
        await mapIdle(page);
      }
      await page.evaluate(() => (window.__map as unknown as { getCanvas(): HTMLCanvasElement }).getCanvas().focus());
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('polity-name').getByTestId('polity-name-text')).toHaveText(lang === 'it' ? 'Ducato di Milano' : 'Duchy of Milan');
      await expect(page.getByTestId('timeline-date')).toHaveText('1500');
      await noEnglish(page, lang);
      await shot(page, info, `journey-3-milan-panel-1500-${lang}`);
    });

    test(`step 3b: a name without an Italian label is marked EN in Italian, never shown silently (design 3.10) (${lang})`, async ({ page }, info) => {
      // The Kingdom of Hungary (wd:Q16056854) has no Italian label in the fixture build at 1500.
      await page.goto(`/#lang=${lang}`);
      await mapIdle(page);
      await jump(page, [19.5, 47], 5);
      await politiesAt(page, 1500);
      const hungary = await page.evaluate((id) => {
        const map = window.__map as unknown as { queryRenderedFeatures(o: object): { properties: Record<string, unknown> }[] };
        return map.queryRenderedFeatures({ layers: [id] }).map((f) => f.properties).find((p) => p.e === 'wd:Q16056854');
      }, await shownLayer(page, LABEL));
      expect(hungary, 'the Kingdom of Hungary label is drawn').toBeTruthy();
      expect(hungary?.n).toBe('Kingdom of Hungary');
      expect(hungary?.n_it).toBeUndefined();
      // The label field is the expression whose output style.test.ts evaluates: "Kingdom of Hungary" + " EN" in IT.
      const field = await page.evaluate((id) => (window.__map as unknown as { getLayoutProperty(l: string, p: string): unknown }).getLayoutProperty(id, 'text-field'), await shownLayer(page, LABEL));
      expect(field).toEqual(labelText(lang));
      expect(JSON.stringify(field).includes(FALLBACK_MARKER)).toBe(lang === 'it');
      await shot(page, info, `journey-3b-hungary-1500-${lang}`);
    });

    test(`step 6: North Italy follows the date and the map stays put (AC-2, AC-4) (${lang})`, async ({ page }, info) => {
      await page.goto(`/#lang=${lang}`);
      await mapIdle(page);
      await jump(page, ITALY.center, ITALY.zoom);
      const before = await camera(page);
      const sets: Record<number, string[]> = {};

      for (const [text, year] of [['1450', 1450], ['1500', 1500], ['1525', 1525], ['1550', 1550]] as const) {
        await setDate(page, text);
        await politiesAt(page, year);
        const after = await camera(page);
        expect(Math.abs(after.lng - before.lng)).toBeLessThan(1e-6);
        expect(Math.abs(after.lat - before.lat)).toBeLessThan(1e-6);
        expect(Math.abs(after.zoom - before.zoom)).toBeLessThan(1e-6);
        if (year === 1450 || year === 1550) {
          const { fills, inner, outer } = await northItaly(page, year);
          expect(inner.length).toBeGreaterThan(3);
          for (const rk of inner) expect(fills, `${year}: ${rk} is valid and in North Italy but not drawn`).toContain(rk);
          for (const rk of fills) expect(outer, `${year}: ${rk} is drawn but not a valid North Italy row`).toContain(rk);
          sets[year] = fills;
          await noEnglish(page, lang);
          await shot(page, info, `journey-6-north-italy-${year}-${lang}`);
        }
      }
      expect(sets[1450]).not.toEqual(sets[1550]);
      // Aggregates are drawn as outlines only: never on the fill layer, always on the dashed layer.
      expect((await rendered(page, [FILL], 'n')).some((n) => n.startsWith('('))).toBe(false);
      // A dashed outline is a POLITY aggregate, with the six tile fields and a parenthesised name through
      // its label point, or a RELATION row, which carries only `agg`, `c`, `f` and `t` (#107, #108).
      for (const keys of await renderedKeys(page, [AGG])) expect([TILE_FIELDS.join(','), 'agg,c,f,t']).toContain(keys);
      // Every outline with an `i` joins to its own label row: as many distinct row keys as positions, so the
      // name check below cannot pass on an empty or half-joined list.
      const positions = (await rendered(page, [AGG], 'i')).filter((i) => i !== 'undefined');
      expect((await rendered(page, [AGG], 'rk')).filter((rk) => rk !== 'undefined')).toHaveLength(positions.length);
      expect((await rendered(page, [AGG], 'n')).filter((n) => n !== 'undefined').every((n) => n.startsWith('('))).toBe(true);
    });
  });
}

test('switching language relabels the map and keeps the date and the camera (AC-33)', async ({ page }) => {
  await page.goto('/#lang=en');
  await mapIdle(page);
  await jump(page, ITALY.center, ITALY.zoom);
  const before = await camera(page);
  await page.getByTestId('lang-it').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'it');
  const label = await shownLayer(page, LABEL);
  await page.waitForFunction((id) => {
    const field = (window.__map as unknown as { getLayoutProperty(l: string, p: string): unknown }).getLayoutProperty(id, 'text-field');
    return Array.isArray(field) && field[0] === 'case';
  }, label);
  expect(await camera(page)).toEqual(before);
  await expect(page.getByTestId('timeline-date')).toHaveText('1500');
});

/**
 * Design 3.9 metrics on the fixture build, recorded for information only. `budget.spec.ts` enforces the
 * border budgets (#17); first map and critical data stay information only until M6. They run on `desktop-gpu`, the project budgets are measured on (TESTING.md).
 */
test.describe('perf, information only (design 3.9)', () => {
  // Playwright needs a destructured fixture argument; every test here uses `page` anyway.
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

  test('scrub step: one border change to the next idle frame, 30 steps over 120 years at Europe zoom 3.2, app defaults', async ({ page }) => {
    await page.goto('/#t=1350&s=200&lang=en');
    await mapIdle(page);
    await jump(page, [15, 42], 3.2);
    const fade = () => page.evaluate(() => (window.__map as unknown as { _fadeDuration: number })._fadeDuration);
    await expect.poll(fade, { timeout: 2000 }).toBe(300); // MapLibre's default, kept for zoom and pan
    const before = await page.evaluate(() => (window as unknown as { __mapPerf: { filterSamples: number[] } }).__mapPerf.filterSamples.length);
    await page.getByTestId('timeline-axis').focus();
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press('ArrowRight');
      await politiesAt(page, 1350 + 4 * (i + 1));
    }
    const samples = await page.evaluate((n) => (window as unknown as { __mapPerf: { filterSamples: number[] } }).__mapPerf.filterSamples.slice(n), before);
    expect(samples.length).toBeGreaterThan(5);
    report('scrub step ms, app defaults (filter change -> idle, fixtures)', quantiles(samples));
  });

  test('continuous drag: 3 s across 120 years, last input to idle frame', async ({ page }) => {
    await page.goto('/#t=1360&s=200&lang=en');
    await mapIdle(page);
    await jump(page, [15, 42], 3.2);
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
    const t0 = await page.evaluate(() => performance.now());
    const final = Math.floor(Number(await axis.getAttribute('aria-valuenow')));
    await politiesAt(page, final);
    const t1 = await page.evaluate(() => performance.now());
    report('drag ms (last input -> idle, upper bound incl. test round trips)', { final, ms: Math.round(t1 - t0) });
  });

  for (const throttled of [false, true]) {
    test(`first map and critical data${throttled ? ', 10 Mbit/s and 40 ms RTT' : ', unthrottled'}`, async ({ page }) => {
      if (throttled) {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Network.enable');
        await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
        await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: 10e6 / 8, uploadThroughput: 10e6 / 8 });
      }
      await page.addInitScript(() => {
        type M = { getStyle(): { layers: { id: string; paint?: Record<string, unknown> }[] }; on(t: string, f: () => void): void };
        const w = window as unknown as { __firstMap?: number; __map?: M };
        // The first idle with a polity archive shown (app/src/map/crossing.ts). Prefetch starts in the
        // same event, after this listener, so it never counts here (design 3.9, "Critical data").
        const watch = () => {
          const map = w.__map;
          if (!map) return requestAnimationFrame(watch);
          map.on('idle', () => {
            const shown = map.getStyle().layers.some((l) => l.id.startsWith('polity-fill@') && l.paint?.['fill-opacity'] === 1);
            if (shown && w.__firstMap === undefined) w.__firstMap = performance.now();
          });
        };
        requestAnimationFrame(watch);
      });
      await page.goto('/#lang=en');
      await page.waitForFunction(() => (window as unknown as { __firstMap?: number }).__firstMap !== undefined, null, { timeout: 60_000 });
      const result = await page.evaluate(() => {
        const first = (window as unknown as { __firstMap: number }).__firstMap;
        const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
        const resources = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter((r) => r.startTime < first);
        const bytes = nav.transferSize + resources.reduce((sum, r) => sum + r.transferSize, 0);
        return { firstMapMs: Math.round(first), criticalKB: Math.round(bytes / 1000), requests: resources.length + 1 };
      });
      report(`first map${throttled ? ' (10 Mbit/s, 40 ms)' : ''} (fixtures, vite preview)`, result);
    });
  }
});
