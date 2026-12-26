import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { shardKey } from '@diorama/schema';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { mapIdle, pageErrors, politiesAt, setDate, shot, shownLayer } from './map-helpers';

/**
 * Issue #57, PR 1: open an event from a link. Runs on desktop and mobile, in English and Italian, on the
 * real fixture build (`npm run data:fixtures`): the event records and their detail shards are the
 * pipeline's own. Only the failure scenarios change what the server answers (a 500, an aborted chunk),
 * and the AC-25 `<b>` probe is a reserved `test:` record built here and never published (Q4).
 * PR 3 adds a click, a tap and Enter on a marker, and the ring at the selected event (steps 9, 11, 12).
 * Screenshots go to test-results/shots/.
 */

type Lang = 'en' | 'it';
const catalogues: Record<Lang, Record<string, string>> = { en, it };

const SMG = 'wd:Q244952#P571'; // Santa Maria delle Grazie built, 15th century (AC-6)
// A non-place item yields one event, `wd:<QID>`; only a place yields `wd:<QID>#P571` (#50, pipeline/events/records.py).
const SUPPER = 'wd:Q128910'; // The Last Supper (AC-6)
const SMARADAHANA = 'wd:Q4187393'; // English title only (AC-32)
const BASILICA = 'wd:Q12512#P571'; // an apostrophe in the English title (AC-25)
const ENCODED = (id: string) => id.replace('#', '%23');
const SMG_PLACE = 'wd:Q244952'; // the place of both AC-6 events
// The Last Supper's link values hold no other kept event, so its relatedEvents may be empty; the
// related-event scenarios use the Battle of Marignano, part of (P361) the War of the League of Cambrai.
const MARIGNANO = 'wd:Q330';
const NANKAIDO = 'noaa-eq:653'; // a NOAA-only earthquake, 1498 (#117)
const MEIO = 'wd:Q4549898'; // the Meiō earthquake of 1498, merged with NOAA 7383 (#52, #120)

interface RealDetail {
  id: string;
  record: { title?: Record<string, string>; placeId?: string; personIds?: string[]; entityIds?: string[] };
  relatedEvents: { id: string; chunks: string[] }[];
}

/** A detail as the real build publishes it, read from the server the test runs against. */
async function realDetail(page: Page, id: string): Promise<RealDetail> {
  const doc = (await (await page.request.get(`/data/details/${shardKey(id)}.json`)).json()) as { records: RealDetail[] };
  const found = doc.records.find((d) => d.id === id);
  if (!found) throw new Error(`${id} is not in the real build`);
  return found;
}

/**
 * The related events wait for the map's engine worker, which starts once the map has loaded, and the
 * client fails a lookup after 10 s with no answer (`LOOKUP_TIMEOUT_MS`); 30 s covers both.
 */
const RELATED_TIMEOUT = 30_000;

test.beforeEach(({ page: _page }, info) => {
  test.skip(info.project.name === 'desktop-gpu', 'the event panel is proven on desktop and mobile; desktop-gpu runs the budgets');
});

function fill(text: string, vars: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (_, k: string) => vars[k]);
}

/** The value of `name` in the page's hash, as written. */
async function key(page: Page, name: string): Promise<string | null> {
  const hash = await page.evaluate(() => window.location.hash);
  for (const part of hash.replace(/^#/, '').split('&')) if (part.startsWith(`${name}=`)) return part.slice(name.length + 1);
  return null;
}
const sel = (page: Page) => key(page, 'sel');

/**
 * Waits a fixed 400 ms, past the 150 ms URL writer: for example, for a check that a value already in the
 * hash stays there, or to let requests finish. To wait for a value the writer must still put there, poll
 * `sel` instead: under load the writer's timer fires
 * late (661–950 ms seen, #172), well past this wait.
 */
const settle = (page: Page) => page.waitForTimeout(400);

async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include('[data-testid="panel"]').analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
}

/** On the phone the panel is a bottom sheet: the title must be on screen, above the timeline. */
async function titleAboveTimeline(page: Page, info: TestInfo): Promise<void> {
  await expect(page.getByTestId('panel-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('event-title')).toBeInViewport();
  if (info.project.name !== 'mobile') return;
  const title = (await page.getByTestId('event-title').boundingBox())!;
  const timeline = (await page.getByTestId('timeline-area').boundingBox())!;
  expect(title.y + title.height).toBeLessThanOrEqual(timeline.y);
}

for (const lang of ['en', 'it'] as const) {
  const c = catalogues[lang];

  test(`a link opens Santa Maria delle Grazie built, with every field (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    await page.goto(`/#t=1500&s=200&lang=${lang}&sel=${ENCODED(SMG)}`);
    const panel = page.getByTestId('event');
    await expect(page.getByTestId('event-title')).toHaveText(lang === 'it' ? 'chiesa di Santa Maria delle Grazie' : 'Santa Maria delle Grazie');
    await expect(page.getByTestId('event-title-text')).not.toHaveAttribute('lang', /.*/);
    await expect(page.getByTestId('event-region')).toHaveText(c['region.europe']);
    await expect(page.getByTestId('event-domain')).not.toBeEmpty();
    await expect(page.getByTestId('event-when-text')).toHaveText(lang === 'it' ? 'XV secolo' : '15th century');
    await expect(page.getByTestId('event-when-note')).toHaveText(lang === 'it' ? 'datato solo al secolo' : 'dated only to the century');
    await expect(page.getByTestId('event-verification').locator('.verification-mark')).toHaveCount(1);
    const item = page.getByTestId('event-source-item').getByRole('link');
    await expect(item).toHaveText('Q244952');
    await expect(item).toHaveAttribute('href', 'https://www.wikidata.org/wiki/Q244952');
    // Every link in the panel is https, opens a new tab, and carries rel (design 3.11). Until sources.json
    // loads, a source line shows its raw key (`src:wikidata`) and only the item is a link, so wait for the
    // dataset's own links before taking the list.
    await expect(panel.getByTestId('event-sources')).not.toContainText('src:');
    const links = await panel.getByRole('link').all();
    expect(links.length).toBeGreaterThan(1);
    for (const link of links) {
      await expect(link).toHaveAttribute('href', /^https:\/\/[^/]+/);
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      await expect(link).toHaveAttribute('target', '_blank');
    }
    await expect(page.getByTestId('polity-announcer')).toHaveText(fill(c['polity.announce.selected'], { name: await page.getByTestId('event-title').innerText() }));
    await titleAboveTimeline(page, info);
    await settle(page);
    expect(await sel(page)).toBe(ENCODED(SMG));
    await axe(page);
    await shot(page, info, `event-smg-${lang}`);

    // The Clear button clears the selection, removes sel, and returns focus to the map once it is there.
    await mapIdle(page);
    await page.getByTestId('event-clear').click();
    await expect(panel).toHaveCount(0);
    await expect(page.locator('.maplibregl-canvas')).toBeFocused();
    await expect.poll(() => sel(page), { timeout: 5_000 }).toBeNull();
    expect(errors).toEqual([]);
  });

  test(`a link opens The Last Supper, wd:Q128910, with its original calendar (${lang})`, async ({ page }, info) => {
    await page.goto(`/#t=1500&s=200&lang=${lang}&sel=${ENCODED(SUPPER)}`);
    await expect(page.getByTestId('event-title')).toHaveText(lang === 'it' ? 'Ultima Cena' : 'The Last Supper');
    await expect(page.getByTestId('event-when-text')).toHaveText(lang === 'it' ? '1490–1499' : '1490s');
    await expect(page.getByTestId('event-calendar')).toHaveText(c['event.calendar.julian']);
    // #57 PR 2: the place by its name, the people and polities by name, the related events as buttons.
    await expect(page.getByTestId('event-place')).toHaveText(lang === 'it' ? 'chiesa di Santa Maria delle Grazie' : 'Santa Maria delle Grazie');
    const real = await realDetail(page, SUPPER);
    for (const [ids, testId] of [[real.record.personIds ?? [], 'event-people'], [real.record.entityIds ?? [], 'event-polities']] as const) {
      if (ids.length === 0) await expect(page.getByTestId(testId)).toHaveCount(0);
      else await expect(page.getByTestId(testId).locator('li')).toHaveCount(Math.min(ids.length, 12) + (ids.length > 12 ? 1 : 0));
    }
    await expect(page.getByTestId('event').getByText(/wd:Q\d/)).toHaveCount(0); // a name, never an ID
    if (real.relatedEvents.length === 0) await expect(page.getByTestId('event-related')).toHaveCount(0);
    else await expect(page.getByTestId('event-related-button')).toHaveCount(real.relatedEvents.length, { timeout: RELATED_TIMEOUT });
    await axe(page);
    await shot(page, info, `event-supper-${lang}`);
  });

  test(`an earthquake shows its NOAA magnitude and deaths, "unknown" for a missing one (#120, ${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    await page.goto(`/#t=1498&s=200&lang=${lang}&sel=${MEIO}`);
    await expect(page.getByTestId('event-title')).toHaveText(lang === 'it' ? 'terremoto di Nankai del 1498' : '1498 Meiō earthquake');
    const line = page.getByTestId('event-earthquake');
    // Intl.NumberFormat: Italian groups only from five digits, so 5000 stays ungrouped.
    await expect(line).toHaveText(lang === 'it' ? 'Magnitudo 8,3 · 5000 morti' : 'Magnitude 8.3 · 5,000 deaths');
    await expect(page.getByTestId('event').locator('dt', { hasText: c['event.earthquake'] })).toHaveCount(1);
    await titleAboveTimeline(page, info);
    await mapIdle(page);
    await axe(page);
    await shot(page, info, `event-earthquake-${lang}`);

    await page.evaluate((id) => (window.location.hash = `#t=1498&s=200&lang=${document.documentElement.lang}&sel=${id}`), NANKAIDO);
    await expect(page.getByTestId('event-title-text')).toHaveText('Japan: Nankaido');
    await expect(line).toHaveText(lang === 'it' ? 'Magnitudo 7,5 · numero di morti sconosciuto' : 'Magnitude 7.5 · deaths unknown');

    // An event that is not a NOAA earthquake has no row.
    await page.evaluate((id) => (window.location.hash = `#t=1500&s=200&lang=${document.documentElement.lang}&sel=${id}`), SUPPER);
    await expect(page.getByTestId('event-title')).toHaveText(lang === 'it' ? 'Ultima Cena' : 'The Last Supper');
    await expect(line).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('an English-only title is marked for an Italian reader (AC-32)', async ({ page }, info) => {
  await page.goto(`/#t=1130&s=200&lang=it&sel=${ENCODED(SMARADAHANA)}`);
  await expect(page.getByTestId('event-title-text')).toHaveText('Smaradahana');
  await expect(page.getByTestId('event-title-text')).toHaveAttribute('lang', 'en');
  await expect(page.getByTestId('event-title-marker')).toHaveText('EN');
  await axe(page);
  await shot(page, info, 'event-fallback-it');
});

test('a NOAA earthquake shows its re-cased title, not the raw upper-case place name (#117)', async ({ page }, info) => {
  // NOAA 653's locationName is "JAPAN:  NANKAIDO"; the pipeline changes only its case and spacing.
  await page.goto(`/#t=1498&s=200&lang=en&sel=${NANKAIDO}`);
  await expect(page.getByTestId('event-title-text')).toHaveText('Japan: Nankaido');
  await titleAboveTimeline(page, info);
  await mapIdle(page);
  await shot(page, info, 'event-noaa-title');
});

test('an apostrophe and markup in a title are shown as text (AC-25)', async ({ page, context }, info) => {
  await page.goto(`/#t=1506&s=200&lang=en&sel=${ENCODED(BASILICA)}`);
  await expect(page.getByTestId('event-title')).toHaveText("St. Peter's Basilica");

  // The probe: a reserved `test:` record added to its shard here only (Q4). No published record holds markup.
  const PROBE = 'test:ac25-probe';
  const key = shardKey(PROBE);
  const real = await (await page.request.get(`/data/details/${key}.json`)).json();
  const basilica = (await (await page.request.get(`/data/details/${shardKey(BASILICA)}.json`)).json()).records.find((d: { id: string }) => d.id === BASILICA);
  const probe = { ...basilica, id: PROBE, record: { ...basilica.record, id: PROBE, title: { en: 'Probe <b>bold</b> <img src=x>' } } };
  await context.route(`**/data/details/${key}.json`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...real, records: [...real.records, probe] }) }),
  );
  await page.evaluate((id) => (window.location.hash = `#t=1506&s=200&lang=en&sel=${id}`), PROBE);
  const title = page.getByTestId('event-title');
  await expect(title).toHaveText('Probe <b>bold</b> <img src=x>');
  expect(await page.getByTestId('event').evaluate((el) => el.querySelectorAll('b, img').length)).toBe(0);
  await shot(page, info, 'event-ac25-probe');
});

test('a link at another era opens the event from its shard with every chunk aborted (AC-12)', async ({ page, context }, info) => {
  const requests: string[] = [];
  await context.route('**/data/events/**', (route) => route.abort());
  page.on('request', (r) => requests.push(new URL(r.url()).pathname));
  await page.goto(`/#t=1800&s=200&c=-60,-20&z=3.5&lang=en&sel=${ENCODED(SMG)}`);
  await expect(page.getByTestId('event-title')).toHaveText('Santa Maria delle Grazie');
  await expect(page.getByTestId('event-when-text')).toHaveText('15th century');
  expect(requests).toContain(`/data/details/${shardKey(SMG)}.json`);
  await settle(page);
  expect(await sel(page)).toBe(ENCODED(SMG));
  // Restoring moves neither the camera nor the date: the link's own win (INV-1).
  expect(await key(page, 'c')).toBe('-60,-20');
  expect(await key(page, 'z')).toBe('3.5');
  await expect(page.getByTestId('timeline-date')).toHaveText('1800'); // the link's date wins
  await shot(page, info, 'event-other-era');
});

test('an ID not in the data is dropped with a note, and sel is removed (AC-12)', async ({ page }, info) => {
  const missing = 'wd:Q244952#P999';
  await page.goto(`/#t=1500&lang=en&sel=${ENCODED(missing)}`);
  await expect(page.getByTestId('event-unresolved')).toHaveText(fill(en['event.unresolved'], { id: missing }));
  await expect(page.getByTestId('panel-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(() => sel(page), { timeout: 5_000 }).toBeNull();
  await shot(page, info, 'event-unknown');
});

test('a link that writes the colon of sel as %3A selects the event, and the address gets the colon back (#370)', async ({ page }) => {
  await page.goto(`/#t=1500&s=200&lang=en&sel=${ENCODED(SMG).replace(':', '%3A')}`);
  await expect(page.getByTestId('event-title')).toHaveText('Santa Maria delle Grazie');
  await expect.poll(() => sel(page), { timeout: 5_000 }).toBe(ENCODED(SMG));
});

test('a failed shard shows the load notice and keeps sel; Retry loads it', async ({ page, context }, info) => {
  let failing = true;
  await context.route(`**/data/details/${shardKey(SMG)}.json`, (route) => (failing ? route.fulfill({ status: 500, body: 'boom' }) : route.fallback()));
  await page.goto(`/#t=1500&lang=it&sel=${ENCODED(SMG)}`);
  await expect(page.getByTestId('event-failed')).toHaveText(it['event.failed']);
  await settle(page);
  expect(await sel(page)).toBe(ENCODED(SMG));
  await shot(page, info, 'event-failed-it');
  failing = false;
  await page.getByTestId('event-retry').click();
  await expect(page.getByTestId('event-title')).toHaveText('chiesa di Santa Maria delle Grazie');
  await expect(page.getByTestId('event-title')).toBeFocused(); // the button went; focus did not drop to the page
  expect(await sel(page)).toBe(ENCODED(SMG));

});

// Step 8 (#57 PR 4, #69): the fixture build's redirects.json holds the recorded pair
// wd:Q25487388 -> wd:Q273348, the Italian Wars (AC-23), a published fixture event.
const MERGED_EVENT = 'wd:Q25487388';
const ITALIAN_WARS = 'wd:Q273348';

for (const lang of ['en', 'it'] as const) {
  test(`step 8: a link with a merged event ID opens its target and rewrites sel (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    const requests: string[] = [];
    page.on('request', (r) => requests.push(new URL(r.url()).pathname));
    await page.goto(`/#t=1500&s=200&lang=${lang}&sel=${MERGED_EVENT}`);
    const title = (await realDetail(page, ITALIAN_WARS)).record.title ?? {};
    await expect(page.getByTestId('event-title')).toHaveText(title[lang] ?? title.en);
    await expect(page.getByTestId('event-when-text')).toHaveText('1494 – 1559');
    await expect(page.getByTestId('event-unresolved')).toHaveCount(0);
    await titleAboveTimeline(page, info);
    await expect.poll(() => sel(page), { timeout: 5_000 }).toBe(ITALIAN_WARS);
    expect(requests).toContain('/data/redirects.json');
    // The merged ID's own shard is never asked for: the map resolves it first.
    if (shardKey(MERGED_EVENT) !== shardKey(ITALIAN_WARS)) expect(requests).not.toContain(`/data/details/${shardKey(MERGED_EVENT)}.json`);
    await shot(page, info, `event-merged-${lang}`);
    expect(errors).toEqual([]);
  });
}

// #118: the fixture build merges NOAA row 7383 into the 1498 Meiō earthquake (AC-26), so the old
// `noaa-eq:7383` link follows the map to the Wikidata event.
const MERGED_NOAA = 'noaa-eq:7383';

test('step 8: a link with a merged NOAA ID opens the Wikidata earthquake and rewrites sel (#118)', async ({ page }, info) => {
  const errors = pageErrors(page);
  const requests: string[] = [];
  page.on('request', (r) => requests.push(new URL(r.url()).pathname));
  await page.goto(`/#t=1498&s=200&lang=en&sel=${MERGED_NOAA}`);
  const title = (await realDetail(page, MEIO)).record.title ?? {};
  await expect(page.getByTestId('event-title')).toHaveText(title.en);
  await expect(page.getByTestId('event-unresolved')).toHaveCount(0);
  await titleAboveTimeline(page, info);
  await expect.poll(() => sel(page), { timeout: 5_000 }).toBe(MEIO);
  expect(requests).toContain('/data/redirects.json');
  // The NOAA ID's own shard (ef) is never asked for: the map resolves it first to Meiō's (d2).
  expect(requests).not.toContain(`/data/details/${shardKey(MERGED_NOAA)}.json`);
  await shot(page, info, 'event-merged-noaa');
  expect(errors).toEqual([]);
});

test('step 8: with redirects.json failing, a merged event ID shows the load notice with Retry, and Retry recovers', async ({ page, context }, info) => {
  let failing = true;
  await context.route('**/data/redirects.json', (route) => (failing ? route.fulfill({ status: 500, body: 'boom' }) : route.fallback()));
  await page.goto(`/#t=1500&s=200&lang=en&sel=${MERGED_EVENT}`);
  // Tried as written, the merged ID is not in its shard: that miss is not proven, so it is a failed load.
  await expect(page.getByTestId('event-failed')).toHaveText(en['event.failed']);
  await expect(page.getByTestId('event-unresolved')).toHaveCount(0);
  await settle(page);
  expect(await sel(page)).toBe(MERGED_EVENT);
  await shot(page, info, 'event-merged-failed');
  failing = false;
  await page.getByTestId('event-retry').click();
  const title = (await realDetail(page, ITALIAN_WARS)).record.title ?? {};
  await expect(page.getByTestId('event-title')).toHaveText(title.en);
  await expect(page.getByTestId('event-title')).toBeFocused();
  // The hash follows within one writer interval (150 ms) once the page's main thread is free; right after
  // Retry it can be busy for most of a second, so wait for the write instead of a fixed settle.
  await expect.poll(() => sel(page), { timeout: 5_000 }).toBe(ITALIAN_WARS);
});

test('Escape clears the failure notice and the unknown-ID note, and returns focus to the map', async ({ page, context }) => {
  await context.route(`**/data/details/${shardKey(SMG)}.json`, (route) => route.fulfill({ status: 500, body: 'boom' }));
  await page.goto(`/#t=1500&lang=en&sel=${ENCODED(SMG)}`);
  await mapIdle(page);
  await page.getByTestId('event-retry').focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('event')).toHaveCount(0);
  await expect(page.locator('.maplibregl-canvas')).toBeFocused();
  await expect.poll(() => sel(page), { timeout: 5_000 }).toBeNull();

  await page.evaluate(() => (window.location.hash = '#t=1500&lang=en&sel=wd:Q244952%23P999'));
  await page.getByTestId('event-unresolved').focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('event')).toHaveCount(0);
});

test('a failed event chunk shows the notice in the panel and leaves the page; Retry loads it', async ({ page, context }, info) => {
  const errors = pageErrors(page);
  let blocked = false;
  await context.route('**/assets/*.js', (route) => (blocked ? route.abort() : route.fallback()));
  await page.goto('/#t=1500&s=200&lang=en');
  await mapIdle(page);
  blocked = true; // as after a deploy replaced the chunk, or offline
  await page.evaluate((s) => (window.location.hash = `#t=1500&s=200&lang=en&sel=${s}`), ENCODED(SMG));
  await expect(page.getByTestId('event-failed')).toHaveText(en['event.failed']);
  await expect(page.getByTestId('timeline-area')).toBeVisible();
  await expect(page.getByTestId('map-area')).toBeVisible();
  await expect(page.getByTestId('panel-toggle')).toBeVisible();
  await shot(page, info, 'event-chunk-failed');
  // Escape clears the notice, as in the panel, and gives focus back to the map.
  await page.getByTestId('event-retry').focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('event-slot-failed')).toHaveCount(0);
  await expect(page.locator('.maplibregl-canvas')).toBeFocused();
  // The next selection tries a fresh import; the chunk still fails, so the notice comes back.
  await page.evaluate((s) => (window.location.hash = `#t=1500&s=200&lang=en&sel=${s}`), ENCODED(SUPPER));
  await expect(page.getByTestId('event-failed')).toHaveText(en['event.failed']);
  blocked = false;
  await page.getByTestId('event-retry').click();
  await expect(page.getByTestId('event-title')).toHaveText('The Last Supper');
  expect(errors).toEqual([]);
});

test('a polity and an event replace each other, by link and by hand edit (Q2)', async ({ page }, info) => {
  const errors = pageErrors(page);
  // A one-part sel naming a polity entity opens it as a polity link; the date wins.
  await page.goto('/#t=1500&s=100&c=10.25,45.25&z=5.6&lang=en&sel=wd:Q153529');
  await mapIdle(page);
  await expect(page.getByTestId('polity-name')).toHaveText('Duchy of Milan');
  await expect(page.getByTestId('event')).toHaveCount(0);
  await expect.poll(() => sel(page), { timeout: 5_000 }).toBe('wd:Q153529,1500');

  await page.evaluate((s) => (window.location.hash = `#t=1500&s=100&c=10.25,45.25&z=5.6&lang=en&sel=${s}`), ENCODED(SMG));
  await expect(page.getByTestId('event-title')).toHaveText('Santa Maria delle Grazie');
  await expect(page.getByTestId('polity-name')).toHaveCount(0);
  await expect(page.getByTestId('polity-announcer')).toHaveText(fill(en['polity.announce.selected'], { name: 'Santa Maria delle Grazie' }));
  await shot(page, info, 'event-replaces-polity');

  await page.evaluate(() => (window.location.hash = '#t=1500&s=100&c=10.25,45.25&z=5.6&lang=en&sel=wd:Q153529,1500'));
  await expect(page.getByTestId('polity-name')).toHaveText('Duchy of Milan');
  await expect(page.getByTestId('event')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('the shard requests and bytes for The Last Supper are recorded (plan risk 10)', async ({ page }, info) => {
  const shards: { path: string; bytes: number }[] = [];
  page.on('requestfinished', async (r) => {
    const path = new URL(r.url()).pathname;
    if (!path.startsWith('/data/details/')) return;
    const sizes = await r.sizes();
    shards.push({ path, bytes: sizes.responseBodySize + sizes.responseHeadersSize });
  });
  await page.goto(`/#t=1500&s=200&lang=en&sel=${ENCODED(SUPPER)}`);
  await expect(page.getByTestId('event-place')).toHaveText('Santa Maria delle Grazie');
  const real = await realDetail(page, SUPPER);
  if ((real.record.personIds ?? []).length > 0) await expect(page.getByTestId('event-people')).toBeVisible();
  if ((real.record.entityIds ?? []).length > 0) await expect(page.getByTestId('event-polities')).toBeVisible();
  await settle(page);
  const bytes = shards.reduce((n, s) => n + s.bytes, 0);
  const line = `${SUPPER} on ${info.project.name}: ${shards.length} detail shard requests, ${bytes} bytes transferred (${shards.map((s) => s.path.slice(14)).join(' ')})`;
  console.log(`[event-detail] ${line}`);
  await info.attach('shard-requests', { body: line, contentType: 'text/plain' });
  expect(shards.length).toBeLessThanOrEqual(25);
});

test('a failed name shard shows "name not available" and the rest of the panel stays', async ({ page, context }, info) => {
  expect(shardKey(SMG_PLACE)).not.toBe(shardKey(SUPPER));
  await context.route(`**/data/details/${shardKey(SMG_PLACE)}.json`, (route) => route.fulfill({ status: 500, body: 'boom' }));
  await page.goto(`/#t=1500&s=200&lang=it&sel=${ENCODED(SUPPER)}`);
  await expect(page.getByTestId('event-title')).toHaveText('Ultima Cena');
  await expect(page.getByTestId('event-place-missing')).toHaveText(it['event.name.missing']);
  await expect(page.getByTestId('event-place')).toHaveCount(0);
  await expect(page.getByTestId('event-when-text')).toHaveText('1490–1499');
  await expect(page.getByTestId('event-failed')).toHaveCount(0);
  await shot(page, info, 'event-name-missing-it');
});

test('a related event is a button that selects it, and focus moves to its title (#78)', async ({ page }, info) => {
  const errors = pageErrors(page);
  await page.goto(`/#t=1515&s=200&lang=en&sel=${MARIGNANO}`);
  await expect(page.getByTestId('event-title')).toHaveText('Battle of Marignano');
  const real = await realDetail(page, MARIGNANO);
  expect(real.relatedEvents.length).toBeGreaterThan(0);
  const buttons = page.getByTestId('event-related-button');
  await expect(buttons).toHaveCount(real.relatedEvents.length, { timeout: RELATED_TIMEOUT });
  const first = real.relatedEvents[0].id;
  const title = (await realDetail(page, first)).record.title!.en;
  await expect(buttons.first()).toContainText(title);
  await axe(page);
  await shot(page, info, 'event-related');
  await buttons.first().click();
  await expect(page.getByTestId('event-title')).toHaveText(title);
  await expect(page.getByTestId('event-title')).toBeFocused(); // the button went; focus did not drop to the page
  await expect.poll(() => sel(page), { timeout: 5_000 }).toBe(ENCODED(first));
  await shot(page, info, 'event-related-selected');
  expect(errors).toEqual([]);
});

test('a failed lookup shows "could not be loaded" with Retry, and Retry recovers', async ({ page, context }, info) => {
  const real = await realDetail(page, MARIGNANO);
  const chunks = new Set(real.relatedEvents.flatMap((r) => r.chunks));
  let failing = true;
  // Playwright does not report the cache-control header Chromium adds to a worker's `cache: 'reload'`
  // fetch, so the page's lookup messages are read instead; fetchJson.test.ts proves reload → cache: 'reload'.
  await page.addInitScript(() => {
    const sent: unknown[] = [];
    (window as unknown as { __lookups: unknown[] }).__lookups = sent;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: unknown[]) {
      if ((message as { type?: string })?.type === 'lookup') sent.push(message);
      return (post as (...a: unknown[]) => void).call(this, message, ...rest);
    } as typeof post;
  });
  const lookups = () => page.evaluate(() => (window as unknown as { __lookups: { reload: boolean; items: { id: string }[] }[] }).__lookups);
  await context.route('**/data/events/*.json', (route) =>
    failing && chunks.has(chunkKey(route.request().url())) ? route.fulfill({ status: 500, body: 'boom' }) : route.fallback(),
  );
  await page.goto(`/#t=1515&s=200&lang=en&sel=${MARIGNANO}`);
  await expect(page.getByTestId('event-title')).toHaveText('Battle of Marignano');
  await expect(page.getByTestId('event-related-failed')).toHaveText(en['event.related.failed'], { timeout: RELATED_TIMEOUT });
  await shot(page, info, 'event-related-failed');
  failing = false;
  await page.getByTestId('event-related-retry').click();
  await expect(page.getByTestId('event-related-button')).toHaveCount(real.relatedEvents.length, { timeout: RELATED_TIMEOUT });
  await expect(page.getByTestId('event-related')).toBeFocused(); // Retry went; focus stayed in the block
  await expect(page.getByTestId('event-title')).toHaveText('Battle of Marignano');
  // The first lookup reads the HTTP cache; Retry asks the worker to reload past it.
  expect((await lookups()).map((m) => m.reload)).toEqual([false, true]);
});

/** The chunk key of an `events/<key>.json` URL. */
function chunkKey(url: string): string {
  return new URL(url).pathname.replace(/^.*\/events\/|\.json$/g, '');
}

/** Serves `id`'s real shard with its detail changed by `change`. */
async function serveChanged(page: Page, context: import('@playwright/test').BrowserContext, id: string, change: (d: RealDetail) => RealDetail) {
  const doc = (await (await page.request.get(`/data/details/${shardKey(id)}.json`)).json()) as { records: RealDetail[] };
  const body = JSON.stringify({ ...doc, records: doc.records.map((d) => (d.id === id ? change(d) : d)) });
  await context.route(`**/data/details/${shardKey(id)}.json`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body }));
}

test('answers that arrive after the panel moved on are dropped: only the new event\'s names and buttons show', async ({ page, context }, info) => {
  const errors = pageErrors(page);
  const DIU = 'wd:Q1628477'; // Battle of Diu: one polity and one related event, in shards and a chunk not held here
  const marignano = await realDetail(page, MARIGNANO);
  const diu = await realDetail(page, DIU);
  const heldShard = shardKey(marignano.record.entityIds![0]);
  const heldChunks = new Set(marignano.relatedEvents.flatMap((r) => r.chunks));
  // Nothing Diu needs is held, so its answers come first and Marignano's late ones must be dropped.
  expect([shardKey(DIU), ...diu.record.entityIds!.map(shardKey)]).not.toContain(heldShard);
  expect(diu.relatedEvents.flatMap((r) => r.chunks).some((c) => heldChunks.has(c))).toBe(false);
  const held: (() => void)[] = [];
  const hold = (route: import('@playwright/test').Route) => new Promise<void>((resume) => held.push(resume)).then(() => route.fallback());
  await context.route(`**/data/details/${heldShard}.json`, hold);
  await context.route('**/data/events/*.json', (route) => (heldChunks.has(chunkKey(route.request().url())) ? hold(route) : route.fallback()));

  await page.goto(`/#t=1515&s=200&lang=en&sel=${MARIGNANO}`);
  await expect(page.getByTestId('event-title')).toHaveText('Battle of Marignano');
  await expect(page.getByTestId('event-polities-loading')).toBeVisible();
  await expect(page.getByTestId('event-related-loading')).toBeVisible({ timeout: RELATED_TIMEOUT });
  await expect.poll(() => held.length, { timeout: RELATED_TIMEOUT }).toBeGreaterThanOrEqual(2); // the name shard and the chunk

  await page.evaluate((id) => (window.location.hash = `#t=1515&s=200&lang=en&sel=${id}`), DIU);
  await expect(page.getByTestId('event-title')).toHaveText('Battle of Diu');
  const diuPolity = (await realDetail(page, diu.record.entityIds![0])).record as { names?: Record<string, string> };
  const diuRelated = (await realDetail(page, diu.relatedEvents[0].id)).record.title!.en;
  await expect(page.getByTestId('event-polities').getByTestId('event-name')).toHaveText([diuPolity.names!.en]);
  await expect(page.getByTestId('event-related-button')).toContainText([diuRelated], { timeout: RELATED_TIMEOUT });

  for (const resume of held) resume(); // Marignano's name shard and chunk answer now, too late
  await page.waitForTimeout(1500);
  await expect(page.getByTestId('event-polities').locator('li')).toHaveCount(diu.record.entityIds!.length);
  await expect(page.getByTestId('event-polities').getByTestId('event-name')).toHaveText([diuPolity.names!.en]);
  await expect(page.getByTestId('event-related-button')).toHaveCount(diu.relatedEvents.length);
  await expect(page.getByTestId('event-related-button')).toHaveAttribute('data-id', diu.relatedEvents[0].id);
  await shot(page, info, 'event-stale-dropped');
  expect(errors).toEqual([]);
});

test('a repeated related event shows one button (dedupe)', async ({ page, context }) => {
  await serveChanged(page, context, MARIGNANO, (d) => ({ ...d, relatedEvents: [d.relatedEvents[0], d.relatedEvents[0]] }));
  await page.goto(`/#t=1515&s=200&lang=en&sel=${MARIGNANO}`);
  await expect(page.getByTestId('event-related-button')).toHaveCount(1, { timeout: RELATED_TIMEOUT });
});

test('an empty lookup answer after Retry shows nothing, and focus moves to the event title', async ({ page, context }, info) => {
  // Staged on the real build: Marignano's related event cited in a real chunk that does not hold it, so
  // the worker finds nothing. That chunk fails first, so the empty answer comes after Retry.
  const real = await realDetail(page, MARIGNANO);
  // The last regular chunk of the real index that does not hold it: chunk keys move when the fixture events change.
  const index = (await (await page.request.get('/data/events/index.json')).json()) as { records: { key: string; long: boolean }[] };
  const other = index.records.filter((r) => !r.long && !real.relatedEvents[0].chunks.includes(r.key)).at(-1)?.key ?? '';
  expect(other).not.toBe('');
  await serveChanged(page, context, MARIGNANO, (d) => ({ ...d, relatedEvents: [{ id: d.relatedEvents[0].id, chunks: [other] }] }));
  let failing = true;
  await context.route(`**/data/events/${other}.json`, (route) => (failing ? route.fulfill({ status: 500, body: 'boom' }) : route.fallback()));
  await page.goto(`/#t=1515&s=200&lang=en&sel=${MARIGNANO}`);
  await expect(page.getByTestId('event-related-failed')).toBeVisible({ timeout: RELATED_TIMEOUT });
  failing = false;
  await page.getByTestId('event-related-retry').click();
  await expect(page.getByTestId('event-related')).toHaveCount(0, { timeout: RELATED_TIMEOUT });
  await expect(page.getByTestId('event').getByText(en['event.related'], { exact: true })).toHaveCount(0); // no heading over nothing
  await expect(page.getByTestId('event-title')).toBeFocused(); // the block went; focus did not drop to the page
  await shot(page, info, 'event-related-empty');
});

test('with no map chunk, the related events fail at once instead of loading for ever', async ({ page }) => {
  await page.route(/\/assets\/MapPanes-[\w-]+\.js$/, (route) => route.abort('failed'));
  await page.goto(`/#t=1515&s=200&lang=en&sel=${MARIGNANO}`);
  await expect(page.getByTestId('map-error')).toBeVisible();
  const start = Date.now();
  await expect(page.getByTestId('event-related-failed')).toHaveText(en['event.related.failed'], { timeout: 5_000 });
  expect(Date.now() - start).toBeLessThan(5_000); // well before the 10 s worker timer
});

test('without WebGL2, the related events fail at once instead of loading for ever', async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, id: string, ...rest: unknown[]) {
      return id === 'webgl2' ? null : (original as (...a: unknown[]) => unknown).call(this, id, ...rest);
    } as typeof original;
  });
  await page.goto(`/#t=1515&s=200&lang=en&sel=${MARIGNANO}`);
  await expect(page.getByTestId('map-nowebgl')).toBeVisible();
  await expect(page.getByTestId('event-title')).toHaveText('Battle of Marignano');
  await expect(page.getByTestId('event-related-failed')).toHaveText(en['event.related.failed'], { timeout: 5_000 });
});

// --- #57 PR 3: a click, a tap or Enter on a marker (plan section 8, steps 9, 11 and 12) ------------------

type Marker = { id: string; lon: number; lat: number };
type EventsState = { seq: number; sent: number; load: { index: string; ready: boolean; failed: boolean } | null; query: unknown; markers: Marker[] };
type MapHandle = {
  project(ll: [number, number]): { x: number; y: number };
  getCanvas(): HTMLCanvasElement;
  easeTo(o: { center: [number, number]; zoom: number; offset: [number, number]; duration: number }): void;
  queryRenderedFeatures(g: unknown, o: { layers: string[] }): { properties: Record<string, unknown>; geometry: { coordinates: [number, number] } }[];
  getStyle(): { layers: { id: string }[] };
};

/** Where Santa Maria delle Grazie and The Last Supper stand in Milan: both events' detail records. */
async function milanPoint(page: Page): Promise<[number, number]> {
  const doc = (await (await page.request.get(`/data/details/${shardKey(SMG)}.json`)).json()) as { records: { id: string; record: { geometry: { coordinates: [number, number] } } }[] };
  return doc.records.find((d) => d.id === SMG)!.record.geometry.coordinates;
}

/**
 * The zoom of the marker steps. From zoom 11 Santa Maria delle Grazie has its own square in Milan, and a
 * click within the square's reach opens the place (#58, Q1: the place first on overlap; `place.spec.ts`).
 * Just below zoom 11 no square is drawn, so these steps prove the dot and polity behaviour of #105
 * unchanged where no square is hit (#58 condition d).
 */
const DOT_ZOOM = 10.9;

/** The app's reach for a dot (radius 4.2 plus 4 px, or 12 px by touch), as `app/src/map/items.ts` sets it. */
const REACH = { mouse: 4.2 + 4, touch: 4.2 + 12 };

/** The centre of the map the panel leaves clear, in canvas pixels, as `clearCentre` in selection.ts finds it. */
async function clearCentreOf(page: Page): Promise<{ x: number; y: number; covered: number }> {
  return page.evaluate(() => {
    const c = (window.__map as unknown as MapHandle).getCanvas().getBoundingClientRect();
    const p = document.querySelector('[data-testid="panel"]')!.getBoundingClientRect();
    const across = Math.min(c.right, p.right) - Math.max(c.left, p.left);
    const covered = across < c.width / 2 || p.top >= c.bottom || p.bottom <= c.top ? 0 : c.bottom - Math.max(p.top, c.top);
    return { x: c.width / 2, y: Math.max(0, c.height - covered) / 2, covered };
  });
}

/** Waits until the map's newest event query has its markers, then for an idle frame that draws them. */
async function markersSettled(page: Page): Promise<Marker[]> {
  await page.waitForFunction(
    () => {
      const e = window.__events as unknown as EventsState | undefined;
      return !!e && !!e.load && !!e.query && e.seq === e.sent && e.load.index !== 'loading' && (e.load.ready || e.load.failed);
    },
    null,
    { timeout: 30_000 },
  );
  await mapIdle(page);
  return page.evaluate(() => JSON.parse(JSON.stringify((window.__events as unknown as EventsState).markers)) as Marker[]);
}

/** Puts `ll` at the clear centre at `zoom`, and gives the drawn markers with their canvas pixels. */
async function centreOn(page: Page, ll: [number, number], zoom: number): Promise<(Marker & { x: number; y: number })[]> {
  const { covered } = await clearCentreOf(page);
  await page.evaluate(([c, z, off]) => (window.__map as unknown as MapHandle).easeTo({ center: c, zoom: z, offset: [0, -off / 2], duration: 0 }), [ll, zoom, covered] as const);
  const markers = await markersSettled(page);
  return page.evaluate((ms) => ms.map((m) => ({ ...m, ...(window.__map as unknown as MapHandle).project([m.lon, m.lat]) })), markers);
}

/** The drawn marker nearest a canvas pixel, and its distance. */
function nearest<M extends { x: number; y: number }>(markers: M[], p: { x: number; y: number }): { marker: M; d: number } {
  const ranked = markers.map((m) => ({ marker: m, d: Math.hypot(m.x - p.x, m.y - p.y) })).sort((a, b) => a.d - b.d);
  if (!ranked.length) throw new Error('no marker is drawn');
  return ranked[0];
}

/** The ring's drawn points, and whether its layer is the top one, above the event dots. */
async function ring(page: Page): Promise<{ points: [number, number][]; onTop: boolean }> {
  return page.evaluate(() => {
    const map = window.__map as unknown as MapHandle;
    const points = map.queryRenderedFeatures(undefined, { layers: ['selected-item'] }).map((f) => f.geometry.coordinates);
    const ids = map.getStyle().layers.map((l) => l.id);
    return { points, onTop: ids.at(-1) === 'selected-item' && ids.indexOf('event-dot') === ids.length - 2 };
  });
}

function expectRingAt(r: { points: [number, number][]; onTop: boolean }, ll: [number, number]): void {
  expect(r.onTop).toBe(true);
  expect(r.points.length).toBeGreaterThan(0);
  for (const [lon, lat] of r.points) {
    expect(lon).toBeCloseTo(ll[0], 5);
    expect(lat).toBeCloseTo(ll[1], 5);
  }
}

/** The title of an event in English, from its real detail record. */
async function titleOf(page: Page, id: string): Promise<string> {
  return (await realDetail(page, id)).record.title!.en;
}

test('step 12: a click on the Milan marker at zoom 10.9 (no square) opens its event and rings it; no polity is selected; it stays at another date', async ({ page }, info) => {
  const errors = pageErrors(page);
  const requests: string[] = [];
  page.on('request', (r) => requests.push(new URL(r.url()).pathname));
  await page.goto('/#t=1500&s=200&lang=en');
  await mapIdle(page);
  const milan = await milanPoint(page);
  const markers = await centreOn(page, milan, DOT_ZOOM);
  await politiesAt(page, 1500);
  const { x, y } = await clearCentreOf(page);
  const { marker } = nearest(markers, { x, y });
  expect(Math.hypot(marker.x - x, marker.y - y)).toBeLessThan(REACH.mouse); // the Milan marker is at the centre
  // A polity really is under the dot, so the click must choose the event over it.
  const fill = await shownLayer(page, 'polity-fill');
  const under = await page.evaluate(([p, id]) => (window.__map as unknown as MapHandle).queryRenderedFeatures(p, { layers: [id] }).length, [[marker.x, marker.y], fill] as const);
  expect(under).toBeGreaterThan(0);
  const box = (await page.getByTestId('map-canvas').boundingBox())!;
  if (info.project.name === 'mobile') await page.touchscreen.tap(box.x + marker.x, box.y + marker.y);
  else await page.mouse.click(box.x + marker.x, box.y + marker.y);

  const title = await titleOf(page, marker.id);
  await expect(page.getByTestId('event-title')).toHaveText(title);
  await expect(page.getByTestId('event-title')).not.toBeFocused(); // a pointer selection leaves focus where it was
  await expect(page.getByTestId('polity-name')).toHaveCount(0); // the Duchy of Milan under the dot is not selected
  await titleAboveTimeline(page, info);
  const point = (await realDetail(page, marker.id)) as unknown as { record: { geometry: { coordinates: [number, number] } } };
  await mapIdle(page);
  expectRingAt(await ring(page), point.record.geometry.coordinates);
  await expect.poll(() => sel(page), { timeout: 5_000 }).toBe(ENCODED(marker.id));
  await axe(page);
  await shot(page, info, 'event-marker-ring');
  // A click is not a link: its ID comes from the current data, so the redirect map is never asked for (#69).
  expect(requests).toContain(`/data/details/${shardKey(marker.id)}.json`);
  expect(requests).not.toContain('/data/redirects.json');

  // Another era: the event selection does not follow the date, and the ring survives the era swap,
  // drawn from the detail record where the engine draws no marker for it.
  await setDate(page, '1800');
  await politiesAt(page, 1800);
  await expect(page.getByTestId('event-title')).toHaveText(title);
  await markersSettled(page);
  const dotted = await page.evaluate((id) => (window.__map as unknown as MapHandle).queryRenderedFeatures(undefined, { layers: ['event-dot'] }).some((f) => f.properties.id === id), marker.id);
  expect(dotted).toBe(false);
  expectRingAt(await ring(page), point.record.geometry.coordinates);
  await settle(page);
  expect(await sel(page)).toBe(ENCODED(marker.id));
  await shot(page, info, 'event-marker-ring-1800');
  expect(errors).toEqual([]);
});

test('a tap reaches a marker within the touch slop, beyond the mouse reach', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'the touch slop is a phone case');
  await page.goto('/#t=1500&s=200&lang=en');
  await mapIdle(page);
  const markers = await centreOn(page, await milanPoint(page), DOT_ZOOM);
  const { x, y } = await clearCentreOf(page);
  const { marker } = nearest(markers, { x, y });
  // 11 px above the marker: past a mouse's reach, within a finger's, and nearer this marker than any other.
  const tap = { x: marker.x, y: marker.y - 11 };
  const hit = nearest(markers, tap);
  expect(hit.marker.id).toBe(marker.id);
  expect(hit.d).toBeGreaterThan(REACH.mouse);
  expect(hit.d).toBeLessThan(REACH.touch);
  const box = (await page.getByTestId('map-canvas').boundingBox())!;
  await page.touchscreen.tap(box.x + tap.x, box.y + tap.y);
  await expect(page.getByTestId('event-title')).toHaveText(await titleOf(page, marker.id));
  await expect(page.getByTestId('polity-name')).toHaveCount(0);
  await mapIdle(page);
  expect((await ring(page)).points.length).toBeGreaterThan(0);
  await shot(page, info, 'event-marker-tap-slop');
});

test('step 9: Enter on the canvas opens the marker at the clear centre and focuses its title; Escape gives focus back and removes sel', async ({ page }, info) => {
  const errors = pageErrors(page);
  await page.goto('/#t=1500&s=200&lang=en');
  await mapIdle(page);
  const markers = await centreOn(page, await milanPoint(page), DOT_ZOOM);
  await politiesAt(page, 1500);
  const { marker, d } = nearest(markers, await clearCentreOf(page));
  expect(d).toBeLessThan(REACH.mouse);
  const canvas = page.locator('.maplibregl-canvas');
  await expect(canvas).toHaveAttribute('aria-description', en['polity.keys']);
  await canvas.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('event-title')).toHaveText(await titleOf(page, marker.id));
  await expect(page.getByTestId('event-title')).toBeFocused();
  await expect(page.getByTestId('polity-name')).toHaveCount(0);
  await expect.poll(() => sel(page), { timeout: 5_000 }).toBe(ENCODED(marker.id));
  await shot(page, info, 'event-marker-enter');

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('event')).toHaveCount(0);
  await expect(canvas).toBeFocused();
  await expect.poll(() => sel(page), { timeout: 5_000 }).toBeNull();
  await mapIdle(page);
  expect((await ring(page)).points).toEqual([]);

  // Escape on the canvas itself clears an event selection too. The open panel may have narrowed the map,
  // so the marker is put back at the clear centre first.
  const again = nearest(await centreOn(page, [marker.lon, marker.lat], DOT_ZOOM), await clearCentreOf(page));
  expect(again.d).toBeLessThan(REACH.mouse);
  await canvas.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('event-title')).toBeFocused();
  await canvas.focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('event')).toHaveCount(0);
  await expect(canvas).toBeFocused();
  await expect.poll(() => sel(page), { timeout: 5_000 }).toBeNull();
  expect(errors).toEqual([]);
});

test('step 11: a link selection made during a reveal drops the Enter waiting for it', async ({ page }, info) => {
  const errors = pageErrors(page);
  await page.goto('/#t=1500&s=200&lang=en');
  await mapIdle(page);
  const markers = await centreOn(page, await milanPoint(page), DOT_ZOOM);
  await politiesAt(page, 1500);
  const { d } = nearest(markers, await clearCentreOf(page));
  expect(d).toBeLessThan(REACH.mouse);
  await page.locator('.maplibregl-canvas').focus();
  // Enter selects the marker at the clear centre, and its reveal holds until the event's detail has
  // loaded. A second Enter in the same turn waits for that reveal; a link then names Marignano.
  await page.evaluate((id) => {
    const canvas = (window.__map as unknown as MapHandle).getCanvas();
    const key = (k: string) => canvas.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    const timing = { start: performance.now(), shown: -1 };
    (window as unknown as { __marignano: typeof timing }).__marignano = timing;
    const seen = new MutationObserver(() => {
      if (document.querySelector('[data-testid="event-title"]')?.textContent !== 'Battle of Marignano') return;
      timing.shown = performance.now();
      seen.disconnect();
    });
    seen.observe(document.body, { childList: true, subtree: true, characterData: true });
    key('Enter');
    key('Enter');
    window.location.hash = `${window.location.hash.replace(/&sel=[^&]*/, '')}&sel=${id}`;
  }, MARIGNANO);
  await expect(page.getByTestId('event-title')).toHaveText('Battle of Marignano');
  // The test tells a dropped Enter from one that went through only if Marignano shows before the hold
  // expires: after REVEAL_HOLD_MS (1000 ms) the hold drops the waiting Enter on its own, with or without
  // the link's cancel, and a pass would prove nothing.
  const took = await page.evaluate(() => {
    const t = (window as unknown as { __marignano: { start: number; shown: number } }).__marignano;
    return t.shown - t.start;
  });
  expect(took).toBeGreaterThan(0);
  expect(took).toBeLessThan(1000);
  // Past the reveal and the hold: the dropped Enter never selects the Milan marker over the link's event.
  await page.waitForTimeout(1500);
  await mapIdle(page);
  await expect(page.getByTestId('event-title')).toHaveText('Battle of Marignano');
  await settle(page);
  expect(await sel(page)).toBe(MARIGNANO);
  await shot(page, info, 'event-link-drops-enter');
  expect(errors).toEqual([]);
});

test('a click on a marker whose detail fails shows the notice, and a later Enter still selects (review I2 on #105)', async ({ page, context }, info) => {
  const errors = pageErrors(page);
  await page.goto('/#t=1500&s=200&lang=en');
  await mapIdle(page);
  const markers = await centreOn(page, await milanPoint(page), DOT_ZOOM);
  await politiesAt(page, 1500);
  const { marker, d } = nearest(markers, await clearCentreOf(page));
  expect(d).toBeLessThan(REACH.mouse);
  const route = `**/data/details/${shardKey(marker.id)}.json`;
  await context.route(route, (r) => r.fulfill({ status: 500, body: 'boom' }));
  const box = (await page.getByTestId('map-canvas').boundingBox())!;
  if (info.project.name === 'mobile') await page.touchscreen.tap(box.x + marker.x, box.y + marker.y);
  else await page.mouse.click(box.x + marker.x, box.y + marker.y);
  await expect(page.getByTestId('event-failed')).toHaveText(en['event.failed']);
  await context.unroute(route);
  // The failed load ended the hold: Enter on the marker at the clear centre selects it now.
  const again = nearest(await centreOn(page, [marker.lon, marker.lat], DOT_ZOOM), await clearCentreOf(page));
  expect(again.d).toBeLessThan(REACH.mouse);
  await page.locator('.maplibregl-canvas').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('event-title')).toHaveText(await titleOf(page, again.marker.id));
  await expect(page.getByTestId('event-title')).toBeFocused();
  await shot(page, info, 'event-marker-failed-then-enter');
  expect(errors).toEqual([]);
});
