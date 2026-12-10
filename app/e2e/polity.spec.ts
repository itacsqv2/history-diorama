import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { cliopatriaRows, jump, mapIdle, pageErrors, politiesAt, setDate, shot, shownLayer } from './map-helpers';

/**
 * Issue #13: select a polity to see its name, years and source. Runs on desktop and mobile, in
 * English and Italian, on the fixture build. Screenshots go to test-results/shots/.
 */

type Lang = 'en' | 'it';
const catalogues: Record<Lang, Record<string, string>> = { en, it };

const ITALY: { center: [number, number]; zoom: number } = { center: [10.25, 45.25], zoom: 5.6 };
const MILAN = { id: 'geo:11e481d4b5e5f4ae', e: 'wd:Q153529', n: 'Duchy of Milan', nIt: 'Ducato di Milano' };
const HUNGARY = { id: 'geo:d4e1ee7bdb08f620', e: 'wd:Q16056854', n: 'Kingdom of Hungary' };
const VENICE = { id: 'geo:940ff06f6ed4de62', e: 'wd:Q4948', n: 'Republic of Venice' };
const HRE_RK = '(Holy Roman Empire)|1497|1501';

test.beforeEach(({ page: _page }, info) => {
  test.skip(info.project.name === 'desktop-gpu', 'selection is proven on desktop and mobile; desktop-gpu runs the budgets');
});

type MapHandle = {
  project(ll: [number, number]): { x: number; y: number };
  getCanvas(): HTMLCanvasElement;
  getPaintProperty(id: string, name: string): unknown;
  queryRenderedFeatures(g: unknown, o: { layers: string[] }): { properties: Record<string, unknown> }[];
};

/** The label point of row `id` in the 1500 archive: the centre of its largest inscribed circle, so inside it. */
async function labelPoint(page: Page, id: string): Promise<[number, number]> {
  const doc = (await (await page.request.get('/data/polities/era_1500_1800.labels.json')).json()) as {
    features: { properties: { id: string }; geometry: { coordinates: [number, number] } }[];
  };
  const f = doc.features.find((x) => x.properties.id === id);
  if (!f) throw new Error(`no label point for ${id}`);
  return f.geometry.coordinates;
}

/** The page position of a lng/lat on the map. */
async function pagePoint(page: Page, ll: [number, number]): Promise<{ x: number; y: number }> {
  const p = await page.evaluate((c) => (window.__map as unknown as MapHandle).project(c), ll);
  const box = (await page.getByTestId('map-canvas').boundingBox())!;
  return { x: box.x + p.x, y: box.y + p.y };
}

/** Clicks, or taps on the phone, at a lng/lat. */
async function pick(page: Page, info: TestInfo, ll: [number, number]): Promise<void> {
  const { x, y } = await pagePoint(page, ll);
  // The phone's bottom sheet covers the lower map once it opens: a tap there never reaches the map.
  const onMap = await page.evaluate(([px, py]) => document.elementFromPoint(px, py) === (window.__map as unknown as MapHandle).getCanvas(), [x, y] as const);
  if (!onMap) throw new Error(`the map is covered at ${ll.join(', ')} (${Math.round(x)}, ${Math.round(y)})`);
  if (info.project.name === 'mobile') await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

/** The shown border layer's colour expression, which names the outlined entity. */
async function outlined(page: Page): Promise<string> {
  const line = await shownLayer(page, 'polity-line');
  return page.evaluate((id) => JSON.stringify((window.__map as unknown as MapHandle).getPaintProperty(id, 'line-color')), line);
}

function fill(text: string, vars: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (_, k: string) => vars[k]);
}

async function italyAt1500(page: Page, lang: Lang) {
  await page.goto(`/#lang=${lang}`);
  await mapIdle(page);
  await jump(page, ITALY.center, ITALY.zoom);
  await politiesAt(page, 1500);
}

for (const lang of ['en', 'it'] as const) {
  const c = catalogues[lang];
  const milan = lang === 'it' ? MILAN.nIt : MILAN.n;

  test(`selecting the Duchy of Milan at 1500 outlines it and shows its name, years and source (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    await italyAt1500(page, lang);
    const toggle = page.getByTestId('panel-toggle');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false'); // collapsed by default
    expect(await outlined(page)).not.toContain(MILAN.e);

    await pick(page, info, await labelPoint(page, MILAN.id));
    await expect(toggle).toHaveAttribute('aria-expanded', 'true'); // selecting opens the panel (bottom sheet on the phone)
    const panel = page.getByTestId('polity');
    await expect(panel).toBeVisible();
    await expect(page.getByTestId('polity-name')).toHaveText(milan);
    await expect(page.getByTestId('polity').getByTestId('polity-name-text')).not.toHaveAttribute('lang', /.*/); // in the reader's language
    // The source row is Duchy of Milan|1497|1501; the 1500 archive's tile cuts it to 1500 (design 3.6).
    await expect(page.getByTestId('polity-years')).toHaveText('1497 – 1501');
    await expect(page.getByTestId('polity-status')).toHaveText(c['polity.status.approximate']);
    const source = page.getByTestId('polity-source');
    await expect(source).toHaveText('Cliopatria, Seshat Global History Databank v0.2.2, CC BY 4.0');
    await expect(source.getByRole('link', { name: 'Cliopatria, Seshat Global History Databank' })).toHaveAttribute(
      'href',
      'https://github.com/Seshat-Global-History-Databank/cliopatria/tree/v0.2.2',
    );
    await expect(source.getByRole('link', { name: 'CC BY 4.0' })).toHaveAttribute('href', 'https://creativecommons.org/licenses/by/4.0/');
    await expect(page.getByTestId('polity-citation')).toContainText('Bennett et al. (2025)');
    const wikidata = page.getByTestId('polity-wikidata').getByRole('link');
    await expect(wikidata).toHaveText('Q153529');
    await expect(wikidata).toHaveAttribute('href', 'https://www.wikidata.org/wiki/Q153529');
    for (const link of await panel.getByRole('link').all()) await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(page.getByTestId('polity-aggregate')).toHaveCount(0);
    await expect(page.getByTestId('polity-announcer')).toHaveText(fill(c['polity.announce.selected'], { name: milan }));
    // The outline: the shown archive's borders draw this entity's rows in ink.
    expect(await outlined(page)).toContain(MILAN.e);
    const { violations } = await new AxeBuilder({ page }).include('[data-testid="panel"]').analyze();
    expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
    await shot(page, info, `polity-milan-1500-${lang}`);

    // An earlier date in the same polity: the selection follows it to that year's shape.
    await setDate(page, '1495');
    await politiesAt(page, 1495);
    await expect(page.getByTestId('polity-name')).toHaveText(milan);
    await expect(page.getByTestId('polity-years')).toHaveText('1492 – 1496');
    expect(await outlined(page)).toContain(MILAN.e);

    // The duchy has no row from 1502 to 1526 in the data: the selection is cleared, and the reader is told.
    await setDate(page, '1510');
    await politiesAt(page, 1510);
    const gone = fill(c['polity.gone'], { name: milan, year: '1510' });
    await expect(page.getByTestId('polity-gone')).toHaveText(gone);
    await expect(page.getByTestId('polity-announcer')).toHaveText(gone);
    await expect(page.getByTestId('polity-name')).toHaveCount(0);
    expect(await outlined(page)).not.toContain(MILAN.e);
    await shot(page, info, `polity-milan-gone-1510-${lang}`);
    expect(errors).toEqual([]);
  });
}

test('the keyboard selects the polity at the centre, focus moves to it, and Escape or Clear give focus back to the map', async ({ page }) => {
  await page.goto('/#lang=en');
  await mapIdle(page);
  const ll = await labelPoint(page, MILAN.id);
  await jump(page, ll, 6);
  await politiesAt(page, 1500);
  const canvas = page.locator('.maplibregl-canvas');
  await expect(canvas).toHaveAttribute('aria-keyshortcuts', 'Enter Escape');
  await expect(canvas).toHaveAttribute('aria-description', en['polity.keys']);
  await canvas.focus();

  await page.keyboard.press('Enter');
  await expect(page.getByTestId('polity-name')).toHaveText(MILAN.n);
  await expect(page.getByTestId('polity-name')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('polity')).toHaveCount(0);
  await expect(canvas).toBeFocused();
  await expect(page.getByTestId('polity-announcer')).toHaveText(en['polity.announce.cleared']);
  expect(await outlined(page)).not.toContain(MILAN.e);

  // Clear, reached by Tab from the name.
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('polity-name')).toHaveText(MILAN.n); // the reveal put it at the clear centre
  await expect(page.getByTestId('polity-name')).toBeFocused();
  const clear = page.getByRole('button', { name: en['polity.clear'] });
  for (let i = 0; i < 10 && !(await clear.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(clear).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('polity')).toHaveCount(0);
  await expect(canvas).toBeFocused();

  // Escape on the map itself.
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('polity-name')).toHaveText(MILAN.n);
  await canvas.focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('polity')).toHaveCount(0);
});

test('an Enter that comes before the reveal has moved the map waits for it, and selects at the clear centre the reader then sees (#78)', async ({ page }) => {
  await page.goto('/#lang=en');
  await mapIdle(page);
  await jump(page, await labelPoint(page, MILAN.id), 6);
  await politiesAt(page, 1500);
  await page.locator('.maplibregl-canvas').focus(); // the reader is on the map
  // Keys arrive back to back when the main thread is busy. Here Escape and a second Enter come in the
  // turn the panel first shows the selection, before the reveal's frames. On the phone the sheet then
  // covers the duchy, and the reveal is what brings it back to the clear centre.
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        const canvas = (window.__map as unknown as MapHandle).getCanvas();
        const key = (k: string) => canvas.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
        const shown = new MutationObserver(() => {
          if (!document.querySelector('[data-testid="polity-name"]')) return;
          shown.disconnect();
          key('Escape');
          key('Enter');
          done();
        });
        shown.observe(document.body, { childList: true, subtree: true });
        key('Enter');
      }),
  );
  await expect(page.getByTestId('polity-name')).toHaveText(MILAN.n);
});

test('in Italian a polity without an Italian label shows its English name, marked EN, with lang="en" (AC-32)', async ({ page }, info) => {
  await page.goto('/#lang=it');
  await mapIdle(page);
  const ll = await labelPoint(page, HUNGARY.id);
  await jump(page, ll, 5);
  await politiesAt(page, 1500);
  await pick(page, info, ll);
  const name = page.getByTestId('polity').getByTestId('polity-name-text');
  await expect(name).toHaveAttribute('lang', 'en');
  await expect(name).toHaveText(HUNGARY.n); // only the name is marked English (WCAG 3.1.2)
  await expect(page.getByTestId('polity').getByTestId('polity-name-marker')).toHaveText('EN');
  const note = page.getByTestId('polity').getByTestId('polity-name-fallback');
  await expect(note).toHaveText(it['polity.fallback']);
  expect(await note.evaluate((el) => el.closest('[lang="en"]') === null)).toBe(true);
  // The live region says the same, with the same language marks.
  const said = page.getByTestId('polity-announcer');
  await expect(said.getByTestId('polity-name-text')).toHaveAttribute('lang', 'en');
  expect(await said.getByTestId('polity-name-fallback').evaluate((el) => el.closest('[lang="en"]') === null)).toBe(true);
  await expect(page.getByTestId('polity-wikidata').getByRole('link')).toHaveAttribute('href', 'https://www.wikidata.org/wiki/Q16056854');
  await shot(page, info, 'polity-hungary-fallback-it');
});

test('an aggregate is labelled as a grouping of polities, not an administration (D1)', async ({ page }, info) => {
  await page.goto('/#lang=en');
  await mapIdle(page);
  await jump(page, [12, 49], 4);
  await politiesAt(page, 1500);
  // A vertex of the aggregate's source outline that the drawn dashed outline passes through on screen.
  const row = cliopatriaRows().find((r) => r.rk === HRE_RK);
  if (!row) throw new Error(`no fixture row ${HRE_RK}`);
  const agg = await shownLayer(page, 'polity-agg');
  /** A vertex the drawn dashed outline passes through, where the map is not covered by the panel. */
  const outlineVertex = async (): Promise<[number, number]> => {
    for (const v of row.polygons.flatMap((p) => p[0]).filter((_, i) => i % 7 === 0)) {
      const hit = await page.evaluate(
        ([ll, id, reach]) => {
          const map = window.__map as unknown as MapHandle;
          const p = map.project(ll as [number, number]);
          const c = map.getCanvas();
          if (p.x < 40 || p.y < 80 || p.x > c.clientWidth - 40 || p.y > c.clientHeight - 40) return false;
          const r = c.getBoundingClientRect();
          if (document.elementFromPoint(r.left + p.x, r.top + p.y) !== c) return false;
          // The app picks the first aggregate within 4 px, 12 px by touch (AGG_HIT_PX in selection.ts); other groupings share outlines.
          const d = reach as number;
          return map.queryRenderedFeatures([[p.x - d, p.y - d], [p.x + d, p.y + d]], { layers: [id as string] })[0]?.properties.e === 'wd:Q12548';
        },
        [v, agg, info.project.name === 'mobile' ? 12 : 4] as const,
      );
      if (hit) return v;
    }
    throw new Error('no vertex of the aggregate outline is on the uncovered map');
  };
  // The member fill under the outline is picked first; a click on the outline again reaches the grouping.
  await pick(page, info, await outlineVertex());
  await expect(page.getByTestId('polity-name')).toBeVisible();
  if ((await page.getByTestId('polity-name').textContent()) !== '(Holy Roman Empire)') {
    await expect(page.getByTestId('polity-aggregate')).toHaveCount(0);
    await mapIdle(page); // the panel opened and the map may have resized
    await pick(page, info, await outlineVertex());
  }
  await expect(page.getByTestId('polity-name')).toHaveText('(Holy Roman Empire)');
  await expect(page.getByTestId('polity-aggregate')).toHaveText(en['polity.aggregate']);
  await expect(page.getByTestId('polity-years')).toHaveText('1497 – 1501');
  const paint = (name: string) => page.evaluate(([id, n]) => JSON.stringify((window.__map as unknown as MapHandle).getPaintProperty(id, n)), [agg, name] as const);
  expect(await paint('line-color')).toContain('wd:Q12548');
  expect(await paint('line-opacity')).toContain('wd:Q12548'); // full opacity for the selection
  await shot(page, info, 'polity-aggregate-hre-en');
  // A selected aggregate stays drawn closer in, where aggregates are otherwise hidden (D1).
  await jump(page, [12, 49], 6);
  expect(await page.evaluate((id) => (window.__map as unknown as { getLayer(id: string): { maxzoom?: number } }).getLayer(id).maxzoom, agg)).toBeGreaterThan(6);
  await shot(page, info, 'polity-aggregate-hre-zoom6-en');
});

test('the outline survives an archive that the crossing removes and adds again (review on #13)', async ({ page }, info) => {
  await page.goto('/#lang=en');
  await mapIdle(page);
  const venice = await labelPoint(page, VENICE.id);
  await jump(page, venice, 5.6);
  await politiesAt(page, 1500);
  await pick(page, info, venice);
  await expect(page.getByTestId('polity-name')).toHaveText(VENICE.n);
  expect(await outlined(page)).toContain(VENICE.e);

  // 1450 is 50 years from the 1500 era, beyond the prefetch reach of a 200-year window: it is removed.
  await setDate(page, '1450');
  await politiesAt(page, 1450);
  await page.waitForFunction(() => !(window.__map as unknown as { getLayer(id: string): unknown }).getLayer('polity-line@1500'));
  await expect(page.getByTestId('polity-name')).toHaveText(VENICE.n);
  expect(await outlined(page)).toContain(VENICE.e);

  // Back to 1500: the archive returns under the same IDs, with the style's own paint, and is outlined again.
  await setDate(page, '1500');
  await politiesAt(page, 1500);
  expect(await shownLayer(page, 'polity-line')).toBe('polity-line@1500');
  await expect.poll(() => outlined(page)).toContain(VENICE.e);
  await shot(page, info, 'polity-venice-back-1500-en');
});

test('selecting the same polity twice announces it twice', async ({ page }, info) => {
  await page.goto('/#lang=en');
  await mapIdle(page);
  const milanPoint = await labelPoint(page, MILAN.id);
  // Milan in the upper part of the map, which the phone's bottom sheet leaves uncovered.
  await jump(page, [milanPoint[0], milanPoint[1] - 2.5], 5.6);
  await politiesAt(page, 1500);
  await page.evaluate(() => {
    const region = document.querySelector('[data-testid="polity-announcer"]')!;
    const said: string[] = [];
    (window as unknown as { __said: string[] }).__said = said;
    new MutationObserver(() => said.push(region.textContent ?? '')).observe(region, { childList: true, subtree: true, characterData: true });
  });
  const ll = await labelPoint(page, MILAN.id);
  const words = fill(en['polity.announce.selected'], { name: MILAN.n });
  await pick(page, info, ll);
  await expect(page.getByTestId('polity-announcer')).toHaveText(words);
  const zoom = await page.evaluate(() => (window.__map as unknown as { getZoom(): number }).getZoom());
  // Two taps on one spot within MapLibre's double-tap window (500 ms) zoom in instead of selecting twice.
  await page.waitForTimeout(700);
  await pick(page, info, await labelPoint(page, MILAN.id));
  await expect.poll(() => page.evaluate(() => (window as unknown as { __said: string[] }).__said.filter((x) => x !== '').length)).toBe(2);
  const said = await page.evaluate(() => (window as unknown as { __said: string[] }).__said);
  expect(said.filter((x) => x !== '')).toEqual([words, words]);
  expect(said.indexOf('', said.indexOf(words))).toBeGreaterThan(said.indexOf(words)); // emptied in between
  expect(await page.evaluate(() => (window.__map as unknown as { getZoom(): number }).getZoom())).toBe(zoom);
});

test('a polity selected low on the map stays in view above the bottom sheet; zoom and date stay (#65)', async ({ page }, info) => {
  await page.goto('/#lang=en&t=1500');
  await mapIdle(page);
  const milan = await labelPoint(page, MILAN.id);
  // Milan in the lower part of the map, which the phone's sheet covers once it opens.
  await jump(page, [milan[0], milan[1] + 1.8], 5.6);
  await politiesAt(page, 1500);
  const canvas = (await page.getByTestId('map-canvas').boundingBox())!;
  const before = await pagePoint(page, milan);
  expect(before.y).toBeGreaterThan(canvas.y + canvas.height * 0.6);
  const cam = () => page.evaluate(() => {
    const map = window.__map as unknown as { getCenter(): { lng: number; lat: number }; getZoom(): number; isMoving(): boolean };
    return { ...map.getCenter(), zoom: map.getZoom(), moving: map.isMoving() };
  });
  const start = await cam();
  const hashT = () => page.evaluate(() => new URLSearchParams(window.location.hash.slice(1)).get('t'));

  await pick(page, info, milan);
  await expect(page.getByTestId('polity-name')).toHaveText(MILAN.n);
  await expect(page.getByTestId('panel-toggle')).toHaveAttribute('aria-expanded', 'true');

  if (info.project.name === 'mobile') {
    const sheet = (await page.getByTestId('panel').boundingBox())!;
    expect(before.y).toBeGreaterThan(sheet.y); // the sheet would have covered it
    // The camera eases once the sheet is laid out: wait until Milan is above the sheet and the map rests.
    await expect.poll(async () => (await pagePoint(page, milan)).y, { timeout: 10_000 }).toBeLessThan(sheet.y);
    await expect.poll(async () => (await cam()).moving, { timeout: 10_000 }).toBe(false);
    await mapIdle(page);
    const end = await cam();
    const after = await pagePoint(page, milan);
    expect(after.y).toBeLessThan(sheet.y);
    expect(after.y).toBeGreaterThan(canvas.y);
    expect(end.zoom).toBeCloseTo(start.zoom, 6);
    expect(end.lat).not.toBeCloseTo(start.lat, 3);
    expect(await hashT()).toBe('1500');
    await expect(page.getByTestId('timeline-date')).toHaveText('1500');
  } else {
    // Past the frames in which a reveal would start (two after the commit), then at rest.
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => r())))));
    await mapIdle(page);
    const end = await cam();
    const after = await pagePoint(page, milan);
    expect(end.zoom).toBe(start.zoom);
    expect(await hashT()).toBe('1500');
    await expect(page.getByTestId('timeline-date')).toHaveText('1500');
    // Desktop: the panel opens beside the map and Milan stays in view, so the camera does not move.
    expect(end.lng).toBe(start.lng);
    expect(end.lat).toBe(start.lat);
    expect(after.y).toBeLessThan(canvas.y + canvas.height);
  }
  expect(await outlined(page)).toContain(MILAN.e);
  await shot(page, info, 'polity-milan-in-view-en');
});

test('the era swap draws no other aggregate above zoom 5 while one is selected: its first frame already outlines the selection (#65)', async ({ page }, info) => {
  // The Holy Roman Empire's aggregate row, selected by link, seen at zoom 6 where other aggregates are hidden.
  await page.goto('/#lang=en&t=1500&c=12,49&z=6&sel=wd:Q12548,1500,agg');
  await mapIdle(page);
  await politiesAt(page, 1500);
  await expect(page.getByTestId('polity-name')).toHaveText('(Holy Roman Empire)');
  expect(await shownLayer(page, 'polity-agg')).toBe('polity-agg@1500');
  // A link's selection does not move the camera: the link's view stays (AC-12).
  const view = await page.evaluate(() => {
    const map = window.__map as unknown as { getCenter(): { lng: number; lat: number }; getZoom(): number };
    return { ...map.getCenter(), zoom: map.getZoom() };
  });
  expect(view.lng).toBeCloseTo(12, 5);
  expect(view.lat).toBeCloseTo(49, 5);
  expect(view.zoom).toBeCloseTo(6, 3);

  // After each frame, the crossing's render listener swaps archives; this one, added later, runs next in
  // the same event. What it reads is what the next frame draws, unless a later task changes it first.
  // Its first reading with the 1000 archive shown is the paint of the swap's first frame.
  await page.evaluate(() => {
    type M = {
      on(ev: string, cb: () => void): void;
      off(ev: string, cb: () => void): void;
      getPaintProperty(id: string, name: string): unknown;
      getLayer(id: string): { maxzoom?: number } | undefined;
    };
    const map = window.__map as unknown as M;
    const w = window as unknown as { __swapFrame?: { opacity: unknown; maxzoom: number | undefined } };
    const onRender = () => {
      if (!map.getLayer('polity-fill@1000') || map.getPaintProperty('polity-fill@1000', 'fill-opacity') !== 1) return;
      w.__swapFrame = { opacity: map.getPaintProperty('polity-agg@1000', 'line-opacity'), maxzoom: map.getLayer('polity-agg@1000')?.maxzoom };
      map.off('render', onRender);
    };
    map.on('render', onRender);
  });
  await setDate(page, '1499');
  await politiesAt(page, 1499);
  expect(await shownLayer(page, 'polity-agg')).toBe('polity-agg@1000');
  await expect(page.getByTestId('polity-name')).toHaveText('(Holy Roman Empire)');

  const frame = await page.evaluate(() => (window as unknown as { __swapFrame?: { opacity: unknown; maxzoom: number | undefined } }).__swapFrame);
  expect(frame).toBeDefined();
  // Drawn at every zoom (the layer has no zoom cap), so its opacity must hide every aggregate but the
  // selected one above zoom 5: the selection's expression, never the archive's plain faint opacity.
  expect(frame!.maxzoom ?? 24).toBeGreaterThan(6);
  expect(typeof frame!.opacity).not.toBe('number');
  expect(JSON.stringify(frame!.opacity)).toContain('wd:Q12548');
  await shot(page, info, 'polity-hre-swap-1499-zoom6-en');
});
