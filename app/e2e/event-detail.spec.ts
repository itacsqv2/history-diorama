import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { shardKey } from '@diorama/schema';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { mapIdle, pageErrors, shot } from './map-helpers';

/**
 * Issue #57, PR 1: open an event from a link. Runs on desktop and mobile, in English and Italian, on the
 * real fixture build (`npm run data:fixtures`): the event records and their detail shards are the
 * pipeline's own. Only the failure scenarios change what the server answers (a 500, an aborted chunk),
 * and the AC-25 `<b>` probe is a reserved `test:` record built here and never published (Q4).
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

/** Waits past the 150 ms URL writer. */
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
    // Every link in the panel is https, opens a new tab, and carries rel (design 3.11).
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
    await settle(page);
    expect(await sel(page)).toBeNull();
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
}

test('an English-only title is marked for an Italian reader (AC-32)', async ({ page }, info) => {
  await page.goto(`/#t=1130&s=200&lang=it&sel=${ENCODED(SMARADAHANA)}`);
  await expect(page.getByTestId('event-title-text')).toHaveText('Smaradahana');
  await expect(page.getByTestId('event-title-text')).toHaveAttribute('lang', 'en');
  await expect(page.getByTestId('event-title-marker')).toHaveText('EN');
  await axe(page);
  await shot(page, info, 'event-fallback-it');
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
  await settle(page);
  expect(await sel(page)).toBeNull();
  await shot(page, info, 'event-unknown');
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

test('Escape clears the failure notice and the unknown-ID note, and returns focus to the map', async ({ page, context }) => {
  await context.route(`**/data/details/${shardKey(SMG)}.json`, (route) => route.fulfill({ status: 500, body: 'boom' }));
  await page.goto(`/#t=1500&lang=en&sel=${ENCODED(SMG)}`);
  await mapIdle(page);
  await page.getByTestId('event-retry').focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('event')).toHaveCount(0);
  await expect(page.locator('.maplibregl-canvas')).toBeFocused();
  await settle(page);
  expect(await sel(page)).toBeNull();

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
  await settle(page);
  expect(await sel(page)).toBe('wd:Q153529,1500');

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
  await settle(page);
  expect(await sel(page)).toBe(ENCODED(first));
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
  const other = '1590-1765';
  expect(real.relatedEvents[0].chunks).not.toContain(other);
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
  await page.route(/\/assets\/MapView-[\w-]+\.js$/, (route) => route.abort('failed'));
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
