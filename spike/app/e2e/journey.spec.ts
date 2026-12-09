import { type Page, expect, test } from '@playwright/test';
import fs from 'node:fs';

/**
 * The primary journey from PRODUCT.md, run in a real browser with screenshots at every step.
 * Also proves the two zoom axes are independent and measures polity re-filter cost while scrubbing.
 */

type MapHandle = {
  getCenter(): { lng: number; lat: number };
  getZoom(): number;
  jumpTo(o: { center: [number, number]; zoom: number }): void;
  loaded(): boolean;
  areTilesLoaded(): boolean;
  queryRenderedFeatures(o: { layers: string[] }): { properties: Record<string, unknown> }[];
  project(ll: [number, number]): { x: number; y: number };
  once(ev: string, cb: () => void): void;
  triggerRepaint(): void;
};
declare global {
  interface Window {
    __map: MapHandle;
    __perf: { summary(): { n: number; p50: number | null; p95: number | null; max: number | null }; samples: number[] };
  }
}

const shots = (name: string) => `test-results/shots/${test.info().project.name}-${name}.png`;

async function idle(page: Page) {
  await page.waitForFunction(() => !!window.__map && window.__map.loaded() && window.__map.areTilesLoaded(), null, { timeout: 60_000 });
  await page.evaluate(
    () =>
      new Promise<void>((r) => {
        window.__map.once('idle', () => r());
        window.__map.triggerRepaint();
      }),
  );
}

async function jump(page: Page, center: [number, number], zoom: number) {
  await page.evaluate(([c, z]) => {
    window.__map.jumpTo({ center: c as [number, number], zoom: z as number });
  }, [center, zoom] as const);
  await idle(page);
}

const yearText = (page: Page) => page.getByTestId('year').innerText();
const polityNames = (page: Page) =>
  page.evaluate(() => [...new Set(window.__map.queryRenderedFeatures({ layers: ['polity-fill'] }).map((f) => String(f.properties.n)))]);
// Markers the engine emitted to the map. (queryRenderedFeatures under-reports circles on the globe.)
const markerIds = (page: Page) =>
  page.evaluate(() =>
    (window.__map as unknown as { getSource(id: string): { serialize(): { data: { features: { properties: { id: string } }[] } } } })
      .getSource('events')
      .serialize()
      .data.features.map((f) => f.properties.id),
  );

async function setYear(page: Page, y: string) {
  await page.getByTestId('year').click();
  await page.getByTestId('year-input').fill(y);
  await page.getByTestId('year-input').press('Enter');
}

async function ensurePanels(page: Page) {
  const toggle = page.getByLabel('Toggle context panel');
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
}

test('primary journey: 1500, Europe, Italy, Milan, Santa Maria delle Grazie, 1450-1550', async ({ page }) => {
  fs.mkdirSync('test-results/shots', { recursive: true });
  await page.goto('/#t=1500.5&s=200&c=20,30&z=1.6');
  await idle(page);

  // 1. World at 1500: polities and global events.
  expect(await yearText(page)).toBe('1500');
  const world = await polityNames(page);
  expect(world.length).toBeGreaterThan(20); // one hemisphere of the globe
  const worldMarkers = await markerIds(page);
  expect(worldMarkers.length).toBeGreaterThan(5);
  await page.screenshot({ path: shots('1-world-1500') });

  // 2. Europe: more, finer events; time untouched by the map.
  await jump(page, [12, 48], 4);
  expect(await yearText(page)).toBe('1500');
  const europeMarkers = await markerIds(page);
  expect(europeMarkers.length).toBeGreaterThan(5);
  await page.screenshot({ path: shots('2-europe') });

  // 3. Italy: regional states appear.
  await jump(page, [11.5, 43.3], 5.6);
  const italy = await polityNames(page);
  expect(italy.some((n) => /Milan/.test(n))).toBe(true);
  expect(italy.some((n) => /Venice|Venetian/.test(n))).toBe(true);
  await page.screenshot({ path: shots('3-italy') });

  // 4. Milan: local places and works. The Last Supper and Santa Maria delle Grazie share coordinates,
  // so the density limit draws one marker (the higher-ranked Last Supper) with the church behind it.
  await jump(page, [9.17, 45.466], 13.2);
  const milan = await markerIds(page);
  expect(milan).toContain('wd:Q128910'); // The Last Supper, in the refectory of Santa Maria delle Grazie
  expect(milan.length).toBeGreaterThan(2);
  await page.screenshot({ path: shots('4-milan') });

  // 5. Select the marker, then the church from "At this place".
  const lastSupper = await page.evaluate(async () => {
    const all = (await (await fetch('/data/events-1400-1600.json')).json()) as { id: string; lon: number; lat: number }[];
    const e = all.find((x) => x.id === 'wd:Q128910')!;
    return [e.lon, e.lat] as [number, number];
  });
  const p = await page.evaluate((c) => window.__map.project(c), lastSupper);
  const box = (await page.getByTestId('map').boundingBox())!;
  if (test.info().project.use.isMobile) await page.touchscreen.tap(box.x + p.x, box.y + p.y);
  else await page.mouse.click(box.x + p.x, box.y + p.y);
  await ensurePanels(page);
  const detail = page.getByTestId('detail');
  await expect(detail).toContainText('The Last Supper');
  await page.getByTestId('at-place').getByRole('button', { name: /^Santa Maria delle Grazie built/ }).click();
  await expect(detail).toContainText('Santa Maria delle Grazie');
  await expect(detail).toContainText('15th century');
  await expect(detail.locator('a[href*="Q244952"]')).toBeVisible();
  await expect(page.getByTestId('at-place')).toContainText('The Last Supper');
  expect(await yearText(page)).toBe('1500');
  await page.screenshot({ path: shots('5-santa-maria') });

  // 6. Move time 1450 -> 1550 without moving the map.
  await jump(page, [9.6, 45.2], 6.4); // regional view to see the political context change
  const regional = await page.evaluate(() => ({ c: window.__map.getCenter(), z: window.__map.getZoom() }));
  const states: Record<string, string[]> = {};
  for (const y of ['1450', '1500', '1525', '1550']) {
    await setYear(page, y);
    await idle(page);
    expect(await yearText(page)).toBe(y);
    const after = await page.evaluate(() => ({ c: window.__map.getCenter(), z: window.__map.getZoom() }));
    expect(after.c.lng).toBeCloseTo(regional.c.lng, 6);
    expect(after.c.lat).toBeCloseTo(regional.c.lat, 6);
    expect(after.z).toBeCloseTo(regional.z, 6);
    states[y] = (await polityNames(page)).sort();
    await page.screenshot({ path: shots(`6-north-italy-${y}`) });
  }
  expect(states['1450'].join()).not.toBe(states['1550'].join());
  test.info().annotations.push({ type: 'polities', description: JSON.stringify(states) });

  // 7. Meanwhile panel always populated, with several regions.
  await ensurePanels(page);
  const meanwhile = page.getByTestId('meanwhile');
  await expect(meanwhile.locator('li').first()).toBeVisible();

  // URL restores the view.
  await page.waitForTimeout(300);
  const url = page.url();
  expect(url).toContain('t=1550.5');
  expect(url).toContain('sel=wd%3AQ244952');
});

// Variants: animations on/off, labels off, era partition. Feature-state was measured at 4.6 s p50 and dropped.
for (const variant of ['filter', 'bench', 'bench-nolabels', 'bench-era'] as const)
test(`scrubbing cost (${variant}): one documented border change to next idle frame`, async ({ page }) => {
  const qs = {
    filter: '',
    bench: '?bench=1',
    'bench-nolabels': '?bench=1&nolabels=1',
    'bench-era': '?bench=1&tiles=polities-1400-1600',
  }[variant];
  await page.goto(`/${qs}#t=1400.5&s=400&c=15,42&z=3.2`);
  await idle(page);
  const slider = page.getByRole('slider', { name: 'Timeline' });
  await slider.focus();
  // Each ArrowRight moves the needle 4 years at this zoom. Wait for idle after each step,
  // so every sample is one isolated re-filter: the cost a reader pays per border change.
  const t0 = Date.now();
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press('ArrowRight');
    await idle(page);
  }
  const wall = Date.now() - t0;
  const s = await page.evaluate(() => window.__perf.summary());
  const line = `[${test.info().project.name}/${variant}] change->idle ms ${JSON.stringify(s)} wall ${wall}ms for 30 steps (120 years)`;
  test.info().annotations.push({ type: 'perf', description: line });
  console.log(line);
  expect(s.n).toBeGreaterThan(5);
});

test('deep time: cosmic renderer has no map; geologic hides modern geography', async ({ page }) => {
  await page.goto('/#t=1500.5&s=200&c=20,30&z=1.6');
  await idle(page);
  await setYear(page, '13 Ga');
  await expect(page.getByTestId('cosmic')).toBeVisible();
  await expect(page.getByTestId('map')).toHaveCount(0);
  await page.screenshot({ path: shots('7-cosmic') });
  await setYear(page, '200 Ma');
  await idle(page);
  await expect(page.getByTestId('era-note')).toContainText('200 million years ago');
  await page.screenshot({ path: shots('8-200ma') });
});
