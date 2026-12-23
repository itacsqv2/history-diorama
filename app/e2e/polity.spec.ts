import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { shardKey } from '@diorama/schema';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { cliopatriaRows, isChunkPath, jump, mapIdle, pageErrors, politiesAt, setDate, shot, shownLayer } from './map-helpers';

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

/** How long `pick` waits for the map to be uncovered at its point, sized for a loaded machine. */
const UNCOVERED_MS = 10_000;

/**
 * Clicks, or taps on the phone, at a lng/lat, and notes the page time of the pick for `pastDoubleTap`.
 * The point must be on the map: the phone's bottom sheet covers the lower map once it opens, and a tap
 * there never reaches the map. A panel or sheet still moving can cover it for a moment, so `pick` waits
 * up to `UNCOVERED_MS` for the map to show there, and throws if it is still covered.
 */
async function pick(page: Page, info: TestInfo, ll: [number, number]): Promise<void> {
  let at = { x: 0, y: 0 };
  const onMap = async () => {
    at = await pagePoint(page, ll);
    return page.evaluate(([px, py]) => document.elementFromPoint(px, py) === (window.__map as unknown as MapHandle).getCanvas(), [at.x, at.y] as const);
  };
  await expect
    .poll(onMap, { timeout: UNCOVERED_MS })
    .toBe(true)
    .catch((e: unknown) => {
      throw new Error(`the map is covered at ${ll.join(', ')} (${Math.round(at.x)}, ${Math.round(at.y)})`, { cause: e });
    });
  if (info.project.name === 'mobile') await page.touchscreen.tap(at.x, at.y);
  else await page.mouse.click(at.x, at.y);
  await page.evaluate(() => ((window as unknown as { __pickedAt: number }).__pickedAt = performance.now()));
}

/**
 * Waits until the page clock is 700 ms past the last `pick` on this page. Two taps on one spot within
 * MapLibre's double-tap window (500 ms) zoom in instead of selecting twice; the margin keeps the second
 * tap clear of it. The desktop's clicks each carry a click count of 1, so they need no wait, but the
 * tests share one path.
 */
async function pastDoubleTap(page: Page): Promise<void> {
  const picked = await page.evaluate(() => (window as unknown as { __pickedAt?: number }).__pickedAt);
  if (picked === undefined) throw new Error('pastDoubleTap: no pick on this page yet');
  await page.waitForFunction((t) => performance.now() - t > 700, picked);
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
  await page.goto(`/#t=1500&lang=${lang}`);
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
  await page.goto('/#t=1500&lang=en');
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
  await page.goto('/#t=1500&lang=en');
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
  await page.goto('/#t=1500&lang=it');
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
  await page.goto('/#t=1500&lang=en');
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

test('a RELATION outline is no click target: with Joseon selected, a click on "(Joseon nominally subject to Ming Dynasty)" stays on Joseon (#108)', async ({ page }, info) => {
  const JOSEON = 'wd:Q28179';
  const RELATION_RK = '(Joseon nominally subject to Ming Dynasty)|1395|1401';
  await page.goto('/#lang=en&t=1398');
  await mapIdle(page);
  // Korea in the upper half of the map, which the phone's bottom sheet leaves uncovered.
  await jump(page, [127.5, 33], 4);
  await politiesAt(page, 1398);
  const doc = (await (await page.request.get('/data/polities/era_1000_1500.labels.json')).json()) as {
    features: { properties: { e: string; n: string; f: number; t: number }; geometry: { coordinates: [number, number] } }[];
  };
  const joseon = doc.features.find((x) => x.properties.e === JOSEON && x.properties.n === 'Joseon' && x.properties.f <= 1398 && x.properties.t > 1398);
  if (!joseon) throw new Error('no Joseon label point in 1398');
  await page.evaluate(() => {
    const region = document.querySelector('[data-testid="polity-announcer"]')!;
    const said: string[] = [];
    (window as unknown as { __said: string[] }).__said = said;
    new MutationObserver(() => said.push(region.textContent ?? '')).observe(region, { childList: true, subtree: true, characterData: true });
  });
  const said = () => page.evaluate(() => (window as unknown as { __said: string[] }).__said.filter((x) => x !== ''));
  await pick(page, info, joseon.geometry.coordinates);
  await expect(page.getByTestId('polity-name')).toHaveText('Joseon');
  await mapIdle(page); // the panel opened and the map may have resized

  const row = cliopatriaRows().find((r) => r.rk === RELATION_RK);
  if (!row) throw new Error(`no fixture row ${RELATION_RK}`);
  const [agg, fillLayer] = [await shownLayer(page, 'polity-agg'), await shownLayer(page, 'polity-fill')];
  // A vertex of the relation's outline on the uncovered map, with Joseon's fill under it and the relation
  // drawn within the app's reach (AGG_HIT_PX: 4 px, 12 px by touch). No other aggregate is in reach, so on
  // main, where the relation carried Joseon's QID, this click opened the relation (pickPolity's second click).
  // A relation's tile row has neither `e` nor `i` (#107, #108): it is found by its cut years `f`/`t`
  // (astronomical, here the same as Cliopatria's CE years).
  const years = [Math.max(row.from, 1000), Math.min(row.to + 1, 1500)];
  const vertex = await page.evaluate(
    ([vertices, ids, ft, e, reach]) => {
      const map = window.__map as unknown as MapHandle;
      const c = map.getCanvas();
      const r = c.getBoundingClientRect();
      const [aggId, fillId] = ids as [string, string];
      const d = reach as number;
      for (const v of vertices as [number, number][]) {
        const p = map.project(v);
        if (p.x < 40 || p.y < 80 || p.x > c.clientWidth - 40 || p.y > c.clientHeight - 40) continue;
        if (document.elementFromPoint(r.left + p.x, r.top + p.y) !== c) continue;
        if (map.queryRenderedFeatures([p.x, p.y], { layers: [fillId] })[0]?.properties.e !== e) continue;
        const near = map.queryRenderedFeatures([[p.x - d, p.y - d], [p.x + d, p.y + d]], { layers: [aggId] });
        const [f, t] = ft as number[];
        const isRelation = (p: Record<string, unknown>) => p.e === undefined && p.i === undefined;
        if (near.some((x) => isRelation(x.properties) && x.properties.f === f && x.properties.t === t) && near.every((x) => isRelation(x.properties))) return v;
      }
      return null;
    },
    [row.polygons.flatMap((p) => p[0]), [agg, fillLayer], years, JOSEON, info.project.name === 'mobile' ? 12 : 4] as const,
  );
  if (!vertex) throw new Error('no vertex of the relation outline over Joseon on the uncovered map');
  await pastDoubleTap(page);
  await pick(page, info, vertex);
  // The click selects what is under the outline, Joseon, again: a second announcement, of Joseon.
  const words = fill(en['polity.announce.selected'], { name: 'Joseon' });
  await expect.poll(said).toHaveLength(2);
  expect(await said()).toEqual([words, words]);
  await expect(page.getByTestId('polity-name')).toHaveText('Joseon');
  await expect(page.getByTestId('polity-aggregate')).toHaveCount(0);
  await shot(page, info, 'polity-relation-joseon-1398-en');
  // The relation carried Joseon's QID and had label points of its own; it has neither now.
  expect(doc.features.filter((x) => x.properties.n.startsWith('(Joseon nominally subject'))).toEqual([]);
});

test('the outline survives an archive that the crossing removes and adds again (review on #13)', async ({ page }, info) => {
  await page.goto('/#t=1500&lang=en');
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
  await page.goto('/#t=1500&lang=en');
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
  await pastDoubleTap(page);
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

/**
 * #58 PR 3 (PRD-GEO-05): a polity's related events and the places of those events, on the fixture build.
 *
 * - The Duchy of Milan at 1500: its record links 3 events (1447, 1494–1495 and 1526–1531), none in its
 *   1497–1501 row, so they count as "3 in other periods". Since #125 the list holds the events inside
 *   its borders in those years: the founding of Santa Maria delle Grazie (1401–1501) and The Last Supper
 *   (1490–1500), with the note that says so, and their one place, Santa Maria delle Grazie.
 * - The Principality of Wallachia at 1500: its 1422–1528 row holds 57 of its 129 linked events, and 2
 *   events inside its borders, so the 50-row cap applies to the linked ones first: 50 linked rows, no note,
 *   "9 more in this period", "72 in other periods", and 44 places, 12 named. The 4-chunk cap is not
 *   reached on the fixture build; `related.test.tsx` proves it.
 */

const WALLACHIA = { id: 'geo:142d9636d3a42bf5', e: 'wd:Q389004', n: 'Principality of Wallachia', nIt: 'Principato di Valacchia' };
/** The first row and the first place of Wallachia's 1500 lists: the 1438 founding of Coteana. */
/** Milan's 1500 rows since #125, both inside its borders: Santa Maria delle Grazie's founding, then The Last Supper. */
const MILAN_SPATIAL = { smg: 'wd:Q244952#P571', supper: 'wd:Q128910', place: 'wd:Q244952' };
const COTEANA = { event: 'wd:Q5116973#P571', place: 'wd:Q5116973', name: 'Coteana' };

/** The /data/ requests of a context: each finished one with the bytes its response carried, and how many are still open. */
interface DataLog {
  seen: { path: string; bytes: number }[];
  /** Started, and not yet failed or finished with its sizes read into `seen`. */
  open: number;
  /** When a request last started or ended, by the test runner's clock (`Date.now()`). */
  changed: number;
}

/** Logs every /data/ request of `context`. */
function watchData(context: BrowserContext): DataLog {
  const log: DataLog = { seen: [], open: 0, changed: Date.now() };
  const isData = (url: string) => new URL(url).pathname.startsWith('/data/');
  const done = () => {
    log.open--;
    log.changed = Date.now();
  };
  context.on('request', (r) => {
    if (!isData(r.url())) return;
    log.open++;
    log.changed = Date.now();
  });
  context.on('requestfailed', (r) => {
    if (isData(r.url())) done();
  });
  context.on('requestfinished', (r) => {
    if (!isData(r.url())) return;
    const path = new URL(r.url()).pathname;
    void r
      .sizes()
      .then((s) => log.seen.push({ path, bytes: s.responseBodySize + s.responseHeadersSize }), () => {})
      .finally(done);
  });
  return log;
}

async function selValue(page: Page): Promise<string | null> {
  const hash = await page.evaluate(() => window.location.hash);
  for (const part of hash.replace(/^#/, '').split('&')) if (part.startsWith('sel=')) return decodeURIComponent(part.slice(4));
  return null;
}

async function axePanel(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include('[data-testid="panel"]').analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
}

/** Selects the polity of row `id` at 1500 by a click or tap on its label point. */
async function selectAt1500(page: Page, info: TestInfo, lang: Lang, row: { id: string; e: string }, center: [number, number]): Promise<void> {
  // A fresh load: a second goto to a new hash only changes the hash, and the phone's open sheet would stay.
  await page.goto('about:blank');
  await page.goto(`/#t=1500&lang=${lang}`);
  await mapIdle(page);
  await jump(page, center, 5.6);
  await politiesAt(page, 1500);
  await pick(page, info, await labelPoint(page, row.id));
  await expect(page.getByTestId('polity-years')).toBeVisible();
}

/** How long no /data/ request may be open before `settleData` counts the step's loads as done. */
const DATA_QUIET_MS = 500;

/**
 * Waits until the map is idle and then no /data/ request has been open for `DATA_QUIET_MS`, so `log`
 * holds every load the step caused, sizes included. A request that starts in the window starts it again.
 */
async function settleData(page: Page, log: DataLog): Promise<void> {
  await mapIdle(page);
  // The window starts at idle at the earliest, so it is never shorter than main's 500 ms sleep after idle.
  const since = Date.now();
  await expect
    .poll(() => (log.open === 0 ? Date.now() - Math.max(log.changed, since) : -1), { timeout: 30_000, intervals: [100], message: 'a /data/ request stays open' })
    .toBeGreaterThanOrEqual(DATA_QUIET_MS);
}

for (const lang of ['en', 'it'] as const) {
  const c = catalogues[lang];

  test(`related (#58 PR 3, #125): the Duchy of Milan at 1500 loads nothing until a list opens, then lists The Last Supper by space and time (${lang})`, async ({ page, context }, info) => {
    const errors = pageErrors(page);
    const data = watchData(context);
    const seen = data.seen;
    await selectAt1500(page, info, lang, MILAN, ITALY.center);
    await expect(page.getByTestId('polity-name')).toHaveText(lang === 'it' ? MILAN.nIt : MILAN.n);
    const events = page.getByTestId('polity-events-toggle');
    const places = page.getByTestId('polity-places-toggle');
    await expect(events).toHaveText(c['polity.related.events']);
    await expect(places).toHaveText(c['polity.related.places']);
    await expect(events).toHaveAttribute('aria-expanded', 'false');
    await expect(places).toHaveAttribute('aria-expanded', 'false');
    await settleData(page, data);
    const shard = `/data/details/${shardKey(MILAN.e)}.json`;
    expect(seen.map((s) => s.path)).not.toContain(shard); // nothing loads before a list opens

    await events.click();
    await expect(events).toHaveAttribute('aria-expanded', 'true');
    // #125: no linked event lies in the row, but two events lie inside Milan's borders then, The Last Supper among them.
    const rows = page.getByTestId('polity-event-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveAttribute('data-id', MILAN_SPATIAL.smg);
    await expect(rows.nth(1)).toHaveAttribute('data-id', MILAN_SPATIAL.supper);
    await expect(rows.nth(1)).toContainText(lang === 'it' ? 'Ultima Cena' : 'The Last Supper');
    await expect(page.getByTestId('polity-events-empty')).toHaveCount(0);
    // The note under the heading says these are events inside the borders, not links the data states.
    const note = page.getByTestId('polity-events-spatial');
    await expect(note).toHaveText(c['polity.related.spatial']);
    expect(await note.evaluate((el) => el.nextElementSibling?.tagName)).toBe('UL'); // above the rows
    // All rows are spatial, so they form one list and need no sub-heading: the note says what they are.
    await expect(page.getByTestId('polity-events').locator('ul.event-related-list')).toHaveCount(1);
    await expect(page.getByTestId('polity-events-spatial-heading')).toHaveCount(0);
    await expect(page.getByTestId('polity-events-elsewhere')).toHaveText(lang === 'it' ? '3 in altri periodi' : '3 in other periods');
    await expect(page.getByTestId('polity-events-more')).toHaveCount(0); // 0 in this period: not shown
    await places.click();
    await expect(places).toHaveAttribute('aria-expanded', 'true');
    const placeRows = page.getByTestId('polity-place-row');
    await expect(placeRows).toHaveCount(1);
    await expect(placeRows.first()).toHaveAttribute('data-id', MILAN_SPATIAL.place);
    await expect(page.getByTestId('polity-places-empty')).toHaveCount(0);
    // The facts are as before.
    await expect(page.getByTestId('polity-years')).toHaveText('1497 – 1501');
    await settleData(page, data);
    expect(seen.filter((s) => s.path === shard)).toHaveLength(1);
    await axePanel(page);
    await shot(page, info, `polity-related-milan-1500-${lang}`);
    expect(errors).toEqual([]);
  });

  test(`related (#58 PR 3): Wallachia at 1500 lists 50 events and their places; each row selects its item (${lang})`, async ({ page, context }, info) => {
    const errors = pageErrors(page);
    const data = watchData(context);
    const seen = data.seen;
    const center: [number, number] = [24.39, 44.63];
    await selectAt1500(page, info, lang, WALLACHIA, center);
    await expect(page.getByTestId('polity-name')).toHaveText(lang === 'it' ? WALLACHIA.nIt : WALLACHIA.n);
    await expect(page.getByTestId('polity-years')).toHaveText('1422 – 1528');
    await settleData(page, data);
    const before = seen.length;

    await page.getByTestId('polity-events-toggle').click();
    const rows = page.getByTestId('polity-event-row');
    await expect(rows).toHaveCount(50);
    await expect(rows.first()).toHaveAttribute('data-id', COTEANA.event);
    await expect(rows.first().getByTestId('polity-event-when')).toHaveText('1438');
    // #125: the 2 events inside Wallachia's borders come after its 57 linked ones, so the cap leaves them out.
    await expect(page.getByTestId('polity-events-spatial')).toHaveCount(0);
    await expect(page.getByTestId('polity-events-more')).toHaveText(lang === 'it' ? '9 altri in questo periodo' : '9 more in this period');
    await expect(page.getByTestId('polity-events-elsewhere')).toHaveText(lang === 'it' ? '72 in altri periodi' : '72 in other periods');
    await page.getByTestId('polity-places-toggle').click();
    const placeRows = page.getByTestId('polity-place-row');
    await expect(placeRows).toHaveCount(12);
    await expect(placeRows.first()).toHaveAttribute('data-id', COTEANA.place);
    await expect(placeRows.first()).toHaveText(COTEANA.name);
    await expect(page.getByTestId('polity-places-more')).toHaveText(lang === 'it' ? 'e altri 32' : 'and 32 more');
    await axePanel(page);
    await shot(page, info, `polity-related-wallachia-1500-${lang}`);

    await settleData(page, data);
    const opened = seen.slice(before);
    const details = opened.filter((s) => s.path.startsWith('/data/details/'));
    const chunks = opened.filter((s) => isChunkPath(s.path));
    const bytes = (list: { bytes: number }[]) => list.reduce((n, s) => n + s.bytes, 0);
    console.log(
      `[polity ${info.project.name} ${lang}] ${WALLACHIA.e} lists opened: ${details.length} detail shard requests, ${bytes(details)} B; ` +
        `${chunks.length} chunk requests, ${bytes(chunks)} B (${chunks.map((d) => d.path.slice(13)).join(' ')}); total ${opened.length} requests, ${bytes(opened)} B`,
    );
    // The entity's shard and at most 12 place shards; at most 4 chunks, which the map may already hold.
    expect(details.map((d) => d.path)).toContain(`/data/details/${shardKey(WALLACHIA.e)}.json`);
    expect(new Set(details.map((d) => d.path)).size).toBeLessThanOrEqual(1 + 12);
    expect(new Set(chunks.map((d) => d.path)).size).toBeLessThanOrEqual(4);

    // An event row selects its event, with focus on its title, and no redirect map is read.
    const eventRow = rows.nth(3);
    const eventId = (await eventRow.getAttribute('data-id'))!;
    await eventRow.click();
    await expect(page.getByTestId('event-title')).toBeFocused();
    await expect(page.getByTestId('event').getByRole('heading', { level: 2 })).toHaveText(c['event.heading']);
    await expect(page.getByTestId('polity')).toHaveCount(0);
    await expect.poll(() => selValue(page)).toBe(eventId);
    await shot(page, info, `polity-related-event-opened-${lang}`);

    // Back selects the polity again, opens the events list and focuses the row that opened the event.
    const back = page.getByTestId('event-back');
    await expect(back).toHaveText(c['event.back.polity']);
    await back.click();
    await expect(page.getByTestId('polity-name')).toHaveText(lang === 'it' ? WALLACHIA.nIt : WALLACHIA.n);
    await expect(page.getByTestId('polity-events-toggle')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('polity-places-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator(`[data-testid="polity-event-row"][data-id="${eventId}"]`)).toBeFocused();
    await expect(page.getByTestId('event')).toHaveCount(0);
    await shot(page, info, `polity-related-back-events-${lang}`);

    // A place row selects its place; Back returns to the places list and that row.
    await page.getByTestId('polity-places-toggle').click();
    const placeRow = page.getByTestId('polity-place-row').nth(2);
    const placeId = (await placeRow.getAttribute('data-id'))!;
    await placeRow.click();
    await expect(page.getByTestId('event').getByRole('heading', { level: 2 })).toHaveText(c['place.heading']);
    await expect(page.getByTestId('event-title')).toBeFocused();
    await expect.poll(() => selValue(page)).toBe(placeId);
    await axePanel(page);
    await shot(page, info, `polity-related-place-opened-${lang}`);
    await page.getByTestId('event-back').click();
    await expect(page.getByTestId('polity-places-toggle')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator(`[data-testid="polity-place-row"][data-id="${placeId}"]`)).toBeFocused();
    await expect(page.getByTestId('polity-years')).toHaveText('1422 – 1528');
    expect(seen.some((s) => s.path === '/data/redirects.json')).toBe(false); // Back reads no redirect map
    expect(errors).toEqual([]);
  });
}

for (const lang of ['en', 'it'] as const) {
  test(`related (#125 review): a mixed list puts linked rows first, then the spatial rows in a list of their own under a sub-heading (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    // The fixture build has no polity whose row mixes both kinds, so Milan's shard gains one linked event that
    // lies in its 1497-1501 row: the Italian Wars, 1494-1559, published in the 1050-1500 and 1500-1585 chunks.
    const ITALIAN_WARS = { id: 'wd:Q273348', chunks: ['1050-1500', '1500-1585'] };
    await page.route(`**/data/details/${shardKey(MILAN.e)}.json`, async (route) => {
      const response = await route.fetch();
      const doc = (await response.json()) as { records: { id: string; relatedEvents: { id: string; chunks: string[] }[] }[] };
      doc.records.find((d) => d.id === MILAN.e)!.relatedEvents.push(ITALIAN_WARS);
      await route.fulfill({ response, json: doc });
    });
    await selectAt1500(page, info, lang, MILAN, ITALY.center);
    await page.getByTestId('polity-events-toggle').click();
    const box = page.getByTestId('polity-events');
    await expect(page.getByTestId('polity-event-row')).toHaveCount(3);
    const lists = box.locator('ul.event-related-list');
    await expect(lists).toHaveCount(2);
    await expect(lists.nth(0).getByTestId('polity-event-row')).toHaveCount(1);
    await expect(lists.nth(0).getByTestId('polity-event-row')).toHaveAttribute('data-id', ITALIAN_WARS.id);
    await expect(lists.nth(1).getByTestId('polity-event-row').nth(0)).toHaveAttribute('data-id', MILAN_SPATIAL.smg);
    await expect(lists.nth(1).getByTestId('polity-event-row').nth(1)).toHaveAttribute('data-id', MILAN_SPATIAL.supper);
    // The sub-heading sits between the two lists, after the note.
    const heading = page.getByTestId('polity-events-spatial-heading');
    await expect(heading).toHaveText(catalogues[lang]['polity.related.spatial.heading']);
    expect(await heading.evaluate((el) => [el.tagName, el.previousElementSibling?.tagName, el.nextElementSibling?.tagName])).toEqual(['H5', 'UL', 'UL']);
    await expect(page.getByTestId('polity-events-spatial')).toHaveText(catalogues[lang]['polity.related.spatial']);
    // Heading levels: h2 panel, h3 polity name, h4 the list's disclosure, h5 this sub-heading. heading-order is a
    // moderate rule, which axePanel does not count, so it is checked here on its own.
    const { violations } = await new AxeBuilder({ page }).include('[data-testid="panel"]').analyze();
    expect(violations.filter((v) => v.id === 'heading-order').map((v) => v.id)).toEqual([]);
    await axePanel(page);
    await shot(page, info, `polity-related-mixed-milan-1500-${lang}`);
    expect(errors).toEqual([]);
  });
}

test('related (#58 PR 3): the keyboard reaches and opens every list and row; Escape gives focus back to the map', async ({ page }, info) => {
  await selectAt1500(page, info, 'en', WALLACHIA, [24.39, 44.63]);
  await page.getByTestId('polity-name').focus();
  const events = page.getByTestId('polity-events-toggle');
  for (let i = 0; i < 12 && !(await events.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(events).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(events).toHaveAttribute('aria-expanded', 'true');
  await expect(events).toBeFocused(); // opening does not move focus
  await expect(page.getByTestId('polity-event-row')).toHaveCount(50);
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('polity-event-row').first()).toBeFocused();
  // Space closes and opens again.
  await events.focus();
  await page.keyboard.press(' ');
  await expect(events).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('polity-event-row')).toHaveCount(0);
  await page.keyboard.press(' ');
  await expect(page.getByTestId('polity-event-row')).toHaveCount(50);
  // The places' toggle comes after the 50 rows and the note; a place row is reached by Tab and opened by Enter.
  const places = page.getByTestId('polity-places-toggle');
  await places.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('polity-place-row')).toHaveCount(12);
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('polity-place-row').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('polity')).toHaveCount(0);
  await expect(page.locator('.maplibregl-canvas')).toBeFocused();

  // Enter on a row opens its item with focus on the title; Back, reached by Shift+Tab, returns to the row.
  await selectAt1500(page, info, 'en', WALLACHIA, [24.39, 44.63]);
  await places.click();
  await page.getByTestId('polity-place-row').first().focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('event-title')).toHaveText(COTEANA.name);
  await expect(page.getByTestId('event-title')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByTestId('event-back')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator(`[data-testid="polity-place-row"][data-id="${COTEANA.place}"]`)).toBeFocused();
});

/** How long Back may take to follow a polity to its row at a moved date, sized for a loaded machine. */
const FOLLOW_MS = 15_000;

test('related (#58 PR 3): Back after the date moved follows the polity to its row then, or says it has none', async ({ page }, info) => {
  const errors = pageErrors(page);
  await selectAt1500(page, info, 'en', WALLACHIA, [24.39, 44.63]);
  await page.getByTestId('polity-events-toggle').click();
  await page.getByTestId('polity-event-row').first().click();
  await expect(page.getByTestId('event-title')).toHaveText(COTEANA.name);
  // 1530: Wallachia's row is now 1529–1539. Back selects the saved 1422–1528 row, and the map follows it.
  // The follow reads the shown archive's label rows and then loads the new row's list: on a loaded machine
  // that can take longer than the default 5 s, so the waits on what it shows get `FOLLOW_MS`.
  await setDate(page, '1530');
  await politiesAt(page, 1530);
  await page.getByTestId('event-back').click();
  await expect(page.getByTestId('polity-years')).toHaveText('1529 – 1539', { timeout: FOLLOW_MS });
  await expect(page.getByTestId('polity-events-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('polity-event-row').first()).toBeVisible({ timeout: FOLLOW_MS });
  await expect(page.getByTestId('polity-name')).toBeFocused(); // the row that opened the event is not in this row's list
  await shot(page, info, 'polity-related-back-moved-1530-en');

  // 1380: Wallachia has no row (its first starts in 1395). Back says so, as when the date moves.
  await page.getByTestId('polity-event-row').first().click();
  await expect(page.getByTestId('event-back')).toBeVisible();
  await setDate(page, '1380');
  await politiesAt(page, 1380);
  await page.getByTestId('event-back').click();
  await expect(page.getByTestId('polity-gone')).toHaveText(fill(en['polity.gone'], { name: WALLACHIA.n, year: '1380' }), { timeout: FOLLOW_MS });
  await shot(page, info, 'polity-related-back-gone-1380-en');
  expect(errors).toEqual([]);
});

test('related (#58 PR 3): a failed entity shard says "could not be loaded" with Retry; Retry loads the lists', async ({ page, context }, info) => {
  const errors = pageErrors(page);
  let failing = true;
  await context.route(`**/data/details/${shardKey(WALLACHIA.e)}.json`, (route) => (failing ? route.fulfill({ status: 500, body: 'boom' }) : route.fallback()));
  await selectAt1500(page, info, 'it', WALLACHIA, [24.39, 44.63]);
  await page.getByTestId('polity-events-toggle').click();
  await expect(page.getByTestId('polity-events-failed')).toHaveText(it['polity.related.failed']);
  await expect(page.getByTestId('polity-years')).toHaveText('1422 – 1528'); // the facts stay
  await axePanel(page);
  await shot(page, info, 'polity-related-failed-it');
  failing = false;
  await page.getByTestId('polity-events-retry').click();
  await expect(page.getByTestId('polity-event-row')).toHaveCount(50);
  await expect(page.getByTestId('polity-events-box')).toBeFocused(); // Retry went; focus stayed in the block
  expect(errors).toEqual([]);
});
