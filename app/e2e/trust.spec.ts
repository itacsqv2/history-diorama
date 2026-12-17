import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { shardKey } from '@diorama/schema';
import { format, precisionNote } from '@diorama/time';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { jump, mapIdle, pageErrors, politiesAt, shot } from './map-helpers';

/**
 * Issue #151 (PRD-TRU-01, PRD-TRU-02): the person view, and an audit that every kind of item reaches its
 * sources within two interactions. Runs on desktop and mobile on the real fixture build
 * (`npm run data:fixtures`); every record is the pipeline's own, read from the server the test runs
 * against. Screenshots go to test-results/shots/.
 *
 * An interaction is one click, or one tap on the phone, on the map or in the panel, or one scroll of
 * the phone's sheet to the sources. The audit counts every one the test makes from a map with nothing
 * selected, and asserts the exact count per kind and project (`EXPECTED`). Moving the camera to the item
 * is not counted. On the phone the event panel and the place view list their sources below the sheet's
 * fold, so they take one counted scroll (decision on #151); everywhere else the first source link must
 * be on screen as the panel opens, with no scroll.
 */

type Lang = 'en' | 'it';
const catalogues: Record<Lang, Record<string, string>> = { en, it };

const SMG_EVENT = 'wd:Q244952#P571'; // Santa Maria delle Grazie built: an event with people, in Milan
const SMG_PLACE = 'wd:Q244952';
const SUPPER = 'wd:Q128910'; // The Last Supper: its one person is Leonardo da Vinci
const LEONARDO = 'wd:Q762'; // dated to the day; died at Clos Lucé, a published place
const RUBLEV = 'wd:Q838'; // born in the 1360s: dated only to the decade
const EXCLUDED = 'wd:Q468883'; // the living person the pipeline excludes: no shard holds them
const ITALY: { center: [number, number]; zoom: number } = { center: [10.25, 45.25], zoom: 5.6 };
const MILAN_ROW = 'geo:11e481d4b5e5f4ae'; // the Duchy of Milan's 1500 row (polity.spec.ts)

/** The most interactions an item may take to show its sources (PRD-TRU-01). */
const MAX_INTERACTIONS = 2;

type Kind = 'event' | 'place' | 'polity' | 'person';

/** The exact interactions each kind takes to show its sources, per project. */
const EXPECTED: Record<string, Record<Kind, number>> = {
  desktop: { event: 1, place: 1, polity: 1, person: 2 },
  mobile: { event: 2, place: 2, polity: 1, person: 2 },
};

/** The kinds whose sources sit below the phone sheet's fold, so they take one counted scroll. */
const SCROLLED: Record<string, readonly Kind[]> = { desktop: [], mobile: ['event', 'place'] };

/** The person's events wait for the map's engine worker; 30 s covers its start and the 10 s lookup timeout. */
const LOOKUP_TIMEOUT = 30_000;

test.beforeEach(({ page: _page }, info) => {
  test.skip(info.project.name === 'desktop-gpu', 'the panels are proven on desktop and mobile; desktop-gpu runs the budgets');
});

type Dated = { value: number; precisionYears: number };
interface RealDetail {
  id: string;
  kind: string;
  record: {
    names?: Record<string, string>;
    personIds?: string[];
    birth?: Dated;
    death?: Dated;
    deathPlaceId?: string;
    geometry?: { coordinates: [number, number] };
    point?: { coordinates: [number, number] };
  };
  relatedEvents: { id: string; chunks: string[] }[];
}

/** A detail as the real build publishes it, or null when no shard holds it. */
async function maybeDetail(page: Page, id: string): Promise<RealDetail | null> {
  const doc = (await (await page.request.get(`/data/details/${shardKey(id)}.json`)).json()) as { records: RealDetail[] };
  return doc.records.find((d) => d.id === id) ?? null;
}

async function realDetail(page: Page, id: string): Promise<RealDetail> {
  const found = await maybeDetail(page, id);
  if (!found) throw new Error(`${id} is not in the real build`);
  return found;
}

/**
 * The value of `sel` in the page's hash, decoded, as it is now. The URL writer runs on a 150 ms timer that
 * fires late under load (#172), so poll this to wait for a selection to reach the hash.
 */
async function sel(page: Page): Promise<string | null> {
  const hash = await page.evaluate(() => window.location.hash);
  const part = hash.replace(/^#/, '').split('&').find((p) => p.startsWith('sel='));
  return part ? decodeURIComponent(part.slice(4)) : null;
}

async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include('[data-testid="panel"]').analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
}

/** Counts the reader's interactions: a click, or a tap on the phone. */
class Interactions {
  n = 0;
  private readonly page: Page;
  private readonly info: TestInfo;
  constructor(page: Page, info: TestInfo) {
    this.page = page;
    this.info = info;
  }
  private get touch(): boolean {
    return this.info.project.name === 'mobile';
  }
  /** On the map canvas at canvas pixel (x, y). Fails when the panel covers that point. */
  async onMap(x: number, y: number): Promise<void> {
    const box = (await this.page.getByTestId('map-canvas').boundingBox())!;
    const onCanvas = await this.page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.tagName === 'CANVAS', [box.x + x, box.y + y] as const);
    if (!onCanvas) throw new Error(`the map is covered at (${Math.round(x)}, ${Math.round(y)})`);
    this.n++;
    if (this.touch) await this.page.touchscreen.tap(box.x + x, box.y + y);
    else await this.page.mouse.click(box.x + x, box.y + y);
  }
  async on(target: Locator): Promise<void> {
    this.n++;
    if (this.touch) await target.tap();
    else await target.click();
  }
  /** One scroll of the panel that brings `target` on screen. */
  async scrollTo(target: Locator): Promise<void> {
    this.n++;
    await target.scrollIntoViewIfNeeded();
  }
}

type MapHandle = {
  project(ll: [number, number]): { x: number; y: number };
  getCanvas(): HTMLCanvasElement;
  queryRenderedFeatures(g: unknown, o: { layers: string[] }): { properties: Record<string, unknown> }[];
};
type Marker = { id: string; lon: number; lat: number };
type EventsState = { seq: number; sent: number; load: { index: string; ready: boolean; failed: boolean } | null; query: unknown; markers: Marker[] };

/** Canvas pixels of a lng/lat. */
function pixel(page: Page, ll: [number, number]): Promise<{ x: number; y: number }> {
  return page.evaluate((p) => (window.__map as unknown as MapHandle).project(p), ll);
}

/** The drawn markers with their canvas pixels, once the newest event query has its markers drawn. */
async function markers(page: Page): Promise<(Marker & { x: number; y: number })[]> {
  await page.waitForFunction(
    () => {
      const e = window.__events as unknown as EventsState | undefined;
      return !!e && !!e.load && !!e.query && e.seq === e.sent && e.load.index !== 'loading' && (e.load.ready || e.load.failed);
    },
    null,
    { timeout: 30_000 },
  );
  await mapIdle(page);
  return page.evaluate(() =>
    (window.__events as unknown as EventsState).markers.map((m) => ({ ...m, ...(window.__map as unknown as MapHandle).project([m.lon, m.lat]) })),
  );
}

/**
 * Opens the map at 1500 over Milan at zoom 10.9, where no place square is drawn, and clicks the marker
 * nearest the church: one interaction, which opens an event with people (#57 step 12).
 */
async function openMilanEvent(page: Page, act: Interactions, lang: Lang = 'en'): Promise<void> {
  const [lon, lat] = (await realDetail(page, SMG_EVENT)).record.geometry!.coordinates;
  await page.goto(`/#t=1500&s=200&c=${lon.toFixed(5)},${lat.toFixed(5)}&z=10.9&lang=${lang}`);
  await mapIdle(page);
  const at = await pixel(page, [lon, lat]);
  const near = (await markers(page)).map((m) => ({ m, d: Math.hypot(m.x - at.x, m.y - at.y) })).sort((a, b) => a.d - b.d)[0];
  expect(near, 'a marker is drawn on the church').toBeDefined();
  expect(near.d).toBeLessThan(4.2 + 4);
  await act.onMap(near.m.x, near.m.y);
  await expect(page.getByTestId('event-title')).toBeVisible();
  await expect.poll(() => sel(page), { timeout: 5_000 }).not.toBeNull();
  expect([SMG_EVENT, SUPPER]).toContain(await sel(page));
}

/**
 * The sources block is shown and links its Wikidata item or dataset over https, in a new tab. Its first
 * link is on screen as the panel opened; or, with `scroll`, it is off screen until one counted scroll
 * brings it on screen.
 */
async function expectSources(sources: Locator, scroll?: Interactions): Promise<void> {
  await expect(sources).toBeVisible();
  const links = sources.getByRole('link');
  await expect(links.first()).toBeVisible();
  if (scroll) {
    await expect(links.first(), 'the first source link is below the fold before the scroll').not.toBeInViewport();
    await scroll.scrollTo(links.first());
  }
  await expect(links.first(), scroll ? 'the first source link is on screen after one scroll' : 'the first source link is on screen without scrolling').toBeInViewport();
  for (const link of await links.all()) {
    await expect(link).toHaveAttribute('href', /^https:\/\/[^/]+/);
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  }
}

/** The counted scroll of `kind` on this project, if its sources sit below the fold. */
function scrollFor(info: TestInfo, kind: Kind, act: Interactions): Interactions | undefined {
  return SCROLLED[info.project.name]?.includes(kind) ? act : undefined;
}

function report(info: TestInfo, kind: Kind, n: number): void {
  console.log(`[trust ${info.project.name}] ${kind}: sources after ${n} interaction${n === 1 ? '' : 's'}`);
  expect(n, `${kind} reaches its sources within ${MAX_INTERACTIONS} interactions`).toBeLessThanOrEqual(MAX_INTERACTIONS);
  expect(n, `${kind} takes exactly the expected interactions on ${info.project.name}`).toBe(EXPECTED[info.project.name]?.[kind]);
}

test.describe('trust audit: every kind reaches its sources within two interactions (PRD-TRU-01)', () => {
  test('an event: one click on its marker, and on the phone one scroll', async ({ page }, info) => {
    const errors = pageErrors(page);
    const act = new Interactions(page, info);
    await openMilanEvent(page, act);
    await expectSources(page.getByTestId('event-sources'), scrollFor(info, 'event', act));
    // The event's own citation: its Wikidata item.
    const id = (await sel(page))!;
    await expect(page.getByTestId('event-sources').getByTestId('event-source-item').getByRole('link')).toHaveText(id.replace(/^wd:|#P\d+$/g, ''));
    report(info, 'event', act.n);
    expect(errors).toEqual([]);
  });

  test('a place: one click on its square, and on the phone one scroll', async ({ page }, info) => {
    const errors = pageErrors(page);
    const act = new Interactions(page, info);
    const point = (await realDetail(page, SMG_PLACE)).record.point!.coordinates;
    await page.goto(`/#t=1500&s=200&c=${point[0].toFixed(5)},${point[1].toFixed(5)}&z=12&lang=en`);
    await mapIdle(page);
    await expect
      .poll(() => page.evaluate(() => (window.__map as unknown as MapHandle).queryRenderedFeatures(undefined, { layers: ['place-square'] }).map((f) => String(f.properties.id))), { timeout: 30_000 })
      .toContain(SMG_PLACE);
    const { x, y } = await pixel(page, point);
    await act.onMap(x, y);
    await expect(page.getByTestId('event').locator('h2')).toHaveText(en['place.heading']);
    await expectSources(page.getByTestId('place-sources'), scrollFor(info, 'place', act));
    await expect(page.getByTestId('place-sources').getByRole('link').last()).toHaveText('Q244952');
    report(info, 'place', act.n);
    expect(errors).toEqual([]);
  });

  test('a polity: one click on its area', async ({ page }, info) => {
    const errors = pageErrors(page);
    const act = new Interactions(page, info);
    await page.goto('/#lang=en');
    await mapIdle(page);
    await jump(page, ITALY.center, ITALY.zoom);
    await politiesAt(page, 1500);
    const labels = (await (await page.request.get('/data/polities/era_1500_1800.labels.json')).json()) as {
      features: { properties: { id: string }; geometry: { coordinates: [number, number] } }[];
    };
    const label = labels.features.find((f) => f.properties.id === MILAN_ROW)!.geometry.coordinates;
    const { x, y } = await pixel(page, label);
    await act.onMap(x, y);
    await expect(page.getByTestId('polity-name')).toHaveText('Duchy of Milan');
    await expectSources(page.getByTestId('polity-source'), scrollFor(info, 'polity', act));
    await expect(page.getByTestId('polity-wikidata').getByRole('link')).toHaveText('Q153529');
    report(info, 'polity', act.n);
    expect(errors).toEqual([]);
  });

  test('a person: one click on an event marker, one on the person\'s name', async ({ page }, info) => {
    const errors = pageErrors(page);
    const act = new Interactions(page, info);
    await openMilanEvent(page, act);
    const person = page.getByTestId('event-people-button').first();
    await expect(person).toBeVisible();
    const id = (await person.getAttribute('data-id'))!;
    await act.on(person);
    await expect(page.getByTestId('event').locator('h2')).toHaveText(en['person.heading']);
    await expectSources(page.getByTestId('person-sources'), scrollFor(info, 'person', act));
    await expect(page.getByTestId('person-sources').getByRole('link').last()).toHaveText(id.replace(/^wd:/, ''));
    await expect.poll(() => sel(page), { timeout: 5_000 }).toBe(id);
    report(info, 'person', act.n);
    expect(errors).toEqual([]);
  });
});

for (const lang of ['en', 'it'] as const) {
  const c = catalogues[lang];

  test(`a person opens from an event, with dates at their precision, places, events and sources (${lang}, PRD-TRU-02)`, async ({ page }, info) => {
    const errors = pageErrors(page);
    const leonardo = await realDetail(page, LEONARDO);
    const birth = leonardo.record.birth!;
    const death = leonardo.record.death!;
    const closLuce = (await realDetail(page, leonardo.record.deathPlaceId!)).record.names!;
    // A link opens the event; that is not an interaction of the reader's.
    await page.goto(`/#t=1500&s=200&lang=${lang}&sel=${SUPPER}`);
    await expect(page.getByTestId('event-title')).toHaveText(lang === 'it' ? 'Ultima Cena' : 'The Last Supper');
    const button = page.getByTestId('event-people-button');
    await expect(button).toHaveCount(1);
    await expect(button).toHaveAttribute('data-id', LEONARDO);
    await expect(button).toHaveText('Leonardo da Vinci');
    if (info.project.name === 'mobile') await button.tap();
    else await button.click();

    // A panel selection: the person's name takes focus (#78).
    await expect(page.getByTestId('event').locator('h2')).toHaveText(c['person.heading']);
    await expect(page.getByTestId('event-title')).toHaveText(leonardo.record.names![lang] ?? leonardo.record.names!.en);
    await expect(page.getByTestId('event-title')).toBeFocused();
    await expect.poll(() => sel(page), { timeout: 5_000 }).toBe(LEONARDO);

    // Dates at the source's precision: the day, so no precision note.
    await expect(page.getByTestId('person-born-text')).toHaveText(format(birth.value, birth.precisionYears, lang));
    await expect(page.getByTestId('person-died-text')).toHaveText(format(death.value, death.precisionYears, lang));
    expect(precisionNote(birth.precisionYears, lang)).toBeNull();
    await expect(page.getByTestId('person-born-note')).toHaveCount(0);
    // Both dates were converted from Julian at day precision, so each names its original calendar (#164).
    await expect(page.getByTestId('person-born-calendar')).toHaveText(c['event.calendar.julian']);
    await expect(page.getByTestId('person-died-calendar')).toHaveText(c['event.calendar.julian']);
    await expect(page.getByTestId('person-died-place-button')).toHaveText(closLuce[lang] ?? closLuce.en);

    // Events: every event the detail lists, as buttons, The Last Supper among them.
    const rows = page.getByTestId('person-events-row');
    await expect(rows).toHaveCount(new Set(leonardo.relatedEvents.map((r) => r.id)).size, { timeout: LOOKUP_TIMEOUT });
    await expect(page.getByTestId('person-events').locator(`[data-id="${SUPPER}"]`)).toBeVisible();

    // Sources: the Wikidata item, and the src:wikidata record once sources.json has loaded.
    const sources = page.getByTestId('person-sources');
    await expectSources(sources);
    await expect(sources.getByRole('link').last()).toHaveText('Q762');
    await expect(sources.getByRole('link').last()).toHaveAttribute('href', 'https://www.wikidata.org/wiki/Q762');
    await expect(sources.getByRole('link')).toHaveCount(3); // the dataset, its licence and the item
    await expect(page.getByTestId('event').getByText(/wd:Q\d/)).toHaveCount(0); // names, never IDs
    await axe(page);
    await page.getByTestId('event-title').scrollIntoViewIfNeeded();
    await shot(page, info, `person-${lang}`);

    // The death place opens the place view; a row opens its event.
    const place = page.getByTestId('person-died-place-button');
    if (info.project.name === 'mobile') await place.tap();
    else await place.click();
    await expect(page.getByTestId('event').locator('h2')).toHaveText(c['place.heading']);
    await expect(page.getByTestId('event-title')).toHaveText(closLuce[lang] ?? closLuce.en);
    expect(errors).toEqual([]);
  });

  test(`a link opens a person; a coarse date shows its precision note (${lang})`, async ({ page }) => {
    const errors = pageErrors(page);
    const rublev = await realDetail(page, RUBLEV);
    const birth = rublev.record.birth!;
    await page.goto(`/#t=1400&s=200&lang=${lang}&sel=${RUBLEV}`);
    await expect(page.getByTestId('event').locator('h2')).toHaveText(c['person.heading']);
    await expect(page.getByTestId('person-born-text')).toHaveText(format(birth.value, birth.precisionYears, lang));
    const note = precisionNote(birth.precisionYears, lang);
    expect(note).not.toBeNull();
    await expect(page.getByTestId('person-born-note')).toHaveText(note!);
    await expect(page.getByTestId('person-events-row').first()).toBeVisible({ timeout: LOOKUP_TIMEOUT });
    await expect(page.getByTestId('person-sources').getByRole('link').last()).toHaveText('Q838');
    expect(errors).toEqual([]);
  });
}

test('the excluded living person is in no shard, and a link to them opens nothing', async ({ page }) => {
  expect(await maybeDetail(page, EXCLUDED)).toBeNull();
  await page.goto(`/#t=1500&s=200&lang=en&sel=${EXCLUDED}`);
  await expect(page.getByTestId('event-unresolved')).toBeVisible();
  await expect(page.getByTestId('person-sources')).toHaveCount(0);
});
