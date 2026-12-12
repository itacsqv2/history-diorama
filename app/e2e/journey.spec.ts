import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { shardKey } from '@diorama/schema';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { FALLBACK_MARKER, labelText } from '../src/map/style';
import { AGG, camera, FILL, grow, jump, LABEL, mapIdle, pageErrors, politiesAt, rendered, renderedKeys, rowsIn, serveReference, setDate, shot, shownLayer, TILE_FIELDS, type Box } from './map-helpers';

/**
 * PRODUCT.md primary journey with events, places and the modern reference (issues #10 and #64), in the
 * step numbers of design section 4: 1 the world at 1500, 2 Europe, 3 Italy, 4 Milan at city zoom, 5 Santa
 * Maria delle Grazie, 6 from 1450 to 1550 with the map fixed. Step 7, Meanwhile, is M3. Each step runs
 * in English and Italian on desktop and mobile, with screenshots in test-results/shots/. In Italian, each
 * step also checks that no English catalogue text is on the page (AC-30, issue #15).
 *
 * The events and places are the build's own (`app/public/data/`), with no route, so the spec runs on the
 * fixture build and on a full `npm run data` build alike. The steps read markers through
 * `window.__events` and drawn features through `window.__map`, never React state (TESTING.md).
 *
 * Step 4's modern reference is the SYNTHETIC archive `fixtures/raw/osm/milan.pmtiles` (#61), routed in:
 * invented streets, not OpenStreetMap data. No build publishes a real extract until the owner confirms the
 * licence handling. The screenshots of steps 4 to 6 show it, so their names start `SYNTHETIC-fixture-not-OSM_`.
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
const EUROPE_BOX: Box = { w: -10, s: 35, e: 40, n: 62 };
const ITALY_BOX: Box = { w: 6, s: 36, e: 19, n: 47.5 };
const MILAN_BOX: Box = { w: 9.1, s: 45.42, e: 9.26, n: 45.52 };
/** City zoom of step 4: the modern reference shows from zoom 10, place squares from zoom 11. */
const CITY_ZOOM = 13;
/**
 * Tolerance of the AC-4 comparison, in degrees. Tiles are clipped and simplified below zoom 7, and the
 * query box is the pixel box around the projected corners. So the rendered set must contain every row
 * that meets the box shrunk by this much, and nothing that misses the box grown by this much.
 */
const EDGE = 0.15;

// IDs of the build. Santa Maria delle Grazie, its construction (15th century) and The Last Supper (1490s)
// are acceptance items of every cut, so the fixture build and the full build both hold them.
const SMG = 'wd:Q244952';
const BUILT = 'wd:Q244952#P571';
const SUPPER = 'wd:Q128910';
const SMG_TITLE = { en: 'Santa Maria delle Grazie', it: 'chiesa di Santa Maria delle Grazie' } as const;
const SUPPER_TITLE = { en: 'The Last Supper', it: 'Ultima Cena' } as const;
const CENTURY = { en: '15th century', it: 'XV secolo' } as const;
const catalogues = { en, it } as const;
/** The synthetic reference archive is in view: name the screenshot so nobody takes it for OpenStreetMap. */
const SYNTHETIC = 'SYNTHETIC-fixture-not-OSM_';

async function northItaly(page: Page, year: number) {
  const fills = await rendered(page, [FILL], 'rk', NORTH_ITALY);
  const inner = rowsIn(year, grow(NORTH_ITALY, -EDGE)).filter((rk) => !rk.startsWith('('));
  const outer = rowsIn(year, grow(NORTH_ITALY, EDGE)).filter((rk) => !rk.startsWith('('));
  return { fills, inner, outer };
}

// --- Events, places and the reference, read through window.__events, __places, __reference and __map ---

type Marker = { id: string; lon: number; lat: number; hidden: number; placeId: string | null };
type EventsState = { seq: number; sent: number; query: { t: number; zoom: number } | null; markers: Marker[]; load: { index: string; ready: boolean; failed: boolean } | null };
type MapHandle = {
  queryRenderedFeatures(g: unknown, o: { layers: string[] }): { properties: Record<string, unknown>; geometry: { coordinates: [number, number] } }[];
  project(ll: [number, number]): { x: number; y: number };
  getStyle(): { layers: { id: string }[] };
};

/**
 * Waits until the newest event query has a settled, loaded reply for date `t` and zoom `zoom`, then for an
 * idle frame that draws it, and returns `window.__events`.
 */
async function eventsAt(page: Page, t: number, zoom: number): Promise<EventsState> {
  await page.waitForFunction(
    ([y, z]) => {
      const e = window.__events as unknown as EventsState | undefined;
      if (!e || !e.load || !e.query || e.seq !== e.sent) return false;
      return e.load.ready && !e.load.failed && e.query.t === y && Math.abs(e.query.zoom - z) < 1e-3;
    },
    [t, zoom] as const,
    { timeout: 30_000 },
  );
  await mapIdle(page);
  return page.evaluate(() => JSON.parse(JSON.stringify(window.__events)) as EventsState);
}

/** The distinct IDs drawn on a map layer, sorted. */
function drawnIds(page: Page, layer: string): Promise<string[]> {
  return page.evaluate((l) => [...new Set((window.__map as unknown as MapHandle).queryRenderedFeatures(undefined, { layers: [l] }).map((f) => String(f.properties.id)))].sort(), layer);
}

const ids = (markers: Marker[]) => [...new Set(markers.map((m) => m.id))].sort();
const inBox = (b: Box) => (m: Marker) => m.lon >= b.w && m.lon <= b.e && m.lat >= b.s && m.lat <= b.n;
const count = (markers: Marker[], b: Box) => markers.filter(inBox(b)).length;

/** Every marker of the reply is drawn as a dot, and nothing else is. */
async function expectDrawn(page: Page, state: EventsState): Promise<void> {
  expect(state.markers.length).toBeGreaterThan(0);
  expect(await drawnIds(page, 'event-dot')).toEqual(ids(state.markers));
}

/** Where Santa Maria delle Grazie stands: its own detail record. */
async function smgPoint(page: Page): Promise<[number, number]> {
  const doc = (await (await page.request.get(`/data/details/${shardKey(SMG)}.json`)).json()) as { records: { id: string; record: { point: { coordinates: [number, number] } } }[] };
  return doc.records.find((d) => d.id === SMG)!.record.point.coordinates;
}

/** Waits until the place layers are filtered to `year` and the map has drawn them. */
async function placesAt(page: Page, year: number): Promise<void> {
  await page.waitForFunction((y) => (window as unknown as { __places?: { year: number | null } }).__places?.year === y, year, { timeout: 30_000 });
  await mapIdle(page);
}

/** Clicks, or taps on the phone, the church's square once the map draws it. A square wins over its own events' dots (#58 M1). */
async function pickSmg(page: Page, info: TestInfo): Promise<void> {
  await expect.poll(() => drawnIds(page, 'place-square'), { timeout: 30_000 }).toContain(SMG);
  const { x, y } = await page.evaluate((p) => (window.__map as unknown as MapHandle).project(p), await smgPoint(page));
  const box = (await page.getByTestId('map-canvas').boundingBox())!;
  if (info.project.name === 'mobile') await page.touchscreen.tap(box.x + x, box.y + y);
  else await page.mouse.click(box.x + x, box.y + y);
}

/** The reference layers on the map, and how many features they draw. */
function referenceDrawn(page: Page): Promise<{ layers: number; features: number }> {
  return page.evaluate(() => {
    const map = window.__map as unknown as MapHandle;
    const layers = map.getStyle().layers.map((l) => l.id).filter((id) => id.startsWith('ref-'));
    return { layers: layers.length, features: layers.length ? map.queryRenderedFeatures(undefined, { layers }).length : 0 };
  });
}

for (const lang of ['en', 'it'] as const) {
  test.describe(`journey (${lang})`, () => {
    test(`steps 1 and 2: the world at 1500 shows real polities on stippled land and events; Europe shows more events (AC-1, AC-3, AC-5, AC-9) (${lang})`, async ({ page }, info) => {
      const errors = pageErrors(page);
      await page.goto(`/#lang=${lang}`);
      await mapIdle(page);
      await politiesAt(page, 1500);
      await expect(page.getByTestId('timeline-date')).toHaveText('1500');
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
      // World events at 1500, at most 14 on the widest view (AC-5, #115), each one drawn.
      const zoom0 = (await camera(page)).zoom;
      const world = await eventsAt(page, 1500, zoom0);
      expect(world.markers.length).toBeLessThanOrEqual(14);
      await expectDrawn(page, world);
      await noEnglish(page, lang);
      await shot(page, info, `journey-1-world-1500-${lang}`);
      console.log(`[journey ${info.project.name} ${lang}] world 1500: ${world.markers.length} markers`);

      // Step 2: Europe. More of its events show than the world view showed there; the date stays (AC-1).
      await jump(page, EUROPE.center, EUROPE.zoom);
      await expect(page.getByTestId('timeline-date')).toHaveText('1500');
      expect((await rendered(page, [LABEL], 'n')).length).toBeGreaterThan(5);
      const europe = await eventsAt(page, 1500, EUROPE.zoom);
      await expectDrawn(page, europe);
      expect(count(europe.markers, EUROPE_BOX)).toBeGreaterThan(count(world.markers, EUROPE_BOX));
      await noEnglish(page, lang);
      await shot(page, info, `journey-2-europe-1500-${lang}`);
      console.log(`[journey ${info.project.name} ${lang}] Europe 1500: ${count(europe.markers, EUROPE_BOX)} markers in Europe, ${count(world.markers, EUROPE_BOX)} on the world view`);
      expect(errors).toEqual([]);
    });

    test(`step 3: Italy at zoom 5.6 shows the Duchy of Milan, the Republic of Venice and more events (AC-3, AC-5) (${lang})`, async ({ page }, info) => {
      await page.goto(`/#lang=${lang}`);
      await mapIdle(page);
      await jump(page, EUROPE.center, EUROPE.zoom);
      const europe = await eventsAt(page, 1500, EUROPE.zoom);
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
      // Local events: more markers in Italy than the Europe view had there, each one drawn.
      const italy = await eventsAt(page, 1500, ITALY.zoom);
      await expectDrawn(page, italy);
      expect(count(italy.markers, ITALY_BOX)).toBeGreaterThan(count(europe.markers, ITALY_BOX));
      console.log(`[journey ${info.project.name} ${lang}] Italy 1500: ${count(italy.markers, ITALY_BOX)} markers in Italy, ${count(europe.markers, ITALY_BOX)} on the Europe view`);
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
      // The Kingdom of Hungary (wd:Q16056854) has no Italian label in the snapshot at 1500.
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

    test(`steps 4 to 6: Milan at zoom 13 with the reference, Santa Maria delle Grazie's place view, then 1450 to 1550 with the map fixed (AC-2, AC-5, AC-6, AC-18, AC-30) (${lang})`, async ({ page, context }, info) => {
      test.skip(info.project.name === 'desktop-gpu', 'the journey is proven on desktop and mobile; desktop-gpu runs the budgets');
      const errors = pageErrors(page);
      const reference = await serveReference(context);
      const c = catalogues[lang];
      const point = await smgPoint(page);
      // The Italy view's markers, to compare Milan's with.
      await page.goto(`/#t=1500&c=${ITALY.center.join(',')}&z=${ITALY.zoom}&lang=${lang}`);
      await mapIdle(page);
      const italy = await eventsAt(page, 1500, ITALY.zoom);

      // Step 4: Milan at city zoom, centred on the church.
      await jump(page, point, CITY_ZOOM);
      await politiesAt(page, 1500);
      await placesAt(page, 1500);
      await expect.poll(() => page.evaluate(() => {
        const r = (window as unknown as { __reference?: { state: string; shown: boolean } }).__reference;
        return r ? { state: r.state, shown: r.shown } : null;
      }), { timeout: 30_000 }).toEqual({ state: 'ready', shown: true });
      await mapIdle(page);
      const ref = await referenceDrawn(page);
      expect(ref.layers).toBeGreaterThan(0);
      expect(ref.features).toBeGreaterThan(0);
      expect(reference.tiles().length).toBeGreaterThan(0);
      await expect(page.getByTestId('attribution-reference')).toBeVisible();
      const milan = await eventsAt(page, 1500, CITY_ZOOM);
      await expectDrawn(page, milan);
      // The church's own events, at its point: its construction or The Last Supper (one may hold the other in its halo).
      const own = milan.markers.filter((m) => m.placeId === SMG);
      expect(own.length, JSON.stringify(milan.markers.map((m) => m.id))).toBeGreaterThan(0);
      for (const m of own) expect([BUILT, SUPPER]).toContain(m.id);
      expect(own.reduce((n, m) => n + 1 + m.hidden, 0)).toBeGreaterThanOrEqual(2);
      // More of Milan's events are disclosed, as markers or in their halos, than the Italy view showed there as markers.
      const disclosed = milan.markers.filter(inBox(MILAN_BOX)).reduce((n, m) => n + 1 + m.hidden, 0);
      expect(disclosed).toBeGreaterThan(count(italy.markers, MILAN_BOX));
      // Historical places: the church's square and name.
      expect(await drawnIds(page, 'place-square')).toContain(SMG);
      expect(await drawnIds(page, 'place-label')).toContain(SMG);
      console.log(`[journey ${info.project.name} ${lang}] Milan z13 1500: ${milan.markers.length} markers (${count(milan.markers, MILAN_BOX)} in Milan disclosing ${disclosed}, ${count(italy.markers, MILAN_BOX)} on the Italy view); ${ref.features} reference features`);
      await noEnglish(page, lang);
      await shot(page, info, `${SYNTHETIC}journey-4-milan-z13-1500-${lang}`);

      // Step 5: select Santa Maria delle Grazie. Its history, the works made there, the people, the sources.
      await pickSmg(page, info);
      await expect(page.getByTestId('event').locator('h2')).toHaveText(c['place.heading']);
      await expect(page.getByTestId('event-title')).toHaveText(SMG_TITLE[lang]);
      await expect(page.getByTestId('place-type')).toHaveText(c['place.type.religious-building']);
      const built = page.locator(`[data-testid="place-history-row"][data-id="${BUILT}"]`);
      const supper = page.locator(`[data-testid="place-history-row"][data-id="${SUPPER}"]`);
      await expect(built.getByTestId('place-history-when')).toHaveText(CENTURY[lang], { timeout: 30_000 });
      await expect(supper).toContainText(SUPPER_TITLE[lang]);
      await expect(page.getByTestId('place-people')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('place-people')).not.toContainText('wd:Q');
      const item = page.getByTestId('place-sources').getByRole('link').last();
      await expect(item).toHaveAttribute('href', 'https://www.wikidata.org/wiki/Q244952');
      await expect(page.getByTestId('timeline-date')).toHaveText('1500');
      // On the map, the selection ring is the place ring, at the church's point.
      await mapIdle(page);
      const ring = await page.evaluate(() =>
        (window.__map as unknown as MapHandle).queryRenderedFeatures(undefined, { layers: ['selected-item'] }).map((f) => ({ at: f.geometry.coordinates, place: f.properties.place === true })),
      );
      expect(ring.length).toBeGreaterThan(0);
      for (const f of ring) {
        expect(f.place).toBe(true);
        expect(f.at[0]).toBeCloseTo(point[0], 4);
        expect(f.at[1]).toBeCloseTo(point[1], 4);
      }
      // AC-30: axe's page-language rules hold in both languages.
      const { violations } = await new AxeBuilder({ page }).withRules(['html-has-lang', 'html-lang-valid', 'valid-lang']).analyze();
      expect(violations.map((v) => v.id)).toEqual([]);
      const before = await camera(page);
      await noEnglish(page, lang);
      await shot(page, info, `${SYNTHETIC}journey-5-place-view-1500-${lang}`);

      // Step 6: 1450 to 1550, the map fixed. The events follow the date; the place view stays open.
      const seen: Record<number, string[]> = {};
      for (const [text, year] of [['1450', 1450], ['1500', 1500], ['1525', 1525], ['1550', 1550]] as const) {
        await setDate(page, text);
        await politiesAt(page, year);
        const state = await eventsAt(page, year, before.zoom);
        const after = await camera(page);
        expect(Math.abs(after.lng - before.lng)).toBeLessThan(1e-6);
        expect(Math.abs(after.lat - before.lat)).toBeLessThan(1e-6);
        expect(Math.abs(after.zoom - before.zoom)).toBeLessThan(1e-6);
        await expect(page.getByTestId('event-title')).toHaveText(SMG_TITLE[lang]);
        seen[year] = ids(state.markers);
        if (year === 1450 || year === 1550) {
          await noEnglish(page, lang);
          await shot(page, info, `${SYNTHETIC}journey-6-milan-${year}-${lang}`);
        }
      }
      console.log(`[journey ${info.project.name} ${lang}] Milan z13 markers: ${Object.entries(seen).map(([y, m]) => `${y} ${m.length}`).join(', ')}`);
      expect(errors).toEqual([]);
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
