import AxeBuilder from '@axe-core/playwright';
import { chromium, expect, test, type Browser, type Page, type Request, type TestInfo } from '@playwright/test';
import { shardKey } from '@diorama/schema';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { FALLBACK_MARKER, labelText } from '../src/map/style';
import { axePanel, hashKey, listsFilled, onScreen, openPanel, regionCounts, replyLists, shownRows } from './lists-helpers';
import { AGG, camera, FILL, grow, jump, LABEL, mapIdle, pageErrors, politiesAt, rendered, renderedKeys, rowsIn, serveReference, setDate, shot, shownEra, shownLayer, TILE_FIELDS, type Box } from './map-helpers';

/**
 * PRODUCT.md primary journey with events, places and the modern reference (issues #10 and #64), in the
 * step numbers of design section 4: 1 the world at 1500, 2 Europe, 3 Italy, 4 Milan at city zoom, 5 Santa
 * Maria delle Grazie, 6 from 1450 to 1550 with the map fixed, 7 Meanwhile (#154), 8 search, 9 deep time at 270 Ma and back to 1500 (#205). Each step runs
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
 * The literal text of an ICU message: the text outside `{arguments}`, and the text of each branch of a
 * `{n, plural, …}` or `{x, select, …}` argument, with `#` removed. "{count, plural, one {# more} other
 * {# more}} here" gives "more" and "here".
 */
function icuFragments(message: string): string[] {
  const out: string[] = [];
  let i = 0;
  let buf = '';
  const flush = () => {
    if (buf.trim()) out.push(buf.trim());
    buf = '';
  };
  const text = (): void => {
    while (i < message.length && message[i] !== '}') {
      const ch = message[i];
      if (ch === '{') {
        flush();
        i++;
        argument();
      } else if (ch === '#') {
        flush();
        i++;
      } else {
        buf += ch;
        i++;
      }
    }
  };
  const upTo = (stops: string): void => {
    while (i < message.length && !stops.includes(message[i])) i++;
  };
  const argument = (): void => {
    upTo(',}');
    if (message[i++] === '}') return; // {name}
    upTo(',}');
    if (message[i++] === '}') return; // {n, number}
    for (;;) {
      while (i < message.length && /\s/.test(message[i])) i++;
      if (i >= message.length) return;
      if (message[i] === '}') {
        i++;
        return;
      }
      upTo('{'); // the branch key: one, other, =0, a select value
      i++;
      text();
      flush();
      i++; // the branch's closing brace
    }
  };
  text();
  flush();
  return out;
}

/** Whether `piece` is in `text` as whole words, ignoring case (Unicode letters and digits bound a word). */
function hasWords(text: string, piece: string): boolean {
  const escaped = piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu').test(text);
}

/**
 * The English catalogue text a page in Italian must not show: the literal fragments of each English
 * value (`icuFragments`). A fragment with fewer than 3 letters, the same as a fragment of the key's
 * Italian value, or found as words in any Italian value (a name such as "Wikidata") cannot tell the
 * languages apart and is left out.
 */
const ENGLISH_ONLY: string[] = (() => {
  const itCatalogue = it as Record<string, string>;
  const itValues = Object.values(itCatalogue);
  const pieces = Object.entries(en as Record<string, string>).flatMap(([k, v]) => {
    const itFragments = new Set(icuFragments(itCatalogue[k] ?? '').map((f) => f.toLowerCase()));
    return icuFragments(v).filter(
      (piece) => (piece.match(/\p{L}/gu) ?? []).length >= 3 && !itFragments.has(piece.toLowerCase()) && !itValues.some((iv) => hasWords(iv, piece)),
    );
  });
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
  // `innerText` applies `text-transform`, so the match ignores case.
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
  expect(ENGLISH_ONLY.filter((piece) => hasWords(text, piece))).toEqual([]);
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
type Query = { t: number; span: number; zoom: number; bbox: [number, number, number, number]; cap: { lon: number; lat: number; radius: number } | null };
type EventsState = {
  seq: number;
  sent: number;
  query: Query | null;
  focus: { start: number; end: number } | null;
  markers: Marker[];
  load: { index: string; ready: boolean; failed: boolean; chunks: { key: string; state: string }[] } | null;
};
type Built = { id: string; geometry: { type: string; coordinates: unknown }; interval: { start: number; end: number | null }; precisionYears: number; minZoom: number };
type MapHandle = {
  queryRenderedFeatures(g: unknown, o: { layers: string[] }): { properties: Record<string, unknown>; geometry: { coordinates: [number, number] } }[];
  project(ll: [number, number]): { x: number; y: number };
  getStyle(): { layers: { id: string }[] };
};

/**
 * Waits until the newest event query has a settled, loaded reply for date `t` and zoom `zoom`, and until
 * the map draws that reply's markers, and returns `window.__events`. Every marker is drawn as a dot (on
 * the flat map, nothing else is); no view holds more than 14 (AC-5, #115). A view holds at least one
 * marker unless `mayBeEmpty`: at city zoom a date may have none. On the globe at least `pixelShare` of the
 * markers must stand where the page's controls leave the map visible, so the pixel proof cannot pass empty.
 */
async function eventsAt(page: Page, t: number, zoom: number, opts: { mayBeEmpty?: boolean; pixelShare?: number } = {}): Promise<EventsState> {
  await page.waitForFunction(
    ([y, z]) => {
      const e = window.__events as unknown as EventsState | undefined;
      if (!e || !e.load || !e.query || e.seq !== e.sent) return false;
      return e.load.ready && !e.load.failed && e.query.t === y && Math.abs(e.query.zoom - z) < 1e-3;
    },
    [t, zoom] as const,
    { timeout: 30_000 },
  );
  // The reply is drawn once the event source has no load in flight, so the dots may trail it. On the
  // globe `queryRenderedFeatures` misses circles (events.spec.ts), so there the screenshot pixels are the
  // proof; on the flat map, and on the globe once it has turned flat at city zoom, the rendered features are.
  let state: EventsState | null = null;
  let problem = '';
  for (let attempt = 0; attempt < 20; attempt++) {
    await mapIdle(page);
    state = await page.evaluate(() => JSON.parse(JSON.stringify(window.__events)) as EventsState);
    const dots = await drawnIds(page, 'event-dot');
    if (JSON.stringify(dots) === JSON.stringify(ids(state.markers))) {
      problem = '';
      break;
    }
    const { checked, undrawn } = await undrawnDots(page, state.markers);
    if (state.query!.cap && undrawn.length === 0 && checked >= (opts.pixelShare ?? 0) * state.markers.length) {
      problem = '';
      break;
    }
    problem = `rendered dots ${JSON.stringify(dots)}; markers ${JSON.stringify(ids(state.markers))}; no dot pixel for ${JSON.stringify(undrawn)}; ${checked} points checked`;
    await page.waitForTimeout(500);
  }
  if (!opts.mayBeEmpty) expect(state!.markers.length).toBeGreaterThan(0);
  expect(state!.markers.length).toBeLessThanOrEqual(14);
  expect(problem).toBe('');
  return state!;
}

/**
 * The markers with no dark dot pixel at their projected point in a screenshot (as in events.spec.ts). The
 * dot is ink (#2b2621) with a 4.2 px radius, so a 3 × 3 CSS px square at its centre holds a pixel darker
 * than any map tone. A point the page covers with its own controls (the timeline, a panel) is left out;
 * `checked` counts the points looked at.
 */
async function undrawnDots(page: Page, markers: Marker[]): Promise<{ checked: number; undrawn: string[] }> {
  const points = await page.evaluate((ms) => {
    const map = window.__map as unknown as MapHandle & { getCanvas(): HTMLCanvasElement };
    const canvas = map.getCanvas();
    return ms
      .map((m) => ({ id: m.id, ...map.project([m.lon, m.lat]) }))
      .filter((p) => document.elementFromPoint(p.x + canvas.getBoundingClientRect().left, p.y + canvas.getBoundingClientRect().top) === canvas);
  }, markers);
  if (points.length === 0) return { checked: 0, undrawn: [] };
  const png = (await page.screenshot()).toString('base64');
  const viewport = page.viewportSize()!;
  // Decoded in a blank page, so the app's own content security policy plays no part.
  const blank = await page.context().newPage();
  try {
    const undrawn = await blank.evaluate(
      async ([data, pts, width]) => {
        const img = new Image();
        img.src = `data:image/png;base64,${data}`;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        const scale = img.width / width;
        const dark = (x: number, y: number) => {
          const px = ctx.getImageData(Math.round((x - 1) * scale), Math.round((y - 1) * scale), Math.max(1, Math.round(3 * scale)), Math.max(1, Math.round(3 * scale))).data;
          for (let i = 0; i < px.length; i += 4) if (px[i] + px[i + 1] + px[i + 2] < 3 * 70) return true;
          return false;
        };
        return pts.filter((p) => !dark(p.x, p.y)).map((p) => p.id);
      },
      [png, points, viewport.width] as const,
    );
    return { checked: points.length, undrawn };
  } finally {
    await blank.close();
  }
}

/** The distinct IDs drawn on a map layer, sorted. */
function drawnIds(page: Page, layer: string): Promise<string[]> {
  return page.evaluate((l) => [...new Set((window.__map as unknown as MapHandle).queryRenderedFeatures(undefined, { layers: [l] }).map((f) => String(f.properties.id)))].sort(), layer);
}

const ids = (markers: Marker[]) => [...new Set(markers.map((m) => m.id))].sort();
const inBox = (b: Box) => (m: Marker) => m.lon >= b.w && m.lon <= b.e && m.lat >= b.s && m.lat <= b.n;
const count = (markers: Marker[], b: Box) => markers.filter(inBox(b)).length;

/** The great-circle distance between two points, in degrees of arc. */
function arc(a: { lon: number; lat: number }, b: { lon: number; lat: number }): number {
  const r = Math.PI / 180;
  const cos = Math.sin(a.lat * r) * Math.sin(b.lat * r) + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lon - a.lon) * r);
  return Math.acos(Math.max(-1, Math.min(1, cos))) / r;
}

/**
 * The IDs of the events a reply discloses, as markers or in their halos, counted apart from the engine
 * from the chunks it loaded: a point inside the bbox (and the globe's cap), meeting the focus window
 * (half-open), dated to at most half the window, with `minZoom` at most the zoom.
 */
async function disclosedIds(page: Page, state: EventsState): Promise<string[]> {
  const q = state.query!;
  const focus = state.focus!;
  const [w, s, e, n] = q.bbox;
  expect(w < e).toBe(true);
  const out = new Set<string>();
  for (const chunk of state.load!.chunks) {
    const res = await page.request.get(`/data/events/${chunk.key}.json`);
    expect(res.status(), chunk.key).toBe(200);
    for (const ev of ((await res.json()) as { records: Built[] }).records) {
      if (ev.geometry.type !== 'Point') continue;
      const [lon, lat] = ev.geometry.coordinates as [number, number];
      const end = ev.interval.end ?? Infinity;
      if (lon < w || lon > e || lat < s || lat > n) continue;
      if (q.cap && arc(q.cap, { lon, lat }) > q.cap.radius) continue;
      if (ev.interval.start < focus.end && focus.start < end && ev.precisionYears <= q.span / 2 && ev.minZoom <= q.zoom) out.add(ev.id);
    }
  }
  return [...out].sort();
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
      await page.goto(`/#t=1500&lang=${lang}`);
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
      // World events at 1500, each one drawn, at most 14 (AC-5, #115).
      const zoom0 = (await camera(page)).zoom;
      const world = await eventsAt(page, 1500, zoom0, { pixelShare: 0.5 });
      await noEnglish(page, lang);
      await shot(page, info, `journey-1-world-1500-${lang}`);
      console.log(`[journey ${info.project.name} ${lang}] world 1500: ${world.markers.length} markers`);

      // Step 2: Europe. More of its events show than the world view showed there; the date stays (AC-1).
      await jump(page, EUROPE.center, EUROPE.zoom);
      await expect(page.getByTestId('timeline-date')).toHaveText('1500');
      expect((await rendered(page, [LABEL], 'n')).length).toBeGreaterThan(5);
      const europe = await eventsAt(page, 1500, EUROPE.zoom, { pixelShare: 0.5 });
      expect(count(europe.markers, EUROPE_BOX)).toBeGreaterThan(count(world.markers, EUROPE_BOX));
      await noEnglish(page, lang);
      await shot(page, info, `journey-2-europe-1500-${lang}`);
      console.log(`[journey ${info.project.name} ${lang}] Europe 1500: ${count(europe.markers, EUROPE_BOX)} markers in Europe, ${count(world.markers, EUROPE_BOX)} on the world view`);
      expect(errors).toEqual([]);
    });

    test(`step 3: Italy at zoom 5.6 shows the Duchy of Milan, the Republic of Venice and more events; the Duchy lists The Last Supper (AC-3, AC-5, #125) (${lang})`, async ({ page }, info) => {
      await page.goto(`/#t=1500&lang=${lang}`);
      await mapIdle(page);
      await jump(page, EUROPE.center, EUROPE.zoom);
      const europe = await eventsAt(page, 1500, EUROPE.zoom, { pixelShare: 0.5 });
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
      // The Duchy's related events include The Last Supper, an event inside its borders at 1500 (#125).
      await page.getByTestId('polity-events-toggle').click();
      const supperRow = page.locator(`[data-testid="polity-event-row"][data-id="${SUPPER}"]`);
      await expect(supperRow).toContainText(SUPPER_TITLE[lang], { timeout: 30_000 });
      await expect(page.getByTestId('polity-events-spatial')).toHaveText(catalogues[lang]['polity.related.spatial']);
      await noEnglish(page, lang);
      await shot(page, info, `journey-3-milan-related-1500-${lang}`);
    });

    test(`step 3b: a name without an Italian label is marked EN in Italian, never shown silently (design 3.10) (${lang})`, async ({ page }, info) => {
      // The Kingdom of Hungary (wd:Q16056854) has no Italian label in the snapshot at 1500.
      await page.goto(`/#t=1500&lang=${lang}`);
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
      // The world view's markers, to compare Milan's with (AC-5).
      await page.goto(`/#t=1500&lang=${lang}`);
      await mapIdle(page);
      const world = await eventsAt(page, 1500, (await camera(page)).zoom, { pixelShare: 0.5 });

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
      // AC-5: more markers inside Milan than the world view shows there.
      expect(count(milan.markers, MILAN_BOX)).toBeGreaterThan(count(world.markers, MILAN_BOX));
      // The halos: markers plus hidden events count every event the view discloses, and those include the
      // church's construction and The Last Supper. Both stand at the church, so one is its marker and the
      // other is in that marker's halo, or both are markers.
      const disclosed = await disclosedIds(page, milan);
      expect(disclosed).toEqual(expect.arrayContaining([BUILT, SUPPER]));
      expect(milan.markers.reduce((n, m) => n + 1 + m.hidden, 0)).toBe(disclosed.length);
      const own = milan.markers.filter((m) => m.placeId === SMG);
      expect(own.length, JSON.stringify(milan.markers.map((m) => m.id))).toBeGreaterThan(0);
      for (const m of own) expect(disclosed).toContain(m.id);
      const shownOwn = own.filter((m) => m.id === BUILT || m.id === SUPPER).length;
      expect(shownOwn + own.reduce((n, m) => n + m.hidden, 0)).toBeGreaterThanOrEqual(2);
      // Historical places: the church's square and name.
      expect(await drawnIds(page, 'place-square')).toContain(SMG);
      expect(await drawnIds(page, 'place-label')).toContain(SMG);
      console.log(`[journey ${info.project.name} ${lang}] Milan z13 1500: ${milan.markers.length} markers (${count(milan.markers, MILAN_BOX)} in Milan, ${count(world.markers, MILAN_BOX)} there on the world view; ${disclosed.length} disclosed); ${ref.features} reference features`);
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
        const state = await eventsAt(page, year, before.zoom, { mayBeEmpty: true });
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
      expect(seen[1450]).not.toEqual(seen[1550]);
      expect(errors).toEqual([]);
    });

    test(`step 6: North Italy follows the date and the map stays put (AC-2, AC-4) (${lang})`, async ({ page }, info) => {
      await page.goto(`/#t=1500&lang=${lang}`);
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

    test(`step 7: Meanwhile at 1500 is balanced, and a pick flies to the event and keeps the date (AC-2, AC-7, PRD-MWA-05) (${lang})`, async ({ page }, info) => {
      test.skip(info.project.name === 'desktop-gpu', 'the journey is proven on desktop and mobile; desktop-gpu runs the budgets');
      const errors = pageErrors(page);
      await page.goto(`/#t=1500&lang=${lang}`);
      await mapIdle(page);
      // Europe below zoom 3: "here" is the centre's macro-region, so most other regions lie beyond the view.
      await jump(page, [10, 48], 2.5);
      // The panel starts collapsed; its handle names the area, so the reader sees there is content (D4).
      await expect(page.getByTestId('panel-toggle')).toHaveAttribute('aria-expanded', 'false');
      await expect(page.getByTestId('panel-area')).toHaveText(lang === 'en' ? 'Europe' : 'Europa');
      await shot(page, info, `journey-7-collapsed-${lang}`);
      await openPanel(page);
      await listsFilled(page);
      const here = await shownRows(page, 'here');
      const meanwhile = await shownRows(page, 'meanwhile');
      expect(here.length).toBeLessThanOrEqual(10);
      expect(meanwhile.length).toBeLessThanOrEqual(10);
      for (const r of here) expect(r.region, r.id).toBe('europe');
      for (const r of meanwhile) expect(r.region, r.id).not.toBe('europe');
      // AC-7: no region holds more than 5 of the 10 rows, and several regions share the list.
      const counts = regionCounts(meanwhile);
      expect(Math.max(...Object.values(counts))).toBeLessThanOrEqual(5);
      expect(Object.keys(counts).length).toBeGreaterThan(1);
      await noEnglish(page, lang);
      await axePanel(page);
      await shot(page, info, `journey-7-meanwhile-1500-${lang}`);
      console.log(`[journey ${info.project.name} ${lang}] step 7: here ${here.length}, meanwhile ${meanwhile.length} over ${JSON.stringify(counts)}`);

      // Pick the first "meanwhile" row whose event is off screen or on the far side of the globe.
      const { meanwhile: wire } = await replyLists(page);
      let target: (typeof wire)[number] | undefined;
      for (const row of wire) if (!(await onScreen(page, row.lon, row.lat))) { target = row; break; }
      expect(target, 'a "meanwhile" event lies beyond the view').toBeDefined();
      const before = await camera(page);
      const t = await hashKey(page, 't');
      const s = await hashKey(page, 's');
      const date = await page.getByTestId('timeline-date').textContent();
      await page.locator(`[data-testid="list-row"][data-id="${target!.id}"]`).click();
      // The event opens as a panel selection: its title takes focus.
      await expect(page.getByTestId('event-title')).toBeFocused({ timeout: 30_000 });
      // The map eases there (PRD-MWA-05): the event is on screen once the camera rests.
      await expect.poll(async () => onScreen(page, target!.lon, target!.lat), { timeout: 15_000 }).toBe(true);
      await mapIdle(page);
      const after = await camera(page);
      expect(Math.hypot(after.lng - before.lng, after.lat - before.lat)).toBeGreaterThan(1);
      // AC-2 after the fly: the date and the window stay, and so does the zoom (D1).
      await page.waitForTimeout(400); // past the 150 ms URL writer
      expect(await hashKey(page, 't')).toBe(t);
      expect(await hashKey(page, 's')).toBe(s);
      await expect(page.getByTestId('timeline-date')).toHaveText(date ?? '');
      expect(Math.abs(after.zoom - before.zoom)).toBeLessThan(1e-6);
      await noEnglish(page, lang);
      await shot(page, info, `journey-7-after-fly-${lang}`);
      expect(errors).toEqual([]);
    });

    test(`step 8: search finds a place and a person, loads one bucket and keeps the zoom (PRD-SRC-01, PRD-SRC-02) (${lang})`, async ({ page }, info) => {
      test.skip(info.project.name === 'desktop-gpu', 'the journey is proven on desktop and mobile; desktop-gpu runs the budgets');
      const errors = pageErrors(page);
      const buckets: string[] = [];
      page.on('request', (r) => {
        const m = /\/data\/search\/([^/]+)\.json$/.exec(new URL(r.url()).pathname);
        if (m) buckets.push(m[1]);
      });
      await page.goto(`/#t=1500&lang=${lang}`);
      await mapIdle(page);
      await expect(page.getByTestId('timeline-date')).toHaveText('1500');
      const search = async () => {
        if (info.project.name === 'mobile') await page.getByTestId('search-toggle').click();
        const input = page.getByTestId('search-input');
        await expect(input).toBeVisible();
        return input;
      };

      // Focus alone loads nothing; the text decides the bucket.
      let input = await search();
      await input.focus();
      await page.waitForTimeout(300);
      expect(buckets, 'focus loads no search bucket').toEqual([]);
      await input.pressSequentially('santa maria delle', { delay: 30 });
      const place = page.locator(`[data-testid="search-option"][data-id="${SMG}"]`);
      await expect(place).toBeVisible();
      expect(buckets, 'one bucket for the whole phrase').toEqual(['s']);
      await expect(page.getByTestId('search-list')).toHaveAttribute('aria-busy', 'false');
      await noEnglish(page, lang);
      const { violations } = await new AxeBuilder({ page }).include('[data-testid="search"]').analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
      await shot(page, info, `journey-8-search-${lang}`);

      // The place: the date stays, the zoom stays, the point is on screen, the title takes focus.
      const before = await camera(page);
      await place.click();
      await expect(page.getByTestId('event-title')).toBeFocused({ timeout: 30_000 });
      await expect(page.getByTestId('event-title')).toContainText(SMG_TITLE[lang]);
      await expect.poll(() => onScreen(page, 9.1711, 45.4658), { timeout: 15_000 }).toBe(true);
      await mapIdle(page);
      expect(Math.abs((await camera(page)).zoom - before.zoom)).toBeLessThan(1e-6);
      await page.waitForTimeout(400); // past the 150 ms URL writer
      await expect(page.getByTestId('timeline-date')).toHaveText('1500');
      await noEnglish(page, lang);
      await shot(page, info, `journey-8-place-${lang}`);

      // The person: the date goes to the death year, and the title takes focus.
      input = await search();
      await input.fill('');
      await input.pressSequentially('leonardo da vinci', { delay: 30 });
      const person = page.locator('[data-testid="search-option"][data-id="wd:Q762"]');
      await expect(person).toBeVisible();
      await person.click();
      await expect(page.getByTestId('timeline-date')).toHaveText('1519', { timeout: 30_000 });
      await expect(page.getByTestId('event-title')).toBeFocused({ timeout: 30_000 });
      await mapIdle(page);
      await noEnglish(page, lang);
      await shot(page, info, `journey-8-person-${lang}`);
      console.log(`[journey ${info.project.name} ${lang}] step 8: buckets ${JSON.stringify(buckets)}`);
      expect(errors).toEqual([]);
    });

    test(`step 9: deep time at 270 Ma shows the reconstruction with its card, and 1500 brings the borders back (AC-13, PRD-DTM-02, PRD-DTM-04) (${lang})`, async ({ page }, info) => {
      test.skip(info.project.name === 'desktop-gpu', 'the journey is proven on desktop and mobile; desktop-gpu runs the budgets');
      const errors = pageErrors(page);
      await page.goto(`/#t=1500&lang=${lang}`);
      await mapIdle(page);
      await expect(page.getByTestId('timeline-date')).toHaveText('1500');
      const map = page.getByTestId('map-canvas');
      await expect(map).toHaveAttribute('data-renderer', 'political');
      const before = await camera(page);

      // The reader types the date: the same field as in history, only the renderer changes (PRD-DTM-04).
      const type = async (text: string) => {
        await page.getByTestId('timeline-date').click();
        const input = page.getByTestId('timeline-date-input');
        await input.fill(text);
        await input.press('Enter');
      };
      await type('270 Ma');
      await expect(page.getByTestId('timeline-date')).toHaveText(lang === 'en' ? '270 million years ago' : '270 milioni di anni fa');
      await expect(map).toHaveAttribute('data-renderer', 'paleogeography');
      // The card names the model and the age of the slice, and says these are not ancient shorelines.
      const note = page.getByTestId('paleo-note');
      await expect(note).toBeVisible();
      await expect(note).toContainText('Merdith et al. 2021');
      await expect(note).toContainText('270');
      await expect(note).toContainText(catalogues[lang]['map.paleo.kind']);
      await expect(page.getByTestId('attribution-data')).toHaveText(catalogues[lang]['attribution.paleo'].replace('{model}', 'Merdith et al. 2021'));
      await mapIdle(page);
      await noEnglish(page, lang);
      await shot(page, info, `journey-9-270Ma-${lang}`);

      // Back to 1500: the political map, no card, and the camera the reader left.
      await type('1500');
      // Typing a date moves the needle and keeps the window: the field calls only `setT` (Timeline.tsx, `DateField`
      // `onDone`), and design section 2 (Timeline) says the window is changed by the wheel, pinch or +/-, and that its width sets the
      // resolution label. After 270 Ma the window is wide, so the button reads "II millennio", not "1500"; the date
      // is in the link. Same rule as the typed-date cases in timeline.spec.ts, which start from a set window.
      await expect.poll(() => page.evaluate(() => /[#&]t=1500(&|$)/.test(window.location.hash))).toBe(true);
      await expect(map).toHaveAttribute('data-renderer', 'political');
      await expect(note).toHaveCount(0);
      await mapIdle(page);
      const after = await camera(page);
      expect(Math.abs(after.zoom - before.zoom)).toBeLessThan(1e-6);
      expect(Math.abs(after.lng - before.lng) + Math.abs(after.lat - before.lat)).toBeLessThan(1e-6);
      await expect.poll(() => shownEra(page)).not.toBeNull(); // a polity archive is drawn again
      await shot(page, info, `journey-9-back-1500-${lang}`);
      expect(errors).toEqual([]);
    });
  });
}

test('switching language relabels the map and keeps the date and the camera (AC-33)', async ({ page }) => {
  await page.goto('/#t=1500&lang=en');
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
 * border budgets (#17); first map and critical data are enforced on the full build only (#240). They run on `desktop-gpu`, the project budgets are measured on (TESTING.md).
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

  // First map and critical data (design 3.9, issue #240). The budget is read on a WARM browser process, at
  // 10 Mbit/s and 40 ms RTT, against a host that compresses text like Vercel (`serve-static.mjs --gzip`). A
  // fresh process pays for the GPU context and the first shader compile once, so the cold first map is
  // recorded next to it and never enforced. Critical data is the encoded wire bytes, headers included, of every
  // response that finished before the first map, requests from MapLibre's worker included (the basemap GeoJSON
  // comes that way).
  const FIRST_MAP_BUDGET_MS = 3000;
  const CRITICAL_BUDGET_KB = 1500;
  /** 10 Mbit/s in bytes per millisecond, for the throttling check on worker requests. */
  const THROTTLE_BYTES_PER_MS = 10e6 / 8 / 1000;

  /** Marks the first idle with a polity archive shown, as `performance.now()`, in `window.__firstMap`. */
  const watchFirstMap = () => {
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
  };
  const firstMapSeen = () => (window as unknown as { __firstMap?: number }).__firstMap !== undefined;

  interface Fetched {
    url: string;
    /** Encoded body plus request and response headers, as sent on the wire. */
    bytes: number;
    /** When the response ended, in epoch milliseconds, by the browser's clock (`request.timing()`). */
    end: number;
    /** From the first response byte to the last: what the throttle shapes. */
    transferMs: number;
  }
  interface FirstMapRun {
    firstMapMs: number;
    criticalKB: number;
    requests: number;
    /** Every counted response, largest first: path, KB. */
    largest: { path: string; kb: number }[];
    /** The event chunk files counted before the first map, and the keys of the chunks the loader holds as neighbours. */
    eventChunks: string[];
    neighbourKeys: string[];
    /** The basemap files counted before the first map, from the worker, with their transfer time and size. */
    basemap: { path: string; kb: number; transferMs: number }[];
  }

  /**
   * One load of the app against the gzip host, in its own context (an empty HTTP cache). The budget is defined for
   * the 1500 view (design 3.9), which is heavier than the opening one, so the link says `t=1500`.
   */
  async function firstMap(browser: Browser, throttled: boolean, warm: boolean): Promise<FirstMapRun> {
    const base = test.info().config.metadata.gzipUrl as string;
    if (warm) {
      // A throwaway load in a context of its own, closed before the measured one: the GPU process and its shader
      // cache stay warm, as for a returning visitor, and no HTTP cache carries over. It runs to the first map.
      const priming = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      try {
        const spare = await priming.newPage();
        await spare.addInitScript(watchFirstMap);
        await spare.goto(`${base}/#t=1500&lang=en`);
        await spare.waitForFunction(firstMapSeen, null, { timeout: 60_000 });
      } finally {
        await priming.close();
      }
    }
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const fetched: Promise<void>[] = [];
    const done: Fetched[] = [];
    // `context` sees the requests of the page and of its workers.
    const onFinished = (request: Request) => {
      fetched.push(
        (async () => {
          // A request that ends while the context closes has no sizes any more; it ended after the first map anyway.
          const [sizes, timing] = await Promise.all([request.sizes(), Promise.resolve(request.timing())]);
          done.push({
            url: request.url(),
            bytes: sizes.responseBodySize + sizes.responseHeadersSize + sizes.requestBodySize + sizes.requestHeadersSize,
            end: timing.startTime + timing.responseEnd,
            transferMs: timing.responseEnd - timing.responseStart,
          });
        })().catch(() => undefined),
      );
    };
    try {
      const page = await context.newPage();
      context.on('requestfinished', onFinished);
      if (throttled) {
        const cdp = await context.newCDPSession(page);
        await cdp.send('Network.enable');
        await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
        await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: THROTTLE_BYTES_PER_MS * 1000, uploadThroughput: THROTTLE_BYTES_PER_MS * 1000 });
      }
      await page.addInitScript(watchFirstMap);
      await page.goto(`${base}/#t=1500&lang=en`);
      await page.waitForFunction(firstMapSeen, null, { timeout: 60_000 });
      const { first, origin } = await page.evaluate(() => ({ first: (window as unknown as { __firstMap: number }).__firstMap, origin: performance.timeOrigin }));
      context.off('requestfinished', onFinished);
      await Promise.all(fetched);
      const cutoff = origin + first;
      const before = done.filter((f) => f.end <= cutoff);
      const path = (f: Fetched) => new URL(f.url).pathname;
      const neighbourKeys = await page.evaluate(() => {
        const load = (window as unknown as { __events?: { load: { chunks: { key: string; role: string }[] } | null } }).__events?.load;
        return (load?.chunks ?? []).filter((c) => c.role === 'neighbour').map((c) => c.key);
      });
      return {
        neighbourKeys,
        eventChunks: before.map(path).filter((p) => p.startsWith('/data/events/') && p !== '/data/events/index.json').map((p) => p.slice('/data/events/'.length, -'.json'.length)),
        firstMapMs: Math.round(first),
        criticalKB: Math.round(before.reduce((n, f) => n + f.bytes, 0) / 1000),
        requests: before.length,
        largest: [...before].sort((a, b) => b.bytes - a.bytes).slice(0, 6).map((f) => ({ path: path(f), kb: Math.round(f.bytes / 1000) })),
        basemap: before.filter((f) => /\/basemap\/.*\.geojson$/.test(f.url)).map((f) => ({ path: path(f), kb: Math.round(f.bytes / 1000), transferMs: Math.round(f.transferMs) })),
      };
    } finally {
      await context.close();
    }
  }

  /** True when the build serves the full snapshot output: no source carries the fixture-cut change code (issue #34). */
  async function servesFullData(page: Page): Promise<boolean> {
    const doc = (await (await page.request.get('/data/sources.json')).json()) as { records: { changes?: string[] }[] };
    return !doc.records.some((s) => s.changes?.includes('fixture_cut'));
  }

  /** The build measured, from its own events index: the fixture build and a full build differ by far. */
  async function buildLabel(page: Page): Promise<string> {
    const index = (await (await page.request.get('/data/events/index.json')).json()) as { records: { count: number }[] };
    return `${index.records.length} event chunks, ${index.records.reduce((n, r) => n + r.count, 0)} chunk records`;
  }

  /**
   * The basemap GeoJSON is fetched by MapLibre's worker: it must be among the counted responses. A world view
   * starts with the preview land alone; the full land, lakes and rivers load after the first map (#240).
   */
  function expectBasemapCounted(run: FirstMapRun) {
    expect(run.basemap.map((b) => b.path.split('/').pop()).sort(), 'worker requests are counted').toEqual(['land.lo.geojson']);
  }

  test('first map and critical data, warm process, 10 Mbit/s and 40 ms RTT, gzip host (budget on full data)', async ({ page, browser }) => {
    // The first load of the worker's browser still pays for the GPU process: it is run and dropped, so all three are warm.
    await firstMap(browser, true, true);
    const runs: FirstMapRun[] = [];
    for (let i = 0; i < 3; i++) runs.push(await firstMap(browser, true, true));
    const median = <K extends 'firstMapMs' | 'criticalKB'>(k: K) => runs.map((r) => r[k]).sort((a, b) => a - b)[1];
    const full = await servesFullData(page);
    report(`first map, warm, 10 Mbit/s, 40 ms, gzip (${await buildLabel(page)}), median of 3`, {
      firstMapMs: median('firstMapMs'),
      criticalKB: median('criticalKB'),
      runs: runs.map((r) => ({ firstMapMs: r.firstMapMs, criticalKB: r.criticalKB, requests: r.requests })),
      largest: runs[1].largest,
      basemap: runs[1].basemap,
    });
    for (const run of runs) expectBasemapCounted(run);
    // The race is gone, not just hidden: no neighbour chunk finished before the first map, in any run (#240).
    for (const run of runs) {
      expect(run.neighbourKeys.length, 'the 1500 world view has neighbour chunks to hold back').toBeGreaterThan(0);
      expect(run.eventChunks.filter((k) => run.neighbourKeys.includes(k)), 'neighbour chunks finished before the first map').toEqual([]);
    }
    // The neighbour event chunks wait for the first map, so the count does not depend on a race (#240): the three runs agree.
    const kb = runs.map((r) => r.criticalKB);
    if (full) expect(Math.max(...kb) - Math.min(...kb), `critical data is stable across runs: ${kb.join(', ')} KB`).toBeLessThanOrEqual(3);
    // The throttle must reach the worker: a file of `kb` KB cannot arrive faster than 10 Mbit/s allows.
    for (const b of runs[1].basemap) {
      expect(b.transferMs, `${b.path} is throttled: ${b.kb} KB in ${b.transferMs} ms`).toBeGreaterThan((b.kb * 1000 / THROTTLE_BYTES_PER_MS) * 0.6);
    }
    // The budgets are read on the full build. On fixtures this test measures and checks the counting only.
    test.info().annotations.push({ type: 'budget', description: full ? 'enforced (full build)' : 'not enforced: fixture build' });
    if (!full) return;
    expect(median('firstMapMs'), `first map under ${FIRST_MAP_BUDGET_MS} ms`).toBeLessThan(FIRST_MAP_BUDGET_MS);
    expect(median('criticalKB'), `critical data under ${CRITICAL_BUDGET_KB} KB`).toBeLessThan(CRITICAL_BUDGET_KB);
  });

  test('first map, cold process (GPU context and first shader compile), unthrottled: recorded, never enforced', async ({ page }) => {
    // Its own browser process, with the project's launch options: a new profile, so no shader cache.
    const fresh = await chromium.launch(test.info().project.use.launchOptions);
    let r;
    try {
      r = await firstMap(fresh, false, false);
    } finally {
      await fresh.close();
    }
    expectBasemapCounted(r);
    report(`first map, cold page, unthrottled, gzip (${await buildLabel(page)}), 1 run, information only`, { firstMapMs: r.firstMapMs, criticalKB: r.criticalKB, requests: r.requests });
  });
});
