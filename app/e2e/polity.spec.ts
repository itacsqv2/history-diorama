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
    await expect(page.getByTestId('polity-name-text')).not.toHaveAttribute('lang', /.*/); // in the reader's language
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

test('in Italian a polity without an Italian label shows its English name, marked EN, with lang="en" (AC-32)', async ({ page }, info) => {
  await page.goto('/#lang=it');
  await mapIdle(page);
  const ll = await labelPoint(page, HUNGARY.id);
  await jump(page, ll, 5);
  await politiesAt(page, 1500);
  await pick(page, info, ll);
  const name = page.getByTestId('polity-name-text');
  await expect(name).toHaveAttribute('lang', 'en');
  await expect(name).toContainText(HUNGARY.n);
  await expect(page.getByTestId('polity-name-marker')).toHaveText('EN');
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
  let target: [number, number] | null = null;
  for (const v of row.polygons.flatMap((p) => p[0]).filter((_, i) => i % 7 === 0)) {
    const hit = await page.evaluate(
      ([ll, id]) => {
        const map = window.__map as unknown as MapHandle;
        const p = map.project(ll as [number, number]);
        const c = map.getCanvas();
        if (p.x < 40 || p.y < 80 || p.x > c.clientWidth - 40 || p.y > c.clientHeight - 40) return false;
        // The app picks the first aggregate within 4 px (AGG_HIT_PX in selection.ts); other groupings share outlines.
        return map.queryRenderedFeatures([[p.x - 4, p.y - 4], [p.x + 4, p.y + 4]], { layers: [id as string] })[0]?.properties.e === 'wd:Q12548';
      },
      [v, agg] as const,
    );
    if (hit) {
      target = v;
      break;
    }
  }
  expect(target, 'a vertex of the aggregate outline on screen').not.toBeNull();
  await pick(page, info, target!);
  await expect(page.getByTestId('polity-name')).toHaveText('(Holy Roman Empire)');
  await expect(page.getByTestId('polity-aggregate')).toHaveText(en['polity.aggregate']);
  await expect(page.getByTestId('polity-years')).toHaveText('1497 – 1501');
  const colour = await page.evaluate((id) => JSON.stringify((window.__map as unknown as MapHandle).getPaintProperty(id, 'line-color')), agg);
  expect(colour).toContain('wd:Q12548');
  await shot(page, info, 'polity-aggregate-hre-en');
});
