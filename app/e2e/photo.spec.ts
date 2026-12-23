import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { shardKey } from '@diorama/schema';
import { mapIdle, pageErrors, shot } from './map-helpers';

/**
 * Issue #130: the photo in the detail panel, on the real fixture build (`npm run data:fixtures`), whose three photos
 * are real Wikimedia Commons thumbnails with their real author and licence. Desktop and mobile. The panel shows the
 * photo with its credit when the record has one, nothing when it has none, nothing when the file is missing, and it
 * loads the picture from its own origin under the unchanged CSP (`img-src 'self' data:`). Screenshots go to
 * test-results/shots/.
 */

const HELSINKI = 'wd:Q1757'; // a place, CC BY-SA 4.0, author Old Pionear
const MEXICO_CITY = 'wd:Q1489'; // an event with an item of its own, CC0
const SMG = 'wd:Q244952#P571'; // a founding record: its picture would show the place, so it has none
const ENCODED = (id: string) => id.replace('#', '%23');

test.beforeEach(({ page: _page }, info) => {
  test.skip(info.project.name === 'desktop-gpu', 'the panel is proven on desktop and mobile; desktop-gpu runs the budgets');
});

/** Every CSP violation the page reports, and every request's origin. */
async function watch(page: Page) {
  const origins = new Set<string>();
  const failed: string[] = [];
  page.on('request', (r) => origins.add(new URL(r.url()).origin));
  page.on('requestfailed', (r) => failed.push(r.url()));
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => w.__csp.push(`${e.violatedDirective} blocked ${e.blockedURI}`));
  });
  return {
    origins,
    failed,
    violations: () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp),
  };
}

async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include('[data-testid="panel"]').analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
}

/** The thumbnail has loaded: a real WebP of the size the record says. */
async function loaded(page: Page, file: string) {
  const img = page.getByTestId('event-photo').locator('img');
  await expect(img).toHaveAttribute('src', `/data/${file}`);
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(0);
  expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeLessThanOrEqual(320);
}

for (const lang of ['en', 'it'] as const) {
  test(`a place shows its photo with author, licence and file page (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    const watched = await watch(page);
    await page.goto(`/#t=1500&s=200&lang=${lang}&sel=${HELSINKI}`);
    await expect(page.getByTestId('event-title')).toBeVisible();
    await loaded(page, 'media/Q1757.webp');
    const credit = page.getByTestId('event-photo-credit');
    await expect(credit).toContainText('Old Pionear');
    await expect(credit.getByRole('link', { name: 'CC BY-SA 4.0' })).toHaveAttribute('href', 'https://creativecommons.org/licenses/by-sa/4.0/');
    const commons = credit.getByRole('link', { name: 'Wikimedia Commons' });
    await expect(commons).toHaveAttribute('href', /^https:\/\/commons\.wikimedia\.org\/wiki\/File:Helsinki_Lutheran_Cathedral/);
    for (const link of await credit.getByRole('link').all()) {
      await expect(link).toHaveAttribute('target', '_blank');
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      expect((await link.boundingBox())?.height ?? 0, 'the caption link is at least 24 px tall (WCAG 2.5.8)').toBeGreaterThanOrEqual(24);
    }
    // The photo is below the sources, so the sources stay on screen when the panel opens (#209, #167).
    const sourcesBox = await page.getByTestId('place-sources').boundingBox();
    const photoBox = await page.getByTestId('event-photo').boundingBox();
    expect(sourcesBox && photoBox && sourcesBox.y + sourcesBox.height <= photoBox.y + 1).toBe(true);
    await expect(page.getByTestId('event-photo').locator('img')).toHaveAttribute('alt', lang === 'it' ? /^Immagine di / : /^Picture of /);
    expect(await watched.violations()).toEqual([]);
    expect([...watched.origins]).toEqual([new URL(page.url()).origin]); // the picture comes from the app's own origin
    expect(watched.failed).toEqual([]);
    await axe(page);
    await mapIdle(page); // the screenshot shows the map as drawn, not a blank first frame
    await shot(page, info, `photo-place-${lang}`);
    expect(errors).toEqual([]);
  });
}

test('an event with an item of its own shows its photo', async ({ page }, info) => {
  const watched = await watch(page);
  await page.goto(`/#t=1521&s=200&lang=en&sel=${MEXICO_CITY}`);
  await expect(page.getByTestId('event-title')).toBeVisible();
  await loaded(page, 'media/Q1489.webp');
  await expect(page.getByTestId('event-photo-credit')).toContainText('Gobierno CDMX');
  const sources = await page.getByTestId('event-sources').boundingBox();
  const photo = await page.getByTestId('event-photo').boundingBox();
  expect(sources && photo && sources.y + sources.height <= photo.y + 1, 'the photo is below the sources').toBe(true);
  await expect(page.getByTestId('event-photo-credit').getByRole('link', { name: 'CC0 1.0' })).toBeVisible();
  expect(await watched.violations()).toEqual([]);
  await mapIdle(page);
  await shot(page, info, 'photo-event');
});

test('a founding record shows no photo and no empty box', async ({ page }, info) => {
  await page.goto(`/#t=1500&s=200&lang=en&sel=${ENCODED(SMG)}`);
  await expect(page.getByTestId('event-title')).toBeVisible();
  await expect(page.getByTestId('event-when-text')).toBeVisible();
  await expect(page.getByTestId('event-photo')).toHaveCount(0);
  await expect(page.getByTestId('event').locator('img')).toHaveCount(0);
  await shot(page, info, 'photo-none');
});

test('the published record, not the panel, decides: the photo is in the detail shard and in no chunk', async ({ page }) => {
  const doc = (await (await page.request.get(`/data/details/${shardKey(HELSINKI)}.json`)).json()) as {
    records: { id: string; record: { photo?: { file: string; license: string } } }[];
  };
  expect(doc.records.find((d) => d.id === HELSINKI)!.record.photo).toMatchObject({ file: 'media/Q1757.webp', license: 'CC-BY-SA-4.0' });
  const index = (await (await page.request.get('/data/events/index.json')).json()) as { records: { path: string }[] };
  for (const { path } of index.records) expect(await (await page.request.get(`/data/${path}`)).text()).not.toContain('"photo"');
});

test('a thumbnail that does not load leaves the gallery instead of a broken box', async ({ page }) => {
  // Q1522 has one image: when it fails the figure goes and no <img> is left.
  await page.route('**/data/media/Q1522.webp', (route) => route.fulfill({ status: 404, body: 'gone' }));
  await page.goto('/#t=1912&s=200&lang=en&sel=wd:Q1522');
  await expect(page.getByTestId('event-title')).toBeVisible();
  await expect(page.getByTestId('event-photo')).toHaveCount(0);
  await expect(page.getByTestId('event').locator('img')).toHaveCount(0);
});

test('when the hero fails to load, the next image of the gallery takes its place', async ({ page }) => {
  await page.route('**/data/media/Q1757.webp', (route) => route.fulfill({ status: 404, body: 'gone' }));
  await page.goto(`/#t=1500&s=200&lang=en&sel=${HELSINKI}`);
  await expect(page.getByTestId('event-title')).toBeVisible();
  await expect(page.getByTestId('event-photo').locator('img')).toHaveAttribute('src', '/data/media/Q1757-1.webp');
  await expect(page.getByTestId('photo-strip')).toHaveCount(0); // one image left: no strip
});

// --- The gallery and the lightbox (#279). Mexico City (Q1489): a photo, a coat of arms with a restriction, a locator map. ---

const MEXICO_URL = (lang: string) => `/#t=1521&s=200&lang=${lang}&sel=${MEXICO_CITY}`;

/** A sideways swipe on `target` by real touch events (CDP), which Chromium turns into pointer events. */
async function swipe(page: Page, target: ReturnType<Page['getByTestId']>, dx: number) {
  const box = (await target.boundingBox())!;
  const y = box.y + box.height / 2;
  const x = box.x + box.width / 2;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 5; i += 1) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (dx * i) / 5, y }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

async function hero(page: Page) {
  const img = page.getByTestId('event-photo').locator('img');
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(0);
  return img;
}

for (const lang of ['en', 'it'] as const) {
  test(`an item with three images shows a hero, a strip, role labels, credits and the restriction notice (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    const watched = await watch(page);
    await page.goto(MEXICO_URL(lang));
    await expect(page.getByTestId('event-title')).toBeVisible();
    const img = await hero(page);
    await expect(img).toHaveAttribute('src', '/data/media/Q1489.webp');
    // Width and height are set, so the layout does not move when the picture arrives; the picture is lazy.
    await expect(img).toHaveAttribute('width', '320');
    await expect(img).toHaveAttribute('height', '213');
    await expect(img).toHaveAttribute('loading', 'lazy');
    await expect(img).toHaveAttribute('alt', lang === 'it' ? /^Immagine di .*immagine 1 di 3$/ : /^Picture of .*image 1 of 3$/);
    await expect(page.getByTestId('photo-role')).toHaveText(lang === 'it' ? 'Foto' : 'Photo');
    const thumbs = page.getByTestId('photo-thumb');
    await expect(thumbs).toHaveCount(3);
    await expect(thumbs.nth(1)).toHaveAccessibleName(lang === 'it' ? 'Immagine 2 di 3: Stemma' : 'Image 2 of 3: Coat of arms');
    await expect(thumbs.nth(2)).toHaveAccessibleName(lang === 'it' ? 'Immagine 3 di 3: Mappa di localizzazione' : 'Image 3 of 3: Locator map');
    await expect(page.getByTestId('photo-restriction')).toHaveCount(0); // the photo has none

    // The coat of arms: its role, its credit and the insignia notice.
    await thumbs.nth(1).click();
    await expect(img).toHaveAttribute('src', '/data/media/Q1489-1.webp');
    await expect(page.getByTestId('photo-role')).toHaveText(lang === 'it' ? 'Stemma' : 'Coat of arms');
    await expect(page.getByTestId('photo-restriction')).toContainText(lang === 'it' ? 'Stemma o insegna' : 'Coat of arms or insignia');
    const credit = page.getByTestId('event-photo-credit');
    await expect(credit).toContainText('Hxltdq');
    await expect(credit.getByRole('link', { name: lang === 'it' ? 'Pubblico dominio' : 'Public domain' })).toHaveAttribute('href', 'https://creativecommons.org/publicdomain/mark/1.0/');
    await expect(credit.getByRole('link', { name: 'Wikimedia Commons' })).toHaveAttribute('href', /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/);
    await expect(img).toHaveAttribute('alt', lang === 'it' ? /^Stemma di / : /^Coat of arms of /);
    await axe(page);
    await page.getByTestId('photo-gallery').scrollIntoViewIfNeeded();
    await mapIdle(page);
    await shot(page, info, `gallery-${lang}`);
    expect(await watched.violations()).toEqual([]);
    expect(watched.failed).toEqual([]);
    expect(errors).toEqual([]);
  });

  test(`the lightbox opens the 960 px image, moves with the arrows, closes on Escape and gives focus back (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    const watched = await watch(page);
    await page.goto(MEXICO_URL(lang));
    await expect(page.getByTestId('event-title')).toBeVisible();
    await hero(page);
    const opener = page.getByTestId('photo-open');
    await opener.click();
    const box = page.getByTestId('photo-lightbox');
    await expect(box).toBeVisible();
    const big = box.locator('img');
    await expect(big).toHaveAttribute('src', '/data/media/Q1489.960.webp');
    await expect.poll(() => big.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(320);
    expect(await big.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeLessThanOrEqual(960);
    await expect(big).toHaveAttribute('width', '960');
    await expect(page.getByTestId('photo-counter')).toHaveText(lang === 'it' ? '1 di 3' : '1 of 3');
    await expect(page.getByTestId('photo-lightbox-credit')).toContainText('Gobierno CDMX');
    expect(await watched.violations()).toEqual([]);

    // The arrows move through the images; the coat of arms carries its notice in the lightbox too.
    await page.keyboard.press('ArrowRight');
    await expect(big).toHaveAttribute('src', '/data/media/Q1489-1.960.webp');
    await expect(page.getByTestId('photo-restriction-large')).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(big).toHaveAttribute('src', '/data/media/Q1489-2.960.webp');
    await page.keyboard.press('ArrowRight'); // wraps
    await expect(big).toHaveAttribute('src', '/data/media/Q1489.960.webp');
    await page.keyboard.press('ArrowLeft'); // wraps back
    await expect(big).toHaveAttribute('src', '/data/media/Q1489-2.960.webp');
    await page.getByTestId('photo-prev').click();
    await expect(page.getByTestId('photo-counter')).toHaveText(lang === 'it' ? '2 di 3' : '2 of 3');
    await expect(page.getByTestId('photo-restriction-large')).toBeVisible();
    await expect.poll(() => big.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(0);

    // Focus stays inside the dialog while it is open.
    for (let i = 0; i < 6; i += 1) await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="photo-lightbox"]'))).toBe(true);
    const violations = (await new AxeBuilder({ page }).include('[data-testid="photo-lightbox"]').analyze()).violations;
    expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
    await shot(page, info, `lightbox-${lang}`);

    await page.keyboard.press('Escape');
    await expect(box).toHaveCount(0);
    await expect(opener).toBeFocused();
    // The hero followed the lightbox to the image it was left on.
    await expect(page.getByTestId('event-photo').locator('img')).toHaveAttribute('src', '/data/media/Q1489-1.webp');

    // The Close button closes it too, and focus returns again.
    await opener.click();
    await expect(box).toBeVisible();
    await page.getByTestId('photo-lightbox-close').click();
    await expect(box).toHaveCount(0);
    await expect(opener).toBeFocused();
    expect(errors).toEqual([]);
  });
}

test('the strip is one tab stop and the arrow keys move between the images', async ({ page }) => {
  await page.goto(MEXICO_URL('en'));
  await expect(page.getByTestId('event-title')).toBeVisible();
  await hero(page);
  const thumbs = page.getByTestId('photo-thumb');
  await thumbs.first().focus();
  await expect(thumbs.first()).toHaveAttribute('aria-current', 'true');
  await page.keyboard.press('ArrowRight');
  await expect(thumbs.nth(1)).toBeFocused();
  await expect(page.getByTestId('event-photo').locator('img')).toHaveAttribute('src', '/data/media/Q1489-1.webp');
  await page.keyboard.press('End');
  await expect(thumbs.nth(2)).toBeFocused();
  await page.keyboard.press('ArrowRight'); // wraps
  await expect(thumbs.first()).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(thumbs.nth(2)).toBeFocused();
  await page.keyboard.press('Home');
  await expect(thumbs.first()).toBeFocused();
  // Roving focus: only the current thumbnail is in the tab order.
  expect(await thumbs.evaluateAll((els) => els.map((e) => e.getAttribute('tabindex')))).toEqual(['0', '-1', '-1']);
});

test('a sideways swipe on the hero changes the image without opening the lightbox; a swipe in the lightbox moves on', async ({ page }) => {
  await page.goto(MEXICO_URL('en'));
  await expect(page.getByTestId('event-title')).toBeVisible();
  await hero(page);
  const img = page.getByTestId('event-photo').locator('img');
  const open = page.getByTestId('photo-open');
  await open.scrollIntoViewIfNeeded();
  await swipe(page, open, -120);
  await expect(img).toHaveAttribute('src', '/data/media/Q1489-1.webp');
  await expect(page.getByTestId('photo-lightbox')).toHaveCount(0);
  await swipe(page, open, 120);
  await expect(img).toHaveAttribute('src', '/data/media/Q1489.webp');
  await expect(page.getByTestId('photo-lightbox')).toHaveCount(0);
  await open.click();
  const frame = page.getByTestId('photo-lightbox').locator('.photo-lightbox-frame');
  const big = page.getByTestId('photo-lightbox').locator('img');
  await swipe(page, frame, -120);
  await expect(page.getByTestId('photo-counter')).toHaveText('2 of 3');
  await expect(big).toHaveAttribute('src', '/data/media/Q1489-1.960.webp');
  await expect.poll(() => big.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(0); // the new image is in place before the next touch
  await swipe(page, frame, 120);
  await expect(page.getByTestId('photo-counter')).toHaveText('1 of 3');
});

for (const lang of ['en', 'it'] as const) {
  test(`an anonymous work shows "Author unknown" in the reader's language (${lang})`, async ({ page }) => {
    // The fixture images name their authors, so the shard is rewritten here to carry the pipeline's token.
    await page.route(`**/data/details/${shardKey(MEXICO_CITY)}.json`, async (route) => {
      const response = await route.fetch();
      const doc = (await response.json()) as { records: { id: string; record: { photo: { author: string }; photos: { author: string }[] } }[] };
      const record = doc.records.find((d) => d.id === MEXICO_CITY)!.record;
      record.photo.author = 'unknown';
      record.photos[0]!.author = 'unknown';
      await route.fulfill({ response, json: doc });
    });
    await page.goto(MEXICO_URL(lang));
    await expect(page.getByTestId('event-title')).toBeVisible();
    await expect(page.getByTestId('photo-author')).toHaveText(lang === 'it' ? 'Autore sconosciuto' : 'Author unknown');
  });
}

test('moving to another item resets the gallery: the hero is image 0 and no lightbox is open', async ({ page }) => {
  await page.goto(MEXICO_URL('en'));
  await expect(page.getByTestId('event-title')).toBeVisible();
  await hero(page);
  await page.getByTestId('photo-thumb').nth(2).click();
  await expect(page.getByTestId('event-photo').locator('img')).toHaveAttribute('src', '/data/media/Q1489-2.webp');
  await page.getByTestId('photo-open').click();
  await expect(page.getByTestId('photo-lightbox')).toBeVisible();
  // A link to another item with a gallery of its own (Helsinki, two images) while the lightbox is open.
  await page.evaluate((id) => {
    location.hash = `#t=1500&s=200&lang=en&sel=${id}`;
  }, HELSINKI);
  await expect(page.getByTestId('event-title')).toContainText('Helsinki');
  await expect(page.getByTestId('photo-lightbox')).toHaveCount(0);
  await expect(page.getByTestId('event-photo').locator('img')).toHaveAttribute('src', '/data/media/Q1757.webp');
  await expect(page.getByTestId('photo-thumb').first()).toHaveAttribute('aria-current', 'true');
});

test('a 960 px file that does not load falls back to the image at its own size in the lightbox', async ({ page }) => {
  await page.route('**/data/media/*.960.webp', (route) => route.fulfill({ status: 404, body: 'gone' }));
  await page.goto(MEXICO_URL('en'));
  await expect(page.getByTestId('event-title')).toBeVisible();
  await hero(page);
  await page.getByTestId('photo-open').click();
  const big = page.getByTestId('photo-lightbox').locator('img');
  await expect(big).toHaveAttribute('src', '/data/media/Q1489.webp');
  await expect.poll(() => big.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(0);
  // The gallery is intact and the next image falls back the same way.
  await page.keyboard.press('ArrowRight');
  await expect(big).toHaveAttribute('src', '/data/media/Q1489-1.webp');
  await expect.poll(() => big.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByTestId('photo-counter')).toHaveText('2 of 3');
});

test('a click on the padding of the lightbox does not close it; a click on the backdrop does', async ({ page }) => {
  await page.goto(MEXICO_URL('en'));
  await expect(page.getByTestId('event-title')).toBeVisible();
  await hero(page);
  await page.getByTestId('photo-open').click();
  const box = page.getByTestId('photo-lightbox');
  const inner = box.locator('.photo-lightbox-inner');
  const b = (await inner.boundingBox())!;
  await page.mouse.click(b.x + 3, b.y + 3); // inside the inner wrapper's own padding
  await expect(box).toBeVisible();
  await page.mouse.click(2, 2); // the backdrop
  await expect(box).toHaveCount(0);
});

// A person's portrait (#291): Titian, whose real Commons portrait is in the fixtures (a public-domain painting by himself).
const TITIAN = 'wd:Q47551';

for (const lang of ['en', 'it'] as const) {
  test(`a person shows a portrait with author, licence and file page, under the sources and the dates (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    const watched = await watch(page);
    const name = lang === 'it' ? 'Tiziano Vecellio' : 'Titian'; // the label chain gives Italian readers the Italian name
    await page.goto(`/#t=1500&s=200&lang=${lang}&sel=${TITIAN}`);
    await expect(page.getByTestId('event-title')).toContainText(name);
    await expect(page.getByTestId('person-born')).toBeVisible();
    await loaded(page, 'media/Q47551.webp');
    const credit = page.getByTestId('event-photo-credit');
    await expect(credit).toContainText('Titian');
    await expect(credit).toContainText(lang === 'it' ? 'Autore:' : 'Author:');
    await expect(credit.getByRole('link', { name: lang === 'it' ? 'Pubblico dominio' : 'Public domain' })).toHaveAttribute('href', 'https://creativecommons.org/publicdomain/mark/1.0/');
    await expect(credit.getByRole('link', { name: 'Wikimedia Commons' })).toHaveAttribute('href', /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/);
    await expect(page.getByTestId('event-photo').locator('img')).toHaveAttribute('alt', lang === 'it' ? 'Immagine di Tiziano Vecellio' : 'Picture of Titian');
    // One image: no strip and no role label. The hero opens the 960 px file in the lightbox and Escape gives focus back.
    await expect(page.getByTestId('photo-strip')).toHaveCount(0);
    await expect(page.getByTestId('photo-role')).toHaveCount(0);
    const facts = await page.getByTestId('person-died').boundingBox();
    const photo = await page.getByTestId('event-photo').boundingBox();
    const sources = await page.getByTestId('person-sources').boundingBox();
    expect(facts && photo && facts.y + facts.height <= photo.y + 1, 'the portrait is below the dates').toBe(true);
    expect(sources && facts && sources.y + sources.height <= facts.y + 1, 'the sources are above the dates, so the portrait never pushes them below the fold').toBe(true);
    // With a portrait too, the first source link is on screen as the panel opens, on the phone sheet as well (PRD-TRU-01).
    await expect(page.getByTestId('person-sources').getByRole('link').first()).toBeInViewport();
    expect(await watched.violations()).toEqual([]);
    expect([...watched.origins]).toEqual([new URL(page.url()).origin]);
    expect(watched.failed).toEqual([]);
    await axe(page);
    await page.getByTestId('photo-open').click();
    await expect(page.getByTestId('photo-lightbox').locator('img')).toHaveAttribute('src', '/data/media/Q47551.960.webp');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('photo-lightbox')).toHaveCount(0);
    await expect(page.getByTestId('photo-open')).toBeFocused();
    await mapIdle(page);
    await shot(page, info, `photo-person-${lang}`);
    expect(errors).toEqual([]);
  });
}
