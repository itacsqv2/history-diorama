import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { hashKey, openPanel } from './lists-helpers';
import { mapIdle, pageErrors, politiesAt, setDate, shot } from './map-helpers';

/**
 * Issue #158: compare mode, two maps side by side on one timeline (design 2 and 3.8), on the real fixture build. On the
 * desktop: the ways in and out, `cmp`, what the maps share and what they do not (INV-1), one selection, the active map, the
 * failures of the second map, the keyboard and axe. On the phone, where two maps do not fit: the note.
 */

type Which = '__map' | '__mapB';
type Handle = {
  getCenter(): { lng: number; lat: number };
  getZoom(): number;
  jumpTo(o: { center: [number, number]; zoom: number }): void;
  loaded(): boolean;
  areTilesLoaded(): boolean;
  isStyleLoaded(): boolean;
  isMoving(): boolean;
  getStyle(): { layers: { id: string; paint?: Record<string, unknown> }[] };
  getFilter(id: string): unknown;
  getPaintProperty(id: string, name: string): unknown;
  getProjection(): { type: string } | undefined;
  getSource(id: string): { getData(): Promise<{ features?: unknown[] }> } | undefined;
  getCanvas(): HTMLCanvasElement;
};

const catalogues: Record<'en' | 'it', Record<string, string>> = { en, it };
/** Longer than the URL writer's interval and the right map's wait, 150 ms each. */
const SETTLE_MS = 500;
const EVENT = 'wd:Q244952#P571';
/** Italy on the right, East Asia on the left, no event dots: a click on a map's centre picks a polity. */
const TWO = '#t=1500&s=200&lang=en&p=flat&l=-events&c=105,35&z=4&cmp=9.2,45.4,5';

const hashOf = (page: Page) => page.evaluate(() => window.location.hash);

async function idle(page: Page, which: Which): Promise<void> {
  await page.waitForFunction(
    (w) => {
      const map = (window as unknown as Record<string, Handle | undefined>)[w];
      return !!map && map.loaded() && map.areTilesLoaded() && map.isStyleLoaded() && !map.isMoving();
    },
    which,
    { timeout: 60_000 },
  );
}

async function bothIdle(page: Page): Promise<void> {
  await mapIdle(page);
  await idle(page, '__mapB');
}

const cameraOf = (page: Page, which: Which) =>
  page.evaluate((w) => {
    const map = (window as unknown as Record<string, Handle>)[w];
    return { ...map.getCenter(), zoom: map.getZoom() };
  }, which);

type Cam = Awaited<ReturnType<typeof cameraOf>>;
function sameCamera(now: Cam, before: Cam): void {
  expect(Math.abs(now.lng - before.lng)).toBeLessThan(1e-6);
  expect(Math.abs(now.lat - before.lat)).toBeLessThan(1e-6);
  expect(Math.abs(now.zoom - before.zoom)).toBeLessThan(1e-6);
}

/** The shown borders of a map: the archive and its date filter. */
const bordersOf = (page: Page, which: Which) =>
  page.evaluate((w) => {
    const map = (window as unknown as Record<string, Handle>)[w];
    const fill = map.getStyle().layers.find((l) => l.id.startsWith('polity-fill@') && l.paint?.['fill-opacity'] === 1);
    return fill ? `${fill.id} ${JSON.stringify(map.getFilter(fill.id))}` : null;
  }, which);

/** The colour expression of the shown border layer, which names the outlined entity. */
const outlineOf = (page: Page, which: Which) =>
  page.evaluate((w) => {
    const map = (window as unknown as Record<string, Handle>)[w];
    const fill = map.getStyle().layers.find((l) => l.id.startsWith('polity-fill@') && l.paint?.['fill-opacity'] === 1);
    return fill ? JSON.stringify(map.getPaintProperty(fill.id.replace('polity-fill', 'polity-line'), 'line-color')) : '';
  }, which);

const canvas = (page: Page, which: Which) => page.getByTestId(which === '__map' ? 'map-canvas' : 'map-canvas-b').locator('canvas');

async function clickCentre(page: Page, which: Which): Promise<void> {
  const box = (await canvas(page, which).boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function open(page: Page, hash = TWO): Promise<void> {
  await page.goto(`/${hash}`);
  await bothIdle(page);
}

const loseContext = (page: Page, which: Which) =>
  page.evaluate((w) => {
    (window as unknown as Record<string, Handle>)[w].getCanvas().getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
  }, which);

/** Himmelpfort Abbey, daughter house of Lehnin Abbey, is of 1299 (`flows.spec.ts`). */
const HIMMELPFORT = 'flow:wd:Q935936';

/** `setDate` for the 20-year view, where the date names its month: a typed year reads "January 1398". */
async function setYearUpClose(page: Page, year: number): Promise<void> {
  await page.getByTestId('timeline-date').click();
  const input = page.getByTestId('timeline-date-input');
  await input.fill(String(year));
  await input.press('Enter');
  await expect(page.getByTestId('timeline-date')).toHaveText(`January ${year}`);
}

/** Clicks the middle of a flow's line on the right map. */
async function clickFlowOnRight(page: Page, flow: string): Promise<void> {
  const at = await page.evaluate(async (id) => {
    const map = window.__mapB as unknown as Handle & { project(ll: number[]): { x: number; y: number } };
    const features = (await map.getSource('flow-lines')!.getData()).features as { properties: { id: string; copy: number }; geometry: { coordinates: number[][] } }[];
    const line = features.find((f) => f.properties.id === id && f.properties.copy === 0)!.geometry.coordinates;
    const [a, b] = [line[Math.ceil(line.length / 2) - 1]!, line[Math.floor(line.length / 2)]!];
    const { x, y } = map.project([(a[0]! + b[0]!) / 2, (a[1]! + b[1]!) / 2]);
    const box = map.getCanvas().getBoundingClientRect();
    return { x: box.x + x, y: box.y + y };
  }, flow);
  await page.mouse.click(at.x, at.y);
}

/** Records each new date of the right map's event query, with its time: the query follows the date that map draws. */
async function watchTurns(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __eventsB: { query: { t: number } | null }; __turns: { at: number; t: number }[]; __watch: number };
    w.__turns = [];
    let last = w.__eventsB.query?.t;
    w.__watch = window.setInterval(() => {
      const t = w.__eventsB.query?.t;
      if (t === undefined || t === last) return;
      last = t;
      w.__turns.push({ at: performance.now(), t });
    }, 20);
  });
}

const turnsOf = (page: Page) => page.evaluate(() => (window as unknown as { __turns: { at: number; t: number }[] }).__turns);

async function noSeriousAxe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
}

test.describe('two maps', () => {
  test.beforeEach(({ page: _page }, info) => {
    test.skip(info.project.name !== 'desktop', 'two maps need a window of 1024 px; the phone has its own test below');
  });

  test('the Compare button opens a second map on the same camera and closes it, and the first map never moves', async ({ page }, info) => {
    const errors = pageErrors(page);
    await page.goto('/#t=1500&lang=en&c=10,45&z=4');
    await mapIdle(page);
    await setDate(page, '1510');
    await page.waitForTimeout(SETTLE_MS);
    expect(await hashKey(page, 'cmp'), 'one map writes no cmp').toBeNull();
    await expect(page.getByTestId('compare-status')).toHaveText('');
    await shot(page, info, 'compare-one-map');
    const before = await cameraOf(page, '__map');
    const toggle = page.getByTestId('compare-toggle');
    await expect(toggle).toHaveText(en['compare.toggle']);
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await toggle.click();
    await bothIdle(page);
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(toggle).toBeFocused();
    await expect(page.getByTestId('compare-status')).toHaveText(en['compare.opened']);
    sameCamera(await cameraOf(page, '__map'), before);
    sameCamera(await cameraOf(page, '__mapB'), before);
    expect(await hashKey(page, 'cmp')).toBe('10,45,4');
    const [a, b] = [(await canvas(page, '__map').boundingBox())!, (await canvas(page, '__mapB').boundingBox())!];
    expect(Math.abs(a.width - b.width)).toBeLessThanOrEqual(2);
    // The band between them, paper with ink edges, from the top of the map to the timeline.
    expect(Math.abs(b.x - (a.x + a.width) - 8)).toBeLessThanOrEqual(1);
    const band = await page.getByTestId('map-pane-b').evaluate((el) => {
      const s = getComputedStyle(el, '::before');
      return { left: s.left, width: s.width, height: parseFloat(s.height), paper: s.backgroundColor, edges: [s.borderLeftWidth, s.borderLeftColor, s.borderRightWidth, s.borderRightColor] };
    });
    expect(band).toEqual({ left: '-8px', width: '8px', height: a.height, paper: 'rgb(246, 241, 231)', edges: ['2px', 'rgb(43, 38, 33)', '2px', 'rgb(43, 38, 33)'] });
    await expect(canvas(page, '__map')).toHaveAccessibleName(en['compare.left']);
    await expect(canvas(page, '__mapB')).toHaveAccessibleName(en['compare.right']);
    await shot(page, info, 'compare-two-maps');

    // The close button, from the keyboard: the focus comes back to the button that opened the comparison.
    const lost = await page.evaluateHandle(() => (window as unknown as Record<string, Handle>).__mapB.getCanvas().getContext('webgl2')!);
    await page.getByTestId('compare-close').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('map-pane-b')).toHaveCount(0);
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('compare-status')).toHaveText(en['compare.closed']);
    expect(await page.evaluate(() => window.__mapB === undefined && window.__eventsB === undefined)).toBe(true);
    await expect.poll(() => lost.evaluate((gl) => gl.isContextLost()), { message: 'the second WebGL context is freed' }).toBe(true);
    await page.waitForTimeout(SETTLE_MS);
    expect(await hashKey(page, 'cmp')).toBeNull();
    sameCamera(await cameraOf(page, '__map'), before);
    await expect(canvas(page, '__map')).toHaveAccessibleName(en['map.label']);
    expect(errors).toEqual([]);
  });

  test('a link with cmp opens both maps on their own cameras and keeps its text; an invalid cmp is removed', async ({ page }) => {
    await open(page);
    const [a, b] = [await cameraOf(page, '__map'), await cameraOf(page, '__mapB')];
    sameCamera(a, { lng: 105, lat: 35, zoom: 4 });
    sameCamera(b, { lng: 9.2, lat: 45.4, zoom: 5 });
    await page.waitForTimeout(SETTLE_MS);
    expect(await hashKey(page, 'cmp')).toBe('9.2,45.4,5');
    await expect(page.getByTestId('compare-status')).toHaveText('');
    await page.reload();
    await bothIdle(page);
    sameCamera(await cameraOf(page, '__mapB'), b);

    await page.goto('about:blank');
    await page.goto('/#t=1500&lang=en&c=10,45&z=4&cmp=9.2,95,5');
    await mapIdle(page);
    await expect.poll(() => hashKey(page, 'cmp')).toBeNull();
    await expect(page.getByTestId('map-pane-b')).toHaveCount(0);
    expect(await hashKey(page, 'c')).toBe('10,45');
  });

  test('editing cmp by hand moves the right map only, and removing it closes the comparison', async ({ page }) => {
    await open(page);
    const left = await cameraOf(page, '__map');
    await page.evaluate(() => (window.location.hash = window.location.hash.replace('cmp=9.2,45.4,5', 'cmp=20,40,3')));
    await expect.poll(async () => (await cameraOf(page, '__mapB')).lng).toBeCloseTo(20, 5);
    sameCamera(await cameraOf(page, '__map'), left);
    await page.evaluate(() => (window.location.hash = window.location.hash.replace(/&cmp=[^&]*/, '')));
    await expect(page.getByTestId('map-pane-b')).toHaveCount(0);
    await page.waitForTimeout(SETTLE_MS);
    expect(await hashKey(page, 'cmp')).toBeNull();
    // Adding it opens the second map again.
    await page.evaluate(() => (window.location.hash += '&cmp=9.2,45.4,5'));
    await bothIdle(page);
    sameCamera(await cameraOf(page, '__mapB'), { lng: 9.2, lat: 45.4, zoom: 5 });
  });

  for (const order of ['the hashchange first', 'the writer first'] as const) {
    test(`removing cmp while a move of the right map is still queued closes the comparison for good (${order})`, async ({ page }) => {
      await open(page);
      await page.waitForTimeout(SETTLE_MS);
      // The move queues a write 150 ms ahead; the edit lands before it. A busy page can run that timer before the event.
      await page.evaluate((busy) => {
        (window.__mapB as unknown as Handle).jumpTo({ center: [20, 40], zoom: 4 });
        window.location.hash = window.location.hash.replace(/&cmp=[^&]*/, '');
        const until = performance.now() + (busy ? 300 : 0);
        while (performance.now() < until);
      }, order === 'the writer first');
      await expect(page.getByTestId('map-pane-b')).toHaveCount(0);
      await page.waitForTimeout(SETTLE_MS);
      expect(await hashKey(page, 'cmp')).toBeNull();
      // The next edit does not open it again.
      await page.evaluate(() => (window.location.hash = window.location.hash.replace('t=1500', 't=1510')));
      await politiesAt(page, 1510);
      await expect(page.getByTestId('map-pane-b')).toHaveCount(0);
    });
  }

  test('a cmp link starts the second map only when the first one is done (#240)', async ({ page }) => {
    await page.route('**/data/polities/era_*.pmtiles', async (route) => {
      await new Promise((r) => setTimeout(r, 1_000));
      await route.continue();
    });
    await page.addInitScript(() => {
      const w = window as unknown as { __firstDone: boolean | null };
      w.__firstDone = null;
      new MutationObserver(() => {
        if (w.__firstDone !== null || !document.querySelector('[data-testid="map-canvas-b"]')) return;
        const left = window.__map as unknown as { getStyle(): { layers: { id: string; paint?: Record<string, unknown> }[] } } | undefined;
        w.__firstDone = !!left?.getStyle().layers.some((l) => l.id.startsWith('polity-fill@') && l.paint?.['fill-opacity'] === 1);
      }).observe(document, { childList: true, subtree: true });
    });
    await page.goto('/#t=1500&s=200&lang=en&c=20,30&z=1.5&cmp=9.2,45.4,5');
    await bothIdle(page);
    expect(await page.evaluate(() => (window as unknown as { __firstDone: boolean | null }).__firstDone), 'the borders were on the first map when the second one started').toBe(true);
  });

  for (const lang of ['en', 'it'] as const) {
    test(`the right half says it is loading, and its map starts even when the first map never settles (${lang})`, async ({ page }) => {
      // The border archives never answer, so the left map is never idle.
      await page.route('**/data/polities/era_*.pmtiles', () => {});
      await page.goto(`/#t=1500&s=200&lang=${lang}&c=20,30&z=1.5&cmp=9.2,45.4,5`);
      const loading = page.getByTestId('map-pane-b').getByTestId('map-loading');
      await expect(loading).toHaveText(catalogues[lang]['map.loading'], { timeout: 30_000 });
      await expect(page.getByTestId('compare-close')).toBeVisible();
      await expect(page.getByTestId('map-canvas-b')).toBeAttached({ timeout: 30_000 });
      await expect(loading).toHaveCount(0);
      await page.waitForFunction(() => !!window.__mapB, null, { timeout: 30_000 });
    });
  }

  test('both maps show the date, the projection and the layers, and neither camera moves (INV-1)', async ({ page }) => {
    await open(page, TWO.replace('&l=-events', ''));
    const [a, b] = [await cameraOf(page, '__map'), await cameraOf(page, '__mapB')];
    const together = async (year: number) => {
      await politiesAt(page, year);
      const left = await bordersOf(page, '__map');
      expect(left).not.toBeNull();
      await expect.poll(() => bordersOf(page, '__mapB'), { timeout: 30_000 }).toBe(left);
      await expect.poll(() => page.evaluate(() => Math.floor((window.__eventsB as unknown as { query: { t: number } | null }).query?.t ?? 0))).toBe(year);
    };
    await together(1500);
    await page.getByTestId('timeline-axis').focus();
    for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowRight');
    await together(Math.floor(Number(await page.getByTestId('timeline-axis').getAttribute('aria-valuenow'))));
    await setDate(page, '1800');
    await together(1800);
    await idle(page, '__mapB');
    sameCamera(await cameraOf(page, '__map'), a);
    sameCamera(await cameraOf(page, '__mapB'), b);

    await page.getByTestId('projection-globe').click();
    const projections = () => page.evaluate(() => [window.__map, window.__mapB].map((m) => (m as unknown as Handle).getProjection()?.type ?? 'globe'));
    await expect.poll(projections).toEqual(['globe', 'globe']);
    await page.getByTestId('layers-open').click();
    await page.getByTestId('layer-borders').click();
    const fills = () =>
      page.evaluate(() =>
        [window.__map, window.__mapB].map((m) =>
          (m as unknown as { getStyle(): { layers: { id: string; layout?: { visibility?: string } }[] } })
            .getStyle()
            .layers.filter((l) => l.id.startsWith('polity-fill@'))
            .every((l) => l.layout?.visibility === 'none'),
        ),
      );
    await expect.poll(fills).toEqual([true, true]);
  });

  test('during a scrub the right map waits until the date is still', async ({ page }) => {
    await open(page);
    const start = await bordersOf(page, '__mapB');
    // Ten steps 60 ms apart: the date is never still for 150 ms, so the right map keeps its borders throughout.
    const seen = await page.evaluate(async () => {
      const axis = document.querySelector<HTMLElement>('[data-testid="timeline-axis"]')!;
      const right = window.__mapB as unknown as Handle;
      const filter = () => {
        const fill = right.getStyle().layers.find((l) => l.id.startsWith('polity-fill@') && l.paint?.['fill-opacity'] === 1);
        return fill ? `${fill.id} ${JSON.stringify(right.getFilter(fill.id))}` : null;
      };
      const out: { at: number; borders: string | null }[] = [];
      for (let i = 0; i < 10; i++) {
        axis.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        await new Promise((r) => setTimeout(r, 60));
        out.push({ at: performance.now(), borders: filter() });
      }
      return out;
    });
    // On a slow machine a gap can exceed the wait; only the steps before the first such gap say anything.
    const gap = seen.findIndex((s, i) => i > 0 && s.at - seen[i - 1].at > 140);
    const steady = gap < 0 ? seen : seen.slice(0, gap);
    expect(steady.length, 'the machine kept the pace for a few steps').toBeGreaterThan(2);
    for (const s of steady) expect(s.borders).toBe(start);
    const year = Math.floor(Number(await page.getByTestId('timeline-axis').getAttribute('aria-valuenow')));
    expect(year).toBeGreaterThan(1500);
    await politiesAt(page, year);
    await expect.poll(async () => (await bordersOf(page, '__mapB')) === (await bordersOf(page, '__map'))).toBe(true);
  });

  test('while Play runs the right map follows about once a second, and both rest on the same date when it stops', async ({ page }) => {
    await open(page, TWO.replace('&l=-events', ''));
    await watchTurns(page);
    const start = Date.now();
    await page.getByTestId('timeline-play').click();
    await expect.poll(async () => (await turnsOf(page)).length, { timeout: 30_000, message: 'the right map moves while Play runs' }).toBeGreaterThanOrEqual(2);
    const during = await turnsOf(page);
    const seconds = (Date.now() - start) / 1000;
    expect(during.length, 'at most one date a second').toBeLessThanOrEqual(Math.ceil(seconds));
    for (let i = 1; i < during.length; i++) expect(during[i].t).toBeGreaterThan(during[i - 1].t);
    await page.getByTestId('timeline-play').click();
    const final = Number(await page.getByTestId('timeline-axis').getAttribute('aria-valuenow'));
    await politiesAt(page, Math.floor(final));
    await expect.poll(async () => (await bordersOf(page, '__mapB')) === (await bordersOf(page, '__map')), { timeout: 30_000 }).toBe(true);
    await expect
      .poll(() => page.evaluate(() => {
        const w = window as unknown as Record<'__events' | '__eventsB', { query: { t: number } | null }>;
        return w.__events.query !== null && w.__events.query.t === w.__eventsB.query?.t;
      }))
      .toBe(true);
    await page.evaluate(() => window.clearInterval((window as unknown as { __watch: number }).__watch));
  });

  test('with Movements on and a voyage in view, the right map follows Play too: the moving tick does not hold it back', async ({ page }) => {
    // Welwitsch's Iter Angolense, 1853 to 1860, in a 10-year window: on screen for several seconds of Play. The page opens
    // without motion, so that the maps come to rest before the tick starts.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page, '#lang=en&t=1854&s=10&l=flows&c=105,35&z=4&cmp=12.7,-12,5');
    const ticks = () => page.evaluate(async () => (await (window.__mapB as unknown as Handle).getSource('flow-ticks')?.getData())?.features?.length ?? 0);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect.poll(ticks, { timeout: 30_000, message: 'the tick runs on the right map' }).toBeGreaterThan(0);
    await watchTurns(page);
    await page.getByTestId('timeline-play').click();
    await expect.poll(async () => (await turnsOf(page)).length, { timeout: 30_000, message: 'the right map moves while the tick runs' }).toBeGreaterThanOrEqual(2);
    const turns = await turnsOf(page);
    expect(turns[1].t, 'the voyage was still on screen').toBeLessThan(1861);
    await page.getByTestId('timeline-play').click();
    await page.evaluate(() => window.clearInterval((window as unknown as { __watch: number }).__watch));
  });

  test('panning the right map changes cmp and nothing else', async ({ page }) => {
    await open(page);
    const left = await cameraOf(page, '__map');
    const others = async () => Promise.all(['c', 'z', 't', 's'].map((k) => hashKey(page, k)));
    const before = await others();
    const box = (await canvas(page, '__mapB').boundingBox())!;
    await page.mouse.move(box.x + 300, box.y + 400);
    await page.mouse.down();
    await page.mouse.move(box.x + 200, box.y + 340, { steps: 8 });
    await page.mouse.up();
    await idle(page, '__mapB');
    await expect
      .poll(async () => {
        const cam = await cameraOf(page, '__mapB');
        const [lng, lat, zoom] = ((await hashKey(page, 'cmp')) ?? '').split(',').map(Number);
        return Math.abs(lng - cam.lng) <= 5e-6 && Math.abs(lat - cam.lat) <= 5e-6 && Math.abs(zoom - cam.zoom) <= 5e-4;
      })
      .toBe(true);
    expect(await hashKey(page, 'cmp')).not.toBe('9.2,45.4,5');
    expect(await others()).toEqual(before);
    sameCamera(await cameraOf(page, '__map'), left);
  });

  test('a click in the right map selects for both: one panel, one outline on each map, and only that map may move', async ({ page }) => {
    await open(page);
    const left = await cameraOf(page, '__map');
    await clickCentre(page, '__mapB');
    await expect(page.getByTestId('polity-name')).toHaveCount(1);
    await expect.poll(async () => decodeURIComponent((await hashKey(page, 'sel')) ?? '')).toMatch(/^wd:Q\d+/);
    const id = decodeURIComponent((await hashKey(page, 'sel'))!).split(',')[0];
    await expect.poll(() => outlineOf(page, '__map')).toContain(id);
    await expect.poll(() => outlineOf(page, '__mapB')).toContain(id);
    await page.waitForTimeout(SETTLE_MS);
    sameCamera(await cameraOf(page, '__map'), left);

    // A click on the left map replaces it, and the right map stays.
    await idle(page, '__mapB');
    const right = await cameraOf(page, '__mapB');
    await clickCentre(page, '__map');
    await expect.poll(async () => decodeURIComponent((await hashKey(page, 'sel')) ?? '')).not.toContain(id);
    await expect.poll(() => outlineOf(page, '__mapB')).not.toContain(id);
    await page.waitForTimeout(SETTLE_MS);
    sameCamera(await cameraOf(page, '__mapB'), right);
    // Escape in a map clears the selection and leaves the comparison open.
    await canvas(page, '__mapB').focus();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('polity-name')).toHaveCount(0);
    await expect(page.getByTestId('map-pane-b')).toBeVisible();
  });

  test('a link\'s event has its ring on both maps, and moves neither (AC-12)', async ({ page }) => {
    await open(page, `${TWO.replace('&l=-events', '')}&sel=${EVENT.replace('#', '%23')}`);
    await expect(page.getByTestId('event-title')).toBeVisible();
    const rings = () =>
      page.evaluate(async () => {
        const out: number[] = [];
        for (const m of [window.__map, window.__mapB]) {
          const map = m as unknown as Handle;
          const layer = map.getStyle().layers.find((l) => l.id === 'selected-item') as { source?: string } | undefined;
          const data = layer?.source ? await map.getSource(layer.source)!.getData() : null;
          out.push(data?.features?.length ?? (data ? 1 : 0));
        }
        return out;
      });
    await expect.poll(rings).toEqual([1, 1]);
    sameCamera(await cameraOf(page, '__map'), { lng: 105, lat: 35, zoom: 4 });
    sameCamera(await cameraOf(page, '__mapB'), { lng: 9.2, lat: 45.4, zoom: 5 });
  });

  test('the lists follow the map last used, name it, and a row flies that map', async ({ page }, info) => {
    await open(page, TWO.replace('&l=-events', ''));
    await openPanel(page);
    const area = page.getByTestId('list-here-area');
    const named = (key: 'lists.area.left' | 'lists.area.right') => en[key].replace('{area}', en['lists.area.view']);
    await expect(area).toHaveText(named('lists.area.left'), { timeout: 30_000 });
    await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-active', '');
    await canvas(page, '__mapB').focus();
    await expect(area).toHaveText(named('lists.area.right'));
    await expect(page.getByTestId('map-canvas-b')).toHaveAttribute('data-active', '');
    await expect(page.getByTestId('map-canvas')).not.toHaveAttribute('data-active');
    await expect(canvas(page, '__mapB')).toHaveAttribute('aria-description', new RegExp(`^${en['compare.active']}`));
    await expect(canvas(page, '__map')).not.toHaveAttribute('aria-description', new RegExp(`^${en['compare.active']}`));
    await bothIdle(page);
    const [left, right] = [await cameraOf(page, '__map'), await cameraOf(page, '__mapB')];
    await page.getByTestId('list-meanwhile').getByTestId('list-row').first().click();
    await expect(page.getByTestId('event-title')).toBeVisible();
    await expect
      .poll(async () => {
        const now = await cameraOf(page, '__mapB');
        return Math.abs(now.lng - right.lng) + Math.abs(now.lat - right.lat);
      })
      .toBeGreaterThan(0.5);
    await idle(page, '__mapB');
    expect((await cameraOf(page, '__mapB')).zoom).toBeCloseTo(right.zoom, 5);
    sameCamera(await cameraOf(page, '__map'), left);
    await shot(page, info, 'compare-panel-open');
  });

  test('a second map that cannot start leaves the first one working; Retry brings it up', async ({ page }, info) => {
    await page.goto('/#t=1500&lang=en&c=10,45&z=4');
    await mapIdle(page);
    await page.evaluate(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      (window as unknown as { __allow(): void }).__allow = () => (HTMLCanvasElement.prototype.getContext = original);
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, id: string, ...rest: unknown[]) {
        return id === 'webgl2' ? null : (original as (...a: unknown[]) => unknown).call(this, id, ...rest);
      } as typeof original;
    });
    await page.getByTestId('compare-toggle').click();
    const pane = page.getByTestId('map-pane-b');
    const notice = pane.getByTestId('map-error');
    await expect(notice).toContainText(en['map.loadError']);
    await shot(page, info, 'compare-second-map-failed');
    // The first map still follows the date.
    await setDate(page, '1600');
    await politiesAt(page, 1600);
    await notice.getByRole('button', { name: en['map.retry'] }).click();
    await expect(notice).toContainText(en['compare.failed']);
    await expect(notice.getByRole('button')).toHaveCount(0);
    await expect(page.getByTestId('compare-close')).toBeFocused();
    await page.getByTestId('compare-close').click();
    await expect(pane).toHaveCount(0);
    await page.evaluate(() => (window as unknown as { __allow(): void }).__allow());
    await page.getByTestId('compare-toggle').click();
    await bothIdle(page);
    await expect(notice).toHaveCount(0);
  });

  test('a lost WebGL context of the second map stays in its half; Retry reopens it where it was', async ({ page }) => {
    await open(page);
    await canvas(page, '__mapB').focus();
    const [left, right] = [await cameraOf(page, '__map'), await cameraOf(page, '__mapB')];
    await loseContext(page, '__mapB');
    const notice = page.getByTestId('map-pane-b').getByTestId('map-error');
    await expect(notice).toBeVisible();
    await expect(page.getByTestId('compare-close'), 'the focus was in the map that went').toBeFocused();
    await expect(page.getByTestId('map-error')).toHaveCount(1);
    sameCamera(await cameraOf(page, '__map'), left);
    await clickCentre(page, '__map');
    await expect(page.getByTestId('polity-name')).toBeVisible();
    await notice.getByRole('button', { name: en['map.retry'] }).click();
    await idle(page, '__mapB');
    sameCamera(await cameraOf(page, '__mapB'), right);
    // It loaded, so another loss is a first failure again: Retry is offered.
    await page.getByTestId('timeline-axis').focus();
    await loseContext(page, '__mapB');
    await expect(notice.getByRole('button', { name: en['map.retry'] })).toBeVisible();
    await expect(page.getByTestId('timeline-axis'), 'a focus elsewhere stays').toBeFocused();
  });

  test('a guided journey moves the left map only, and its card does not hide the step\'s place', async ({ page }, info) => {
    // Without a date of its own the link goes to the step (`ownViewAtOpen`).
    await open(page, '#lang=en&cmp=9.2,45.4,5&j=fixture-voyage.1');
    await expect(page.getByTestId('journey')).toBeVisible({ timeout: 15_000 });
    const right = await cameraOf(page, '__mapB');
    // The places of steps 1 and 2 in `fixtures/journeys/fixture-voyage.json`.
    for (const [step, place] of [[1, [12.47, 41.89]], [2, [-69.94, 18.46]]] as const) {
      if (step > 1) await page.getByTestId('journey-next').click();
      await expect.poll(async () => (await cameraOf(page, '__map')).lng, { timeout: 30_000 }).toBeCloseTo(place[0], 2);
      await idle(page, '__map');
      sameCamera(await cameraOf(page, '__mapB'), right);
      await shot(page, info, `compare-journey-step-${step}`);
      const at = await page.evaluate((p) => {
        const map = window.__map as unknown as Handle & { project(ll: readonly number[]): { x: number; y: number } };
        const box = map.getCanvas().getBoundingClientRect();
        const { x, y } = map.project(p);
        return { x: box.x + x, y: box.y + y, right: box.right };
      }, place);
      const card = (await page.getByTestId('journey').boundingBox())!;
      const covered = at.x >= card.x && at.x <= card.x + card.width && at.y >= card.y && at.y <= card.y + card.height;
      expect(covered, `step ${step}: the place at ${Math.round(at.x)},${Math.round(at.y)}, the card ${JSON.stringify(card)}`).toBe(false);
      expect(at.x).toBeLessThan(at.right);
    }
  });

  test('monastic foundations are on both maps, with one legend line; a click on the right opens one; both drop it after its 100 years (#270)', async ({ page }, info) => {
    await open(page, '#lang=en&t=1299.5&s=20&l=-events,flows&c=4.5,47.3&z=6&cmp=12.99,52.75,7');
    const copies = () =>
      page.evaluate(async (id) => {
        const out: number[] = [];
        for (const m of [window.__map, window.__mapB]) {
          const data = await (m as unknown as Handle).getSource('flow-lines')?.getData();
          out.push(((data?.features ?? []) as { properties?: { id?: string } }[]).filter((f) => f.properties?.id === id).length);
        }
        return out;
      }, HIMMELPFORT);
    await expect.poll(copies, { timeout: 30_000 }).toEqual([3, 3]); // three world copies on each map
    await bothIdle(page);
    await expect(page.getByTestId('legend-foundations')).toHaveCount(1);
    const left = await cameraOf(page, '__map');
    await clickFlowOnRight(page, HIMMELPFORT);
    await expect(page.getByTestId('flow-title')).toContainText('Himmelpfort Abbey');
    await expect(page.getByTestId('polity-name')).toHaveCount(0);
    await page.waitForTimeout(SETTLE_MS);
    sameCamera(await cameraOf(page, '__map'), left);
    await shot(page, info, 'compare-foundations');
    await setYearUpClose(page, 1398);
    await expect.poll(copies).toEqual([3, 3]);
    await expect(page.getByTestId('flow-title')).toContainText('Himmelpfort Abbey');
    await setYearUpClose(page, 1400);
    await expect.poll(copies).toEqual([0, 0]);
    await expect(page.getByTestId('flow-title')).toHaveCount(0);
  });

  test('Dutch East India voyages are on both maps, with one legend line; a click on the right opens one; both drop it after its last voyage (#270)', async ({ page }, info) => {
    // With motion allowed the tick would move after every idle (#368), so no map would stay at rest.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    // Texel to Goa sailed only from 1606 to 1608. The right map is on the middle of its line, where no other flow is near.
    const GOA = 'flow:das:out:pl065-pl029';
    await open(page, '#lang=en&t=1607.5&s=20&l=-events,-places,flows&c=20,20&z=2&cmp=48.45,39.27,6');
    const copies = (id: string | null) =>
      page.evaluate(async (wanted) => {
        const out: number[] = [];
        for (const m of [window.__map, window.__mapB]) {
          const data = await (m as unknown as Handle).getSource('flow-lines')?.getData();
          out.push(((data?.features ?? []) as { properties?: { id?: string; kind?: string } }[]).filter((f) => (wanted ? f.properties?.id === wanted : f.properties?.kind === 'trade')).length);
        }
        return out;
      }, id);
    await expect.poll(() => copies(GOA), { timeout: 30_000 }).toEqual([3, 3]); // three world copies on each map
    await bothIdle(page);
    await expect(page.getByTestId('legend-trade')).toHaveCount(1);
    await clickFlowOnRight(page, GOA);
    await expect(page.getByTestId('flow-title')).toContainText('Texel to Goa');
    await expect(page.getByTestId('flow-periods')).toBeVisible();
    await expect(page.getByTestId('polity-name')).toHaveCount(0);
    await shot(page, info, 'compare-trade');
    await setYearUpClose(page, 1615);
    await expect.poll(() => copies(GOA)).toEqual([0, 0]);
    await expect(page.getByTestId('flow-title')).toHaveCount(0);
    const others = await copies(null);
    expect(Math.min(...others)).toBeGreaterThan(0); // other flows of the 1610s are drawn on both
    await expect(page.getByTestId('legend-trade')).toHaveCount(1);
  });

  test('a foundation picked on the right while the left map has no flows file is cleared when Retry brings the file after its 100 years (#270)', async ({ page }) => {
    // The left map starts first, so the first request is its own: that one fails, and the right map's gets the file.
    let requests = 0;
    await page.route('**/flows/flows.json', (route) => (++requests === 1 ? route.fulfill({ status: 503, body: '' }) : route.continue()));
    await open(page, '#lang=en&t=1299.5&s=20&l=-events,flows&c=4.5,47.3&z=6&cmp=12.99,52.75,7');
    const lines = (which: Which) =>
      page.evaluate(async (w) => (await (window as unknown as Record<string, Handle>)[w].getSource('flow-lines')?.getData())?.features?.length ?? 0, which);
    await expect.poll(() => lines('__mapB'), { timeout: 30_000 }).toBeGreaterThan(0);
    expect(await lines('__map'), 'the left map has no flows').toBe(0);
    const retry = page.getByTestId('flow-notice-retry');
    await expect(retry).toHaveCount(1);
    await bothIdle(page);
    await clickFlowOnRight(page, HIMMELPFORT);
    await expect(page.getByTestId('flow-title')).toContainText('Himmelpfort Abbey');
    await page.getByTestId('compare-close').click();
    await expect(page.getByTestId('map-pane-b')).toHaveCount(0);
    await setYearUpClose(page, 1400);
    // No map has the file now, so nothing can tell that the foundation is past its years.
    await page.waitForTimeout(SETTLE_MS);
    await expect(page.getByTestId('flow-title')).toContainText('Himmelpfort Abbey');
    await retry.click();
    await expect(page.getByTestId('flow-title')).toHaveCount(0);
    await expect(retry).toHaveCount(0);
    expect(requests).toBe(3);
  });

  test('the cosmos has no map and keeps cmp; both maps come back with the date', async ({ page }) => {
    await open(page);
    await page.evaluate(() => (window.location.hash = window.location.hash.replace('t=1500', 't=-13000000000')));
    await expect(page.getByTestId('cosmos-shell')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('map-pane-b')).toHaveCount(0);
    await expect(page.getByTestId('compare-toggle')).toHaveCount(0);
    expect(await hashKey(page, 'cmp')).toBe('9.2,45.4,5');
    await page.evaluate(() => (window.location.hash = window.location.hash.replace(/t=-13000000000[^&]*/, 't=1500')));
    await bothIdle(page);
    sameCamera(await cameraOf(page, '__mapB'), { lng: 9.2, lat: 45.4, zoom: 5 });
  });

  test('a window made narrower than 1024 px shows the left map with the note, and wider again both', async ({ page }) => {
    await open(page);
    await page.setViewportSize({ width: 1023, height: 800 });
    await expect(page.getByTestId('compare-note-message')).toHaveText(en['compare.narrow']);
    await expect(page.getByTestId('map-pane-b')).toHaveCount(0);
    await expect(page.getByTestId('compare-toggle')).toHaveCount(0);
    expect(await hashKey(page, 'cmp')).toBe('9.2,45.4,5');
    await page.setViewportSize({ width: 1024, height: 800 });
    await bothIdle(page);
    await expect(page.getByTestId('compare-note')).toHaveCount(0);
    sameCamera(await cameraOf(page, '__mapB'), { lng: 9.2, lat: 45.4, zoom: 5 });
  });

  for (const lang of ['en', 'it'] as const) {
    test(`Tab reaches both maps and the controls in order, and axe finds nothing serious (${lang})`, async ({ page }, info) => {
      const c = catalogues[lang];
      await open(page, TWO.replace('lang=en', `lang=${lang}`));
      await expect(page.getByTestId('compare-toggle')).toHaveText(c['compare.toggle']);
      await expect(canvas(page, '__mapB')).toHaveAccessibleName(c['compare.right']);
      await canvas(page, '__map').focus();
      const order: string[] = [];
      for (let i = 0; i < 12 && order.at(-1) !== 'compare-close'; i++) {
        await page.keyboard.press('Tab');
        order.push(await page.evaluate(() => document.activeElement?.closest('[data-testid]')?.getAttribute('data-testid') ?? ''));
      }
      expect(order.filter((id) => ['compare-toggle', 'map-canvas-b', 'compare-close'].includes(id))).toEqual(['compare-toggle', 'map-canvas-b', 'compare-close']);
      await expect(page.getByTestId('compare-close')).toHaveText(c['compare.close']);
      await openPanel(page);
      await noSeriousAxe(page);
      if (lang === 'it') await shot(page, info, 'compare-two-maps-it');
    });
  }
});

test.describe('on a phone', () => {
  test.beforeEach(({ page: _page }, info) => {
    test.skip(info.project.name !== 'mobile', 'the phone shows one map and a note');
  });

  for (const lang of ['en', 'it'] as const) {
    test(`a cmp link shows the left map and a note that closes, and keeps cmp (${lang})`, async ({ page }, info) => {
      const c = catalogues[lang];
      await page.goto(`/${TWO.replace('lang=en', `lang=${lang}`)}`);
      await mapIdle(page);
      await expect(page.getByTestId('compare-note-message')).toHaveText(c['compare.narrow']);
      await expect(page.getByTestId('compare-toggle')).toHaveCount(0);
      await expect(page.getByTestId('map-pane-b')).toHaveCount(0);
      expect(await page.evaluate(() => window.__mapB === undefined)).toBe(true);
      sameCamera(await cameraOf(page, '__map'), { lng: 105, lat: 35, zoom: 4 });
      await noSeriousAxe(page);
      await shot(page, info, `compare-phone-note-${lang}`);
      await page.getByTestId('compare-note-retry').click();
      await expect(page.getByTestId('compare-note')).toHaveCount(0);
      await page.waitForTimeout(SETTLE_MS);
      expect(await hashOf(page)).toContain('cmp=9.2,45.4,5');
    });
  }
});
