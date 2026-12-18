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
    await expect(page.getByTestId('event-photo').locator('img')).toHaveAttribute('alt', lang === 'it' ? /^Foto di / : /^Photo of /);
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

test('a thumbnail that does not load removes the figure instead of leaving a broken box', async ({ page }) => {
  await page.route('**/data/media/Q1757.webp', (route) => route.fulfill({ status: 404, body: 'gone' }));
  await page.goto(`/#t=1500&s=200&lang=en&sel=${HELSINKI}`);
  await expect(page.getByTestId('event-title')).toBeVisible();
  await expect(page.getByTestId('event-photo')).toHaveCount(0);
  await expect(page.getByTestId('event').locator('img')).toHaveCount(0);
});
